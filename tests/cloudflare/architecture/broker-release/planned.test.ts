import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { digestJson, sha256 } from '../../../../src/core/digest.ts';
import { JournalPlanStore, resourceRef } from '../../../../src/cloudflare/architecture/broker-release/host/index.ts';
import { type ChangePlan, seal, stateDigest } from '../../../../src/cloudflare/changes/planner/index.ts';
import { AuditedPolicy, FileJournal, Ledger, MemoryJournal } from '../../../../src/cloudflare/identity/audit/index.ts';
import type { TrustedSession } from '../../../../src/cloudflare/identity/profile/index.ts';
import { deployment, Host, REQUEST } from './planned-support.ts';

const code = (want: string) => (e: unknown): boolean => { assert.equal((e as { code?: string }).code, want); return true; };
const other = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
/** The same plan with other contents, and so with another reference. */
const variant = ({ ref: _r, digest: _d, ...body }: ChangePlan, change: Partial<ChangePlan>): ChangePlan => seal({ ...body, ...change });

test('an approved plan runs once, on the one record of the real ledger', async () => {
  const h = await Host.open(), { plan, apply } = await h.ready();
  const done = await apply();
  assert.deepEqual([done.status, done.code], ['ok', null]);
  assert.equal(h.now(), plan.afterDigest);
  assert.equal(done.receipt!.entryRef, done.auditId);
  assert.deepEqual(h.events(), ['decided', 'reserved', 'started', 'succeeded']);
  // Only the write itself had a credential that can write.
  assert.deepEqual([...new Set(h.leases.filter((l) => l.startsWith('read')))], ['read api read']);
  assert.deepEqual(h.leases.filter((l) => l.startsWith('write')), ['write api production']);
  // The simulation's own ledger and grants were never asked.
  assert.deepEqual([h.world.ledger.decisions.length, h.world.ledger.entries.size, h.world.grants.size], [0, 0, 0]);
  // The same request, and the same plan under another request.
  const again = await apply();
  assert.deepEqual([again.status, again.duplicateOf], ['ok', done.auditId]);
  assert.notEqual((await apply(other(2))).status, 'ok');
  assert.equal(h.sends, 1);
});

test('of many concurrent attempts one is sent', async () => {
  const h = await Host.open(), { apply } = await h.ready();
  const all = await Promise.all(Array.from({ length: 25 }, (_, i) => apply(i % 2 ? REQUEST : other(i))));
  assert.equal(h.sends, 1);
  assert.equal(all.filter((r) => r.status === 'ok' && r.duplicateOf === null).length, 1);
});

test('an approval holds for one plan: any other field makes another plan, which nobody has approved', async () => {
  const later = (p: ChangePlan): string => new Date(Date.parse(p.expiry) + 60_000).toISOString();
  const changes: Record<string, (p: ChangePlan, h: Host) => Partial<ChangePlan>> = {
    'the account': () => ({ scopeRef: 'ref_another-account0000' }),
    'the environment': (p) => ({ target: { ...p.target, environment: 'preview' } }),
    'the resource': (p, h) => ({ target: { ...p.target, ref: resourceRef(h.p.t.profile, 'worker-deployment', 'other') } }),
    'the project': (p, h) => ({ target: { ...p.target, ref: resourceRef({ project: 'beta-stage', environment: h.p.t.profile.environment }, 'worker-deployment', 'api') } }),
    'the operation': (p) => ({ operation: { ...p.operation!, id: 'worker.rollback/default' } }),
    'the version of the operation': (p) => ({ operation: { ...p.operation!, digest: sha256('changed') } }),
    'the change': (p) => ({ afterDigest: stateDigest(p.target.kind, deployment('three')) }),
    'the artifact': () => ({ artifactDigest: sha256('another artifact') }),
    'the state before': () => ({ beforeDigest: stateDigest('worker.deployment', deployment('zero')) }),
    'the class': () => ({ risk: 'D' }),
    'the policy': () => ({ policyRevision: digestJson('another policy') }),
    'the expiry': (p) => ({ expiry: later(p) }),
    'the desired state': () => ({ desiredRef: 'ref_want-another00000' }),
    'the owner': (p) => ({ owner: { ...p.owner, ref: 'ref_owner-another0000' } }),
  };
  for (const [name, change] of Object.entries(changes)) {
    const h = await Host.open(), { s, plan } = await h.ready(), changed = change(plan, h);
    // Under the old reference it is damaged, whoever wrote it.
    await assert.rejects(h.plans.put({ ...plan, ...changed }), code('PLAN_INVALID'), name);
    const next = variant(plan, changed);
    assert.notEqual(next.ref, plan.ref, name);
    await h.plans.put(next).catch(code('PLAN_INVALID'));
    const out = await h.changes.apply(s, { planRef: next.ref, requestId: REQUEST });
    assert.equal(out.status, 'denied', `${name}: ${out.code}`);
    assert.equal(h.sends, 0, name);
    assert.equal(h.leases.filter((l) => l.startsWith('write')).length, 0, name);
  }
});

