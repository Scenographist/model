import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { validate } from '../../../../src/core/json-schema.ts';
import { Refusal } from '../../../../src/core/refusal.ts';
import { compileCatalog, resolveCall } from '../../../../src/cloudflare/architecture/catalog/index.ts';
import { QUIET_MS, iso, observe, type Action, type ChangePlan, type Value } from '../../../../src/cloudflare/changes/planner/index.ts';
import { applyState, applyStates, impactOf, planState, planStates, recognize, setReceipt, stateChangesFragment, stateConfigure, stateCreate, variantProblems } from '../../../../src/cloudflare/changes/state-changes/index.ts';
import { contracts, SET_RECEIPT_SCHEMA } from '../../../../src/cloudflare/changes/state-changes/contracts.ts';
import { CONSUMER, consumerValue, REFS, SECRET, StateWorld, type LabFault } from '../../../../src/cloudflare/changes/state-changes/testing.ts';

const Q = { requestId: '00000000-0000-4000-8000-000000000001' };
const refuses = (code: string) => (e: unknown): boolean => { assert.ok(e instanceof Refusal, String(e)); assert.equal(e.code, code, e.message); return true; };
const QUEUE: Value = { deliveryDelaySeconds: 0, messageRetentionSeconds: 345_600 };
const CREATE: readonly [string, Value][] = [
  [REFS.newDb, { name: 'dev-lab-extra' }], [REFS.newBucket, { name: 'dev-lab-more' }], [REFS.newKv, { title: 'dev-lab-flags' }], [REFS.newQueue, { name: 'dev-lab-mail' }],
];
const CHANGE: readonly [string, Value][] = [[REFS.db, { name: 'dev-lab-db', readReplication: 'auto' }], [REFS.jobs, { name: 'dev-lab-jobs', ...QUEUE, deliveryDelaySeconds: 30 }], [REFS.consumer, consumerValue({ maxRetries: 5 })]];
const planned = async (w: StateWorld, action: Action, ref: string, value: Value | null, extra = {}): Promise<ChangePlan> => planState(await w.ask(action, ref, value, extra), w.ctx);
const run = async (w: StateWorld, action: Action, ref: string, value: Value | null, extra = {}) => { const plan = await planned(w, action, ref, value, extra); return { plan, r: await applyState(plan, w.approve(plan), Q, w.ctx) }; };
/** A world in which test resources may be deleted, with a proven restore of one. */
const deletable = (ref: string): { w: StateWorld; extra: { recoveryRef: string } } => { const w = new StateWorld(); w.world.policyNow = { ...w.world.policyNow, destructive: true }; return { w, extra: { recoveryRef: w.world.addEvidence('restore-test', ref) } }; };

test('each creation and change is one call, and the result is read back', async () => {
  for (const [action, list] of [['create', CREATE], ['configure', CHANGE]] as const) for (const [ref, value] of list) {
    const w = new StateWorld();
    const { plan, r } = await run(w, action, ref, value);
    assert.deepEqual([r.status, w.lab.writes, w.lab.count()], ['ok', 1, 1], `${action} ${ref} ${r.code}`);
    const s = await w.snap(ref);
    assert.deepEqual([s.state, s.digest, s.unknownFields], ['present', plan.afterDigest, []]);
    assert.equal((await run(w, 'configure', ref, s.value).catch((e: Refusal) => ({ r: { code: e.code } }))).r.code, ref === REFS.newBucket || ref === REFS.newKv ? 'VARIANT_UNAVAILABLE' : 'NO_CHANGE');
    assert.equal(w.lab.writes, 1);
  }
});

