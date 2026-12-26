import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inspect } from 'node:util';
import { digestJson, sha256 } from '../../../../src/core/digest.ts';
import { canonicalJson } from '../../../../src/core/json-schema.ts';
import { Refusal } from '../../../../src/core/refusal.ts';
import { type AuditRecord, firstLink, Ledger, MemoryJournal, MIN_RETENTION_MS, ProviderRefused, recordDigest } from '../../../../src/cloudflare/identity/audit/index.ts';
import { SyntheticAudit, syntheticReservation } from '../../../../src/cloudflare/identity/audit/synthetic.ts';
import type { Reservation } from '../../../../src/cloudflare/identity/policy/index.ts';
import { AUDIT_FIELDS } from '../../../../src/cloudflare/architecture/catalog/index.ts';
import { FIXTURE_EPOCH, ManualClock } from '../../../../src/core/clock.ts';
import { CANARY, seededIds } from '../../../../src/cloudflare/identity/profile/synthetic.ts';

const MINUTE = 60_000;
const refused = async (code: string, run: () => unknown): Promise<void> => {
  await assert.rejects(async () => run(), (e) => { assert.ok(e instanceof Refusal, String(e)); assert.equal(e.code, code); return true; });
};
const openLedger = (store = new MemoryJournal(), clock = new ManualClock(), change: Partial<Parameters<typeof Ledger.open>[0]> = {}): Promise<Ledger> =>
  Ledger.open({ store, project: 'alpha-stage', environment: 'production', clock, elapsed: () => clock.now(), ids: seededIds(`ledger ${store.lines.length}`), ...change });

test('a write leaves its decision, reservation and intent before it is sent, and its result after', async () => {
  const a = await SyntheticAudit.open();
  const seenAtEffect: string[][] = [];
  const { s, action } = a.write();
  const r = await a.audited.run(s, action, async (c) => { seenAtEffect.push(a.events()); a.p.t.clock.advance(1_500); return a.effect(c); });
  assert.deepEqual(seenAtEffect, [['decided', 'reserved', 'started']]);
  assert.deepEqual(a.events(), ['decided', 'reserved', 'started', 'succeeded']);
  assert.deepEqual([r.status, r.value, r.duplicateOf], ['ok', { done: 'api' }, null]);
  const last = a.ledger.records.at(-1)!;
  const plan = a.p.plans.get(action.planRef)!;
  assert.deepEqual([last.auditId, last.actor, last.project, last.environment, last.operation, last.targetAlias, last.policyRevision, last.decision], [r.auditId, 'agent:synthetic-builder', 'alpha-stage', 'production', 'test.write/plain', 'api', 'policy-1', 'approved']);
  assert.deepEqual([last.durationMs, last.retryCount, last.costBasis, last.rollbackRef, last.providerRequestId, last.resultDigest], [1_500, 0, { currency: 'USD', amount: '0' }, plan.rollbackRef, '0123456789abcdef-AMS', digestJson({ done: 'api' })]);
  assert.match(last.approvalRef!, /^ref_/);
  // Every attribute that #62 asks for has a place.
  for (const f of AUDIT_FIELDS) assert.ok(Object.hasOwn(last, f), f);
});

test('denials and missing approvals are recorded, and nothing is sent', async () => {
  const a = await SyntheticAudit.open();
  const s = a.p.session();
  const plan = a.p.planned(s, 'test.write/plain', 'api');
  const observer = a.p.session('observer');
  const cases: [string, string, typeof s, Parameters<typeof a.audited.run>[1]][] = [
    ['APPROVAL_REQUIRED', 'needsGrant', s, plan], ['PLAN_REQUIRED', 'deny', s, { operation: plan.operation, target: plan.target }], ['UNKNOWN_OPERATION', 'deny', s, { ...plan, operation: 'no.such/thing' }],
    ['ROLE', 'deny', observer, a.p.planned(observer, 'test.write/plain', 'api')], ['TARGET_NOT_AVAILABLE', 'deny', observer, plan], ['ENTITLEMENT', 'deny', s, { operation: 'test.read/policies', target: plan.target }],
  ];
  for (const [code, decision, session, action] of cases) {
    const r = await a.audited.run(session, action, a.effect);
    assert.deepEqual([r.status, r.code], ['denied', code]);
    const last = a.ledger.records.at(-1)!;
    assert.deepEqual([last.auditId, last.reason, last.decision, last.event], [r.auditId, code, decision, 'decided']);
  }
  assert.equal(a.ledger.records.length, cases.length);
  assert.deepEqual(a.p.provider, []);
});

test('a read is recorded before it is sent, and its result only as a digest', async () => {
  const a = await SyntheticAudit.open();
  const s = a.p.session();
  const action = { operation: 'test.read/settings', target: a.p.target(s, 'api') };
  const at: string[][] = [];
  const ok = await a.audited.run(s, action, async () => { at.push(a.events()); return { value: { secret: CANARY } }; });
  assert.deepEqual([ok.status, ok.value, at], ['ok', { secret: CANARY }, [['decided']]]);
  const bad = await a.audited.run(s, action, async () => { throw new Error(CANARY); });
  assert.deepEqual([bad.status, bad.code], ['failed', 'READ_FAILED']);
  assert.deepEqual(a.events(), ['decided', 'succeeded', 'decided', 'failed:READ_FAILED']);
  assert.ok(!canonicalJson(a.ledger.records).includes(CANARY));
});

test('of 100 concurrent copies of one request, one takes effect and the rest point to it', async () => {
  for (const requestId of ['request-1', undefined]) {
    const a = await SyntheticAudit.open();
    const { run } = a.write('api', requestId === undefined ? {} : { requestId });
    const results = await Promise.all(Array.from({ length: 100 }, run));
    assert.equal(a.p.effects, 1);
    const [winner, ...more] = results.filter((r) => r.duplicateOf === null);
    assert.equal(more.length, 0);
    assert.equal(winner!.status, 'ok');
    for (const r of results) if (r !== winner) { assert.equal(r.duplicateOf, winner!.auditId); assert.ok(['pending', 'ok'].includes(r.status), r.status); }
    assert.equal(new Set(results.map((r) => r.auditId)).size, 100);
    // Later, and with a new session and plan, the request id still finds the first one.
    const again = await run();
    assert.deepEqual([again.status, again.duplicateOf], ['ok', winner!.auditId]);
    assert.equal(a.p.effects, 1);
  }
});

