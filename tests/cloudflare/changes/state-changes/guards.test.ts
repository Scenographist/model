// Each check on its own, where another check would usually catch the same fault first.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Refusal } from '../../../../src/core/refusal.ts';
import type { ChangePlan, DispatchRequest, Value } from '../../../../src/cloudflare/changes/planner/index.ts';
import { applyStates, planState, planStates, recognize, StateAdapter, stateGuard, type StateEntry } from '../../../../src/cloudflare/changes/state-changes/index.ts';
import { ACCOUNT, CONSUMER, consumerValue, REFS, StateWorld } from '../../../../src/cloudflare/changes/state-changes/testing.ts';

const Q = { requestId: '00000000-0000-4000-8000-000000000001' };
const refuses = (code: string) => (e: unknown): boolean => { assert.ok(e instanceof Refusal, String(e)); assert.equal(e.code, code, e.message); return true; };
const entry = (w: StateWorld, ref: string, change: Partial<StateEntry>): void => { w.entries.set(ref, { ...w.entries.get(ref) as StateEntry, ...change }); };
const id = (w: StateWorld, ref: string): string => w.ids.get(ref)?.id ?? '';
const request = (w: StateWorld, operationId: string, targetRef: string, value: Value | null): DispatchRequest =>
  ({ operationId, targetRef, value, environment: 'development', afterDigest: 'a'.repeat(64), idempotencyDigest: 'b'.repeat(64), deadlineMs: 5_000, notAfter: new Date(w.clock.now() + 60_000).toISOString() });

test('a call is prepared only for the very resource and value that were approved', async () => {
  const consumer = (w: StateWorld, change: Value = {}): DispatchRequest => request(w, 'state.configure/queue-consumer', REFS.consumer, consumerValue(change));
  const create = (w: StateWorld, change: Value = {}): DispatchRequest => request(w, 'state.create/kv', REFS.newKv, { title: 'dev-lab-flags', ...change });
  const cases: [string, 'accepted' | 'not-sent', (w: StateWorld) => DispatchRequest][] = [
    ['a creation', 'accepted', create], ['a consumer', 'accepted', consumer], ['a deletion', 'accepted', (w) => request(w, 'state.delete/kv', REFS.kv, null)],
    ['production', 'not-sent', (w) => ({ ...create(w), environment: 'production' })], ['another name', 'not-sent', (w) => create(w, { title: 'other' })],
    ['a handle that has a resource', 'not-sent', (w) => { w.ids.set(REFS.newKv, { id: 'x', by: 'inventory', createdAt: null, fixed: { jurisdiction: null, locationHint: null } }); return create(w); }],
    ['another queue', 'not-sent', (w) => consumer(w, { queueRef: REFS.dead })],
    ['a renamed dead letter queue', 'not-sent', (w) => { w.lab.edit(id(w, REFS.dead), { queue_name: 'renamed' }); return consumer(w); }],
    ['a dead letter queue that is gone', 'not-sent', (w) => { w.lab.drop(id(w, REFS.dead)); return consumer(w); }],
    // The simulated Cloudflare has one account, so the foreign queue is found and only the handle tells.
    ['a dead letter queue of another account', 'not-sent', (w) => { const { find } = w.statePorts.directory; let n = 0; Object.assign(w.statePorts.directory, { find: async (r: string) => { const e = await find(r); return e && r === REFS.dead && n++ === 0 ? new Proxy(e, { get: (o, k) => (k === 'accountId' && ++n > 2 ? 'ac00000000000000000000000000de02' : Reflect.get(o, k) as unknown) }) : e; } }); return consumer(w); }],
    ['a deletion with a value', 'not-sent', (w) => request(w, 'state.delete/kv', REFS.kv, { title: 'dev-lab-cache' })],
  ];
  for (const [name, kind, make] of cases) {
    const w = new StateWorld();
    const r = await w.adapter.dispatch(make(w));
    assert.deepEqual([r.kind, w.lab.writes], [kind, kind === 'accepted' ? 1 : 0], name);
  }
  // An adapter that nobody marked as simulated never deletes.
  const w = new StateWorld();
  const { deletion: _d, ...ports } = w.statePorts;
  assert.equal((await new StateAdapter(ports).dispatch(request(w, 'state.delete/kv', REFS.kv, null))).kind, 'not-sent');
  assert.equal(w.lab.writes, 0);
});

