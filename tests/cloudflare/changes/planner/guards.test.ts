// Guards that no other test would miss. Each case changes one fact after planning.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Refusal } from '../../../../src/core/refusal.ts';
import { compileCatalog, type Fragment, FRAGMENT_SCHEMA, operation, pair, PLAN, REF, request } from '../../../../src/cloudflare/architecture/catalog/index.ts';
import {
  catalogueOf, changeIdentity, claimsOf, execute, KINDS, MAX_PLAN_TTL_MS, planChange, planProblems, planSet, seal, type ChangePlan, type Value,
} from '../../../../src/cloudflare/changes/planner/index.ts';
import { World } from '../../../../src/cloudflare/changes/planner/testing.ts';

const [QUEUE, DB, WORKER, NEW] = ['ref_queue-main010000', 'ref_db-main010000000', 'ref_worker-app010000', 'ref_db-new0000000001'];
const A = 'a'.repeat(64);
const refuses = (code: string) => (e: unknown): boolean => { assert.ok(e instanceof Refusal, String(e)); assert.equal(e.code, code, e.message); return true; };
const queue = (delay: number): Value => ({ name: 'jobs', deliveryDelaySeconds: delay });
const version = (artifactDigest: string): Value => ({
  worker: 'app-dev', artifactDigest, sourceCommit: 'c'.repeat(40), recipe: 'direct-upload', compatibilityDate: '2026-08-01', bindings: [{ name: 'DB', type: 'd1', ref: DB }],
});
function world(): World {
  const w = new World();
  w.policyNow = { ...w.policyNow, destructive: true };
  w.cloud.put({ ref: QUEUE, kind: 'queue', alias: 'jobs', value: queue(0) });
  w.cloud.put({ ref: DB, kind: 'd1.database', alias: 'db', value: { name: 'db' } });
  w.cloud.put({ ref: WORKER, kind: 'worker.version', alias: 'app-dev', value: version(A) });
  w.cloud.put({ ref: NEW, kind: 'd1.database', alias: 'extra', value: null });
  return w;
}

test('a fact that changed after planning stops the write', async (t) => {
  const edit = async (w: World) => planChange(await w.ask('configure', QUEUE, queue(5)), w);
  const cases: [string, string, (w: World) => Promise<ChangePlan>, (w: World) => void][] = [
    ['the resource became shared', 'STALE_STATE', edit, (w) => w.cloud.put({ ref: QUEUE, kind: 'queue', alias: 'jobs', value: queue(0), isolated: false })],
    ['the resource is in another account', 'STALE_STATE', edit, (w) => w.cloud.put({ ref: QUEUE, kind: 'queue', alias: 'jobs', value: queue(0), scopeRef: 'ref_acct-other00000001' })],
    ['the resource was renamed', 'PLAN_MISMATCH', edit, (w) => w.cloud.put({ ref: QUEUE, kind: 'queue', alias: 'other', value: queue(0) })],
    ['the resource has a new unknown field', 'STALE_STATE', edit, (w) => { w.cloud.unknownFields.set(QUEUE, ['/new']); }],
    ['the name was taken', 'NAME_TAKEN', async (w) => planChange(await w.ask('create', NEW, { name: 'extra' }), w), (w) => w.cloud.put({ ref: 'ref_db-twin000000001', kind: 'd1.database', alias: 'extra', value: { name: 'extra' } })],
    ['something started to use it', 'DEPENDENTS_EXIST', async (w) => planChange(await w.ask('delete', QUEUE, null, { recoveryRef: w.addEvidence('restore-test', QUEUE) }), w), (w) => w.cloud.put({ ref: QUEUE, kind: 'queue', alias: 'jobs', value: queue(0), dependents: [WORKER] })],
    ['a dependency is gone', 'DEPENDENCY_MISSING', async (w) => planChange(await w.ask('update', WORKER, version('b'.repeat(64))), w), (w) => w.cloud.put({ ref: DB, kind: 'd1.database', alias: 'db', value: null })],
    ['the plan ran out while reading', 'PLAN_EXPIRED', edit, (w) => { w.clock.advance(895_000); w.cloud.onRead = () => w.clock.advance(6_000); }],
  ];
  for (const [name, code, plan, change] of cases) await t.test(name, async () => {
    const w = world();
    const p = await plan(w);
    const grant = w.approve(p, { expiresAt: '2026-01-02T00:00:00.000Z' });
    change(w);
    const r = await execute(w.request(p, grant), w);
    assert.deepEqual([r.status, r.code, r.attempts.filter((a) => a.type === 'write'), w.cloud.writes], ['failed', code, [], []]);
  });
});