test('one request id cannot stand for two actions', async () => {
  const a = await SyntheticAudit.open();
  const session = a.p.session();
  await a.write('api', { requestId: 'r', session }).run();
  for (const other of [a.write('api', { requestId: 'r', session, after: 'something else' }), a.write('www', { requestId: 'r', session })]) {
    const r = await other.run();
    assert.deepEqual([r.status, r.code], ['denied', 'IDEMPOTENCY_CONFLICT']);
  }
  assert.equal(a.p.effects, 1);
  // Concurrently: the first reservation decides what the id stands for.
  const b = await SyntheticAudit.open();
  const s = b.p.session();
  const results = await Promise.all([b.write('api', { requestId: 'r', session: s }).run(), b.write('api', { requestId: 'r', session: s, after: 'something else' }).run()]);
  assert.deepEqual(results.map((r) => r.code).sort(), ['IDEMPOTENCY_CONFLICT', null].sort());
  assert.equal(b.p.effects, 1);
  // Another actor may use the same id.
  const other = b.p.session('operator', { subject: 'agent:other' });
  assert.equal((await b.write('www', { requestId: 'r', session: other }).run()).status, 'ok');
});

test('a lost answer after the effect is settled by reading, never by sending again', async () => {
  const a = await SyntheticAudit.open();
  const { run } = a.write();
  a.answer = 'lost-after';
  const r = await run();
  assert.deepEqual([r.status, r.value], ['ok', null]);
  assert.deepEqual(a.events(), ['decided', 'reserved', 'started', 'unknown:NO_ANSWER', 'reconciled']);
  assert.equal(a.ledger.records.at(-1)!.outcome, 'applied');
  assert.deepEqual(a.p.provider, ['observe api', 'observe api', 'effect', 'observe api']);
  assert.equal((await run()).duplicateOf, r.auditId);
  assert.equal(a.p.effects, 1);
});

test('a lost answer with the old state stays unknown until it had time to arrive, and blocks other writes', async () => {
  const a = await SyntheticAudit.open();
  const { s, run } = a.write();
  a.answer = 'lost-before';
  const r = await run();
  assert.deepEqual([r.status, r.code], ['unknown', 'NO_ANSWER']);
  assert.deepEqual(a.events().slice(-2), ['unknown:NO_ANSWER', 'readback']);
  a.answer = 'ok';
  const again = await run();
  assert.deepEqual([again.status, again.duplicateOf], ['unknown', r.auditId]);
  const other = a.write('www', { session: s });
  assert.deepEqual([(await other.run()).code, a.p.effects], ['RECONCILE_FIRST', 0]);
  a.p.t.clock.advance(MINUTE - 1);
  assert.equal(await a.audited.reconcile(s, r.auditId!), null);
  a.p.t.clock.advance(1);
  assert.equal(await a.audited.reconcile(s, r.auditId!), 'not-applied');
  assert.equal(await a.audited.reconcile(s, r.auditId!), 'not-applied');
  // Certainly not applied, so a new approval may try again, linked to the first attempt.
  const next = a.write('www', { session: s });
  assert.equal((await next.run()).status, 'ok');
});

test('a write without an answer keeps its target closed for 15 minutes, however it was settled, since it may still land', async () => {
  for (const how of ['not-applied', 'applied', 'person'] as const) {
    let a = await SyntheticAudit.open();
    const { s, run } = a.write('api', { after: 'first' });
    a.answer = 'lost-before';
    const lost = await run();
    // Somebody else may have made the very same change, so the state does not show that our write has landed.
    if (how === 'applied') a.p.state.set('api', sha256('first'));
    a.p.t.clock.advance(MINUTE);
    if (how === 'person') await a.audited.resolve(a.resolution(lost.auditId!)); else assert.equal(await a.audited.reconcile(s, lost.auditId!), how);
    a.answer = 'ok';
    assert.equal((await a.write('www', { session: s }).run()).status, 'ok', 'other targets are open');
    const early = await a.write('api', { session: s, after: 'second' }).run();
    assert.deepEqual([early.status, early.code, a.p.effects], ['denied', 'TARGET_QUIET', 1], how);
    a.p.t.clock.advance(14 * MINUTE - 1);
    a = await SyntheticAudit.open({ after: a });
    const again = a.write('api', { after: 'second' });
    assert.equal((await again.run()).code, 'TARGET_QUIET', 'also after a restart');
    a.p.t.clock.advance(1);
    // The refusal used no approval, so the same one still counts.
    const done = await again.run();
    assert.deepEqual([done.status, done.code], ['ok', null], how);
  }
});

test('a write that got an answer keeps nothing closed', async () => {
  const a = await SyntheticAudit.open(), session = a.p.session();
  for (const [answer, status] of [['refused', 'failed'], ['ok', 'ok'], ['ok', 'ok']] as const) {
    a.answer = answer;
    assert.equal((await a.write('api', { session, after: `${a.ledger.records.length}` }).run()).status, status);
  }
});

test('a write that certainly did not happen is never reported as done, whatever is asked again', async () => {
  const a = await SyntheticAudit.open();
  const { s, run } = a.write('api', { requestId: 'r' });
  a.answer = 'lost-before';
  const first = await run();
  a.p.t.clock.advance(MINUTE + 1);
  assert.equal(await a.audited.reconcile(s, first.auditId!), 'not-applied');
  a.answer = 'ok';
  const again = await run();
  assert.deepEqual([again.status, again.code, again.duplicateOf, a.p.effects], ['denied', 'APPROVAL_USED', null, 0]);
});

test('the time to arrive counts from the lost answer, and not from the intent, also after a restart', async () => {
  let a = await SyntheticAudit.open();
  const w = a.write();
  // Slow to send, and the answer is lost two seconds later.
  const slow = await a.audited.run(w.s, w.action, async () => { a.p.t.clock.advance(59_000); a.p.t.clock.advance(2_000); throw new Error('connection reset'); });
  assert.deepEqual([slow.status, a.events().slice(-2)], ['unknown', ['unknown:NO_ANSWER', 'readback']]);
  const started = a.ledger.records.find((x) => x.event === 'started')!.digest;
  // What somebody said before that cannot be about how it ended.
  await assert.rejects(a.audited.resolve(a.resolution(slow.auditId!, { unknownDigest: started })), (e) => e instanceof Refusal && e.code === 'RESOLUTION_INVALID');
  a.p.t.clock.advance(MINUTE - 1);
  assert.equal(await a.audited.reconcile(w.s, slow.auditId!), null);
  a.p.t.clock.advance(1);
  assert.equal(await a.audited.reconcile(w.s, slow.auditId!), 'not-applied');
  a.p.t.clock.advance(14 * MINUTE - 1);
  assert.equal((await a.write('api', { after: 'second' }).run()).code, 'TARGET_QUIET');

  a = await SyntheticAudit.open();
  const lost = await a.write().run().then(() => a.write('www'));
  a.answer = 'lost-before';
  const r = await lost.run();
  a.p.t.clock.advance(MINUTE - 1);
  a = await SyntheticAudit.open({ after: a });
  assert.equal(await a.audited.reconcile(a.p.session(), r.auditId!), null);
  a.p.t.clock.advance(1);
  assert.equal(await a.audited.reconcile(a.p.session(), r.auditId!), 'not-applied');
});