test('a plan of another project is no plan here, and its approval is not known here', async () => {
  const a = await Host.open(), { plan, s } = await a.ready();
  const b = await Host.open({ tenant: 'beta' });
  await b.plans.put(plan);
  const t = b.p.session();
  assert.deepEqual([(await b.changes.apply(t, { planRef: plan.ref, requestId: REQUEST })).code], ['PLAN_INVALID']);
  await assert.rejects(b.changes.requestApproval(t, plan.ref), code('PLAN_INVALID'));
  // A session of one broker means nothing to another.
  await assert.rejects(b.changes.apply(s, { planRef: plan.ref, requestId: REQUEST }), code('SESSION_STALE'));
  assert.equal(a.sends + b.sends, 0);
  // The record names no alias that this project does not own.
  assert.ok(!JSON.stringify(b.ledger.records).includes('"api"'));
});

test('nothing that a caller adds counts as an approval, a class or a target', async () => {
  const h = await Host.open();
  h.put();
  const s = h.p.session(), plan = await h.plan('two', s);
  const forged = { planRef: plan.ref, requestId: REQUEST, approvalRef: 'ref_forged-approval0000', grantRef: 'ref_forged-approval0000', approved: true, risk: 'R', role: 'owner', target: 'ref_other', force: true };
  const out = await h.changes.apply(s, forged);
  assert.deepEqual([out.status, out.code], ['denied', 'APPROVAL_REQUIRED']);
  const reader = h.p.session('observer');
  assert.equal((await h.changes.apply(reader, forged)).status, 'denied');
  assert.equal(h.sends, 0);
});

test('an approval of another session or subject is not used', async () => {
  const h = await Host.open(), { plan } = await h.ready();
  for (const s of [h.p.session(), h.p.session('operator', { subject: 'agent:another' })]) assert.equal((await h.changes.apply(s, { planRef: plan.ref, requestId: REQUEST })).code, 'APPROVAL_REQUIRED');
  assert.equal(h.sends, 0);
});

test('a time that has passed ends the approval and the plan', async () => {
  const h = await Host.open(), { apply, plan } = await h.ready();
  h.world.clock.advance(Date.parse(plan.expiry) - h.world.clock.now() + 1);
  h.p.t.observeAll();
  await h.p.t.healthy();
  assert.equal((await apply()).status, 'denied');
  assert.equal(h.sends, 0);
});

test('what changes while the executor reads still stops the write', async () => {
  const events: Record<string, (h: Host, s: TrustedSession) => void> = {
    'the target changes': (h) => { h.put(deployment('someone-else')); },
    'the approver is revoked': (h) => { h.p.t.authority.revokeSubject('person:owner'); },
    'the credential is revoked': (h) => { h.p.t.authority.revokeCredential('production'); },
    'the session is revoked': (h, s) => { h.p.t.authority.revokeSession(s); },
    'the emergency stop': (h) => { h.p.stop = true; },
    'the policy changes': (h) => { h.world.policyNow = { ...h.world.policyNow, revision: digestJson('new policy') }; },
    'the ownership is unclear': (h) => { h.world.unreadManager = true; },
  };
  for (const [name, happen] of Object.entries(events)) for (const at of [1, 2, 3]) {
    const h = await Host.open(), { apply, s } = await h.ready();
    let n = 0, failed: unknown = null;
    const arm = (): void => { h.world.cloud.onRead = () => { if (++n !== at) return arm(); try { happen(h, s); } catch (e) { failed = e; } }; };
    arm();
    const out = await apply();
    assert.deepEqual([failed, n], [null, at], name);
    assert.notEqual(out.status, 'ok', `${name} at read ${at}`);
    assert.equal(h.world.cloud.effects(), 0, `${name} at read ${at}: ${out.code}`);
    assert.equal(h.sends, 0, `${name} at read ${at}: ${out.code}`);
  }
});

