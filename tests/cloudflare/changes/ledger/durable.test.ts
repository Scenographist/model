import assert from 'node:assert/strict';
import { globSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { aliasOf, CHANGE_CODES, DurableLedger, type DurableLedgerOptions, LEDGER_CODES } from '../../../../src/cloudflare/changes/ledger/index.ts';
import { type ChangePlan, type EffectPorts, type EffectResult, execute, idempotencyOf, observe, planChange, QUIET_MS, type Value } from '../../../../src/cloudflare/changes/planner/index.ts';
import { ACTOR, type Fault, PROJECT, World } from '../../../../src/cloudflare/changes/planner/testing.ts';
import { FileJournal, type JournalStore, Ledger, MemoryJournal } from '../../../../src/cloudflare/identity/audit/index.ts';

const ONE = 'ref_queue-one00000001', TWO = 'ref_queue-Two_0000002';
const queue = (ref: string, delay: number): Value => ({ name: ref === ONE ? 'one' : 'two', deliveryDelaySeconds: delay, messageRetentionSeconds: 345_600 });

/** A planner whose ledger survives: `restart` opens the same journal again, as a new process would. */
class Durable {
  readonly w = new World();
  readonly store: () => JournalStore;
  readonly change: Partial<DurableLedgerOptions>;
  journal!: Ledger;
  ledger!: DurableLedger;
  ports!: EffectPorts;
  #n = 0;
  private constructor(store: () => JournalStore, change: Partial<DurableLedgerOptions>) {
    this.store = store;
    this.change = change;
    for (const [ref, alias] of [[ONE, 'one'], [TWO, 'two']] as const) this.w.cloud.put({ ref, kind: 'queue', alias, value: queue(ref, 0) });
  }
  static async open(store?: () => JournalStore, change: Partial<DurableLedgerOptions> = {}): Promise<Durable> {
    const memory = new MemoryJournal();
    const d = new Durable(store ?? (() => memory), change);
    await d.restart();
    return d;
  }
  async restart(): Promise<void> {
    const { clock } = this.w;
    this.journal = await Ledger.open({ store: this.store(), project: 'stage', environment: 'development', clock, elapsed: () => clock.now(), ids: () => (++this.#n).toString(16).padStart(32, '0'), codes: LEDGER_CODES });
    this.ledger = new DurableLedger({ projectRef: PROJECT, journals: { development: this.journal }, home: 'development', plans: this.w.plans, actors: new Map([[ACTOR, 'agent:release-bot']]), budgetMicroUsd: 5_000_000, ...this.change });
    this.ports = Object.assign(Object.create(this.w) as World, { ledger: this.ledger }) as unknown as EffectPorts;
  }
  async plan(ref: string, delay: number): Promise<ChangePlan> {
    const plan = await planChange(await this.w.ask('configure', ref, queue(ref, delay)), this.w);
    await this.w.plans.put(plan);
    return plan;
  }
  run(plan: ChangePlan, grant = this.w.approve(plan)): Promise<EffectResult> { return execute(this.w.request(plan, grant), this.ports); }
  async apply(ref: string, delay: number, fault?: Fault): Promise<EffectResult & { readonly plan: ChangePlan }> {
    const plan = await this.plan(ref, delay);
    if (fault) this.w.cloud.faults.push({ fault });
    return { ...await this.run(plan), plan };
  }
  events(): string[] { return this.journal.records.map((r) => `${r.event}${r.reason ? `:${r.reason}` : ''}`); }
}

test('a change leaves its whole story in the journal, and a new process reads the same entry', async () => {
  const d = await Durable.open();
  const done = await d.apply(TWO, 5);
  assert.deepEqual([done.status, done.code], ['ok', 'APPLIED']);
  assert.deepEqual(d.events(), ['decided:ALLOWED', 'reserved', 'started', 'succeeded:APPLIED']);
  const before = await d.ledger.find(done.plan.ref);
  assert.deepEqual([before?.actorRef, before?.targetRef, before?.planDigest, before?.state, before?.code], [ACTOR, TWO, done.plan.digest, 'succeeded', 'APPLIED']);
  await d.restart();
  assert.deepEqual(await d.ledger.find(done.plan.ref), before);
  assert.deepEqual(await d.ledger.get(done.entryRef ?? ''), before);
  assert.equal((await d.run(done.plan)).code, 'DUPLICATE');
  assert.equal(d.w.cloud.effects(), 1);
  assert.equal(await d.ledger.find('ref_plan-0000000000000000'), null);
  // The journal holds no value, no plan and no name of the target, only fixed words, names and digests.
  assert.ok(!JSON.stringify(d.journal.records).includes(TWO));
});

test('a grant is used once, also after a restart', async () => {
  const d = await Durable.open();
  const a = await d.plan(ONE, 5), grant = d.w.approve(a);
  assert.equal((await d.run(a, grant)).status, 'ok');
  await d.restart();
  const b = await d.plan(TWO, 6);
  assert.equal((await d.run(b, d.w.approve(b, { ref: grant }))).code, 'GRANT_USED');
  assert.equal(d.w.cloud.effects(), 1);
});

test('one change without an answer holds up every other, and costs them neither plan nor grant', async () => {
  const d = await Durable.open();
  const lost = await d.apply(ONE, 5, 'lost-request');
  assert.deepEqual([lost.status, lost.code], ['unknown', 'NO_ACK']);
  const other = await d.plan(TWO, 6), grant = d.w.approve(other);
  for (const restart of [false, true]) {
    if (restart) await d.restart();
    const r = await d.run(other, grant);
    assert.deepEqual([r.status, r.code], ['denied', 'RECONCILE_FIRST']);
    assert.equal(await d.ledger.find(other.ref), null);
  }
  // On the target itself the entry in the way is named.
  const same = await d.apply(ONE, 7);
  assert.deepEqual([same.code, same.entryRef], ['TARGET_BUSY', lost.entryRef]);
  d.w.clock.advance(60_000);
  assert.equal((await observe(lost.entryRef ?? '', lost.plan, d.ports)).code, 'NO_ACK');
  d.w.clock.advance(QUIET_MS);
  assert.equal((await observe(lost.entryRef ?? '', lost.plan, d.ports)).code, 'NOT_APPLIED');
  await d.restart();
  assert.equal((await d.ledger.find(lost.plan.ref))?.code, 'NOT_APPLIED');
  const again = await d.plan(TWO, 6);
  assert.equal((await d.run(again)).status, 'ok');
});

test('a seen change whose answer was lost keeps its own target closed, and no other', async () => {
  const d = await Durable.open();
  const lost = await d.apply(ONE, 5, 'lost-answer');
  assert.deepEqual([lost.status, lost.code], ['ok', 'APPLIED_WITHOUT_ACK']);
  await d.restart();
  assert.equal((await d.ledger.unanswered(ONE))?.ref, lost.entryRef);
  assert.equal(await d.ledger.unanswered(TWO), null);
  assert.equal((await d.apply(TWO, 6)).status, 'ok');
  assert.equal((await d.apply(ONE, 7)).code, 'TARGET_QUIET');
  d.w.clock.advance(QUIET_MS);
  assert.equal((await d.apply(ONE, 7)).status, 'ok');
});

test('an accepted change is never called "not applied", also by a process that did not send it', async () => {
  const d = await Durable.open();
  const plan = await d.plan(ONE, 5);
  d.w.cloud.faults.push({ fault: 'delayed', delayMs: 3 * QUIET_MS });
  const r = await d.run(plan);
  assert.deepEqual([r.status, r.code], ['pending', 'PROPAGATING']);
  await d.restart();
  const e = await d.ledger.find(plan.ref);
  assert.deepEqual([e?.state, e?.code], ['pending', 'PROPAGATING']);
  assert.equal((await d.apply(TWO, 6)).code, 'RECONCILE_FIRST');
  d.w.clock.advance(2 * QUIET_MS);
  assert.equal((await observe(r.entryRef ?? '', plan, d.ports)).code, 'ACCEPTED_NOT_SEEN');
  d.w.clock.advance(QUIET_MS);
  assert.equal((await observe(r.entryRef ?? '', plan, d.ports)).code, 'APPLIED');
  // No answer was lost, so nothing has to stay quiet. A rollback can follow at once.
  assert.equal((await d.apply(ONE, 0)).status, 'ok');
});

test('a journal that does not know the codes of the planner is refused', async () => {
  const d = await Durable.open();
  const { clock } = d.w;
  for (const codes of [undefined, { known: CHANGE_CODES, answered: new Set<string>() }, { known: new Set(['PROPAGATING']), answered: LEDGER_CODES.answered }]) {
    const journal = await Ledger.open({ store: new MemoryJournal(), project: 'stage', environment: 'development', clock, ids: () => 'f'.repeat(32), ...(codes ? { codes } : {}) });
    assert.throws(() => new DurableLedger({ projectRef: PROJECT, journals: { development: journal }, home: 'development', plans: d.w.plans, actors: new Map(), budgetMicroUsd: 1 }), /LEDGER_CODES/);
  }
});

/** A second journal, for production, beside the one of `d`. */
async function beside(d: Durable): Promise<{ readonly store: MemoryJournal; readonly journal: Ledger }> {
  const store = new MemoryJournal(), { clock } = d.w;
  let n = 0;
  const journal = await Ledger.open({ store, project: 'stage', environment: 'production', clock, elapsed: () => clock.now(), ids: () => `e${(++n).toString(16).padStart(31, '0')}`, codes: LEDGER_CODES });
  const ledger = new DurableLedger({ projectRef: PROJECT, journals: { development: d.journal, production: journal }, home: 'development', plans: d.w.plans, actors: new Map([[ACTOR, 'agent:release-bot']]), budgetMicroUsd: 5_000_000 });
  d.ports = Object.assign(Object.create(d.w) as World, { ledger }) as unknown as EffectPorts;
  return { store, journal };
}

test('the answer of the provider is kept while the journal of another environment has stopped', async () => {
  const d = await Durable.open();
  const other = await beside(d);
  const plan = await d.plan(ONE, 5);
  d.w.cloud.faults.push({ fault: 'delayed', delayMs: 3 * QUIET_MS });
  // It stops after the start of the write is on record and before the answer is.
  const finalize = d.journal.finalize.bind(d.journal);
  d.journal.finalize = async (...x) => {
    other.store.before = () => { throw new Error('the disk is full'); };
    await assert.rejects(other.journal.recordDecision({ decision: 'deny', facts: { actor: 'agent:release-bot', operation: 'queues.configure/change', policyRevision: 'none' } }));
    assert.ok(other.journal.halted);
    return finalize(...x);
  };
  assert.equal((await d.run(plan)).code, 'PROPAGATING');
  // Nothing new begins.
  assert.equal((await d.apply(TWO, 6)).code, 'AUDIT_UNAVAILABLE');
  await d.restart();
  d.w.clock.advance(2 * QUIET_MS);
  const e = await d.ledger.find(plan.ref);
  assert.equal((await observe(e?.ref ?? '', plan, d.ports)).code, 'ACCEPTED_NOT_SEEN');
  assert.equal((await d.apply(ONE, 7)).code, 'TARGET_BUSY');
});

test('a grant that was used in one environment is used in every other', async () => {
  const d = await Durable.open();
  await beside(d);
  const ledger = d.ports.ledger, grantRef = 'ref_grant-shared00001';
  const ask = (plan: ChangePlan) => ledger.reserve({ projectRef: PROJECT, environment: plan.target.environment, actorRef: ACTOR, operation: plan.operation?.id ?? '', idempotencyDigest: idempotencyOf(plan.ref), planRef: plan.ref, planDigest: plan.digest, targetRef: plan.target.ref, grantRef });
  const a = await d.plan(ONE, 5), b = await d.plan(TWO, 6);
  const live = { ...b, target: { ...b.target, environment: 'production' as const } };
  d.w.planDocs.set(b.ref, live);
  // At the same time, and later.
  assert.deepEqual((await Promise.all([ask(a), ask(live)])).map((r) => r.status), ['reserved', 'grant-used']);
  assert.equal((await ask(live)).status, 'grant-used');
  assert.equal((await ask(a)).status, 'duplicate');
});

test('the process may die at any line of the journal, and nothing is sent twice or forgotten', async (t) => {
  for (const [line, code, sent] of [['reserved', 'NOT_STARTED', 0], ['started', 'NO_ACK', 0], ['succeeded', 'NO_ACK', 1]] as const) {
    for (const when of ['before', 'after'] as const) {
      await t.test(`${when} ${line}`, async () => {
        const store = new MemoryJournal();
        const d = await Durable.open(() => store);
        store[when] = (l) => { if ((JSON.parse(l) as { event: string }).event === line) throw new Error('the process died'); };
        const plan = await d.plan(ONE, 5), r = await d.run(plan);
        assert.notEqual(r.status, 'ok');
        assert.equal(d.w.cloud.effects(), sent);
        // The journal has stopped, so nothing gets past it.
        assert.equal((await d.apply(TWO, 6)).code, 'AUDIT_UNAVAILABLE');
        store[when] = null;
        await d.restart();
        const e = await d.ledger.find(plan.ref);
        if (line === 'reserved' && when === 'before') { assert.equal(e, null); return; }
        const kept = line === 'succeeded' && when === 'after' ? 'APPLIED' : line === 'started' && when === 'before' ? 'NOT_STARTED' : code;
        assert.equal(e?.code, kept);
        assert.equal((await d.run(plan)).code, 'DUPLICATE');
        assert.equal(d.w.cloud.effects(), sent);
        if (kept !== 'NO_ACK') return;
        d.w.clock.advance(QUIET_MS);
        assert.equal((await observe(e?.ref ?? '', plan, d.ports)).code, sent ? 'APPLIED_WITHOUT_ACK' : 'NOT_APPLIED');
      });
    }
  }
});

test('on a real file the entry survives a process that never closed it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sceno-ledger-'));
  try {
    let first = true;
    const d = await Durable.open(() => { const s = new FileJournal(join(dir, 'journal'), { takeOver: !first }); first = false; return s; });
    const lost = await d.apply(ONE, 5, 'lost-request'), old = d.ledger;
    await d.restart();
    assert.equal((await d.ledger.find(lost.plan.ref))?.ref, lost.entryRef);
    // The old process still lives. It may no longer write.
    await assert.rejects(old.recordDecision({ requestId: 'x', projectRef: PROJECT, actorRef: ACTOR, operation: 'review', environment: null, targetRef: null, planRef: null, risk: null, policyRevision: null, outcome: 'denied', code: 'STALE_STATE', at: '' }));
    await assert.rejects(old.find(lost.plan.ref));
    await d.journal.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('an outcome that a person signed counts like any other', async () => {
  const d = await Durable.open();
  for (const [ref, outcome, code] of [[ONE, 'not-applied', 'NOT_APPLIED'], [TWO, 'applied', 'APPLIED_WITHOUT_ACK']] as const) {
    const lost = await d.apply(ref, 5, 'lost-request');
    await d.journal.reconcile(lost.entryRef ?? '', { outcome: null, observedDigest: null, actor: 'person:owner' });
    assert.equal((await d.ledger.find(lost.plan.ref))?.code, 'NO_ACK');
    await d.journal.reconcile(lost.entryRef ?? '', { outcome, observedDigest: null, actor: 'person:owner', receiptRef: 'ref_evidence-0000000001' });
    const e = await d.ledger.find(lost.plan.ref);
    // Whoever settles it does not become the one who made the change.
    assert.deepEqual([e?.state, e?.code, e?.actorRef], ['reconciled', code, ACTOR]);
    d.w.clock.advance(QUIET_MS);
  }
});

test('an entry is settled from a started change only over an open one', async () => {
  const d = await Durable.open();
  const plan = await d.plan(ONE, 5);
  const r = await d.ledger.reserve({ projectRef: PROJECT, environment: 'development', actorRef: ACTOR, operation: plan.operation?.id ?? '', idempotencyDigest: idempotencyOf(plan.ref), planRef: plan.ref, planDigest: plan.digest, targetRef: ONE, grantRef: 'ref_grant-direct00001' });
  assert.ok(r.status === 'reserved');
  await assert.rejects(d.ledger.finalize(r.entry.ref, 'succeeded', 'APPLIED', null));
  await d.ledger.start(r.entry.ref, '');
  await assert.rejects(d.ledger.abandon(r.entry.ref, 'NOT_STARTED'));
  assert.equal((await d.ledger.reconcile(r.entry.ref, 'succeeded', 'APPLIED_WITHOUT_ACK', null)).state, 'reconciled');
  assert.deepEqual(d.events().slice(-3), ['started', 'unknown:NO_ACK', 'reconciled:APPLIED_WITHOUT_ACK']);
  await assert.rejects(d.ledger.reconcile(r.entry.ref, 'failed', 'NOT_APPLIED', null));
});

test('without the stored plan, or with another one, nothing runs', async () => {
  const d = await Durable.open();
  const lost = await d.apply(ONE, 5, 'lost-request');
  const kept = d.w.planDocs.get(lost.plan.ref) as ChangePlan;
  d.w.planDocs.set(lost.plan.ref, { ...kept, target: { ...kept.target, ref: TWO } });
  await assert.rejects(d.ledger.find(lost.plan.ref), /PLAN_MISMATCH/);
  d.w.planDocs.delete(lost.plan.ref);
  await assert.rejects(d.ledger.find(lost.plan.ref), /PLAN_MISSING/);
  assert.equal((await d.run(lost.plan)).status, 'denied');
  assert.equal(d.w.cloud.writes.length, 1);
});

test('only actors, projects and environments that have a place get one', async () => {
  const d = await Durable.open();
  const plan = await d.plan(ONE, 5);
  for (const change of [{ actorRef: 'ref_agent-stranger0001' }, { projectRef: 'ref_project-other0001' }]) {
    const grant = d.w.approve(plan, change);
    assert.equal((await execute(d.w.request(plan, grant, change), d.ports)).code, 'AUDIT_UNAVAILABLE');
  }
  assert.equal(d.w.cloud.writes.length, 0);
  assert.deepEqual(d.journal.records.map((r) => r.actor), ['agent:unregistered', 'agent:release-bot']);
  const journals = { development: d.journal }, base = { projectRef: PROJECT, journals, home: 'development' as const, plans: d.w.plans, budgetMicroUsd: 1 };
  for (const actors of [[['ref_a', 'agent:x'], ['ref_b', 'agent:x']], [['ref_a', 'broker:ledger']], [['ref_a', 'Agent X']]] as [string, string][][]) assert.throws(() => new DurableLedger({ ...base, actors: new Map(actors) }), /name of its own/);
  assert.throws(() => new DurableLedger({ ...base, actors: new Map(), home: 'production' }), /home/);
  assert.throws(() => new DurableLedger({ ...base, actors: new Map(), journals: { ...journals, production: d.journal } }), /one project/);
});

test('known costs add up to the budget, and too much is refused before the grant is used', async () => {
  const d = await Durable.open();
  d.w.priceBook = { ...d.w.priceBook, entries: d.w.priceBook.entries.map((e) => ({ ...e, monthlyMinor: 305 })) };
  assert.equal((await d.apply(ONE, 5)).status, 'ok');
  assert.deepEqual(d.journal.records.find((r) => r.event === 'reserved')?.costBasis, { currency: 'USD', amount: '3.05' });
  await d.restart();
  const over = await d.apply(TWO, 6);
  assert.deepEqual([over.status, over.code], ['denied', 'COST_OVER_BUDGET']);
  assert.equal(await d.ledger.find(over.plan.ref), null);
});

test('a change that was reserved before the loss of another is not sent', async () => {
  const d = await Durable.open();
  const [a, b] = [await d.plan(ONE, 5), await d.plan(TWO, 6)];
  // The first one loses its answer while the second one is still reading.
  const guard = async (): Promise<null> => { d.w.cloud.faults.push({ fault: 'lost-request' }); assert.equal((await d.run(a)).status, 'unknown'); return null; };
  const r = await execute({ ...d.w.request(b, d.w.approve(b)), deadlineMs: 30_000 }, d.ports, guard);
  assert.deepEqual([r.status, r.code], ['failed', 'RECONCILE_FIRST']);
  assert.deepEqual(d.w.cloud.writes.map((x) => x.targetRef), [ONE]);
});

test('every refusal in the code of the changes is a word that the journal keeps', () => {
  const root = new URL('../../../../src/cloudflare/changes/', import.meta.url).pathname;
  const missing = new Set<string>();
  for (const f of globSync('**/*.ts', { cwd: root })) {
    if (f.endsWith('testing.ts') || f.startsWith('ledger/')) continue;
    for (const [, code] of readFileSync(join(root, f), 'utf8').matchAll(/(?:(?:Refusal|stop|deny|close|settle|decide|fail|wait)\((?:'[a-z]+', *)?|\bstate: '(?:fail|unknown)', code: )'([A-Z][A-Z_]+)'/g)) if (!CHANGE_CODES.has(code as string)) missing.add(`${f} ${code}`);
  }
  assert.deepEqual([...missing], []);
  for (const c of CHANGE_CODES) assert.match(c, /^[A-Z][A-Z_]{0,39}$/);
  assert.match(aliasOf(TWO), /^h-[0-9a-f]{48}$/);
});