test('a repeat whose plan cannot be found answers only for the very plan that ran', async () => {
  const a = await SyntheticAudit.open();
  const { s, action, run } = a.write('api', { requestId: 'r' });
  const done = await run();
  const madeUp = await a.audited.run(s, { ...action, planRef: 'ref_made-up-plan-000000' }, a.effect);
  assert.deepEqual([madeUp.status, madeUp.code, madeUp.duplicateOf], ['denied', 'IDEMPOTENCY_CONFLICT', null]);
  a.p.plans.clear();
  const later = await run();
  assert.deepEqual([later.status, later.duplicateOf, a.p.effects], ['ok', done.auditId, 1]);
});

test('a record can name every operation that the catalogue can', async () => {
  const a = await SyntheticAudit.open();
  for (const operation of ['inventory.list/d1', 'inventory.read-r2/default', 'controls.read-min-tls-version/default', 'worker.inspect/sourceDigest']) {
    await a.ledger.recordDecision({ decision: 'read', facts: { actor: 'agent:synthetic-builder', policyRevision: 'policy-1', operation } });
    assert.equal(a.ledger.records.at(-1)!.operation, operation);
  }
  for (const operation of ['Inventory.list/d1', 'inventory/d1', 'inventory.list/1d', 'inventory.list']) await assert.rejects(a.ledger.recordDecision({ decision: 'read', facts: { actor: 'agent:synthetic-builder', policyRevision: 'policy-1', operation } }));
});

test('a second attempt after a certain failure is linked and counted', async () => {
  const a = await SyntheticAudit.open();
  const session = a.p.session();
  a.answer = 'refused';
  const first = await a.write('api', { requestId: 'r', session }).run();
  assert.deepEqual([first.status, first.code, a.p.provider.length], ['failed', 'PROVIDER_REFUSED', 2]);
  a.answer = 'ok';
  const second = await a.write('api', { requestId: 'r', session }).run();
  assert.equal(second.status, 'ok');
  const last = a.ledger.entry(second.auditId!)!;
  assert.deepEqual([last.predecessor, last.retryCount, a.p.effects], [first.auditId, 1, 1]);
});

test('a state that is neither old nor new needs a person', async () => {
  const a = await SyntheticAudit.open();
  const { s, run } = a.write();
  a.answer = 'lost-before';
  const { auditId } = await run();
  a.p.state.set('api', sha256('someone else was here'));
  a.p.t.clock.advance(10 * MINUTE);
  assert.equal(await a.audited.reconcile(s, auditId!), null);
  for (const bad of [{ project: 'beta-stage' }, { environment: 'preview' }, { auditId: 'ref_00000000000000000000000000000000' }, { outcome: 'maybe' as 'applied' }, { evidenceRef: 'see chat' }, { schema: 'x' as never }, { extra: 1 } as never, { unknownDigest: a.ledger.head.digest }]) {
    await refused('RESOLUTION_INVALID', () => a.audited.resolve(a.resolution(auditId!, bad)));
  }
  await refused('RESOLUTION_INVALID', () => a.audited.resolve(a.resolution(auditId!, {}, 'machine')));
  await refused('SIGNATURE_UNTRUSTED', () => a.audited.resolve({ ...a.resolution(auditId!), keyId: 'machine-key' }));
  assert.equal(a.ledger.unresolved().length, 1);
  await a.audited.resolve(a.resolution(auditId!));
  const last = a.ledger.records.at(-1)!;
  assert.deepEqual([last.event, last.outcome, last.actor, last.receiptRef], ['reconciled', 'not-applied', 'person:owner', 'ref_synthetic-evidence00']);
  assert.equal(a.ledger.unresolved().length, 0);
  await refused('ILLEGAL_TRANSITION', () => a.audited.resolve(a.resolution(auditId!)));
});

test('a readback that cannot run changes nothing', async () => {
  const a = await SyntheticAudit.open();
  const { s, run } = a.write();
  a.answer = 'lost-after';
  let n = 0;
  a.p.duringObserve = () => { if (++n > 2) throw new Error('down'); };
  const { status, auditId } = await run();
  assert.equal(status, 'unknown');
  a.p.duringObserve = null;
  a.p.stop = true;
  assert.equal(await a.audited.reconcile(s, auditId!), null);
  a.p.stop = false;
  await refused('SESSION_STALE', () => a.audited.reconcile({ ...s }, auditId!));
  await refused('ILLEGAL_TRANSITION', () => a.audited.reconcile(s, 'ref_00000000000000000000000000000000'));
  assert.equal(await a.audited.reconcile(s, auditId!), 'applied');
});

test('a write that policy stops after its reservation is closed as not sent', async () => {
  const a = await SyntheticAudit.open();
  const { run } = a.write();
  let n = 0;
  a.p.duringObserve = () => { if (++n === 2) a.p.stop = true; };
  const r = await run();
  assert.deepEqual([r.status, r.code, a.p.effects], ['denied', 'EMERGENCY_STOP', 0]);
  assert.deepEqual(a.events(), ['decided', 'reserved', 'failed:EMERGENCY_STOP']);
  assert.equal(a.ledger.records.at(-1)!.auditId, r.auditId);
});