test('a refusal that needs no request leaves the approval unused', async () => {
  const h = await Host.open(), { apply } = await h.ready();
  h.world.unreadManager = true;
  const out = await apply();
  assert.deepEqual([out.status, out.code], ['denied', 'OWNER_UNVERIFIED']);
  assert.deepEqual(h.events(), ['decided:OWNER_UNVERIFIED']);
  h.world.unreadManager = false;
  const next = await apply();
  assert.deepEqual([next.status, next.code], ['ok', null]);
});

test('each way to lose an answer ends in what is known, and nothing is sent twice', async () => {
  const cases = {
    reject: ['failed', 'PROVIDER_REFUSED', 'not-applied'], 'not-sent': ['failed', 'NOT_SENT', 'not-applied'], 'lost-answer': ['ok', null, 'applied'],
    'lost-request': ['unknown', 'NO_ANSWER', 'not-applied'], late: ['unknown', 'NO_ANSWER', 'applied'], delayed: ['unknown', 'ACCEPTED_UNSEEN', 'applied'],
    // Accepted, and something else is there. No waiting time explains that.
    diverge: ['unknown', 'ACCEPTED_UNSEEN', null],
  } as const;
  for (const [fault, [status, why, end]] of Object.entries(cases)) {
    const h = await Host.open(), { plan, apply } = await h.ready();
    h.world.cloud.faults.push({ fault: fault as keyof typeof cases });
    const out = await apply();
    assert.deepEqual([out.status, out.code], [status, why], fault);
    if (status === 'unknown') {
      // The target stays closed for every other plan until it is known.
      const s = h.p.session();
      if (fault === 'diverge') h.put(deployment('elsewhere'));
      const next = await h.plan('three', s);
      await h.approve(s, next).catch(() => undefined);
      assert.notEqual((await h.changes.apply(s, { planRef: next.ref, requestId: other(9) })).status, 'ok', fault);
      assert.deepEqual(h.changes.unsettled(), [plan.ref], fault);
    }
    await apply();
    assert.equal(h.sends, 1, fault);
    // Another process, much later.
    h.world.clock.advance(30 * 60_000);
    const n = await Host.open({ after: h });
    assert.equal(await n.changes.settle(n.p.session(), plan.ref), end, fault);
    assert.equal(n.sends, 0, fault);
  }
});

test('a lost answer is not called "not applied" before the change had time to show', async () => {
  const h = await Host.open(), { s, plan, apply } = await h.ready();
  h.world.cloud.faults.push({ fault: 'lost-request' });
  await apply();
  h.world.clock.advance(60_000);
  assert.equal(await h.changes.settle(s, plan.ref), null);
  // Without its plan nobody can say how long that takes.
  const entry = h.ledger.byPlan(plan.ref)!;
  assert.ok(h.changes.ports.settleMs(entry) >= 15 * 60_000);
  assert.equal(h.changes.ports.settleMs({ ...entry, facts: { ...entry.facts, planRefDigest: sha256('unknown plan') } }), Number.POSITIVE_INFINITY);
});

