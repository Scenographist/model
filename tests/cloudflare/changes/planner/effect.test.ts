import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execute, iso, observe, planChange, QUIET_MS, type ChangePlan, type EffectResult, type Grant, type Value } from '../../../../src/cloudflare/changes/planner/index.ts';
import { World, type Boundary, type Fault } from '../../../../src/cloudflare/changes/planner/testing.ts';

const QUEUE = 'ref_queue-main010000';
const want = (delay: number): Value => ({ name: 'app-dev-jobs', deliveryDelaySeconds: delay });

function world(): World {
  const w = new World();
  w.cloud.put({ ref: QUEUE, kind: 'queue', alias: 'app-dev-jobs', value: want(0) });
  return w;
}
async function ready(w = world(), delay = 5): Promise<{ w: World; plan: ChangePlan; grant: string }> {
  const plan = await planChange(await w.ask('configure', QUEUE, want(delay)), w);
  return { w, plan, grant: w.approve(plan) };
}
const kinds = (r: EffectResult): string[] => r.attempts.map((a) => a.type);

test('one approved plan gives one write, a readback and a receipt', async () => {
  const { w, plan, grant } = await ready();
  const r = await execute(w.request(plan, grant), w);
  assert.deepEqual([r.status, r.code, kinds(r)], ['ok', 'APPLIED', ['read', 'write', 'read']]);
  assert.equal(r.receipt?.observedDigest, plan.afterDigest);
  assert.equal(r.receipt?.evidence, 'simulated');
  assert.equal(w.cloud.effects(), 1);
  assert.equal(w.clock.pending, 0, 'no timer is left');
});

test('a repeated request finds the first one and writes nothing', async () => {
  const { w, plan, grant } = await ready();
  const first = await execute(w.request(plan, grant), w);
  const again = await execute(w.request(plan, w.approve(plan)), w);
  assert.deepEqual([again.status, again.code, again.entryRef, again.attempts], ['ok', 'DUPLICATE', first.entryRef, []]);
  assert.equal(w.cloud.writes.length, 1);
});

test('concurrent copies of one request give one effect', async () => {
  const { w, plan, grant } = await ready();
  const all = await Promise.all(Array.from({ length: 10 }, () => execute(w.request(plan, grant), w)));
  assert.equal(all.filter((r) => r.code === 'APPLIED').length, 1);
  assert.equal(w.cloud.writes.length, 1);
});

test('of two plans on one state, the second finds the target busy or changed', async () => {
  const w = world();
  const a = await ready(w, 5);
  const b = await ready(w, 9);
  const [x, y] = await Promise.all([execute(w.request(a.plan, a.grant), w), execute(w.request(b.plan, b.grant), w)]);
  assert.deepEqual([x.code, y.code], ['APPLIED', 'TARGET_BUSY']);
  const late = await execute(w.request(b.plan, w.approve(b.plan)), w);
  assert.deepEqual([late.status, late.code, kinds(late)], ['failed', 'STALE_STATE', ['read']]);
  assert.equal(w.cloud.writes.length, 1);
});