test('two writes to one target do not overlap, and writes to others may finish in any order', async () => {
  const ledger = await openLedger();
  const [one, two] = [await ledger.reserve(syntheticReservation(1)), await ledger.reserve(syntheticReservation(2))];
  await refused('TARGET_BUSY', () => ledger.reserve(syntheticReservation(3, { target: { kind: 'worker', alias: 'worker-1' } })));
  assert.equal(await ledger.reserve(syntheticReservation(3, { nonce: 'nonce-1' })), null);
  await ledger.start(one!);
  await ledger.start(two!);
  await ledger.finalize(two!, { status: 'succeeded' });
  await ledger.finalize(one!, { status: 'failed' });
  assert.deepEqual(ledger.records.map((r) => r.event), ['reserved', 'reserved', 'started', 'started', 'succeeded', 'failed']);
  await refused('ILLEGAL_TRANSITION', () => ledger.finalize(two!, { status: 'failed' }));
  await refused('ILLEGAL_TRANSITION', () => ledger.start(two!));
  const three = await ledger.reserve(syntheticReservation(3));
  for (const status of ['succeeded', 'failed', 'unknown'] as const) await refused('ILLEGAL_TRANSITION', () => ledger.finalize(three!, { status }));
  await refused('ILLEGAL_TRANSITION', () => ledger.reconcile(three!, { outcome: 'applied', observedDigest: null, actor: 'agent:x' }));
  // The same request with a fresh approval, while the first is open and after it is done.
  const [same, target] = [digestJson('request'), { kind: 'worker', alias: 'worker-5' } as const];
  const digests = { requestDigest: same, target, beforeDigest: digestJson('b'), afterDigest: digestJson('a') };
  const five = await ledger.reserve(syntheticReservation(5, digests));
  await refused('DUPLICATE_REQUEST', () => ledger.reserve(syntheticReservation(6, digests)));
  await ledger.start(five!);
  await ledger.finalize(five!, { status: 'succeeded' });
  await refused('DUPLICATE_REQUEST', () => ledger.reserve(syntheticReservation(7, digests)));
  const decided = await ledger.recordDecision({ decision: 'read', facts: { actor: 'agent:x', operation: 'unregistered', policyRevision: 'policy-1' } });
  await refused('ILLEGAL_TRANSITION', () => ledger.start(decided));
  await refused('JOURNAL_FOREIGN', () => ledger.reserve(syntheticReservation(4, { project: 'beta-stage' })));
  await refused('JOURNAL_FOREIGN', () => ledger.reserve(syntheticReservation(4, { environment: 'preview' })));
});

test('only a write that never started can be abandoned', async () => {
  const ledger = await openLedger();
  const [one, two] = [await ledger.reserve(syntheticReservation(1)), await ledger.reserve(syntheticReservation(2))];
  await ledger.start(one!);
  await refused('ILLEGAL_TRANSITION', () => ledger.abandon(one!, 'NOT_SENT'));
  await refused('TARGET_BUSY', () => ledger.reserve(syntheticReservation(3, { target: { kind: 'worker', alias: 'worker-1' } })));
  // Whoever comes first wins, and the other learns it.
  const both = await Promise.allSettled([ledger.start(two!), ledger.abandon(two!, 'NOT_SENT')]);
  assert.deepEqual(both.map((r) => r.status), ['fulfilled', 'rejected']);
  await ledger.finalize(two!, { status: 'unknown' });
  await refused('ILLEGAL_TRANSITION', () => ledger.abandon(two!, 'NOT_SENT'));
});

test('a plan is reserved once, whoever asks, also after a restart', async () => {
  const store = new MemoryJournal();
  const ledger = await openLedger(store);
  const first = (await ledger.reserve(syntheticReservation(1)))!;
  // A later decision that names the same approval is not the write.
  await ledger.recordDecision({ decision: 'approved', facts: { actor: 'agent:x', operation: 'unregistered', policyRevision: 'policy-1', approvalRef: 'ref_synthetic-approval1' } });
  assert.equal(ledger.byApproval('ref_synthetic-approval1')?.auditId, first);
  assert.equal(ledger.byApproval('ref_synthetic-approval2'), null);
  await ledger.abandon(first, 'NOT_SENT');
  const same = { planRef: 'ref_synthetic-plan1', subject: 'agent:other', requestDigest: digestJson('another request') };
  for (const l of [ledger, await openLedger(store)]) assert.equal(await l.reserve(syntheticReservation(2, same)), null);
});

test('costs add up over 30 days, without those of writes that did not happen', async () => {
  const store = new MemoryJournal();
  const clock = new ManualClock();
  const ledger = await openLedger(store, clock);
  const cost = (amount: string, currency = 'USD'): Partial<Reservation> => ({ cost: { currency, amount } });
  const one = (await ledger.reserve(syntheticReservation(1, cost('3'))))!;
  const two = (await ledger.reserve(syntheticReservation(2, cost('2'))))!;
  await refused('COST_OVER_BUDGET', () => ledger.reserve(syntheticReservation(3, cost('0.0001'))));
  await refused('COST_OVER_BUDGET', () => ledger.reserve(syntheticReservation(3, cost('0', 'EUR'))));
  await ledger.abandon(two, 'NOT_SENT');
  await ledger.start(one);
  await ledger.finalize(one, { status: 'succeeded' });
  const again = await openLedger(store, clock);
  await refused('COST_OVER_BUDGET', () => again.reserve(syntheticReservation(3, cost('2.0001'))));
  const three = (await again.reserve(syntheticReservation(3, cost('2'))))!;
  await again.start(three);
  await again.finalize(three, { status: 'unknown' });
  await again.reconcile(three, { outcome: 'not-applied', observedDigest: null, actor: 'agent:x' });
  assert.ok(await again.reserve(syntheticReservation(4, cost('2'))));
  clock.advance(MIN_RETENTION_MS);
  assert.ok(await again.reserve(syntheticReservation(5, cost('5'))));
});

test('when the plan store changes its answer in the middle, the reserved write is closed and nothing is sent', async () => {
  const a = await SyntheticAudit.open();
  const { s, action } = a.write();
  const plan = a.p.plans.get(action.planRef)!;
  let n = 0;
  a.p.duringObserve = () => { if (++n === 2) a.p.plans.set(plan.ref, { ...plan, afterDigest: sha256('something else') }); };
  const r = await a.audited.run(s, action, a.effect);
  assert.deepEqual([r.status, r.code, a.p.effects], ['denied', 'PLAN_INVALID', 0]);
  assert.deepEqual(a.events(), ['decided', 'reserved', 'failed:PLAN_INVALID']);
});

test('when the journal cannot commit, nothing runs, whichever line it is', async () => {
  // Line by line: decided, reserved, started, then the result.
  for (const [n, effects, status] of [[1, 0, 'unavailable'], [2, 0, 'unavailable'], [3, 0, 'unavailable'], [4, 1, 'unknown']] as const) for (const kept of [false, true]) {
    const store = new MemoryJournal();
    const a = await SyntheticAudit.open({ store });
    let line = 0;
    const fail = (): void => { if (++line === n) throw new Error(`disk ${CANARY}`); };
    if (kept) store.after = fail; else store.before = fail;
    const w = a.write();
    const r = await w.run();
    assert.deepEqual([r.status, r.code, a.p.effects], [status, 'AUDIT_UNAVAILABLE', effects], `line ${n}, kept ${kept}`);
    // Before the first line is durable, not even the state is read.
    if (n === 1) assert.deepEqual(a.p.provider, []);
    assert.equal(a.ledger.unresolved().length, effects);
    store.before = store.after = null;
    await refused('AUDIT_UNAVAILABLE', () => a.ledger.recordDecision({ decision: 'deny', facts: {} }));
    // Reads stop too. The ledger does not trust itself again until it was reopened.
    const read = await a.audited.run(w.s, { operation: 'test.read/settings', target: w.action.target }, a.effect);
    assert.deepEqual([read.status, read.auditId], ['unavailable', null]);
    assert.equal(a.p.effects, effects);

    const b = await SyntheticAudit.open({ after: a });
    // An intent that was kept without anyone hearing of it may have been sent, as far as a restart can tell.
    const [left, ...more] = b.ledger.unresolved();
    assert.deepEqual([left !== undefined, more.length], [(n === 4 && !kept) || (n === 3 && kept), 0], `line ${n}, kept ${kept}`);
    b.p.t.clock.advance(MINUTE);
    if (left) assert.equal(await b.audited.reconcile(b.p.session(), left.auditId), effects ? 'applied' : 'not-applied');
    assert.equal((await b.write('www').run()).status, 'ok');
  }
});