test('a process that dies during a write leaves enough on disk to settle it, and not to repeat it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'planned-'));
  try {
    const open = (takeOver: boolean) => ({ records: new FileJournal(join(dir, 'records'), { takeOver }), planLines: new FileJournal(join(dir, 'plans'), { takeOver }) });
    for (const made of [true, false]) {
      rmSync(join(dir, 'records'), { force: true }); rmSync(join(dir, 'plans'), { force: true });
      // On disk it needs no permission to be a simulation.
      const h = await Host.open({ ...open(true), simulated: false }), { plan, apply } = await h.ready();
      const reached = new Promise<void>((sent) => { h.world.cloud.dispatch = async (q) => { if (made) h.put(q.value); sent(); return new Promise(() => { /* the process ends here */ }); }; });
      void apply();
      await reached;
      h.world.clock.advance(30 * 60_000);
      const n = await Host.open({ after: h, ...open(true), simulated: false }), s = n.p.session();
      assert.equal(n.ledger.byPlan(plan.ref)!.status, 'unknown');
      assert.deepEqual(n.changes.unsettled(), [plan.ref]);
      assert.notEqual((await n.changes.apply(s, { planRef: plan.ref, requestId: REQUEST })).status, 'ok');
      assert.equal(n.sends, 0);
      // How long before its end the process sent is not known, so the time runs from the restart.
      assert.equal(await n.changes.settle(s, plan.ref), made ? 'applied' : null);
      n.world.clock.advance(20 * 60_000); n.p.t.observeAll(); await n.p.t.healthy();
      assert.equal(await n.changes.settle(s, plan.ref), made ? 'applied' : 'not-applied');
      assert.deepEqual(n.changes.unsettled(), []);
      await n.records.close(); await n.planLines.close();
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('records and plans that end with the process have to be asked for', async () => {
  await assert.rejects(Host.open({ simulated: false }), code('HOST_UNSAFE'));
  const h = await Host.open();
  const look = { ...h.audited } as unknown as AuditedPolicy;
  const { PlannedChanges } = await import('../../../../src/cloudflare/architecture/broker-release/host/index.ts');
  const fresh = new PlannedChanges({ plans: h.plans, simulated: true } as never);
  assert.throws(() => fresh.connect({ engine: h.p.engine, ledger: h.ledger, audited: look }), code('HOST_UNSAFE'));
  assert.throws(() => fresh.connect({ engine: h.p.engine, ledger: h.world.ledger as unknown as Ledger, audited: h.audited }), code('HOST_UNSAFE'));
  await assert.rejects(fresh.apply(h.p.session(), { planRef: 'x', requestId: REQUEST }), /connect the policy engine/);
});

test('the plan store keeps whole, unedited plans of one project', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'plans-'));
  try {
    const path = join(dir, 'plans'), at = { project: 'alpha-stage', environment: 'production' };
    const h = await Host.open({ planLines: new FileJournal(path) });
    h.put();
    const [one, two] = [await h.plan('two'), await h.plan('three')];
    await h.plans.put(one);
    const { head } = h.plans;
    assert.equal(head.seq, 1);
    await h.planLines.close();
    const open = async (change = {}): Promise<JournalPlanStore> => { const store = new FileJournal(path); try { return await JournalPlanStore.open({ store, ...at, expect: head, ...change }); } finally { await store.close(); } };
    assert.deepEqual((await open()).read(two.ref), two);
    await assert.rejects(open({ project: 'beta-stage' }), code('JOURNAL_FOREIGN'));
    const text = readFileSync(path, 'utf8'), lines = text.trimEnd().split('\n');
    writeFileSync(path, `${lines.slice(0, 2).join('\n')}\n`);
    await assert.rejects(open(), code('JOURNAL_TRUNCATED'));
    for (const bad of [text.replace(one.afterDigest, sha256('x')), `${[lines[0], lines[2], lines[1]].join('\n')}\n`, `${[...lines, lines[2]].join('\n')}\n`, `${[...lines, '{}'].join('\n')}\n`]) {
      writeFileSync(path, bad);
      await assert.rejects(open(), code('JOURNAL_DAMAGED'));
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('after a failed write the plan store takes nothing more', async () => {
  const store = new MemoryJournal(), h = await Host.open({ planLines: store });
  h.put();
  await h.plan('two');
  store.append = async () => { throw new Error('disk full'); };
  await assert.rejects(h.plan('three'), code('JOURNAL_UNAVAILABLE'));
  await assert.rejects(h.plan('four'), code('JOURNAL_UNAVAILABLE'));
});
