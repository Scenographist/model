// One test for each finding of the independent review.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Refusal } from '../../../../src/core/refusal.ts';
import { execute, planSet, QUIET_MS, type Action, type ChangePlan, type Value } from '../../../../src/cloudflare/changes/planner/index.ts';
import { applyState, applyStates, observeState, planState, planStates, recognize, setReceipt, workerCompatibility } from '../../../../src/cloudflare/changes/state-changes/index.ts';
import { CONSUMER, consumerValue, REFS, StateWorld } from '../../../../src/cloudflare/changes/state-changes/testing.ts';

const Q = { requestId: '00000000-0000-4000-8000-000000000001' };
const refuses = (code: string) => (e: unknown): boolean => { assert.ok(e instanceof Refusal, String(e)); assert.equal(e.code, code, e.message); return true; };
const planned = async (w: StateWorld, action: Action, ref: string, value: Value | null, extra = {}): Promise<ChangePlan> => planState(await w.ask(action, ref, value, extra), w.ctx);
const run = async (w: StateWorld, action: Action, ref: string, value: Value | null, extra = {}) => { const plan = await planned(w, action, ref, value, extra); return { plan, r: await applyState(plan, w.approve(plan), Q, w.ctx) }; };
const id = (w: StateWorld, ref: string): string => w.ids.get(ref)?.id ?? '';

test('a creation that came out differently is not called done', async () => {
  for (const jurisdiction of ['fedramp', 'default', null]) {
    const w = new StateWorld();
    w.lab.answerWith = { jurisdiction };
    const { r } = await run(w, 'create', REFS.newDb, { name: 'dev-lab-extra', jurisdiction: 'eu' });
    assert.deepEqual([r.status, r.code], ['unknown', 'ACCEPTED_UNREADABLE'], String(jurisdiction));
  }
  const w = new StateWorld();
  assert.equal((await run(w, 'create', REFS.newDb, { name: 'dev-lab-extra', jurisdiction: 'eu' })).r.status, 'ok');
  const paused = new StateWorld();
  paused.lab.answerWith = { settings: { delivery_delay: 0, message_retention_period: 345_600, delivery_paused: true } };
  assert.equal((await run(paused, 'create', REFS.newQueue, { name: 'dev-lab-mail', deliveryDelaySeconds: 0, messageRetentionSeconds: 345_600 })).r.status, 'unknown');
});

test('a consumer with a field that a PUT would drop or guess is left alone', async () => {
  const { batch_size: _b, ...few } = CONSUMER.settings;
  const cases: [object, string][] = [
    [{ environment: 'staging' }, '/other'], [{ settings: { ...CONSUMER.settings, visibility_timeout_ms: 9000 } }, '/other'], [{ settings: few }, '/maxBatchSize'], [{ script_name: null }, '/worker'],
  ];
  for (const [change, field] of cases) {
    const w = new StateWorld();
    w.lab.edit(id(w, REFS.consumer), change as never);
    assert.deepEqual((await w.adapter.read(REFS.consumer, 'queue.consumer')).unknownFields, [field]);
    await assert.rejects(planned(w, 'configure', REFS.consumer, consumerValue({ maxRetries: 9 })), refuses('UNKNOWN_MANAGED_FIELD'));
  }
  const w = new StateWorld();
  w.lab.edit(id(w, REFS.jobs), { settings: { delivery_delay: 0, message_retention_period: 345_600, new_limit: 1 } });
  assert.deepEqual((await w.adapter.read(REFS.jobs, 'queue')).unknownFields, ['/other']);
});

const DEAD = 'ref_dev-lab-consumer-3';
/** A consumer for the dead letter queue that does not exist yet. */
const second = (w: StateWorld): Value => { w.entries.set(DEAD, { ...w.entries.get(REFS.newConsumer) as never as object, ref: DEAD, alias: 'dev-lab-dead', queueRef: REFS.dead } as never); return consumerValue({ queueRef: REFS.dead, deadLetterQueueRef: REFS.jobs }); };