test('a read whose result cannot be recorded is not handed out', async () => {
  const store = new MemoryJournal();
  const a = await SyntheticAudit.open({ store });
  const s = a.p.session();
  const r = await a.audited.run(s, { operation: 'test.read/settings', target: a.p.target(s, 'api') }, async () => { store.before = () => { throw new Error('disk'); }; return { value: 'data' }; });
  assert.deepEqual([r.status, r.value], ['unavailable', null]);
});

test('a restart finds what was in progress: unsent writes end, sent ones wait for a readback', async () => {
  const a = await SyntheticAudit.open();
  // The process ends while the first write is on its way.
  const w = a.write('api', { requestId: 'r' });
  void a.audited.run(w.s, w.action, async (c) => { await a.effect(c); return new Promise<never>(() => undefined); });
  while (a.p.effects === 0) await new Promise((r) => setImmediate(r));
  await a.ledger.reserve(syntheticReservation(9));
  const b = await SyntheticAudit.open({ after: a });
  assert.deepEqual(b.events(), ['decided', 'reserved', 'started', 'reserved', 'unknown:RESTART', 'failed:NOT_SENT']);
  const [left] = b.ledger.unresolved();
  const s = b.p.session();
  assert.equal((await b.write('www', { session: s }).run()).code, 'RECONCILE_FIRST');
  assert.equal(await b.audited.reconcile(s, left!.auditId), 'applied');
  // The same request, asked again after the restart, does not run again.
  b.p.state.set('api', left!.facts.beforeDigest!);
  const again = await b.write('api', { requestId: 'r', session: s }).run();
  assert.deepEqual([again.status, again.duplicateOf, b.p.effects], ['ok', left!.auditId, 1]);
  assert.equal(await b.ledger.reserve(syntheticReservation(9)), null, 'the approval of the unsent write is used');
});

test('any damage to the journal is found, and nothing opens on it', async () => {
  const store = new MemoryJournal();
  const a = await SyntheticAudit.open({ store });
  await a.write('api').run();
  await a.write('www').run();
  const head = a.ledger.head;
  const good = [...store.lines];
  const header = store.header!;
  const rehash = (line: string, change: object): string => { const { digest: _, ...body } = { ...(JSON.parse(line) as AuditRecord), ...change }; return canonicalJson({ ...body, digest: recordDigest(body) }); };
  const open = (lines: string[], h = header, expect?: typeof head): Promise<Ledger> => { const s = new MemoryJournal(); s.header = h; s.lines = lines; return openLedger(s, new ManualClock(), expect ? { expect } : {}); };
  await open(good);
  const damage: [string, string[]][] = [
    ['a missing line', good.toSpliced(3, 1)], ['a missing first line', good.slice(1)], ['swapped lines', good.with(2, good[3]!).with(3, good[2]!)], ['a repeated line', good.toSpliced(3, 0, good[2]!)],
    ['an edit that keeps the form', good.with(-1, good.at(-1)!.replace('"retryCount":0', '"retryCount":1'))], ['a wrong number', good.with(-1, rehash(good.at(-1)!, { seq: 99 }))], ['an edit', good.with(2, good[2]!.replace('production', 'productioN'))], ['an edit with a new digest', good.with(2, rehash(good[2]!, { retryCount: 7 }))], ['an unknown field', good.with(-1, rehash(good.at(-1)!, { note: 'x' }))],
    ['other spacing', good.with(-1, ` ${good.at(-1)!}`)], ['no JSON', good.with(-1, '{')], ['an empty line', [...good, '']], ['an impossible step', [...good, rehash(good.at(-1)!, { seq: good.length, previous: head.digest, event: 'started' })]],
  ];
  for (const [name, lines] of damage) await assert.rejects(open(lines), (e) => e instanceof Refusal && e.code === 'JOURNAL_DAMAGED', name);
  await refused('JOURNAL_FOREIGN', () => open([...good, rehash(good.at(-1)!, { seq: good.length, previous: head.digest, event: 'decided', auditId: 'ref_00000000000000000000000000000000', project: 'beta-stage' })]));
  await refused('JOURNAL_FOREIGN', () => open(good, { ...header, project: 'beta-stage' }));
  await refused('JOURNAL_FOREIGN', () => open(good, { ...header, environment: 'preview' }));
  await refused('JOURNAL_DAMAGED', () => open(good, { ...header, start: { ...header.start, previous: sha256('x') } }));
  await refused('JOURNAL_DAMAGED', () => open(good, { ...header, retired: 1 }));
  // A cut-off end verifies by itself. Only a head that was kept elsewhere shows it.
  await open(good.slice(0, -1));
  await refused('JOURNAL_TRUNCATED', () => open(good.slice(0, -1), header, head));
  const gone = new MemoryJournal();
  await refused('JOURNAL_TRUNCATED', () => Ledger.open({ store: gone, project: 'alpha-stage', environment: 'production', clock: new ManualClock(), elapsed: () => 0, ids: seededIds('x'), expect: head }));
  assert.equal(gone.header, null, 'no new journal takes the place of the lost one');
  await open(good, header, head);
  assert.equal(header.start.previous, firstLink('alpha-stage', 'production'));
});