test('a refused preflight makes no call at all', async (t) => {
  const grants: [string, string, (w: World, p: ChangePlan) => Partial<Grant>][] = [
    ['another plan', 'GRANT_MISMATCH', () => ({ planDigest: 'a'.repeat(64) })],
    ['another environment', 'GRANT_MISMATCH', () => ({ environment: 'production' })],
    ['another account', 'GRANT_MISMATCH', () => ({ scopeRef: 'ref_acct-other000100' })],
    ['another actor', 'GRANT_MISMATCH', () => ({ actorRef: 'ref_agent-other00010' })],
    ['another policy', 'GRANT_MISMATCH', () => ({ policyRevision: 'a'.repeat(64) })],
    ['a weaker class', 'GRANT_TOO_WEAK', () => ({ risk: 'L' })],
    ['expired', 'GRANT_EXPIRED', (w) => ({ expiresAt: iso(w.clock.now()) })],
    ['a model approved', 'APPROVER_NOT_HUMAN', (w) => ({ approvals: [{ principalRef: 'ref_model-a000010000', principalKind: 'model', at: iso(w.clock.now()) }] })],
    ['a service approved', 'APPROVER_NOT_HUMAN', (w) => ({ approvals: [{ principalRef: 'ref_service-a0010000', principalKind: 'service', at: iso(w.clock.now()) }] })],
    ['nobody approved', 'APPROVALS_MISSING', () => ({ approvals: [] })],
    ['the actor approved itself', 'APPROVALS_MISSING', (w) => ({ approvals: [{ principalRef: w.actorRef, principalKind: 'human', at: iso(w.clock.now()) }] })],
    ['approved before the plan existed', 'GRANT_MISMATCH', (w) => ({ approvals: [{ principalRef: 'ref_person-a00010000', principalKind: 'human', at: iso(w.clock.now() - 1) }] })],
  ];
  for (const [name, code, change] of grants) await t.test(`grant: ${name}`, async () => {
    const { w, plan } = await ready();
    const r = await execute(w.request(plan, w.approve(plan, change(w, plan))), w);
    assert.deepEqual([r.status, r.code, r.attempts, w.cloud.reads.length, w.cloud.writes.length], ['denied', code, [], 0, 0]);
    assert.equal(w.ledger.decisions.at(-1)?.outcome, 'denied');
    assert.equal(w.ledger.entries.size, 0);
  });
  const facts: [string, string, (w: World, p: ChangePlan) => void][] = [
    ['the plan expired', 'PLAN_EXPIRED', (w) => { w.clock.advance(900_000); }],
    ['the policy changed', 'POLICY_CHANGED', (w) => { w.policyNow = { ...w.policyNow, revision: 'a'.repeat(64) }; }],
    ['the operation was blocked', 'OPERATION_CHANGED', (w) => { w.blocked.add('state.configure/queue'); }],
    ['the prices changed', 'COST_CHANGED', (w) => { w.priceBook = { ...w.priceBook, revision: 'a'.repeat(64) }; }],
    ['a second owner appeared', 'OWNER_CONFLICT', (w) => { w.projections.push(w.projection({ ref: QUEUE, kind: 'queue', environment: 'development', manager: 'terraform' })); }],
    ['the desired state was swapped', 'DESIRED_CHANGED', (w, p) => { w.desiredDocs.set(p.desiredRef, { ref: p.desiredRef, kind: 'queue', state: 'present', value: want(99), removes: [], recoveryRef: null }); }],
  ];
  for (const [name, code, change] of facts) await t.test(name, async () => {
    const { w, plan, grant } = await ready();
    change(w, plan);
    const r = await execute(w.request(plan, grant), w);
    assert.deepEqual([r.status, r.code, r.attempts], ['denied', code, []]);
  });
  await t.test('an edited plan, a no-op and a missing grant', async () => {
    const { w, plan, grant } = await ready();
    assert.equal((await execute(w.request({ ...plan, risk: 'L' }, grant), w)).code, 'PLAN_INVALID');
    assert.equal((await execute(w.request(plan, 'ref_grant-none000100'), w)).code, 'GRANT_MISSING');
    const noop = await planChange(await w.ask('configure', QUEUE, want(0)), w);
    assert.equal((await execute(w.request(noop, w.approve(noop)), w)).code, 'NO_CHANGE');
    assert.equal(w.cloud.reads.length, 0);
  });
});

test('a grant works once', async () => {
  const w = world();
  w.cloud.put({ ref: 'ref_queue-two0010000', kind: 'queue', alias: 'app-dev-two', value: { name: 'app-dev-two' } });
  const { plan, grant } = await ready(w);
  await execute(w.request(plan, grant), w);
  const other = await planChange(await w.ask('configure', 'ref_queue-two0010000', { name: 'app-dev-two', deliveryDelaySeconds: 1 }), w);
  w.approve(other, { ref: grant });
  assert.equal((await execute(w.request(other, grant), w)).code, 'GRANT_USED');
  assert.equal(w.cloud.writes.length, 1);
});

test('drift after planning stops before the write', async () => {
  const { w, plan, grant } = await ready();
  w.cloud.put({ ref: QUEUE, kind: 'queue', alias: 'app-dev-jobs', value: want(3) });
  const r = await execute(w.request(plan, grant), w);
  assert.deepEqual([r.status, r.code, kinds(r)], ['failed', 'STALE_STATE', ['read']]);
});