test('a consumer is read only through a queue of the same account', async () => {
  const w = new StateWorld();
  entry(w, REFS.consumer, { accountId: ACCOUNT.replace('01', '02') });
  await assert.rejects(w.adapter.read(REFS.consumer, 'queue.consumer'), /another account/);
  assert.equal(w.lab.log.length, 0);
});

test('a consumer of a queue whose creation is still open is not called absent', async () => {
  const w = new StateWorld();
  assert.equal((await w.adapter.read(REFS.newConsumer, 'queue.consumer')).state, 'absent');
  w.begun.set(REFS.newQueue, 'x');
  const s = await w.adapter.read(REFS.newConsumer, 'queue.consumer');
  assert.deepEqual([s.state, s.complete], ['inaccessible', false]);
});

test('what the schema cannot say is named', async () => {
  const cases: [string, 'queue.consumer' | 'd1.database', object, string[]][] = [
    [REFS.consumer, 'queue.consumer', { type: 'http_pull' }, ['/type']], [REFS.consumer, 'queue.consumer', { settings: { ...CONSUMER.settings, max_wait_time_ms: 1_500 } }, ['/maxBatchTimeoutSeconds']],
    [REFS.db, 'd1.database', { jurisdiction: 'eu' }, ['/jurisdiction']], [REFS.db, 'd1.database', { jurisdiction: 'default' }, []],
  ];
  for (const [ref, kind, change, fields] of cases) { const w = new StateWorld(); w.lab.edit(id(w, ref), change as never); assert.deepEqual((await w.adapter.read(ref, kind)).unknownFields, fields); }
});

test('a set is checked for missing recipes too', async () => {
  const w = new StateWorld();
  await assert.rejects(planStates([await w.ask('create', REFS.newBucket, { name: 'dev-lab-more', jurisdiction: 'eu' })], w.ctx), refuses('VARIANT_UNAVAILABLE'));
});

test('the last look before a deletion needs a full graph, no users and proven emptiness', async () => {
  const w = new StateWorld();
  const plan = { action: 'delete', target: { ref: REFS.kv, kind: 'kv.namespace' }, dependencies: [] } as unknown as ChangePlan;
  const look = (complete: boolean, refs: string[], empty: boolean | null): Promise<string | null> =>
    stateGuard(plan, { ...w.ctx,  graph: { dependents: async (r) => ({ complete, refs: r === REFS.kv ? refs : [] }) }, adapter: { empty: async () => empty } as unknown as StateAdapter })();
  assert.deepEqual([await look(true, [], true), await look(false, [], true), await look(true, [REFS.jobs], true), await look(true, [], null), await look(true, [], false)], [null, 'IMPACT_UNKNOWN', 'DEPENDENTS_EXIST', 'CONTENTS_UNKNOWN', 'NOT_EMPTY']);
});

test('a recognition belongs to one plan', async () => {
  const w = new StateWorld();
  const make = async (ref: string, value: Value): Promise<ChangePlan> => planState(await w.ask('create', ref, value), w.ctx);
  const plan = await make(REFS.newKv, { title: 'dev-lab-flags' });
  w.lab.faults.push({ fault: 'timeout-after' });
  const { applyState } = await import('../../../../src/cloudflare/changes/state-changes/index.ts');
  const r = await applyState(plan, w.approve(plan), Q, w.ctx);
  assert.equal(r.status, 'unknown');
  const there = await w.adapter.candidate(REFS.newKv);
  const other = { ...plan, ref: 'ref_plan-of-others-01' };
  await assert.rejects(recognize(w.recognize(REFS.newKv, r.entryRef ?? '', there?.id ?? ''), other, w.ctx), refuses('NOT_OPEN'));
});

test('a set does not go on after a change that failed', async () => {
  const w = new StateWorld();
  // Two changes that do not depend on each other, so only the order of the set holds the second one back.
  const set = await planStates([await w.ask('create', REFS.newKv, { title: 'dev-lab-flags' }), await w.ask('create', REFS.newDb, { name: 'dev-lab-extra' })], w.ctx);
  w.lab.faults.push({ fault: { status: 403 } });
  const r = await applyStates(set, Object.fromEntries(set.plans.map((p) => [p.ref, w.approve(p)])), Q, w.ctx);
  assert.deepEqual([r.status, r.members.map((m) => m.outcome), w.lab.writes], ['failed', ['failed', 'not-started'], 1]);
});