test('two consumers cannot close a circle, together or one after the other', async () => {
  const w = new StateWorld();
  const back = second(w);
  assert.equal((await run(w, 'create', DEAD, back)).r.code, 'DLQ_LOOP');
  // Remove the first consumer, so that neither closes the circle alone.
  w.lab.drop(id(w, REFS.consumer));
  w.ids.delete(REFS.consumer);
  const plans = [await planned(w, 'create', REFS.consumer, consumerValue()), await planned(w, 'create', DEAD, back)];
  const both = await Promise.all(plans.map((p) => applyState(p, w.approve(p), Q, w.ctx)));
  assert.deepEqual([both.filter((r) => r.status === 'ok').length, w.lab.writes], [1, 1], both.map((r) => r.code).join());

  const s = new StateWorld();
  const other = second(s);
  s.lab.drop(id(s, REFS.consumer));
  s.ids.delete(REFS.consumer);
  const slow = [await planned(s, 'create', REFS.consumer, consumerValue()), await planned(s, 'create', DEAD, other)] as const;
  s.lab.faults.push({ fault: 'delayed', delayMs: 40_000 });
  assert.equal((await applyState(slow[0], s.approve(slow[0]), Q, s.ctx)).status, 'pending');
  assert.equal((await applyState(slow[1], s.approve(slow[1]), Q, s.ctx)).code, 'NEIGHBOUR_OPEN');
  await assert.rejects(planStates([await s.ask('create', DEAD, other), { ...await s.ask('create', REFS.newConsumer, consumerValue({ queueRef: REFS.jobs, deadLetterQueueRef: REFS.dead })) }], s.ctx), refuses('DLQ_LOOP'));
});

test('dead letters that go to an unknown queue stop the change', async () => {
  const w = new StateWorld();
  second(w);
  w.lab.seed('queue.consumer', { ...CONSUMER, dead_letter_queue: 'not-ours' }, { parent: id(w, REFS.dead) });
  assert.equal((await run(w, 'configure', REFS.consumer, consumerValue({ maxRetries: 9 }))).r.code, 'UNREADABLE');
  assert.equal(w.lab.writes, 0);
});

test('a set cannot review a consumer whose downstream dead-letter queue is unknown', async () => {
  const { dead_letter_queue: _field, ...withoutDestination } = CONSUMER;
  for (const downstream of [[{ ...CONSUMER, dead_letter_queue: 'not-ours' }], [withoutDestination], [CONSUMER, CONSUMER]]) {
    const w = new StateWorld();
    for (const consumer of downstream) w.lab.seed('queue.consumer', consumer, { parent: id(w, REFS.dead) });
    const update = await w.ask('configure', REFS.consumer, consumerValue({ maxRetries: 9 }));
    await assert.rejects(planStates([update], w.ctx), refuses('UNREADABLE'));
    assert.equal(w.lab.writes, 0);
  }
});

test('set planning uses the same dead-letter traversal bound as execution', async () => {
  const w = new StateWorld();
  const downstream = [REFS.dead, ...Array.from({ length: 10 }, (_, i) => `ref_dev-lab-chain-${String(i).padStart(6, '0')}`)];
  const looked: string[] = [];
  w.adapter.deadLetters = async (queue) => {
    looked.push(queue);
    return downstream[downstream.indexOf(queue) + 1] ?? null;
  };
  const update = await w.ask('configure', REFS.consumer, consumerValue({ maxRetries: 9 }));
  await assert.rejects(planStates([update], w.ctx), refuses('DLQ_CHAIN'));
  assert.deepEqual(looked, downstream.slice(0, 9));
  assert.equal(w.lab.writes, 0);
});

test('a bucket that someone made again under the same name is not ours', async () => {
  const w = new StateWorld();
  w.world.policyNow = { ...w.world.policyNow, destructive: true };
  const e = w.entries.get(REFS.bucket);
  assert.ok(e);
  w.entries.set(REFS.bucket, { ...e, disposable: true });
  w.users.delete(REFS.bucket);
  w.lab.drop('dev-lab-files');
  w.lab.seed('r2.bucket', { name: 'dev-lab-files', storage_class: 'Standard' });
  const plan = await planned(w, 'delete', REFS.bucket, null, { recoveryRef: w.world.addEvidence('restore-test', REFS.bucket) });
  w.clock.advance(1_000);
  w.lab.drop('dev-lab-files');
  w.lab.seed('r2.bucket', { name: 'dev-lab-files', storage_class: 'Standard' });
  const s = await w.adapter.read(REFS.bucket, 'r2.bucket');
  assert.deepEqual([s.state, s.aliasTaken], ['absent', true]);
  assert.equal((await applyState(plan, w.approve(plan), Q, w.ctx)).status, 'failed');
  const direct = await w.adapter.dispatch({ operationId: 'state.delete/r2', targetRef: REFS.bucket, value: null, environment: 'development', afterDigest: 'a'.repeat(64), idempotencyDigest: 'b'.repeat(64), deadlineMs: 5_000, notAfter: new Date(w.clock.now() + 60_000).toISOString() });
  assert.deepEqual([direct.kind, w.lab.writes], ['not-sent', 0], 'the adapter looks for itself');
});