test('deletion needs two people and verified evidence, and happens only in the simulator', async () => {
  const w = world();
  w.policyNow = { ...w.policyNow, destructive: true };
  const proof = w.addEvidence('restore-test', QUEUE);
  const plan = await planChange(await w.ask('delete', QUEUE, null, { recoveryRef: proof }), w);
  const one = (await execute(w.request(plan, w.approve(plan, { approvals: [{ principalRef: 'ref_person-a00010000', principalKind: 'human', at: iso(w.clock.now()) }] })), w));
  assert.equal(one.code, 'APPROVALS_MISSING');
  const twice = { principalRef: 'ref_person-a00010000', principalKind: 'human', at: iso(w.clock.now()) } as const;
  assert.equal((await execute(w.request(plan, w.approve(plan, { approvals: [twice, twice] })), w)).code, 'APPROVALS_MISSING', 'the same person twice is one person');
  const good = w.evidenceDocs.get(proof);
  assert.ok(good);
  for (const change of [{ verified: false }, { subjectRef: 'ref_queue-other01000' }, { environment: 'production' as const }, { expiresAt: iso(w.clock.now()) }]) {
    w.evidenceDocs.set(proof, { ...good, ...change });
    assert.equal((await execute(w.request(plan, w.approve(plan)), w)).code, 'RECOVERY_UNVERIFIED');
  }
  w.evidenceDocs.set(proof, good);
  const r = await execute(w.request(plan, w.approve(plan)), w);
  assert.deepEqual([r.status, w.cloud.resources.get(QUEUE)?.value, w.cloud.writes.length], ['ok', null, 1]);
});

test('uncertain outcomes are observed, never sent again', async (t) => {
  const cases: [Fault, string, string, string, string][] = [
    // fault, first status, first code, final status, final code
    ['lost-answer', 'ok', 'APPLIED_WITHOUT_ACK', 'ok', 'APPLIED_WITHOUT_ACK'],
    ['lost-request', 'unknown', 'NO_ACK', 'failed', 'NOT_APPLIED'],
    ['late', 'unknown', 'NO_ACK', 'ok', 'APPLIED_WITHOUT_ACK'],
    ['delayed', 'pending', 'PROPAGATING', 'ok', 'APPLIED'],
    ['reject', 'failed', 'PROVIDER_REJECTED', 'failed', 'PROVIDER_REJECTED'],
    ['not-sent', 'failed', 'NOT_SENT', 'failed', 'NOT_SENT'],
  ];
  for (const [fault, status, code, endStatus, endCode] of cases) await t.test(fault, async () => {
    const { w, plan, grant } = await ready();
    w.cloud.faults.push({ fault });
    const r = await execute(w.request(plan, grant), w);
    assert.deepEqual([r.status, r.code], [status, code]);
    if (status === 'unknown' || status === 'pending') {
      const other = await planChange(await w.ask('configure', QUEUE, want(9)), w);
      assert.equal((await execute(w.request(other, w.approve(other)), w)).code, 'TARGET_BUSY', 'nothing else may touch the target meanwhile');
      const early = await observe(r.entryRef ?? '', plan, w);
      assert.deepEqual([early.status, kinds(early)], [status, ['read']], 'too early to conclude');
    }
    const repeat = await execute(w.request(plan, w.approve(plan)), w);
    assert.equal(repeat.code, 'DUPLICATE');
    w.clock.advance(QUIET_MS);
    const end = await observe(r.entryRef ?? '', plan, w);
    assert.deepEqual([end.status, end.code], [endStatus, endCode]);
    assert.equal(w.cloud.writes.length, fault === 'not-sent' ? 0 : 1);
    assert.equal(w.clock.pending, 0);
  });
  await t.test('a result nobody asked for stays unknown until a person looks', async () => {
    const { w, plan, grant } = await ready();
    w.cloud.faults.push({ fault: 'diverge' });
    const r = await execute(w.request(plan, grant), w);
    assert.deepEqual([r.status, r.code], ['unknown', 'ACCEPTED_DIVERGED']);
    w.clock.advance(86_400_000);
    assert.equal((await observe(r.entryRef ?? '', plan, w)).code, 'DIVERGED');
    w.cloud.inaccessible.add(QUEUE);
    assert.equal((await observe(r.entryRef ?? '', plan, w)).code, 'UNREADABLE');
  });
});

