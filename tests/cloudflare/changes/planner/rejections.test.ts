// Everything that an execution has to refuse, in one table: each case starts from
// a plan and a grant that would run, and changes one thing.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execute, iso, planChange, planProblems, QUIET_MS, renderPlan, seal, type ChangePlan, type EffectPorts, type EffectRequest, type Value } from '../../../../src/cloudflare/changes/planner/index.ts';
import { World } from '../../../../src/cloudflare/changes/planner/testing.ts';

const QUEUE = 'ref_queue-main010000', OTHER = 'ref_queue-other01000';
const want = (delay: number, name = 'app-dev-jobs'): Value => ({ name, deliveryDelaySeconds: delay });
interface Case { readonly w: World; plan: ChangePlan; request: EffectRequest; ports: EffectPorts }

async function ready(): Promise<Case> {
  const w = new World();
  w.cloud.put({ ref: QUEUE, kind: 'queue', alias: 'app-dev-jobs', value: want(0) });
  w.cloud.put({ ref: OTHER, kind: 'queue', alias: 'app-dev-other', value: want(0, 'app-dev-other') });
  const plan = await planChange(await w.ask('configure', QUEUE, want(5)), w);
  return { w, plan, request: w.request(plan, w.approve(plan)), ports: w };
}
const resealed = (p: ChangePlan, change: Partial<ChangePlan>): ChangePlan => { const { ref: _r, digest: _d, ...body } = { ...p, ...change }; return seal(body); };

/** Name, code, how many provider reads it may cost, and the one thing that is wrong. */
const cases: readonly (readonly [string, string, number, (c: Case) => void | Promise<void>])[] = [
  ['an expired plan', 'PLAN_EXPIRED', 0, (c) => { c.w.clock.advance(Date.parse(c.plan.expiry) - c.w.clock.now()); }],
  ['a plan with a changed field', 'PLAN_INVALID', 0, (c) => { c.request = { ...c.request, plan: { ...c.plan, afterDigest: 'b'.repeat(64) } }; }],
  ['a changed plan with a new digest', 'PLAN_INVALID', 0, (c) => { c.request = { ...c.request, plan: resealed(c.plan, { risk: 'R' }) }; }],
  ['a weaker proof', 'PLAN_INVALID', 0, (c) => { c.request = { ...c.request, plan: resealed(c.plan, { verification: { ...c.plan.verification, method: 'acceptance-only' } }) }; }],
  ['a plan of another project', 'PLAN_FOREIGN', 0, (c) => { c.request = { ...c.request, projectRef: 'ref_project-other00001' }; }],
  ['no approval', 'GRANT_MISSING', 0, (c) => { c.request = { ...c.request, grantRef: 'ref_grant-none000000' }; }],
  ['an approval of another plan', 'GRANT_MISMATCH', 0, async (c) => { c.request = { ...c.request, grantRef: c.w.approve(await planChange(await c.w.ask('configure', OTHER, want(5, 'app-dev-other')), c.w)) }; }],
  ['an approval for another environment', 'GRANT_MISMATCH', 0, (c) => { c.request = { ...c.request, grantRef: c.w.approve(c.plan, { environment: 'production' }) }; }],
  ['an approval for another account', 'GRANT_MISMATCH', 0, (c) => { c.request = { ...c.request, grantRef: c.w.approve(c.plan, { scopeRef: 'ref_acct-other000100' }) }; }],
  ['an approval of a model', 'APPROVER_NOT_HUMAN', 0, (c) => { c.request = { ...c.request, grantRef: c.w.approve(c.plan, { approvals: [{ principalRef: 'ref_model-helper0001', principalKind: 'model', at: iso(c.w.clock.now()) }] }) }; }],
  ['an approval of the actor', 'APPROVALS_MISSING', 0, (c) => { c.request = { ...c.request, grantRef: c.w.approve(c.plan, { approvals: [{ principalRef: c.request.actorRef, principalKind: 'human', at: iso(c.w.clock.now()) }] }) }; }],
  ['an operation that is switched off', 'OPERATION_CHANGED', 0, (c) => { c.w.blocked.add(c.plan.operation?.id ?? ''); }],
  ['another state of the target', 'STALE_STATE', 1, (c) => { c.w.cloud.put({ ref: QUEUE, kind: 'queue', alias: 'app-dev-jobs', value: want(7) }); }],
  ['a target in another account', 'STALE_STATE', 1, (c) => { c.w.cloud.put({ ref: QUEUE, kind: 'queue', alias: 'app-dev-jobs', value: want(0), scopeRef: 'ref_acct-other000100' }); }],
  ['an earlier change without an answer', 'TARGET_BUSY', 0, async (c) => {
    c.w.cloud.faults.push({ fault: 'lost-request' });
    const first = await planChange(await c.w.ask('configure', QUEUE, want(3)), c.w);
    assert.equal((await execute(c.w.request(first, c.w.approve(first)), c.w)).status, 'unknown');
    c.w.cloud.reads.length = 0; c.w.cloud.writes.length = 0;
  }],
  ['a policy that says no when it is reserved', 'RECONCILE_FIRST', 0, (c) => { c.ports = { ...portsOf(c.w), ledger: Object.assign(Object.create(c.w.ledger) as World['ledger'], { recordDecision: c.w.ledger.recordDecision.bind(c.w.ledger), find: async () => null, unanswered: async () => null, reserve: async () => ({ status: 'refused' as const, code: 'RECONCILE_FIRST' }) }) }; }],
];
const portsOf = (w: World): EffectPorts => ({ clock: w.clock, ledger: w.ledger, approvals: w.approvals, catalogue: w.catalogue, policy: w.policy, prices: w.prices, desired: w.desired, ownership: w.ownership, evidence: w.evidence, observer: w.observer, provider: w.provider });