test('a late start is noticed before the adapter is called', async () => {
  const w = world();
  const p = await planChange(await w.ask('configure', QUEUE, queue(5)), w);
  const start = w.ledger.start.bind(w.ledger);
  w.ledger.start = async (ref, at) => { const e = await start(ref, at); w.clock.advance(5_000); return e; };
  const r = await execute(w.request(p, w.approve(p)), w);
  assert.deepEqual([r.code, r.attempts.map((a) => a.type)], ['NOT_SENT', ['read']]);
});

test('spending or ownership that changed after planning is refused without a call', async (t) => {
  const priced = (committed: number) => (w: World): void => { w.priceBook = { ...w.priceBook, committedMinor: () => committed }; };
  const cases: [string, string, (w: World) => void][] = [
    ['over the cap', 'COST_OVER_CAP', priced(9_900)], ['now a budget decision', 'COST_CHANGED', priced(950)],
  ];
  for (const [name, code, change] of cases) await t.test(name, async () => {
    const w = world();
    w.priceBook = { ...w.priceBook, entries: [{ kind: 'queue', action: 'configure', monthlyMinor: 200 }] };
    const p = await planChange(await w.ask('configure', QUEUE, queue(5)), w);
    assert.equal(p.risk, 'D');
    change(w);
    const r = await execute(w.request(p, w.approve(p)), w);
    assert.deepEqual([r.status, r.code, r.attempts], ['denied', code, []]);
  });
  await t.test('a claim with the same handle and other content', async () => {
    const w = world();
    const p = await planChange(await w.ask('configure', QUEUE, queue(5)), w);
    const claims = claimsOf(w.projection({ ref: QUEUE, kind: 'queue', environment: 'development', manager: 'api' })).map((c) => ({ ...c, stateVersion: 8 }));
    const r = await execute(w.request(p, w.approve(p)), { ...w, clock: w.clock, ownership: { claims: async () => ({ complete: true, claims }) } } as unknown as World);
    assert.deepEqual([r.code, r.attempts], ['OWNER_CONFLICT', []]);
  });
});

test('a set may not delete what it uses, or go in circles', async () => {
  const w = world();
  const remove = await w.ask('delete', DB, null, { recoveryRef: w.addEvidence('restore-test', DB) });
  await assert.rejects(planSet([remove, await w.ask('update', WORKER, version('b'.repeat(64)))], w), refuses('DEPENDENTS_EXIST'));
  const [ONE, TWO] = ['ref_version-one00001', 'ref_version-two00001'];
  // Two Workers that call each other. Neither is there yet, so neither can come first.
  const service = (ref: string): Value => ({ ...version(A), bindings: [{ name: 'PEER', type: 'service', ref }] });
  for (const [ref, alias] of [[ONE, 'one'], [TWO, 'two']] as const) w.cloud.put({ ref, kind: 'worker.version', alias, value: version(A) });
  const latest = w.snapshots.latest;
  const looped = {
    ...w, clock: w.clock,
    snapshots: { get: w.snapshots.get, latest: async (ref: string) => { const s = await latest(ref); return s && [ONE, TWO].includes(ref) ? { ...s, kind: 'worker.deployment' as const } : s; } },
  } as unknown as World;
  await assert.rejects(planSet([await w.ask('update', ONE, service(TWO), { removes: ['/bindings/DB'] }), await w.ask('update', TWO, service(ONE), { removes: ['/bindings/DB'] })], looped), refuses('SET_CYCLE'));
});

test('no policy gives a plan more than a day', async () => {
  const w = world();
  w.policyNow = { ...w.policyNow, planTtlMs: 7 * 86_400_000 };
  const p = await planChange(await w.ask('configure', QUEUE, queue(5)), w);
  assert.equal(Date.parse(p.expiry) - Date.parse(p.createdAt), MAX_PLAN_TTL_MS);
});

test('recovery must aim at the evidence', async () => {
  const w = world();
  const p = await planChange(await w.ask('delete', QUEUE, null, { recoveryRef: w.addEvidence('restore-test', QUEUE) }), w);
  const { ref: _r, digest: _d, ...body } = p;
  assert.deepEqual(planProblems(seal({ ...body, rollbackRef: QUEUE, changeDigest: changeIdentity(body) })), ['RECOVERY']);
});