test('a ledger failure at any point never leads to a second or an unrecorded write', async (t) => {
  const points: [Boundary, 'before' | 'after', number, string][] = [
    ['recordDecision', 'before', 0, 'denied'], ['recordDecision', 'after', 0, 'denied'], ['reserve', 'before', 0, 'denied'], ['reserve', 'after', 0, 'denied'],
    ['start', 'before', 0, 'failed'], ['start', 'after', 0, 'failed'], ['finalize', 'before', 1, 'unknown'], ['finalize', 'after', 1, 'unknown'],
  ];
  for (const [at, when, writes, status] of points) await t.test(`${at}, ${when} commit`, async () => {
    const { w, plan, grant } = await ready();
    w.ledger.failAt = { at, when, times: 1 };
    const r = await execute(w.request(plan, grant), w);
    assert.deepEqual([r.status, w.cloud.writes.length], [status, writes]);
    const entry = [...w.ledger.entries.values()][0];
    if (entry && ['reserved', 'pending'].includes(entry.state)) {
      const seen = await observe(entry.ref, plan, w);
      assert.equal(seen.status, writes ? 'ok' : 'failed');
      assert.equal(seen.code, writes ? 'APPLIED_WITHOUT_ACK' : 'NOT_STARTED');
    }
    const again = await execute(w.request(plan, grant), w);
    assert.equal(w.cloud.writes.length, at === 'recordDecision' || (at === 'reserve' && when === 'before') ? 1 : writes, `then: ${again.code}`);
  });
  await t.test('reconcile and get', async () => {
    const { w, plan, grant } = await ready();
    w.cloud.faults.push({ fault: 'late' });
    const r = await execute(w.request(plan, grant), w);
    w.clock.advance(60_000);
    for (const at of ['reconcile', 'get'] as const) {
      w.ledger.failAt = { at, when: 'before', times: 1 };
      assert.deepEqual([(await observe(r.entryRef ?? '', plan, w)).code], ['AUDIT_UNAVAILABLE']);
    }
    assert.equal((await observe(r.entryRef ?? '', plan, w)).code, 'APPLIED_WITHOUT_ACK');
  });
});

test('a grant or plan that runs out while the target is read stops the write', async () => {
  const { w, plan, grant } = await ready();
  w.cloud.onRead = () => w.clock.advance(9_000);
  w.grants.set(grant, { ...w.grants.get(grant) as Grant, expiresAt: iso(w.clock.now() + 5_000) });
  const r = await execute(w.request(plan, grant), w);
  assert.deepEqual([r.code, w.cloud.writes.length], ['GRANT_EXPIRED', 0]);
});

test('observing needs the matching plan and records no payload', async () => {
  const { w, plan, grant } = await ready();
  const r = await execute(w.request(plan, grant), w);
  const other = await planChange(await w.ask('configure', QUEUE, want(77)), w);
  assert.equal((await observe(r.entryRef ?? '', other, w)).code, 'ENTRY_MISMATCH');
  assert.equal((await observe('ref_entry-none000100', plan, w)).code, 'ENTRY_MISMATCH');
  assert.equal((await observe(r.entryRef ?? '', { ...plan, risk: 'L' }, w)).code, 'PLAN_INVALID');
  const stored = JSON.stringify([w.ledger.decisions, [...w.ledger.entries.values()]]);
  assert.doesNotMatch(stored, /deliveryDelaySeconds|app-dev-jobs/);
});