test('every fault of a creation or change ends without a second effect', async () => {
  const faults: readonly [LabFault, string][] = [['timeout-before', 'unknown'], ['timeout-after', 'ok'], ['late', 'unknown'], ['delayed', 'pending'], ['garbage-after', 'unknown'], [{ status: 429 }, 'failed'], [{ status: 403 }, 'failed'], [{ status: 502 }, 'unknown']];
  for (const [action, list] of [['configure', CHANGE], ['create', CREATE]] as const) for (const [ref, value] of list) for (const [fault, status] of faults) {
    const w = new StateWorld();
    w.lab.faults.push({ fault });
    const { plan, r } = await run(w, action, ref, value);
    // A change shows by itself. A creation whose answer was lost does not say whose resource it is.
    const seen = action === 'create' ? { 'timeout-after': 'unknown', delayed: 'pending' }[String(fault)] ?? status : fault === 'garbage-after' ? 'ok' : status;
    assert.equal(r.status, seen, `${ref} ${JSON.stringify(fault)} ${r.code}`);
    const again = await applyState(plan, w.approve(plan), Q, w.ctx);
    assert.ok(['DUPLICATE', 'NO_CHANGE', 'STALE_STATE', 'NAME_TAKEN'].includes(again.code), again.code);
    w.clock.advance(120_000);
    if (r.entryRef) await observe(r.entryRef, plan, w.ctx).catch(() => null);
    assert.ok(w.lab.writes === 1 && w.lab.count() <= 1);
  }
});

test('nothing with the same name is ever adopted', async () => {
  for (const [ref, value] of CREATE) {
    const w = new StateWorld();
    const e = w.entries.get(ref);
    assert.ok(e);
    const name = { 'd1.database': 'name', 'r2.bucket': 'name', 'kv.namespace': 'title', queue: 'queue_name', 'queue.consumer': '' }[e.kind];
    // It is there before the plan, or comes between the plan and the write.
    const plan = await planned(w, 'create', ref, value);
    w.lab.seed(e.kind, { [name]: e.alias });
    assert.equal((await applyState(plan, w.approve(plan), Q, w.ctx)).code, 'NAME_TAKEN');
    await assert.rejects(planned(w, 'create', ref, value), refuses('NAME_TAKEN'));
    assert.deepEqual([w.lab.writes, w.ids.has(ref)], [0, false]);
  }
});

test('a creation without an answer is recognized by a person, not by its name', async () => {
  for (const [ref, value] of CREATE) {
    const w = new StateWorld();
    w.lab.faults.push({ fault: 'timeout-after' });
    const { plan, r } = await run(w, 'create', ref, value);
    assert.equal(r.status, 'unknown', r.code);
    const entry = String(r.entryRef);
    assert.equal((await observe(entry, plan, w.ctx)).status, 'unknown');
    assert.equal((await w.adapter.read(ref, plan.target.kind)).state, 'inaccessible');
    await assert.rejects(planned(w, 'create', ref, value), refuses('SNAPSHOT_INACCESSIBLE'));
    const there = await w.adapter.candidate(ref);
    assert.ok(there);
    const say = (change: object, id = there.id) => recognize(w.recognize(ref, entry, id, change), plan, w.ctx);
    await assert.rejects(say({ principalKind: 'model' }), refuses('APPROVER_NOT_HUMAN'));
    await assert.rejects(say({ principalKind: 'service' }), refuses('APPROVER_NOT_HUMAN'));
    await assert.rejects(say({ principalRef: w.ctx.actorRef }), refuses('APPROVER_NOT_HUMAN'));
    await assert.rejects(say({ at: '2020-01-01T00:00:00.000Z' }), refuses('NOT_OPEN'));
    await assert.rejects(say({ targetRef: REFS.db }), refuses('NOT_OPEN'));
    await assert.rejects(say({}, 'another'), refuses('OTHER_RESOURCE'));
    await assert.rejects(say({ resourceCreatedAt: there.createdAt }, 'another'), refuses('OTHER_RESOURCE'));
    assert.equal(w.ids.has(ref), false);
    const done = await say({});
    assert.deepEqual([done.status, w.ids.get(ref)?.by, w.lab.writes], ['ok', 'person', 1], done.code);
    await assert.rejects(say({}), refuses('NOT_OPEN'));
  }
});

test('an identifier that could not be stored leaves the outcome open', async () => {
  const w = new StateWorld();
  w.failIdentity = true;
  const { plan, r } = await run(w, 'create', REFS.newKv, { title: 'dev-lab-flags' });
  assert.equal(r.status, 'unknown');
  assert.equal((await applyState(plan, w.approve(plan), Q, w.ctx)).status, 'unknown');
  assert.equal(w.lab.count('kv.namespace'), 1);
});