test('retention drops only what is old and finished, and the rest still verifies', async () => {
  const store = new MemoryJournal();
  const clock = new ManualClock();
  const ledger = await openLedger(store, clock);
  const finish = async (n: number): Promise<void> => { const id = (await ledger.reserve(syntheticReservation(n)))!; await ledger.start(id); await ledger.finalize(id, { status: 'succeeded' }); };
  await finish(1);
  const open = (await ledger.reserve(syntheticReservation(2)))!;
  await finish(3);
  clock.advance(MIN_RETENTION_MS + 1);
  await refused('RETENTION', () => ledger.retire(clock.now() - MIN_RETENTION_MS + 1));
  const cutoff = clock.now() - MIN_RETENTION_MS;
  assert.equal(await ledger.retire(cutoff), 3, 'everything before the open write');
  await ledger.abandon(open, 'NOT_SENT');
  const { head } = ledger;
  // Write 2 reaches into the present, so it is kept, and with it all that follows.
  assert.equal(await ledger.retire(cutoff), 0);
  const again = await openLedger(store, clock, { expect: head });
  assert.deepEqual([again.head, again.retired, again.records.length], [head, 3, 6]);
  assert.equal(await again.reserve(syntheticReservation(3)), null);
  clock.advance(MIN_RETENTION_MS + 1);
  assert.equal(await again.retire(clock.now() - MIN_RETENTION_MS), 6);
  // Only the record of the retirement is left, which vouches for the new start.
  const empty = await openLedger(store, clock, { expect: head });
  assert.deepEqual([empty.records.map((x) => x.reason), empty.retired], [['RETIRED'], 9]);
  await empty.recordDecision({ decision: 'deny', facts: { actor: 'agent:x', operation: 'unregistered', policyRevision: 'policy-1' } });
  assert.equal(empty.head.seq, 10);
});

test('an export holds one project, one window and no payload, and needs the entitlement', async () => {
  const [a, b] = [await SyntheticAudit.open(), await SyntheticAudit.open({ tenant: 'beta' })];
  await a.write().run();
  await b.write('www').run();
  const all = { from: FIXTURE_EPOCH, to: a.p.t.clock.now() + 1 };
  const reader = a.p.session('observer', { entitlements: ['sensitive-read'], subject: 'person:auditor' });
  await refused('EXPORT_DENIED', () => a.audited.export(a.p.session(), all));
  await refused('SESSION_STALE', () => b.audited.export(reader, all));
  const now = FIXTURE_EPOCH;
  for (const window of [{ from: now + 1, to: now }, { from: 0, to: now }, { from: now, to: 1e15 }, { from: Number.NaN, to: now }, { from: now, to: Number.NaN }]) await refused('EXPORT_DENIED', () => a.audited.export(reader, window));
  const out = await a.audited.export(reader, all);
  assert.deepEqual(out.counters, { records: 11, redactedValues: 0, retiredRecords: 0, unresolved: 0 });
  assert.deepEqual(out.head, a.ledger.head);
  assert.equal(out.records.at(-1)!.operation, 'audit.ledger/export');
  const text = canonicalJson(out);
  for (const mark of ['beta', ...b.ledger.records.flatMap((r) => [r.auditId, r.digest, r.beforeDigest ?? r.digest])]) assert.ok(!text.includes(mark), mark);
  const none = await a.audited.export(reader, { from: a.p.t.clock.now() + 1, to: a.p.t.clock.now() + 2 });
  assert.equal(none.records.length, 0);
});

test('canaries put into every field a caller, an adapter or a provider controls reach no record, export or result', async () => {
  const c = `${CANARY}-planted`;
  const upper = 'SYNTHETIC_CANARY';
  const a = await SyntheticAudit.open();
  const s = a.p.session('operator', { entitlements: ['sensitive-read'] });
  const target = a.p.target(s, 'api');
  const seen: unknown[] = [];
  for (const action of [{ operation: c, target }, { operation: 'test.read/settings', target: c }, { operation: 'test.write/plain', target, planRef: c, requestId: c }, { operation: 'test.read/settings', target, requestId: c, [c]: c }]) {
    seen.push(await a.audited.run(s, action, async () => ({ value: null, providerRequestId: c })));
  }
  const nested = Object.assign(new Error(c, { cause: { [c]: [c] } }), { code: upper });
  for (const effect of [async () => { throw nested; }, async () => { throw new Refusal(upper, c); }, async () => { throw new ProviderRefused(c); }]) {
    const w = a.write('api', { session: s, requestId: `${c} ${seen.length}` });
    const { status, code, auditId } = await a.audited.run(w.s, w.action, effect);
    seen.push([status, code, auditId]);
    if (status === 'unknown') { a.p.t.clock.advance(MINUTE); seen.push(await a.audited.reconcile(s, auditId!)); }
  }
  const w = a.write('api', { session: s });
  await a.audited.run(w.s, w.action, async (x) => ({ ...(await a.effect(x)), value: { [c]: { deep: [c] } }, providerRequestId: c }));
  await a.ledger.recordDecision({ decision: 'deny', reason: upper, facts: { actor: 'agent:x', operation: 'unregistered', policyRevision: 'policy-1', targetAlias: c, costBasis: { currency: c, amount: c }, inputDigest: c, rollbackRef: c, receiptRef: c, providerRequestId: c, ...{ [c]: c } } });
  assert.equal(a.ledger.records.at(-1)!.redacted, 7);
  const base = { actor: 'agent:x', operation: 'unregistered', policyRevision: 'policy-1' };
  // Short enough for a token fragment, and a name that is only too long.
  for (const facts of [{ providerRequestId: 'abcdefghijklmnopqrst' }, { targetAlias: 'a'.repeat(65) }]) {
    await a.ledger.recordDecision({ decision: 'deny', reason: upper, facts: { ...base, ...facts } });
    assert.deepEqual([a.ledger.records.at(-1)!.redacted, a.ledger.records.at(-1)!.providerRequestId, a.ledger.records.at(-1)!.targetAlias], [2, null, null]);
  }
  assert.equal(a.ledger.records.at(-1)!.reason, 'OTHER');
  const out = await a.audited.export(s, { from: FIXTURE_EPOCH, to: a.p.t.clock.now() + 1 });
  assert.ok(out.counters.redactedValues >= 9, String(out.counters.redactedValues));
  seen.push(out, (a.store as MemoryJournal).lines, a.ledger, a.audited);
  const text = `${JSON.stringify(seen)}${inspect(seen, { depth: 12 })}`;
  for (const mark of [CANARY, upper, 'planted', '-ref:', ...[...a.p.t.directory.values()].map((o) => o.id)]) assert.ok(!text.includes(mark), mark);
  await assert.rejects(() => a.ledger.recordDecision({ decision: 'deny', facts: { actor: c, operation: 'unregistered', policyRevision: 'policy-1' } }), TypeError);
});