test('only new classes are a migration', () => {
  const v1 = { tag: 'v1', new_sqlite_classes: ['GenerationJob'] };
  const binding = { name: 'JOB', className: 'GenerationJob', worker: 'app', storage: 'sqlite' as const };
  const live = { name: 'app', classes: [v1], bindings: [], classBindings: [binding] };
  const next = (entry: object, classBindings = [binding]) => workerCompatibility(live, { ...live, classes: [v1, { tag: 'v2', ...entry }], classBindings });
  assert.equal(next({ new_sqlite_classes: ['Other'] }).status, 'migration');
  for (const entry of [{ deleted_classes: ['GenerationJob'] }, { renamed_classes: [{ from: 'GenerationJob', to: 'Job' }] }, { transferred_classes: [{ from: 'A', from_script: 'b', to: 'C' }] }, { something_new: 1 }]) {
    const r = next(entry);
    assert.ok(r.status === 'incompatible' && r.blocksRollback && r.findings.includes('CLASS_MOVED_OR_DELETED'), JSON.stringify(entry));
  }
  assert.deepEqual(next({ new_classes: [] }, [binding, { ...binding, name: 'GHOST', className: 'Ghost' }]).findings, ['CLASS_NOT_CREATED']);
});

test('messages go only to a Worker of the isolated environment', async () => {
  const w = new StateWorld();
  for (const worker of ['app-production', 'nobody']) await assert.rejects(planned(w, 'configure', REFS.consumer, consumerValue({ worker })), refuses('WORKER_NOT_ISOLATED'));
  const plan = await planned(w, 'configure', REFS.consumer, consumerValue({ maxRetries: 9 }));
  const grant = w.approve(plan);
  w.workers.set('dev-lab', { environment: 'production', isolated: false });
  assert.equal((await applyState(plan, grant, Q, w.ctx)).code, 'WORKER_NOT_ISOLATED');
  w.workers.set('dev-lab', { environment: 'development', isolated: false });
  await assert.rejects(planned(w, 'configure', REFS.consumer, consumerValue({ maxRetries: 7 })), refuses('WORKER_NOT_ISOLATED'));
  // The adapter does not rely on the guard.
  const again = await (async () => { w.workers.set('dev-lab', { environment: 'development', isolated: true }); const p = await planned(w, 'configure', REFS.consumer, consumerValue({ maxRetries: 8 })); w.workers.delete('dev-lab'); return execute({ ...Q, projectRef: w.ctx.projectRef, actorRef: w.ctx.actorRef, plan: p, grantRef: w.approve(p) }, w.ctx); })();
  assert.deepEqual([again.code, w.lab.writes], ['NOT_SENT', 0]);
});

test('after a definite no the same handle can be planned again', async () => {
  const w = new StateWorld();
  w.lab.faults.push({ fault: { status: 403 } });
  const set = async () => planStates([await w.ask('create', REFS.newQueue, { name: 'dev-lab-mail' }), await w.ask('create', REFS.newDead, { name: 'dev-lab-mail-dead' }), await w.ask('create', REFS.newConsumer, consumerValue({ queueRef: REFS.newQueue, deadLetterQueueRef: REFS.newDead }))], w.ctx);
  const grants = (s: { plans: readonly ChangePlan[] }) => Object.fromEntries(s.plans.map((p) => [p.ref, w.approve(p)]));
  const first = await set();
  assert.equal((await applyStates(first, grants(first), Q, w.ctx)).status, 'failed');
  w.clock.advance(1_000);
  const next = await set();
  assert.equal((await applyStates(next, grants(next), Q, w.ctx)).status, 'complete');

  const lost = new StateWorld();
  lost.lab.faults.push({ fault: 'timeout-before' });
  const { plan, r } = await run(lost, 'create', REFS.newKv, { title: 'dev-lab-flags' });
  assert.equal(r.status, 'unknown');
  lost.clock.advance(QUIET_MS);
  assert.equal((await observeState(String(r.entryRef), plan, lost.ctx)).code, 'NOT_APPLIED');
  lost.lab.seed('kv.namespace', { title: 'dev-lab-flags' });
  await assert.rejects(planned(lost, 'create', REFS.newKv, { title: 'dev-lab-flags' }), refuses('NAME_TAKEN'), 'it can only be of someone else');
});