test('a consumer keeps its queue and always has a known dead letter queue', async () => {
  const w = new StateWorld();
  for (const change of [{ deadLetterQueueRef: null }, { deadLetterQueueRef: 'dev-lab-dead' }, { maxRetries: 101 }]) await assert.rejects(planned(w, 'configure', REFS.consumer, consumerValue(change)), refuses('DESIRED_INVALID'));
  await assert.rejects(planned(w, 'configure', REFS.consumer, consumerValue({ url: 'https://evil.test' })), refuses('FORBIDDEN_URL'));
  await assert.rejects(planned(w, 'configure', REFS.consumer, consumerValue({ queueRef: REFS.newQueue })), (e) => e instanceof Refusal);
  await assert.rejects(planned(w, 'configure', REFS.consumer, consumerValue({ deadLetterQueueRef: 'ref_queue-of-nobody-01' })), refuses('DEPENDENCY_MISSING'));
  assert.equal(w.lab.writes, 0);

  // The queue disappears after the plan: Cloudflare would make a new, unowned one.
  const plan = await planned(w, 'configure', REFS.consumer, consumerValue({ maxRetries: 9 }));
  w.lab.drop(String(w.ids.get(REFS.dead)?.id));
  const r = await applyState(plan, w.approve(plan), Q, w.ctx);
  assert.ok(['DEPENDENCY_MISSING', 'STALE_STATE', 'UNREADABLE'].includes(r.code), r.code);
  assert.deepEqual([w.lab.writes, w.lab.items('queue').length], [0, 1]);
});

test('a consumer that someone changed, or that lost its dead letters, is not overwritten', async () => {
  const w = new StateWorld();
  const id = String(w.ids.get(REFS.consumer)?.id);
  const plan = await planned(w, 'configure', REFS.consumer, consumerValue({ maxRetries: 9 }));
  w.lab.edit(id, { settings: { ...CONSUMER.settings, batch_size: 7 } });
  assert.equal((await applyState(plan, w.approve(plan), Q, w.ctx)).code, 'STALE_STATE');
  for (const lost of [null, 'made-by-cloudflare']) {
    w.lab.edit(id, { dead_letter_queue: lost });
    const s = await w.adapter.read(REFS.consumer, 'queue.consumer');
    assert.deepEqual(s.unknownFields, ['/deadLetterQueueRef']);
    await assert.rejects(planned(w, 'configure', REFS.consumer, consumerValue({ maxRetries: 9 })), refuses('UNKNOWN_MANAGED_FIELD'));
  }
  assert.equal(w.lab.writes, 0);
});

test('dead letters never go in a circle', async () => {
  const w = new StateWorld();
  // dead -> jobs exists already, so jobs -> dead would close the circle.
  w.lab.seed('queue.consumer', { ...CONSUMER, dead_letter_queue: 'dev-lab-jobs' }, { parent: String(w.ids.get(REFS.dead)?.id) });
  assert.equal((await run(w, 'configure', REFS.consumer, consumerValue({ maxRetries: 9 }))).r.code, 'DLQ_LOOP');
  const self = new StateWorld();
  await assert.rejects(planned(self, 'configure', REFS.consumer, consumerValue({ deadLetterQueueRef: REFS.jobs })), refuses('DESIRED_INVALID'));
  assert.deepEqual([w.lab.writes, self.lab.writes], [0, 0]);
});

test('a queue change touches neither its consumer nor a paused state', async () => {
  const w = new StateWorld();
  const before = JSON.stringify(w.lab.items('queue.consumer'));
  const { r } = await run(w, 'configure', REFS.jobs, { name: 'dev-lab-jobs', ...QUEUE, deliveryDelaySeconds: 60 });
  assert.equal(r.status, 'ok');
  assert.equal(JSON.stringify(w.lab.items('queue.consumer')), before);
  assert.deepEqual(w.lab.log.find((l) => l.method === 'PATCH')?.body, { settings: { delivery_delay: 60, message_retention_period: 345_600 } });
  w.lab.edit(String(w.ids.get(REFS.jobs)?.id), { settings: { delivery_delay: 60, delivery_paused: true } });
  await assert.rejects(planned(w, 'configure', REFS.jobs, { name: 'dev-lab-jobs', ...QUEUE }), refuses('UNKNOWN_MANAGED_FIELD'));
});