test('a thousand decisions are recorded and read back inside a small budget', async () => {
  const store = new MemoryJournal();
  const ledger = await openLedger(store);
  const facts = { actor: 'agent:synthetic-builder', operation: 'test.read/settings', targetAlias: 'api', targetKind: 'worker', policyRevision: 'policy-1' };
  const from = performance.now();
  for (let i = 0; i < 1_000; i++) await ledger.recordDecision({ decision: 'deny', reason: 'ROLE', facts });
  const written = performance.now();
  const again = await openLedger(store);
  const read = performance.now();
  assert.deepEqual([again.head, again.records.length], [ledger.head, 1_000]);
  console.log(`1000 records in memory: written in ${Math.round(written - from)} ms, verified in ${Math.round(read - written)} ms, ${Math.round(store.lines.join('').length / 1_000)} bytes each`);
  assert.ok(read - from < 20_000);
});

// ---- Found by the review of fb20b55 ----------------------------------------

test('a readback counts as old as its start, so a write that lands during it is not called undone', async () => {
  const a = await SyntheticAudit.open();
  const { s, action, run } = a.write();
  a.answer = 'lost-before';
  const { auditId } = await run();
  a.p.t.clock.advance(35_000);
  // The state is sampled at 35 s, the write lands at 36 s, and the answer of the read comes at 63 s.
  let slow = true;
  const { engine } = a.p;
  const stateOf = engine.stateOf.bind(engine);
  engine.stateOf = async (...x) => { const seen = await stateOf(...x); if (slow) { a.p.t.clock.advance(1_000); a.p.state.set('api', a.p.plans.get(action.planRef)!.afterDigest); a.p.t.clock.advance(27_000); } return seen; };
  assert.equal(await a.audited.reconcile(s, auditId!), null);
  slow = false;
  assert.equal(await a.audited.reconcile(s, auditId!), 'applied');
});

test('waiting times do not follow a clock that is set, and records never go back in time', async () => {
  // Behind when the loss is written, and corrected a second later.
  const clock = { at: FIXTURE_EPOCH, now(): number { return this.at; }, after: () => () => undefined };
  let elapsed = 0;
  const target = { kind: 'worker', alias: 'worker-1' } as const;
  const store = new MemoryJournal();
  const ledger = await openLedger(store, clock as unknown as ManualClock, { elapsed: () => elapsed });
  const lose = async (n: number, change = {}): Promise<string> => { const id = (await ledger.reserve(syntheticReservation(n, change)))!; await ledger.start(id); await ledger.finalize(id, { status: 'unknown' }); return id; };
  const one = await lose(1);
  clock.at += 20 * MINUTE;
  elapsed += 1_000;
  assert.equal(ledger.sinceLoss(one), 1_000);
  await ledger.reconcile(one, { outcome: 'not-applied', observedDigest: null, actor: 'agent:x' });
  await refused('TARGET_QUIET', () => ledger.reserve(syntheticReservation(2, { target })));
  elapsed += 15 * MINUTE - 1_001;
  await refused('TARGET_QUIET', () => ledger.reserve(syntheticReservation(2, { target })));
  elapsed += 1;
  assert.ok(await ledger.reserve(syntheticReservation(2, { target })));
  // A clock that is set back leaves the order of the records alone.
  clock.at -= 60 * MINUTE;
  await lose(3);
  const times = ledger.records.map((r) => Date.parse(r.timestamps.recordedAt));
  assert.deepEqual(times, times.toSorted((x, y) => x - y));

  // A loss in the future of the clock counts from the restart.
  elapsed = 500;
  const again = await openLedger(store, clock as unknown as ManualClock, { elapsed: () => elapsed });
  const left = again.unresolved()[0]!;
  assert.equal(again.sinceLoss(left.auditId), 0);
  elapsed += MINUTE;
  assert.equal(again.sinceLoss(left.auditId), MINUTE);
});

test('without another source, waiting times follow the timer of the machine and not the clock', async () => {
  const clock = new ManualClock();
  const ledger = await Ledger.open({ store: new MemoryJournal(), project: 'alpha-stage', environment: 'production', clock, ids: seededIds('d') });
  const id = (await ledger.reserve(syntheticReservation(1)))!;
  await ledger.start(id);
  await ledger.finalize(id, { status: 'unknown' });
  clock.advance(20 * MINUTE);
  const age = ledger.sinceLoss(id);
  assert.ok(age >= 0 && age < MINUTE, `${age}`);
});

test('a jump of the clock during the loss leaves a person a way out', async () => {
  let a = await SyntheticAudit.open();
  let jump = 0;
  const real = a.p.t.clock.now.bind(a.p.t.clock);
  a.p.t.clock.now = () => real() + jump;
  const w = a.write();
  const lost = await a.audited.run(w.s, w.action, async () => { jump = 400 * 86_400_000; throw new Error('timeout'); });
  assert.equal(lost.status, 'unknown');
  jump = 0;
  a.p.t.clock.advance(60 * MINUTE);
  // The identity part trusts a clock that went back only after a restart.
  a = await SyntheticAudit.open({ after: a });
  await a.audited.resolve(a.resolution(lost.auditId!));
  assert.equal(a.ledger.unresolved().length, 0);
});

test('a person who was revoked settles nothing, and a refused resolution leaves a record', async () => {
  const a = await SyntheticAudit.open();
  a.answer = 'lost-before';
  const { auditId } = await a.write().run();
  const document = a.resolution(auditId!);
  const last = (): unknown[] => { const r = a.ledger.records.at(-1)!; return [r.event, r.decision, r.reason, r.actor, r.operation, r.predecessor]; };
  await refused('SIGNATURE_UNTRUSTED', () => a.audited.resolve({ ...document, keyId: 'machine-key' }));
  assert.deepEqual(last(), ['decided', 'deny', 'SIGNATURE_UNTRUSTED', 'broker:ledger', 'audit.ledger/resolve', null]);
  await refused('RESOLUTION_INVALID', () => a.audited.resolve(a.resolution(auditId!, { evidenceRef: 'see chat' })));
  assert.deepEqual(last(), ['decided', 'deny', 'RESOLUTION_INVALID', 'person:owner', 'audit.ledger/resolve', auditId]);
  a.p.t.authority.revokeSubject('person:owner');
  await refused('RESOLUTION_INVALID', () => a.audited.resolve(document));
  assert.equal(a.ledger.unresolved().length, 1);
});

test('two ledgers on one store cannot both go on', async () => {
  const store = new MemoryJournal();
  const [one, two] = [await openLedger(store), await openLedger(store)];
  assert.ok(await one.reserve(syntheticReservation(1)));
  await refused('AUDIT_UNAVAILABLE', () => two.reserve(syntheticReservation(1)));
  assert.equal(two.halted, true);
  assert.ok(await one.reserve(syntheticReservation(2)));
  assert.equal((await openLedger(store)).records.length, 4);
});