test('a write without an answer keeps its target closed until it can no longer land', async (t) => {
  const change = async (w: World, delay: number): Promise<EffectResult> => { const p = await planChange(await w.ask('configure', QUEUE, want(delay)), w); return execute(w.request(p, w.approve(p)), w); };
  await t.test('also when somebody made the same change by hand', async () => {
    const { w, plan, grant } = await ready();
    w.cloud.faults.push({ fault: 'late', delayMs: 300_000 });
    const a = await execute(w.request(plan, grant), w);
    w.cloud.put({ ref: QUEUE, kind: 'queue', alias: 'app-dev-jobs', value: want(5) });
    assert.deepEqual([(await observe(a.entryRef ?? '', plan, w)).code], ['APPLIED_WITHOUT_ACK']);
    const b = await change(w, 9);
    assert.deepEqual([b.status, b.code, b.attempts], ['denied', 'TARGET_QUIET', []]);
    assert.equal(w.ledger.decisions.at(-1)?.code, 'TARGET_QUIET');
    w.clock.advance(300_000);
    await w.cloud.read(QUEUE);
    assert.equal((await change(w, 9)).code, 'TARGET_QUIET');
    w.clock.advance(QUIET_MS - 300_000);
    assert.equal((await change(w, 9)).code, 'APPLIED');
    assert.deepEqual(w.cloud.snapshot(QUEUE).value?.['deliveryDelaySeconds'], 9);
  });
  await t.test('unless the provider shows our own mark on it', async () => {
    for (const [answer, code] of [[true, 'APPLIED'], [false, 'TARGET_QUIET'], [new Error('synthetic'), 'TARGET_QUIET']] as const) for (const fault of ['lost-answer', 'late'] as const) {
      const { w, plan, grant } = await ready();
      w.cloud.faults.push({ fault });
      const asked: string[] = [];
      const ports = { ...w, clock: w.clock, ledger: w.ledger, observer: { read: (ref: string) => w.cloud.read(ref), landed: async (...q: unknown[]) => { asked.push(q.join(' ')); if (answer instanceof Error) throw answer; return answer; } } };
      const r = await execute(w.request(plan, grant), Object.assign(Object.create(w) as World, ports));
      w.clock.advance(60_000);
      const end = fault === 'late' ? await observe(r.entryRef ?? '', plan, ports) : r;
      assert.equal(end.code, answer === true ? 'APPLIED' : 'APPLIED_WITHOUT_ACK');
      assert.deepEqual(asked, [`${QUEUE} queue ${w.ledger.entries.get(r.entryRef ?? '')?.idempotencyDigest}`]);
      assert.equal((await change(w, 9)).code, code);
    }
  });
  await t.test('and nothing says "not applied" before that', async () => {
    const { w, plan, grant } = await ready();
    w.cloud.faults.push({ fault: 'late', delayMs: 800_000 });
    const a = await execute(w.request(plan, grant), w);
    w.clock.advance(200_000);
    assert.equal((await observe(a.entryRef ?? '', plan, w)).code, 'NO_ACK');
    assert.equal((await change(w, 9)).code, 'TARGET_BUSY');
    w.clock.advance(600_000);
    assert.equal((await observe(a.entryRef ?? '', plan, w)).code, 'APPLIED_WITHOUT_ACK');
    assert.equal(w.cloud.writes.length, 1);
  });
  await t.test('a refusal while it is quiet costs no approval, and a lost answer in between is noticed', async () => {
    const { w, plan, grant } = await ready();
    w.cloud.faults.push({ fault: 'lost-answer' });
    await execute(w.request(plan, grant), w);
    const p = await planChange(await w.ask('configure', QUEUE, want(9)), w);
    const g = w.approve(p, { expiresAt: p.expiry });
    assert.equal((await execute(w.request(p, g), w)).code, 'TARGET_QUIET');
    assert.equal(await w.ledger.find(p.ref), null);
    // The first look finds nothing, and the lost answer is stored right before the reservation.
    const { unanswered } = w.ledger;
    w.ledger.unanswered = async function () { w.ledger.unanswered = unanswered; return null; };
    const r = await execute(w.request(p, g), w);
    assert.deepEqual([r.status, r.code, w.cloud.writes.length], ['failed', 'TARGET_QUIET', 1]);
    w.ledger.unanswered = async () => { throw new Error('synthetic'); };
    assert.equal((await change(w, 7)).code, 'AUDIT_UNAVAILABLE');
  });
});
