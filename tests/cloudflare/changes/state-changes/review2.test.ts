// One test for each finding of the second independent review.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Refusal } from '../../../../src/core/refusal.ts';
import { execute, QUIET_MS, type Action, type ChangePlan, type Value } from '../../../../src/cloudflare/changes/planner/index.ts';
import { applyState, applyStates, observeState, planState, planStates, setReceipt, stateCreate } from '../../../../src/cloudflare/changes/state-changes/index.ts';
import { consumerValue, REFS, StateWorld } from '../../../../src/cloudflare/changes/state-changes/testing.ts';

const Q = { requestId: '00000000-0000-4000-8000-000000000001' };
const refuses = (code: string) => (e: unknown): boolean => { assert.ok(e instanceof Refusal, String(e)); assert.equal(e.code, code, e.message); return true; };
const planned = async (w: StateWorld, action: Action, ref: string, value: Value | null, extra = {}): Promise<ChangePlan> => planState(await w.ask(action, ref, value, extra), w.ctx);
const run = async (w: StateWorld, action: Action, ref: string, value: Value | null) => { const plan = await planned(w, action, ref, value); return { plan, r: await applyState(plan, w.approve(plan), Q, w.ctx) }; };
const FLAGS = { title: 'dev-lab-flags' };

test('1. an old attempt does not end a newer creation', async () => {
  const w = new StateWorld();
  w.lab.faults.push({ fault: 'timeout-before' });
  const a = await run(w, 'create', REFS.newKv, FLAGS);
  w.clock.advance(QUIET_MS);
  assert.equal((await observeState(String(a.r.entryRef), a.plan, w.ctx)).code, 'NOT_APPLIED');
  assert.equal(w.begun.has(REFS.newKv), false);
  w.lab.faults.push({ fault: 'timeout-after' });
  const b = await run(w, 'create', REFS.newKv, FLAGS);
  const key = w.begun.get(REFS.newKv);
  assert.ok(key);
  await observeState(String(a.r.entryRef), a.plan, w.ctx);
  assert.equal(w.begun.get(REFS.newKv), key);
  w.clock.advance(QUIET_MS);
  assert.equal((await observeState(String(b.r.entryRef), b.plan, w.ctx)).status, 'unknown', 'something was made, so it is never called not applied');
  assert.equal(w.lab.count('kv.namespace'), 1);
});

test('2. a late change cannot undo a newer one', async () => {
  const w = new StateWorld();
  w.lab.faults.push({ fault: 'late', delayMs: 200_000 });
  const a = await run(w, 'configure', REFS.consumer, consumerValue({ maxRetries: 5 }));
  w.clock.advance(120_000);
  assert.equal((await observeState(String(a.r.entryRef), a.plan, w.ctx)).status, 'unknown');
  assert.equal((await run(w, 'configure', REFS.consumer, consumerValue({ maxRetries: 9 }))).r.code, 'TARGET_BUSY');
  w.clock.advance(100_000);
  assert.equal((await observeState(String(a.r.entryRef), a.plan, w.ctx)).code, 'APPLIED_WITHOUT_ACK');
  assert.equal((await run(w, 'configure', REFS.consumer, consumerValue({ maxRetries: 9 }))).r.code, 'TARGET_QUIET');
  w.clock.advance(QUIET_MS);
  assert.equal((await run(w, 'configure', REFS.consumer, consumerValue({ maxRetries: 9 }))).r.code, 'APPLIED');
  w.clock.advance(QUIET_MS);
  assert.equal((await w.adapter.read(REFS.consumer, 'queue.consumer')).value?.['maxRetries'], 9);
});

test('3. a member that needed no change is looked at every time', async () => {
  const w = new StateWorld();
  const now = (await w.adapter.read(REFS.consumer, 'queue.consumer')).value as Value;
  const set = await planStates([await w.ask('configure', REFS.consumer, now), await w.ask('create', REFS.newKv, FLAGS)], w.ctx);
  const grants = Object.fromEntries(set.plans.filter((p) => p.status !== 'no-op').map((p) => [p.ref, w.approve(p)]));
  assert.equal((await applyStates(set, grants, Q, w.ctx)).status, 'complete');
  assert.equal((await run(w, 'configure', REFS.consumer, consumerValue({ maxRetries: 9 }))).r.code, 'APPLIED');
  const drifted = await setReceipt(set, w.ctx);
  assert.deepEqual([drifted.status, drifted.members.find((m) => m.targetRef === REFS.consumer)?.code], ['partial', 'DRIFTED']);
  w.lab.faults.push({ fault: { status: 500 } }, { fault: { status: 500 } });
  w.adapter.read = async () => { throw new Error('synthetic'); };
  assert.deepEqual((await setReceipt(set, w.ctx)).members.find((m) => m.targetRef === REFS.consumer)?.code, 'UNREADABLE');
});

test('4. a set with a missing or edited member has no receipt and does not run', async () => {
  const w = new StateWorld();
  const set = await planStates([await w.ask('create', REFS.newQueue, { name: 'dev-lab-mail' }), await w.ask('create', REFS.newDead, { name: 'dev-lab-mail-dead' })], w.ctx);
  for (const plans of [set.plans.slice(0, 1), set.plans.map((p) => ({ ...p, status: 'no-op' as const })), []]) {
    await assert.rejects(setReceipt({ ...set, plans }, w.ctx), refuses('SET_INVALID'));
    await assert.rejects(applyStates({ ...set, plans }, {}, Q, w.ctx), refuses('SET_INVALID'));
  }
  assert.equal(w.lab.writes, 0);
});

test('5. the tool frees the handle of a creation that was not applied', async () => {
  const w = new StateWorld();
  const plan = await planned(w, 'create', REFS.newKv, FLAGS);
  await w.ctx.plans.put(plan);
  const input = { v: 1, requestId: Q.requestId, target: REFS.newKv, resource: 'kv', planRef: plan.ref, grantRef: w.approve(plan) };
  w.lab.faults.push({ fault: 'timeout-before' });
  assert.equal((await stateCreate(input, w.ctx)).status, 'unknown');
  w.clock.advance(QUIET_MS);
  assert.equal((await stateCreate(input, w.ctx)).status, 'failed');
  assert.equal(w.begun.has(REFS.newKv), false);
  assert.equal((await run(w, 'create', REFS.newKv, FLAGS)).r.code, 'APPLIED');
});

test('6. a deletion checks that nothing is in it, also without the guard', async () => {
  for (const contents of [3, 0]) {
    const w = new StateWorld();
    w.world.policyNow = { ...w.world.policyNow, destructive: true };
    const plan = await planned(w, 'delete', REFS.kv, null, { recoveryRef: w.world.addEvidence('restore-test', REFS.kv) });
    w.lab.fill(w.ids.get(REFS.kv)?.id ?? '', contents);
    const r = await execute({ ...Q, projectRef: w.ctx.projectRef, actorRef: w.ctx.actorRef, plan, grantRef: w.approve(plan) }, w.ctx);
    assert.deepEqual([r.code, w.lab.writes], contents ? ['NOT_SENT', 0] : ['APPLIED', 1]);
  }
});