test('the untouched case runs', async () => {
  const c = await ready();
  assert.deepEqual((await execute(c.request, c.ports)).code, 'APPLIED');
});
for (const [name, code, reads, spoil] of cases) test(`${name} is refused with ${code}, and nothing is sent`, async () => {
  const c = await ready();
  await spoil(c);
  const r = await execute(c.request, c.ports);
  assert.equal(r.code, code);
  assert.ok(r.status === 'denied' || r.status === 'failed');
  assert.deepEqual([c.w.cloud.writes.length, c.w.cloud.reads.length], [0, reads]);
  assert.deepEqual([c.w.ledger.decisions.at(-1)?.outcome, c.w.ledger.decisions.at(-1)?.code], ['denied', code], 'the refusal is on record');
});

test('text in place of a refusal code is not passed on', async () => {
  const c = await ready();
  c.ports = { ...portsOf(c.w), ledger: Object.assign(Object.create(c.w.ledger) as World['ledger'], { recordDecision: c.w.ledger.recordDecision.bind(c.w.ledger), find: async () => null, unanswered: async () => null, reserve: async () => ({ status: 'refused' as const, code: 'see https://example.invalid' }) }) };
  assert.equal((await execute(c.request, c.ports)).code, 'POLICY');
});

test('an uncertain change can be tried again only as a new plan, after the quiet time', async () => {
  const { w } = await ready();
  w.cloud.faults.push({ fault: 'lost-request' });
  const a = await planChange(await w.ask('configure', QUEUE, want(3)), w);
  const grant = w.approve(a);
  assert.equal((await execute(w.request(a, grant), w)).status, 'unknown');
  for (let i = 0; i < 5; i++) { w.clock.advance(QUIET_MS); assert.equal((await execute(w.request(a, grant), w)).status === 'ok', false); }
  assert.equal(w.cloud.writes.length, 1, 'the same plan is never sent twice');
});

test('a plan names its project, account, proof and way back, and equal intents give equal plans', async () => {
  const [a, b] = [await ready(), await ready()];
  assert.deepEqual(a.plan, b.plan);
  assert.deepEqual(planProblems(a.plan), []);
  assert.deepEqual([a.plan.projectRef, a.plan.verification], [a.w.projectRef, { method: 'readback', expectedDigest: a.plan.afterDigest, settleMs: a.plan.verification.settleMs }]);
  const text = renderPlan(a.plan);
  for (const part of [a.plan.projectRef, a.plan.scopeRef, 'proof     a read that shows "after"', 'recovery  restore-previous-state']) assert.ok(text.includes(part), part);
  const foreign = await planChange(await a.w.ask('configure', QUEUE, want(5)), Object.assign(Object.create(a.w) as World, { projectRef: 'ref_project-other00001' }));
  assert.notEqual(foreign.changeDigest, a.plan.changeDigest);
});