const threeQueues = async (w: StateWorld) => planStates([
  await w.ask('create', REFS.newConsumer, { ...consumerValue(), queueRef: REFS.newQueue, deadLetterQueueRef: REFS.newDead }), await w.ask('create', REFS.newQueue, { name: 'dev-lab-mail', ...QUEUE }), await w.ask('create', REFS.newDead, { name: 'dev-lab-mail-dead', ...QUEUE }),
], w.ctx);

test('a queue, its dead letter queue and its consumer are made in the right order', async () => {
  const w = new StateWorld();
  const set = await threeQueues(w);
  assert.equal(set.plans.at(-1)?.target.ref, REFS.newConsumer);
  const grants = Object.fromEntries(set.plans.map((p) => [p.ref, w.approve(p)]));
  assert.equal((await setReceipt(set, w.ctx)).status, 'not-started');
  const r = await applyStates(set, grants, Q, w.ctx);
  assert.deepEqual([r.status, w.lab.writes], ['complete', 3], JSON.stringify(r.members));
  assert.equal((await applyStates(set, grants, Q, w.ctx)).status, 'complete');
  assert.equal(w.lab.writes, 3);
});

test('a consumer that fails leaves a receipt that says what is there, and can be resumed', async () => {
  for (const [fault, status] of [[{ status: 500 }, 'open'], [{ status: 403 }, 'partial'], ['timeout-before', 'open']] as const) {
    const w = new StateWorld();
    const set = await threeQueues(w);
    const grants = Object.fromEntries(set.plans.map((p) => [p.ref, w.approve(p)]));
    w.lab.faults.push({ fault, skip: 2 });
    const r = await applyStates(set, grants, Q, w.ctx);
    assert.deepEqual([r.status, r.members.map((m) => m.outcome).slice(0, 2)], [status, ['done', 'done']]);
    assert.deepEqual(validate(SET_RECEIPT_SCHEMA, r).errors, []);
    assert.equal(w.lab.items('queue').length, 4, 'what was made stays');
    w.clock.advance(QUIET_MS);
    const later = await applyStates(set, grants, Q, w.ctx);
    assert.deepEqual([later.status, w.lab.writes], ['partial', 3], 'looking again sends nothing');
    // The rest is one new plan with one new approval.
    const { r: rest } = await run(w, 'create', REFS.newConsumer, { ...consumerValue(), queueRef: REFS.newQueue, deadLetterQueueRef: REFS.newDead });
    assert.deepEqual([rest.status, w.lab.count('queue.consumer')], ['ok', 1], rest.code);
  }
});

test('a set stops where an approval is missing', async () => {
  const w = new StateWorld();
  const set = await threeQueues(w);
  const first = set.plans[0] as ChangePlan;
  assert.deepEqual([(await applyStates(set, { [first.ref]: w.approve(first) }, Q, w.ctx)).status, w.lab.writes], ['partial', 1]);
});

test('an empty test resource can be deleted in the simulator, once, with two people and a proven restore', async () => {
  const { w, extra } = deletable(REFS.kv);
  const plan = await planned(w, 'delete', REFS.kv, null, extra);
  assert.deepEqual([plan.risk, plan.approval.humans, plan.approval.independentConfirmation], ['X', 2, true]);
  const one = w.world.approve(plan, { approvals: [{ principalRef: 'ref_person-reviewer01', principalKind: 'human', at: iso(w.clock.now()) }] });
  assert.equal((await applyState(plan, one, Q, w.ctx)).code, 'APPROVALS_MISSING');
  assert.equal(w.lab.writes, 0);
  assert.equal((await applyState(plan, w.approve(plan), Q, w.ctx)).status, 'ok');
  assert.deepEqual(w.lab.log.filter((l) => l.method === 'DELETE').length, 1);
  assert.equal(w.lab.items('kv.namespace').length, 0);
});