test('a front that is missing without a retirement is found, also with the right head', async () => {
  const store = new MemoryJournal();
  const clock = new ManualClock();
  const ledger = await openLedger(store, clock);
  for (const n of [1, 2]) { const id = (await ledger.reserve(syntheticReservation(n)))!; await ledger.abandon(id, 'NOT_SENT'); }
  const cut = (n: number): MemoryJournal => {
    const s = new MemoryJournal();
    const start = store.header!.start.seq + n;
    s.header = { ...store.header!, start: { seq: start, previous: (JSON.parse(store.lines[n - 1]!) as AuditRecord).digest }, retired: start };
    s.lines = store.lines.slice(n);
    return s;
  };
  await refused('JOURNAL_DAMAGED', () => openLedger(cut(2), clock, { expect: ledger.head }));
  clock.advance(MIN_RETENTION_MS + 1);
  await ledger.recordDecision({ decision: 'deny', facts: { actor: 'agent:x', operation: 'unregistered', policyRevision: 'policy-1' } });
  assert.equal(await ledger.retire(clock.now() - MIN_RETENTION_MS), 4);
  await openLedger(store, clock, { expect: ledger.head });
  await refused('JOURNAL_DAMAGED', () => openLedger(cut(1), clock, { expect: ledger.head }));
});

test('of two retirements that are both still kept, the later one vouches for the start', async () => {
  const store = new MemoryJournal();
  const clock = new ManualClock();
  const ledger = await openLedger(store, clock);
  const note = (): Promise<string> => ledger.recordDecision({ decision: 'deny', facts: { actor: 'agent:x', operation: 'unregistered', policyRevision: 'policy-1' } });
  await note();
  clock.advance(1_000);
  await note();
  clock.advance(MIN_RETENTION_MS - 999);
  assert.equal(await ledger.retire(clock.now() - MIN_RETENTION_MS), 1);
  clock.advance(1_000);
  assert.equal(await ledger.retire(clock.now() - MIN_RETENTION_MS), 1);
  const again = await openLedger(store, clock, { expect: ledger.head });
  assert.deepEqual([again.records.map((r) => r.reason), again.retired], [['RETIRED', 'RETIRED'], 2]);
});

test('a plan that expects no visible change is never settled by a readback', async () => {
  const a = await SyntheticAudit.open();
  const { s, action } = a.write();
  const plan = a.p.plans.get(action.planRef)!;
  a.p.plans.set(plan.ref, { ...plan, afterDigest: plan.beforeDigest });
  a.p.approve(s, action);
  a.answer = 'lost-before';
  const r = await a.audited.run(s, action, a.effect);
  assert.deepEqual([r.status, a.p.effects], ['unknown', 0]);
  a.p.t.clock.advance(MINUTE);
  assert.equal(await a.audited.reconcile(s, r.auditId!), null);
});

test('a write that was reserved before another one lost its answer does not start after it', async () => {
  const a = await SyntheticAudit.open();
  const s = a.p.session();
  const [first, second] = [a.write('api', { session: s }), a.write('www', { session: s })];
  // The second one holds its reservation while the first one runs and loses its answer.
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const { ledger } = a;
  const start = ledger.start.bind(ledger);
  ledger.start = async (id) => { if (ledger.entry(id)!.facts.targetAlias === 'www') await gate; return start(id); };
  const later = second.run();
  while (!a.ledger.records.some((r) => r.event === 'reserved')) await new Promise((r) => setImmediate(r));
  a.answer = 'lost-before';
  assert.equal((await first.run()).status, 'unknown');
  a.answer = 'ok';
  release();
  const r = await later;
  assert.deepEqual([r.status, r.code, a.p.effects], ['denied', 'RECONCILE_FIRST', 0]);
  assert.deepEqual([a.ledger.entry(r.auditId!)!.status, a.ledger.unresolved().length], ['failed', 1]);
});

test('a copy that finds the change of the first one already there points to it', async () => {
  const a = await SyntheticAudit.open();
  const s = a.p.session();
  const [first, second] = [a.write('api', { requestId: 'r', session: s }), a.write('api', { requestId: 'r', session: s })];
  const { engine } = a.p;
  const dispatch = engine.dispatch.bind(engine);
  // The second one was let in, and waits at its state read until the first one is done.
  let one: Awaited<ReturnType<typeof first.run>> | null = null;
  engine.dispatch = async (...x) => { engine.dispatch = dispatch; one = await first.run(); return dispatch(...x); };
  const two = await second.run();
  assert.deepEqual([two.status, two.duplicateOf, a.p.effects], ['ok', one!.auditId, 1]);
});

test('after a refusal of the provider the same request may be planned from a new state, on the same target', async () => {
  const a = await SyntheticAudit.open();
  const session = a.p.session();
  a.answer = 'refused';
  await a.write('api', { requestId: 'r', session }).run();
  a.answer = 'ok';
  a.p.state.set('api', sha256('changed by somebody else'));
  a.p.state.set('www', sha256('changed by somebody else'));
  assert.equal((await a.write('www', { requestId: 'r', session }).run()).code, 'IDEMPOTENCY_CONFLICT');
  assert.equal((await a.write('api', { requestId: 'r', session }).run()).status, 'ok');
});

test('a cost with leading zeros, which a plan may have, is recorded without them', async () => {
  const ledger = await openLedger();
  const id = (await ledger.reserve(syntheticReservation(1, { cost: { currency: 'USD', amount: '01.50' } })))!;
  assert.deepEqual(ledger.entry(id)!.facts.costBasis, { currency: 'USD', amount: '1.50' });
});

test('a write that the provider took cannot be called failed, twice accepted or, after a restart, merely lost', async () => {
  const store = new MemoryJournal(), clock = new ManualClock(FIXTURE_EPOCH), open = (n: number): Promise<Ledger> => Ledger.open({ store, project: 'alpha-stage', environment: 'production', clock, ids: seededIds(`accept ${n}`) });
  const a = await open(1), r = syntheticReservation(1), illegal = { code: 'ILLEGAL_TRANSITION' };
  const id = (await a.reserve(r))!;
  await assert.rejects(a.accept(id), illegal);
  await a.start(id);
  await a.accept(id);
  assert.deepEqual([a.entry(id)!.status, a.entry(id)!.accepted], ['started', true]);
  await assert.rejects(a.accept(id), illegal);
  await assert.rejects(a.finalize(id, { status: 'failed', reason: 'PROVIDER_REFUSED' }), illegal);
  const b = await open(2);
  assert.deepEqual([b.entry(id)!.status, b.entry(id)!.lossReason, b.entry(id)!.accepted], ['unknown', 'ACCEPTED_UNSEEN', true]);
});