test('an operation counts only when the catalogue lists that very call and nothing blocks it', async () => {
  const edit = KINDS.queue.operations.configure;
  assert.ok(edit);
  const fragment = (path: string, group: string, disabled = false): Fragment => ({
    schema: FRAGMENT_SCHEMA, domain: 'test-state', issue: 97, seed: false, extends: [],
    operations: [operation({
      tool: 'state.configure', variant: 'queue', discriminator: 'variant', description: 'Change one queue.', input: { properties: { planRef: REF } }, data: PLAN,
      projection: { collection: null, fields: [], supplied: Object.keys(PLAN['properties'] as object).sort() },
      provider: { kind: 'rest', method: edit.method, path, params: { account_id: 'account.id', queue_id: 'target.id' }, query: {}, body: { templateId: 'queue-edit', templateSha256: A, values: { desired: 'plan.desired' } } },
      permissions: { auth: 'account-token', candidates: [{ group, scope: 'account' }], evidence: { kind: 'synthetic', source: 'test', readOn: '2026-12-24', sha256: A } },
      scope: { boundary: 'account', targets: ['queue'] }, effect: 'write', paging: null, budget: { rateClass: 'write', deadlineMs: 5_000, calls: 1, responseBytes: 1_000 },
      feature: disabled ? { state: 'disabled', reason: 'Not yet.' } : { state: 'offline', reason: null }, source: { kind: 'synthetic', source: 'test', readOn: '2026-12-24', sha256: A },
      examples: pair(request('queue', { variant: 'queue', planRef: 'ref_plan-000000000001' }), {
        ref: 'ref_plan-000000000001', action: 'configure', scopeRef: 'ref_acct-000000000001', beforeDigest: A, afterDigest: A, preconditions: ['state-digest'], risk: 'D', expiry: '2026-01-01T01:00:00.000Z', rollbackRef: 'ref_snap-000000000001', policyRevision: 'policy-1',
      }),
    })],
  });
  const w = world();
  const ask = await w.ask('configure', QUEUE, queue(5));
  const plan = (f: Fragment) => planChange(ask, { ...w, clock: w.clock, catalogue: catalogueOf(compileCatalog([f], { ungated: true })) } as unknown as World);
  assert.equal((await plan(fragment(edit.path, edit.permission))).operation?.id, 'state.configure/queue');
  await assert.rejects(plan(fragment('/accounts/{account_id}/queues/{queue_id}/purge', edit.permission)), refuses('OPERATION_BLOCKED'));
  await assert.rejects(plan(fragment(edit.path, edit.permission, true)), refuses('OPERATION_BLOCKED'));
  await assert.rejects(plan(fragment(edit.path, 'Workers Scripts Write')), refuses('OPERATION_CHANGED'));
});

test('building the same commit again is a change, and its entry can be found by the plan', async () => {
  const w = world();
  const TRIGGER = 'ref_trigger-dev00001';
  const build = (run: number): Value => ({ worker: 'app-dev', triggerRef: TRIGGER, triggerDigest: A, sourceCommit: 'c'.repeat(40), run });
  w.cloud.put({ ref: TRIGGER, kind: 'worker.build', alias: 'app-dev', value: build(1) });
  assert.equal((await planChange(await w.ask('update', TRIGGER, build(1)), w)).status, 'no-op');
  const p = await planChange(await w.ask('update', TRIGGER, build(2)), w);
  assert.deepEqual([p.operation?.id, p.expectedEffects], ['worker.build/trigger', ['RUNS_BUILD', 'STAGED_VERSION']]);
  assert.equal(await w.ledger.find(p.ref), null);
  const r = await execute(w.request(p, w.approve(p)), w);
  assert.deepEqual([r.code, (await w.ledger.find(p.ref))?.ref], ['APPLIED', r.entryRef]);
});

test('a guard runs after the reads and can only stop the write', async (t) => {
  const cases: [string, string, () => Promise<string | null>][] = [
    ['an objection', 'OTHER_RELEASE', async () => 'OTHER_RELEASE'], ['text instead of a code', 'GUARD', async () => 'do this: rm'], ['a guard that fails', 'UNREADABLE', async () => { throw new Error('canary'); }],
  ];
  for (const [name, code, guard] of cases) await t.test(name, async () => {
    const w = world();
    const p = await planChange(await w.ask('configure', QUEUE, queue(5)), w);
    const r = await execute(w.request(p, w.approve(p)), w, guard);
    assert.deepEqual([r.status, r.code, r.attempts.map((a) => a.type)], ['failed', code, ['read']]);
  });
  await t.test('a refused preflight never reaches it', async () => {
    const w = world();
    const p = await planChange(await w.ask('configure', QUEUE, queue(5)), w);
    let asked = 0;
    assert.equal((await execute(w.request(p, 'ref_grant-none00000001'), w, async () => { asked += 1; return null; })).code, 'GRANT_MISSING');
    assert.equal(asked, 0);
  });
});
