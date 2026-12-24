import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ManualClock } from '../../../../src/core/clock.ts';
import { execute, holds, observe, planChange, planProblems, resume, seal, Wire, type ApiAnswer, type ChangePlan, type Value } from '../../../../src/cloudflare/changes/planner/index.ts';
import { MemoryLocks, World } from '../../../../src/cloudflare/changes/planner/testing.ts';

const [ONE, TWO] = ['ref_queue-main0000001', 'ref_queue-main0000002'];
const queue = (name: string, delay: number): Value => ({ name, deliveryDelaySeconds: delay, messageRetentionSeconds: 345_600 });
const world = (): World => { const w = new World(); w.cloud.put({ ref: ONE, kind: 'queue', alias: 'one', value: queue('one', 0) }); w.cloud.put({ ref: TWO, kind: 'queue', alias: 'two', value: queue('two', 0) }); return w; };
const planned = async (w: World, ref: string): Promise<ChangePlan> => planChange(await w.ask('configure', ref, queue(ref === ONE ? 'one' : 'two', 5)), w);

test('a field nobody understands makes a readback prove nothing', async () => {
  const w = world();
  const plan = await planned(w, ONE);
  w.cloud.onWrite = () => { w.cloud.unknownFields.set(ONE, ['/paused']); };
  const r = await execute(w.request(plan, w.approve(plan)), w);
  assert.deepEqual([r.status, r.code, r.receipt?.observedDigest], ['unknown', 'ACCEPTED_UNREADABLE', null]);
  assert.equal((await observe(String(r.entryRef), plan, w)).status, 'unknown');
  w.cloud.unknownFields.clear();
  assert.equal((await observe(String(r.entryRef), plan, w)).status, 'ok');
  assert.equal(w.cloud.writes.length, 1);
});

test('neighbours wait until the change before them has ended', async () => {
  const w = world();
  const locks = new MemoryLocks();
  const [a, b] = [await planned(w, ONE), await planned(w, TWO)];
  const guard = (p: ChangePlan) => async () => (await holds('group', p.ref, { locks, ledger: w.ledger }) ? null : 'NEIGHBOUR_OPEN');
  w.cloud.faults.push({ fault: 'lost-answer' }, { fault: 'lost-request' });
  w.cloud.inaccessible.clear();
  const both = await Promise.all([a, b].map((p) => execute(w.request(p, w.approve(p)), w, guard(p))));
  assert.equal(both.filter((r) => r.code === 'NEIGHBOUR_OPEN').length, 1);
  assert.equal(w.cloud.writes.length, 1);
  // The one that lost can be planned again, now that the other has ended.
  const again = await planned(w, both[0]?.code === 'NEIGHBOUR_OPEN' ? ONE : TWO);
  const open = await execute(w.request(again, w.approve(again)), w, guard(again));
  assert.equal(open.status, 'unknown');
  const third = await planned(w, both[0]?.code === 'NEIGHBOUR_OPEN' ? TWO : ONE).catch(() => null);
  if (third) assert.equal((await execute(w.request(third, w.approve(third)), w, guard(third))).code, third.status === 'no-op' ? 'NO_CHANGE' : 'NEIGHBOUR_OPEN');
  assert.equal(await holds('group', 'ref_plan-other00000001', { locks, ledger: w.ledger }), false);
  locks.held.set('lost', 'ref_plan-nobody0000001');
  assert.equal(await holds('lost', again.ref, { locks, ledger: w.ledger }), false, 'a holder without a record is not known to have ended');
});

test('looking again does not cancel a call that is still reading', async () => {
  const w = world();
  const plan = await planned(w, ONE);
  let seen: string[] = [];
  w.cloud.onRead = () => { void w.ledger.find(plan.ref).then(async (e) => { const r = await resume(String(e?.ref), plan, w); seen = [r.status, r.code]; }); };
  assert.equal((await execute(w.request(plan, w.approve(plan)), w, async () => { await new Promise((r) => { setImmediate(r); }); return null; })).status, 'ok');
  assert.deepEqual(seen, ['pending', 'NOT_STARTED']);
  // After a crash the plan first has to run out.
  const next = await planned(w, TWO);
  w.ledger.failAt = { at: 'reserve', when: 'after', times: 1 };
  await execute(w.request(next, w.approve(next)), w);
  const entry = String((await w.ledger.find(next.ref))?.ref);
  assert.equal((await resume(entry, next, w)).code, 'NOT_STARTED');
  w.clock.advance(900_000);
  assert.equal((await resume(entry, next, w)).status, 'failed');
});

test('a list says how long its pages are, and a broken answer is not quoted', async () => {
  const answers: ApiAnswer[] = [];
  const wire = new Wire({ clock: new ManualClock(), requestId: 'r', credentials: { resolve: (ref) => ({ ref, secret: 's' }) }, transport: { send: async () => answers.shift() as ApiAnswer } });
  let id = 0;
  const page = (n: number, result_info?: object): void => { answers.push({ status: 200, headers: {}, body: JSON.stringify({ success: true, result: Array.from({ length: n }, () => ({ id: id++ })), result_info }) }); };
  const all = (): Promise<unknown[]> => wire.all('c', 'x/y', '/x');
  page(20, { per_page: 20 }); page(20, { per_page: 20 }); page(3, { per_page: 20 });
  assert.equal((await all()).length, 43);
  page(20, { total_count: 25 }); page(5, { total_count: 25 });
  assert.equal((await all()).length, 25);
  page(20, { total_count: 25 }); page(0, { total_count: 25 });
  await assert.rejects(all(), /incomplete/);
  page(20, { total_count: 25 }); answers.push(answers[0] as ApiAnswer);
  await assert.rejects(all(), /repeats/, 'the same page twice is not 40 items');
  answers.push({ status: 200, headers: {}, body: 'jane@customer.test' });
  await assert.rejects(all(), (e: Error) => e.message === 'unexpected answer');
});

test('traffic outside development is another tool, and going back always needs a person', async () => {
  const A = 'a'.repeat(64);
  const at = (versionRef: string): Value => ({ worker: 'app', versions: [{ versionRef, percentage: 100 }], artifactDigest: A });
  for (const [environment, id, risk] of [['development', 'worker.deploy/traffic', 'D'], ['preview', 'release.promote/traffic', 'H'], ['production', 'release.promote/traffic', 'H']] as const) {
    const w = new World();
    w.cloud.put({ ref: 'ref_traffic-0000000001', kind: 'worker.deployment', alias: 'app', value: at('ref_version-a0000001'), environment });
    const plan = await planChange(await w.ask('deploy', 'ref_traffic-0000000001', at('ref_version-b0000001')), w);
    assert.deepEqual([plan.operation?.id, plan.risk, planProblems(plan)], [id, risk, []]);
    const { ref: _ref, digest: _digest, ...body } = plan;
    const other = { ...plan.operation, id: id === 'worker.deploy/traffic' ? 'release.promote/traffic' : 'worker.deploy/traffic' } as ChangePlan['operation'];
    assert.deepEqual(planProblems(seal({ ...body, operation: other })), ['OPERATION']);
    const back = await planChange(await w.ask('rollback', 'ref_traffic-0000000001', at('ref_version-b0000001'), { recoveryRef: w.addEvidence('release', 'ref_traffic-0000000001', { environment }) }), w);
    assert.deepEqual([back.operation?.id, back.risk], ['worker.rollback/default', 'H']);
  }
});