test('every missing condition of a deletion stops it before the call', async () => {
  const cases: readonly [string, (w: StateWorld) => void, string][] = [
    ['not made for tests', (w) => { const e = w.entries.get(REFS.kv); if (e) w.entries.set(REFS.kv, { ...e, disposable: false }); }, 'NOT_DISPOSABLE'],
    ['not empty', (w) => { w.lab.drop(String(w.ids.get(REFS.kv)?.id)); const id = w.lab.seed('kv.namespace', { title: 'dev-lab-cache' }, { contents: 1 }); w.ids.set(REFS.kv, { id, by: 'inventory', createdAt: null, fixed: { jurisdiction: null, locationHint: null } }); }, 'NOT_EMPTY'],
  ];
  for (const [name, change, code] of cases) {
    const { w, extra } = deletable(REFS.kv);
    change(w);
    const plan = await planned(w, 'delete', REFS.kv, null, extra);
    assert.equal((await applyState(plan, w.approve(plan), Q, w.ctx)).code, code, name);
    assert.equal(w.lab.writes, 0);
  }
  const { w, extra } = deletable(REFS.kv);
  const plan = await planned(w, 'delete', REFS.kv, null, extra);
  w.users.set(REFS.kv, [REFS.consumer]);
  assert.ok(['DEPENDENTS_EXIST', 'STALE_STATE'].includes((await applyState(plan, w.approve(plan), Q, w.ctx)).code));
  await assert.rejects(planned(w, 'delete', REFS.kv, null, extra), refuses('DEPENDENTS_EXIST'));
  w.users.clear();
  w.graphComplete = false;
  await assert.rejects(planned(w, 'delete', REFS.kv, null, extra), refuses('SNAPSHOT_INCOMPLETE'));
  w.graphComplete = true;
  await assert.rejects(planned(w, 'delete', REFS.kv, null), refuses('RECOVERY_REQUIRED'));
  await assert.rejects(planned(w, 'delete', REFS.jobs, null, extra), refuses('VARIANT_UNAVAILABLE'));
  await assert.rejects(planStates([await w.ask('delete', REFS.kv, null, extra)], w.ctx), refuses('BULK_DELETION'));
  w.world.policyNow = { ...w.world.policyNow, destructive: false };
  await assert.rejects(planned(w, 'delete', REFS.kv, null, extra), refuses('DESTRUCTIVE_DISABLED'));
  assert.equal(w.lab.writes, 0);
});

test('the published catalogue has no deletion, so none can be planned from it', async () => {
  const { w, extra } = deletable(REFS.kv);
  await assert.rejects(planState(await w.ask('delete', REFS.kv, null, extra), { ...w.ctx, catalogue: w.published }), refuses('OPERATION_BLOCKED'));
});

test('impact is everything behind a resource, also in a circle', async () => {
  const users: Record<string, string[]> = { a: ['c', 'b'], b: ['d'], c: ['d', 'a'], d: [] };
  const graph = (complete: boolean) => ({ dependents: async (r: string) => ({ complete: complete || r !== 'd', refs: users[r] ?? [] }) });
  assert.deepEqual(await impactOf('a', graph(true)), { complete: true, levels: [['b', 'c'], ['d']] });
  assert.equal((await impactOf('a', graph(false))).complete, false);
  assert.equal((await impactOf('0', { dependents: async (r) => ({ complete: true, refs: [String(Number(r) + 1)] }) })).complete, false);
});

test('variants without a recipe are refused', async () => {
  assert.deepEqual(variantProblems('d1.database', 'create', { name: 'x', readReplication: 'auto' }), ['REPLICATION_IS_A_SECOND_CHANGE']);
  assert.deepEqual(variantProblems('r2.bucket', 'create', { name: 'x', jurisdiction: 'eu' }), ['VARIANT_UNAVAILABLE']);
  for (const [kind, action] of [['r2.bucket', 'configure'], ['queue', 'delete'], ['queue.consumer', 'delete'], ['d1.migrations', 'update'], ['do.namespace', 'update'], ['worker.secret', 'update'], ['kv.namespace', 'configure']] as const) assert.deepEqual(variantProblems(kind, action, null), ['VARIANT_UNAVAILABLE']);
  const w = new StateWorld();
  for (const value of [{ name: 'dev-lab-extra', sql: 'drop table x' }, { name: 'DROP TABLE x' }, { name: 'dev-lab-extra', jurisdiction: 'https://evil.test' }]) await assert.rejects(planned(w, 'create', REFS.newDb, value), (e) => e instanceof Refusal && ['DESIRED_INVALID', 'FORBIDDEN_SQL', 'FORBIDDEN_URL'].includes(e.code) && !String(e).includes('evil'));
  await assert.rejects(planned(w, 'create', REFS.newDb, { name: 'dev-lab-other' }), refuses('NAME_MISMATCH'));
  assert.equal(w.lab.writes, 0);
});