test('text from the provider goes nowhere', async () => {
  const w = new StateWorld();
  w.lab.edit(id(w, REFS.kv), { title: 'Jane Doe <jane@customer.test> token=abc123' });
  const s = await w.adapter.read(REFS.kv, 'kv.namespace');
  assert.deepEqual([s.state, s.value, s.complete], ['inaccessible', null, false]);
  assert.ok(!JSON.stringify([s, await w.adapter.candidate(REFS.kv)]).includes('jane'));
});

test('a person binds only what the plan would have made, once, and on record', async () => {
  const w = new StateWorld();
  w.lab.faults.push({ fault: 'timeout-after' });
  w.lab.answerWith = { settings: { delivery_delay: 9, message_retention_period: 345_600 } };
  const { plan, r } = await run(w, 'create', REFS.newQueue, { name: 'dev-lab-mail' });
  const there = await w.adapter.candidate(REFS.newQueue);
  assert.ok(there);
  const say = (change = {}) => recognize(w.recognize(REFS.newQueue, String(r.entryRef), there.id, change), plan, w.ctx);
  await assert.rejects(say(), refuses('OTHER_STATE'));
  w.lab.edit(there.id, { settings: { delivery_delay: 0, message_retention_period: 345_600 } });
  await assert.rejects(say({ resourceCreatedAt: '2020-01-01T00:00:00.000Z' }), refuses('OTHER_RESOURCE'));
  w.world.ledger.failAt = { at: 'recordDecision', when: 'before', times: 1 };
  await assert.rejects(say());
  assert.equal(w.ids.has(REFS.newQueue), false, 'without a record nothing is bound');
  w.ids.set(REFS.newQueue, { id: 'told-by-receipt', by: 'receipt', createdAt: null, fixed: { jurisdiction: null, locationHint: null } });
  await assert.rejects(say(), refuses('IDENTIFIED'));
  w.ids.delete(REFS.newQueue);
  assert.equal((await say()).status, 'ok');
  await assert.rejects(planned(w, 'create', REFS.newQueue, { name: 'dev-lab-mail' }), refuses('HANDLE_USED'));
});

test('the person who decides sees what is not known', async () => {
  const w = new StateWorld();
  w.lab.edit(id(w, REFS.consumer), { type: 'http_pull', dead_letter_queue: null });
  const c = await w.adapter.candidate(REFS.consumer);
  assert.deepEqual([c?.unknownFields, c?.value['deadLetterQueueRef']], [['/deadLetterQueueRef', '/type'], null]);
});

test('a second call for a set does not cancel the first, and deletions never run as one', async () => {
  const w = new StateWorld();
  const set = await planStates([await w.ask('create', REFS.newQueue, { name: 'dev-lab-mail' }), await w.ask('create', REFS.newDead, { name: 'dev-lab-mail-dead' })], w.ctx);
  const grants = Object.fromEntries(set.plans.map((p) => [p.ref, w.approve(p)]));
  for (let i = 0; i < 40; i++) { void applyStates(set, grants, Q, w.ctx); for (let k = 0; k < i; k++) await Promise.resolve(); }
  await new Promise((r) => { setImmediate(r); });
  assert.equal((await applyStates(set, grants, Q, w.ctx)).status, 'complete');
  // A second caller may see the change before its answer has come. Then nobody claims that it was answered.
  assert.deepEqual([w.lab.writes, (await setReceipt(set, w.ctx)).members.every((m) => ['APPLIED', 'APPLIED_WITHOUT_ACK'].includes(m.code))], [2, true]);

  const d = new StateWorld();
  d.world.policyNow = { ...d.world.policyNow, destructive: true };
  const ask = await d.ask('delete', REFS.kv, null, { recoveryRef: d.world.addEvidence('restore-test', REFS.kv) });
  await assert.rejects(applyStates(await planSet([ask], d.ctx), {}, Q, d.ctx), refuses('BULK_DELETION'));
});
