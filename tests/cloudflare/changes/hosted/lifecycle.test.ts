// Databases, buckets, namespaces and queues (#97) under the real policy engine,
// approval and ledger. The provider is a lab.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ChangePlan, Value } from '../../../../src/cloudflare/changes/planner/index.ts';
import { applyState } from '../../../../src/cloudflare/changes/state-changes/index.ts';
import { openQueues } from './queues.ts';
import { requestId } from './support.ts';

type World = Awaited<ReturnType<typeof openQueues>>;
type Name = keyof World['refs'];
const MINUTE = 60_000, NAME = { 'd1.database': 'name', 'r2.bucket': 'name', 'kv.namespace': 'title', queue: 'queue_name', 'queue.consumer': '' } as const;
const CREATE: readonly (readonly [Name, Value])[] = [['extra', { name: 'extra' }], ['more', { name: 'more' }], ['flags', { title: 'flags' }], ['mail', { name: 'mail' }]];
const CHANGE: readonly (readonly [Name, Value])[] = [['db', { name: 'main-db', readReplication: 'auto' }], ['jobs', { name: 'generation', deliveryDelaySeconds: 30, messageRetentionSeconds: 345_600 }]];
const ALL = [...CREATE.map(([n, v]) => ['create', n, v] as const), ...CHANGE.map(([n, v]) => ['configure', n, v] as const)];

async function ready(action: 'create' | 'configure', name: Name, value: Value) {
  const x = await openQueues(), s = x.h.session(), p = await x.plan(x.h, s, action, x.refs[name], value), grant = await x.h.approve(s, p);
  let n = 0;
  return { ...x, s, p, grant, run: (plan: ChangePlan = p, g = grant, h = x.h, by = s) => applyState(plan, g, { requestId: requestId(++n) }, x.over(h, by)) };
}

test('each creation and change is one approved request with one credential, and is read back', async () => {
  for (const [action, name, value] of ALL) {
    const x = await ready(action, name, value), r = await x.run();
    assert.deepEqual([r.status, r.code, x.w.lab.writes, x.w.lab.count()], ['ok', 'APPLIED', 1, 1], `${action} ${name}`);
    assert.deepEqual(x.h.wire.lent.filter((l) => l.startsWith('write')), ['write development']);
    assert.deepEqual([(await x.run()).code, x.w.lab.writes], ['DUPLICATE', 1]);
  }
});

test('a lost answer closes the project, survives a restart, and never makes a second one', async () => {
  for (const [action, name, value] of ALL) for (const fault of ['timeout-before', 'timeout-after'] as const) {
    const x = await ready(action, name, value), label = `${action} ${name} ${fault}`;
    x.w.lab.faults.push({ fault });
    const r = await x.run(), seen = action === 'configure' && fault === 'timeout-after';
    assert.equal(r.status, seen ? 'ok' : 'unknown', `${label} ${r.code}`);
    const h = await x.h.restart(), t = h.session();
    assert.equal(h.ledger.unresolved().length, seen ? 0 : 1, label);
    await x.run(x.p, x.grant, h, t);
    if (!seen) {
      // Something else in the project has to wait.
      const q = await x.plan(h, t, 'configure', x.refs.dead, { name: 'dead', deliveryDelaySeconds: 9, messageRetentionSeconds: 345_600 });
      assert.equal((await applyState(q, await h.approve(t, q), { requestId: requestId(50) }, x.over(h, t))).code, 'RECONCILE_FIRST', label);
      await h.wait(16 * MINUTE);
      const look = await x.over(h, t).host!.look(h.ledger.byPlan(x.p.ref)!.auditId, x.p);
      // A new thing with the right name is not known to be ours. Only a person can say so.
      const left = action === 'create' && fault === 'timeout-after' ? 1 : 0;
      assert.deepEqual([look.status === 'ok', h.ledger.unresolved().length], [false, left], `${label} ${look.code}`);
    }
    assert.deepEqual([x.w.lab.writes, x.w.lab.count()], [1, fault === 'timeout-after' ? 1 : 0], label);
  }
});

test('a name that is already taken is not adopted, before the plan or after the approval', async () => {
  for (const [name, value] of CREATE) {
    const x = await ready('create', name, value), { kind, alias } = x.w.entries.get(x.refs[name])!;
    x.w.lab.seed(kind, { [NAME[kind]]: alias });
    const r = await x.run();
    assert.deepEqual([r.status === 'denied' || r.status === 'failed', x.w.lab.writes, x.w.ids.has(x.refs[name])], [true, 0, false], `${name} ${r.code}`);
    await assert.rejects(x.plan(x.h, x.s, 'create', x.refs[name], value), { code: 'NAME_TAKEN' });
  }
});

test('there is no deletion on the real engine, also with destructive changes switched on', async () => {
  for (const name of ['db', 'jobs'] as const) {
    const x = await openQueues();
    x.w.world.policyNow = { ...x.w.world.policyNow, destructive: true };
    await assert.rejects(x.plan(x.h, x.h.session(), 'delete', x.refs[name], null), { name: 'Refusal' });
    assert.equal(x.w.lab.writes, 0);
  }
});