test('the adapter itself stays in isolated development and in its own recipes', async () => {
  const base = { requestId: Q.requestId, targetRef: REFS.kv, environment: 'development' as const, idempotencyDigest: 'a'.repeat(64), notAfter: '2999-01-01T00:00:00.000Z', deadlineMs: 5_000, value: null };
  for (const change of [{ environment: 'production' }, { environment: 'preview' }, { isolated: false }] as const) {
    const w = new StateWorld();
    const e = w.entries.get(REFS.newKv);
    assert.ok(e);
    w.entries.set(REFS.newKv, { ...e, ...change });
    await assert.rejects(w.adapter.read(REFS.newKv, 'kv.namespace'), /isolated development/);
    assert.equal((await w.adapter.dispatch({ ...base, targetRef: REFS.newKv, operationId: 'state.create/kv', value: { title: 'dev-lab-flags' } } as never)).kind, 'not-sent');
    assert.equal(w.lab.log.length, 0);
  }
  const w = new StateWorld();
  for (const operationId of ['state.delete/r2', 'worker.deploy/traffic', 'state.configure/kv']) assert.equal((await w.adapter.dispatch({ ...base, operationId } as never)).kind, 'not-sent');
  const e = w.entries.get(REFS.kv);
  assert.ok(e);
  w.entries.set(REFS.kv, { ...e, disposable: false });
  assert.equal((await w.adapter.dispatch({ ...base, operationId: 'state.delete/kv' } as never)).kind, 'not-sent');
  assert.equal(w.lab.writes, 0);
});

test('the tools take an approved plan and nothing else, and give no secret back', async () => {
  const catalog = compileCatalog([stateChangesFragment], { ungated: true });
  const cases = [[stateCreate, 'create', REFS.newDb, { name: 'dev-lab-extra' }, 'd1'], [stateCreate, 'create', REFS.newQueue, { name: 'dev-lab-mail', ...QUEUE }, 'queue'], [stateConfigure, 'configure', REFS.consumer, consumerValue({ maxRetries: 5 }), 'queue-consumer']] as const;
  for (const [tool, action, target, value, resource] of cases) {
    const w = new StateWorld();
    const ctx = { ...w.ctx, catalogue: w.published };
    const plan = await planState(await w.ask(action, target, value), ctx);
    const q = { v: 1, ...Q, target, resource, planRef: plan.ref, grantRef: w.approve(plan) };
    const call = resolveCall(catalog, `state.${action}`, q);
    const r = await tool(q, ctx);
    assert.deepEqual([r.status, w.lab.writes, validate(call.spec.outputSchema, r).errors], ['ok', 1, []], JSON.stringify(r));
    assert.equal((await tool(q, ctx)).status, 'ok');
    assert.equal(w.lab.writes, 1, 'the same call again only looks');
    await assert.rejects(tool({ ...q, sql: 'select 1' }, ctx), refuses('INVALID'));
    w.lab.faults.push({ fault: { status: 403 } });
    assert.ok(![...w.world.ledger.decisions, ...w.world.ledger.entries.values(), r].some((x) => JSON.stringify(x).includes(SECRET)));
  }
});

test('the contracts in the repository are the ones the code gives', () => {
  const dir = new URL('../../../../contracts/cloudflare/changes/state-changes/', import.meta.url);
  for (const [name, text] of Object.entries(contracts())) assert.equal(readFileSync(new URL(name, dir), 'utf8'), text, name);
  assert.deepEqual(readdirSync(dir).filter((f) => f !== 'reviewed.v1.json').sort(), Object.keys(contracts()).sort());
});
