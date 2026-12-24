import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { digestJson } from '../../../../src/core/digest.ts';
import { validate } from '../../../../src/core/json-schema.ts';
import { Refusal } from '../../../../src/core/refusal.ts';
import { contracts } from '../../../../src/cloudflare/changes/planner/contracts.ts';
import {
  changePlan, changeValidate, claimsOf, diff, iso, KIND_NAMES, KINDS, maxRisk, normalize, planChange, planProblems, planSet, PLAN_OUTPUT_SCHEMA, renderPlan, riskOf, riskRank, scan, seal, stateDigest,
  VALIDATE_OUTPUT_SCHEMA, valueProblems, type ChangePlan, type Kind, type Value,
} from '../../../../src/cloudflare/changes/planner/index.ts';
import { World } from '../../../../src/cloudflare/changes/planner/testing.ts';

const A = 'a'.repeat(64);
const B = 'b'.repeat(64);
const COMMIT = 'c'.repeat(40);
const refuses = (code: string) => (e: unknown): boolean => { assert.ok(e instanceof Refusal, String(e)); assert.equal(e.code, code, e.message); return true; };

const version = (change: Value = {}): Value => ({
  worker: 'app-dev', artifactDigest: A, sourceCommit: COMMIT, recipe: 'direct-upload', compatibilityDate: '2026-08-01', compatibilityFlags: ['nodejs_compat'],
  bindings: [{ name: 'DB', type: 'd1', ref: 'db_main01' }, { name: 'BUCKET', type: 'r2', ref: 'bucket_main01' }], ...change,
});

function world(): World {
  const w = new World();
  w.cloud.put({ ref: 'db_main01', kind: 'd1.database', alias: 'app-dev-db', value: { name: 'app-dev-db' } });
  w.cloud.put({ ref: 'bucket_main01', kind: 'r2.bucket', alias: 'app-dev-files', value: { name: 'app-dev-files' } });
  w.cloud.put({ ref: 'worker_app01', kind: 'worker.version', alias: 'app-dev', value: version() });
  w.cloud.put({ ref: 'db_new001', kind: 'd1.database', alias: 'app-dev-extra', value: null });
  w.cloud.put({ ref: 'queue_main01', kind: 'queue', alias: 'app-dev-jobs', value: { name: 'app-dev-jobs' } });
  w.cloud.put({ ref: 'record_www01', kind: 'dns.record', alias: 'www.example.test', value: { zoneRef: 'zone_main01', name: 'www.example.test', type: 'A', content: '192.0.2.1' } });
  return w;
}

test('a changed upload gives a complete plan that passes its own check', async () => {
  const w = world();
  const plan = await planChange(await w.ask('update', 'worker_app01', version({ artifactDigest: B })), w);
  assert.deepEqual(planProblems(plan), []);
  assert.equal(plan.status, 'change');
  assert.deepEqual(plan.diff.map((c) => [c.path, c.change]), [['/artifactDigest', 'replace']]);
  assert.equal(plan.artifactDigest, B);
  assert.equal(plan.risk, 'D');
  assert.deepEqual(plan.approval, { risk: 'D', humans: 1, independentConfirmation: false, recoveryEvidence: false, singleUse: true });
  assert.equal(plan.operation?.permission, 'Workers Scripts Write');
  assert.equal(plan.dispatch, 'executor');
  assert.deepEqual(plan.dependencies.map((d) => d.ref).sort(), ['bucket_main01', 'db_main01']);
  assert.equal(w.cloud.reads.length + w.cloud.writes.length, 0, 'planning calls no provider');
});

test('equivalent desired states give the same plan', async () => {
  const w = world();
  const first = await planChange(await w.ask('update', 'worker_app01', version({ artifactDigest: B })), w);
  const same = Object.fromEntries(Object.entries({
    ...version({ artifactDigest: B }), migrationTag: null, triggerRef: null, compatibilityFlags: ['nodejs_compat'],
    bindings: [{ ref: 'bucket_main01', type: 'r2', name: 'BUCKET' }, { type: 'd1', name: 'DB', ref: 'db_main01' }],
  }).reverse());
  w.desiredDocs.set(first.desiredRef, { recoveryRef: null, removes: [], value: same, state: 'present', kind: 'worker.version', ref: first.desiredRef });
  const request = { action: 'update', kind: 'worker.version', targetRef: 'worker_app01', desiredRef: first.desiredRef, snapshotRef: w.observeNow('worker_app01'), ownerRef: first.owner.ref } as const;
  assert.deepEqual(await planChange(request, w), first);
  w.clock.advance(1000);
  const later = await planChange({ ...request, snapshotRef: w.observeNow('worker_app01') }, w);
  assert.notEqual(later.ref, first.ref);
  assert.equal(later.changeDigest, first.changeDigest);
});

test('an empty diff is a no-op that nobody can run', async () => {
  const w = world();
  const plan = await planChange(await w.ask('update', 'worker_app01', version()), w);
  assert.deepEqual([plan.status, plan.dispatch, plan.operation, plan.approval.humans, plan.diff.length], ['no-op', 'none', null, 0, 0]);
  assert.deepEqual(planProblems(plan), []);
});

test('an omitted binding is refused until its removal is named, and then needs a person', async () => {
  const w = world();
  const without = version({ bindings: [{ name: 'DB', type: 'd1', ref: 'db_main01' }] });
  await assert.rejects(planChange(await w.ask('update', 'worker_app01', without), w), refuses('OMITTED_FIELD'));
  const plan = await planChange(await w.ask('update', 'worker_app01', without, { removes: ['/bindings/BUCKET'] }), w);
  assert.equal(plan.risk, 'H');
  await assert.rejects(planChange(await w.ask('update', 'worker_app01', version({ artifactDigest: B }), { removes: ['/bindings/DB'] }), w), refuses('DESIRED_INVALID'));
});

test('snapshots that cannot be trusted are refused', async (t) => {
  const cases: [string, string, (w: World) => Promise<Parameters<typeof planChange>[0]>][] = [
    ['old', 'SNAPSHOT_STALE', async (w) => { const r = await w.ask('update', 'worker_app01', version({ artifactDigest: B })); w.clock.advance(300_001); return r; }],
    ['missing', 'SNAPSHOT_MISSING', async (w) => ({ ...await w.ask('update', 'worker_app01', version()), snapshotRef: 'snap_missing01' })],
    ['of another resource', 'SNAPSHOT_MISMATCH', async (w) => ({ ...await w.ask('update', 'worker_app01', version()), snapshotRef: w.observeNow('db_main01') })],
    ['inaccessible', 'SNAPSHOT_INACCESSIBLE', async (w) => { w.cloud.inaccessible.add('worker_app01'); return w.ask('update', 'worker_app01', version()); }],
    ['incomplete', 'SNAPSHOT_INCOMPLETE', async (w) => { const r = await w.ask('update', 'worker_app01', version()); w.addSnapshot({ ...w.cloud.snapshot('worker_app01'), ref: r.snapshotRef, complete: false }); return r; }],
    ['with an unknown managed field', 'UNKNOWN_MANAGED_FIELD', async (w) => { w.cloud.unknownFields.set('worker_app01', ['/tailConsumers']); return w.ask('update', 'worker_app01', version()); }],
    ['with a value outside the schema', 'UNKNOWN_MANAGED_FIELD', async (w) => { const r = await w.ask('update', 'worker_app01', version()); w.addSnapshot({ ...w.cloud.snapshot('worker_app01'), ref: r.snapshotRef, value: { ...version(), extra: 1 } }); return r; }],
    ['with a wrong digest', 'SNAPSHOT_MISMATCH', async (w) => { const r = await w.ask('update', 'worker_app01', version()); w.addSnapshot({ ...w.cloud.snapshot('worker_app01'), ref: r.snapshotRef, digest: A }); return r; }],
    ['from the future', 'SNAPSHOT_STALE', async (w) => { const r = await w.ask('update', 'worker_app01', version()); w.addSnapshot({ ...w.cloud.snapshot('worker_app01'), ref: r.snapshotRef, observedAt: iso(w.clock.now() + 1) }); return r; }],
  ];
  for (const [name, code, make] of cases) await t.test(name, async () => { const w = world(); await assert.rejects(planChange(await make(w), w), refuses(code)); });
});

test('ownership must be single, confirmed and complete', async (t) => {
  const resource = { ref: 'worker_app01', kind: 'worker.version', environment: 'development' } as const;
  const cases: [string, string, (w: World) => void][] = [
    ['Wrangler and Terraform', 'OWNER_CONFLICT', (w) => { w.projections.push(w.projection({ ...resource, manager: 'terraform' })); }],
    ['Wrangler and Pulumi on one field', 'OWNER_CONFLICT', (w) => { w.projections.push(w.projection({ ...resource, manager: 'pulumi' }, {}, ['/bindings/DB'])); }],
    ['two Wrangler files', 'OWNER_CONFLICT', (w) => { w.projections.push(w.projection({ ...resource, manager: 'wrangler' }, { stateRef: 'state_other001' })); }],
    ['an unread manager', 'OWNER_UNVERIFIED', (w) => { w.unreadManager = true; }],
    ['a second state without a version', 'OWNER_UNVERIFIED', (w) => { w.projections.push(w.projection({ ...resource, manager: 'terraform' }, { stateVersion: null })); }],
    ['a second state confirmed long ago', 'OWNER_UNVERIFIED', (w) => { w.projections.push(w.projection({ ...resource, manager: 'terraform' }, { verifiedAt: iso(w.clock.now() - 3_600_001) })); }],
    ['a second state never confirmed', 'OWNER_UNVERIFIED', (w) => { w.projections.push(w.projection({ ...resource, manager: 'terraform' }, { verifiedAt: null })); }],
  ];
  for (const [name, code, change] of cases) await t.test(name, async () => {
    const w = world();
    change(w);
    await assert.rejects(planChange(await w.ask('update', 'worker_app01', version({ artifactDigest: B })), w), refuses(code));
  });
  await t.test('nobody', async () => {
    const w = world();
    const r = await w.ask('update', 'worker_app01', version({ artifactDigest: B }));
    await assert.rejects(planChange(r, { ...w, clock: w.clock, ownership: { claims: async () => ({ complete: true, claims: [] }) } } as unknown as World), refuses('OWNER_UNVERIFIED'));
  });
  await t.test('another owner than the caller names', async () => {
    const w = world();
    await assert.rejects(planChange({ ...await w.ask('update', 'worker_app01', version({ artifactDigest: B })), ownerRef: 'owner_other001' }, w), refuses('OWNER_MISMATCH'));
  });
  await t.test('an owner of some fields only, or with an unapplied change', async () => {
    const w = world();
    const at = (fields: string[], pending: 'none' | 'update') => claimsOf({ ...w.projection({ ...resource, manager: 'wrangler' }, {}, fields), resources: [{ ref: 'worker_app01', kind: 'worker.version', fields, pending }] });
    const r = await w.ask('update', 'worker_app01', version({ artifactDigest: B }));
    for (const [claims, code] of [[at(['/bindings'], 'none'), 'OWNER_PARTIAL'], [at([''], 'update'), 'OWNER_PENDING']] as const) {
      const ctx = { ...w, clock: w.clock, ownership: { claims: async () => ({ complete: true, claims }) } } as unknown as World;
      await assert.rejects(planChange({ ...r, ownerRef: claims[0]?.ref ?? '' }, ctx), refuses(code));
    }
  });
});

test('a resource that Terraform or Pulumi manages gets a review packet, never an executor', async () => {
  for (const manager of ['terraform', 'pulumi'] as const) {
    const w = world();
    w.cloud.put({ ref: 'queue_main01', kind: 'queue', alias: 'app-dev-jobs', value: { name: 'app-dev-jobs' }, manager });
    const r = await w.ask('configure', 'queue_main01', { name: 'app-dev-jobs', deliveryDelaySeconds: 5 });
    const out = await changePlan({ v: 1, requestId: '00000000-0000-4000-8000-000000000001', target: r.targetRef, ...r }, w);
    assert.equal(out.status, 'ok');
    assert.equal(out.data?.plan.dispatch, 'review-only');
    assert.equal(out.data?.packet?.instruction, 'EDIT_IAC_SOURCE');
    assert.equal(out.data?.packet?.applied, false);
    assert.deepEqual(out.warnings, ['REVIEW_ONLY']);
    assert.deepEqual(validate(PLAN_OUTPUT_SCHEMA, out).errors, []);
  }
});

test('nothing is adopted: an existing resource or a taken name stops a creation', async () => {
  const w = world();
  await assert.rejects(planChange(await w.ask('create', 'db_main01', { name: 'app-dev-db' }), w), refuses('ALREADY_EXISTS'));
  w.cloud.put({ ref: 'db_same001', kind: 'd1.database', alias: 'app-dev-extra', value: { name: 'app-dev-extra' } });
  await assert.rejects(planChange(await w.ask('create', 'db_new001', { name: 'app-dev-extra' }), w), refuses('NAME_TAKEN'));
  await assert.rejects(planChange(await w.ask('configure', 'db_new001', { name: 'app-dev-extra' }), w), refuses('TARGET_ABSENT'));
});

test('a dependency must exist, be of the right kind and live in the same environment', async () => {
  const w = world();
  w.cloud.put({ ref: 'db_prod001', kind: 'd1.database', alias: 'app-db', value: { name: 'app-db' }, environment: 'production' });
  w.cloud.put({ ref: 'db_other01', kind: 'd1.database', alias: 'x-db', value: { name: 'x-db' }, scopeRef: 'acct_other0001' });
  const bound = (ref: string): Value => version({ bindings: [{ name: 'DB', type: 'd1', ref }, { name: 'BUCKET', type: 'r2', ref: 'bucket_main01' }] });
  for (const [ref, code] of [['db_prod001', 'DEPENDENCY_ENVIRONMENT'], ['db_other01', 'DEPENDENCY_ENVIRONMENT'], ['db_new001', 'DEPENDENCY_MISSING'], ['bucket_main01', 'DEPENDENCY_MISSING'], ['db_nobody1', 'DEPENDENCY_MISSING']] as const) {
    await assert.rejects(planChange(await w.ask('update', 'worker_app01', bound(ref)), w), refuses(code), ref);
  }
});

test('risk rises with environment, sharing, removal and deletion', async () => {
  const base = { kind: 'queue', action: 'configure', environment: 'development', isolated: true, changes: [] } as const;
  assert.equal(riskOf(base).risk, 'D');
  assert.equal(riskOf({ ...base, environment: 'preview' }).risk, 'H');
  assert.equal(riskOf({ ...base, environment: 'production' }).risk, 'H');
  assert.equal(riskOf({ ...base, isolated: false }).risk, 'H');
  assert.equal(riskOf({ ...base, changes: [{ path: '/messageRetentionSeconds', change: 'replace', before: '100', after: '60' }] }).risk, 'H');
  assert.equal(riskOf({ ...base, changes: [{ path: '/messageRetentionSeconds', change: 'replace', before: '60', after: '100' }] }).risk, 'D');
  for (const kind of KIND_NAMES) assert.equal(riskOf({ ...base, kind, action: 'delete' }).risk, 'X');
  for (const kind of ['dns.record', 'worker.route', 'zone.setting', 'waf.rule', 'access.policy', 'worker.settings', 'worker.secret', 'd1.migrations', 'do.namespace'] as const) {
    assert.equal(riskOf({ ...base, kind }).risk, 'H', `${kind} needs a person even in development`);
  }
});

test('splitting a change never lowers its class', async () => {
  const before = normalize('worker.version', version());
  const after = normalize('worker.version', version({ artifactDigest: B, migrationTag: 'v3', bindings: [{ name: 'DB', type: 'd1', ref: 'db_main01' }], compatibilityDate: '2026-09-01' }));
  const changes = diff(before, after, KINDS['worker.version'].keyed);
  assert.equal(changes.length, 4);
  const at = (part: typeof changes) => riskOf({ kind: 'worker.version', action: 'update', environment: 'development', isolated: true, changes: part }).risk;
  for (let mask = 0; mask < 1 << changes.length; mask++) {
    const left = changes.filter((_, i) => mask & (1 << i));
    const right = changes.filter((_, i) => !(mask & (1 << i)));
    assert.equal(maxRisk(at(left), at(right)), at(changes));
  }
  // In a set, the harmless part carries the class of the worst part.
  const w = world();
  const set = await planSet([
    await w.ask('configure', 'queue_main01', { name: 'app-dev-jobs', deliveryDelaySeconds: 5 }),
    await w.ask('update', 'record_www01', { zoneRef: 'zone_main01', name: 'www.example.test', type: 'A', content: '192.0.2.2' }),
  ], w);
  assert.deepEqual(set.plans.map((p) => p.risk), ['H', 'H']);
  for (const p of set.plans) assert.deepEqual(planProblems(p), []);
});

test('splitting a cost never avoids the budget', async () => {
  const w = world();
  w.priceBook = { ...w.priceBook, entries: [{ kind: 'queue', action: 'configure', monthlyMinor: 600 }] };
  w.cloud.put({ ref: 'queue_two001', kind: 'queue', alias: 'app-dev-two', value: { name: 'app-dev-two' } });
  const one = await w.ask('configure', 'queue_main01', { name: 'app-dev-jobs', deliveryDelaySeconds: 5 });
  const two = await w.ask('configure', 'queue_two001', { name: 'app-dev-two', deliveryDelaySeconds: 5 });
  assert.equal((await planChange(one, w)).risk, 'D');
  const set = await planSet([one, two], w);
  assert.deepEqual(set.plans.map((p) => [p.risk, p.riskReasons.includes('BUDGET')]), [['H', true], ['H', true]]);
  w.priceBook = { ...w.priceBook, committedMinor: () => 600 };
  assert.equal((await planChange(two, w)).risk, 'H', 'the second of two separate requests');
  w.priceBook = { ...w.priceBook, committedMinor: () => 9_500 };
  await assert.rejects(planChange(two, w), refuses('COST_OVER_CAP'));
});

test('an unknown cost is stated, and stops kinds that need a budget decision', async () => {
  const w = world();
  w.priceBook = { ...w.priceBook, entries: [] };
  const plan = await planChange(await w.ask('update', 'worker_app01', version({ artifactDigest: B })), w);
  assert.deepEqual(plan.estimatedCost, { status: 'unknown', reason: 'NO_PRICE' });
  assert.match(renderPlan(plan), /cost +UNKNOWN/);
  await assert.rejects(planChange(await w.ask('create', 'db_new001', { name: 'app-dev-extra' }), w), refuses('COST_UNKNOWN'));
});

test('deletion is off by default, needs evidence, no dependents, and two people', async () => {
  const w = world();
  await assert.rejects(planChange(await w.ask('delete', 'queue_main01', null), w), refuses('DESTRUCTIVE_DISABLED'));
  w.policyNow = { ...w.policyNow, destructive: true };
  await assert.rejects(planChange(await w.ask('delete', 'queue_main01', null), w), refuses('RECOVERY_REQUIRED'));
  const proof = w.addEvidence('restore-test', 'queue_main01');
  const plan = await planChange(await w.ask('delete', 'queue_main01', null, { recoveryRef: proof }), w);
  assert.deepEqual([plan.risk, plan.approval.humans, plan.approval.independentConfirmation, plan.approval.recoveryEvidence], ['X', 2, true, true]);
  assert.ok(plan.expectedEffects.includes('DATA_LOSS'));
  w.cloud.put({ ref: 'queue_main01', kind: 'queue', alias: 'app-dev-jobs', value: { name: 'app-dev-jobs' }, dependents: ['consumer_main01'] });
  await assert.rejects(planChange(await w.ask('delete', 'queue_main01', null, { recoveryRef: proof }), w), refuses('DEPENDENTS_EXIST'));
  await assert.rejects(planChange(await w.ask('delete', 'queue_main01', { name: 'app-dev-jobs' }), w), refuses('DESIRED_MISMATCH'));
});

test('a set orders creations before their users and refuses overlap, cycles and mixed environments', async () => {
  const w = world();
  w.cloud.put({ ref: 'queue_dlq001', kind: 'queue', alias: 'app-dev-dlq', value: null });
  w.cloud.put({ ref: 'aconsumer_main01', kind: 'queue.consumer', alias: 'app-dev-jobs', value: null });
  const consumer = await w.ask('create', 'aconsumer_main01', { queueRef: 'queue_main01', worker: 'app-dev', deadLetterQueueRef: 'queue_dlq001', maxRetries: 3, maxBatchSize: 5, maxBatchTimeoutSeconds: 5 });
  await assert.rejects(planChange(consumer, w), refuses('DEPENDENCY_MISSING'));
  const queue = await w.ask('create', 'queue_dlq001', { name: 'app-dev-dlq' });
  const set = await planSet([consumer, queue], w);
  assert.deepEqual(set.plans.map((p) => p.target.ref), ['queue_dlq001', 'aconsumer_main01']);
  assert.deepEqual(set.plans[1]?.dependencies.map((d) => d.state).sort(), ['planned', 'present']);
  assert.deepEqual((await planSet([queue, consumer], w)), set, 'the order of the requests does not matter');
  await assert.rejects(planSet([queue, queue], w), refuses('SET_OVERLAP'));
  await assert.rejects(planSet([], w), refuses('SET_SIZE'));
  w.cloud.put({ ref: 'queue_prod01', kind: 'queue', alias: 'app-jobs', value: { name: 'app-jobs' }, environment: 'production' });
  await assert.rejects(planSet([queue, await w.ask('configure', 'queue_prod01', { name: 'app-jobs', deliveryDelaySeconds: 1 })], w), refuses('SET_SCOPE'));
});

test('immutable fields, unsupported actions and blocked operations are refused', async () => {
  const w = world();
  await assert.rejects(planChange(await w.ask('configure', 'db_main01', { name: 'app-dev-db', jurisdiction: 'eu' }), w), refuses('REPLACEMENT_REFUSED'));
  await assert.rejects(planChange(await w.ask('rollback', 'db_main01', { name: 'app-dev-db' }), w), refuses('ACTION_UNSUPPORTED'));
  await assert.rejects(planChange({ ...await w.ask('update', 'worker_app01', version()), kind: 'account.token' as Kind }, w), refuses('KIND_UNKNOWN'));
  w.blocked.add('worker.version.upload');
  await assert.rejects(planChange(await w.ask('update', 'worker_app01', version({ artifactDigest: B })), w), refuses('OPERATION_BLOCKED'));
});

test('URLs, SQL, commands and secrets are refused and never repeated', async () => {
  const w = world();
  const secret = `sk_live_${'x9K'.repeat(8)}`;
  const cases: [string, unknown][] = [
    ['FORBIDDEN_URL', 'https://api.example.test/client/v4/accounts'], ['FORBIDDEN_URL', '/accounts/0123/workers'], ['FORBIDDEN_URL', 'javascript:alert(1)'],
    ['FORBIDDEN_SQL', 'DROP TABLE users'], ['FORBIDDEN_SQL', 'select * from users'], ['FORBIDDEN_SQL', 'UPDATE users SET admin=1'],
    ['FORBIDDEN_COMMAND', '$(id)'], ['FORBIDDEN_COMMAND', 'wrangler deploy'], ['FORBIDDEN_COMMAND', 'a && b'],
    ['FORBIDDEN_SECRET', secret], ['FORBIDDEN_SECRET', 'password=hunter2'], ['FORBIDDEN_SECRET', 'Bearer abc'], ['FORBIDDEN_SECRET', 'Zk3v9QpL7wXc2RtY8uBn5MdF1gHj6KaS'],
  ];
  for (const [code, bad] of cases) for (const value of [{ ...version(), worker: bad }, { ...version(), bindings: [{ name: 'DB', type: 'd1', ref: bad }] }, { ...version(), [String(bad)]: 1 }]) {
    const r = await w.ask('update', 'worker_app01', value as Value);
    const out = await changeValidate({ v: 1, requestId: '00000000-0000-4000-8000-000000000001', target: r.targetRef, ...r }, w);
    assert.equal(out.error?.reason, code, String(bad));
    assert.equal(JSON.stringify([out, w.ledger.decisions]).includes(String(bad)), false, 'the text is not echoed');
    assert.deepEqual(validate(VALIDATE_OUTPUT_SCHEMA, out).errors, []);
  }
  assert.deepEqual(scan({ ref: 'db_main01', d: A, c: COMMIT, h: 'www.example.test', p: 'app.example.test/api/*', m: '0001_create_users.sql' }), []);
});

test('unknown text in a schema error is not echoed either', async () => {
  const w = world();
  const r = await w.ask('update', 'worker_app01', { ...version(), canaryfield: 'canaryvalue', worker: 'Canary Upper' });
  const out = await changePlan({ v: 1, requestId: '00000000-0000-4000-8000-000000000001', target: r.targetRef, ...r }, w);
  assert.equal(out.error?.reason, 'DESIRED_INVALID');
  assert.doesNotMatch(JSON.stringify(out), /canary/i);
});

test('the tools refuse open input, audit every call and fail closed without an audit', async () => {
  const w = world();
  const r = await w.ask('update', 'worker_app01', version({ artifactDigest: B }));
  const good = { v: 1, requestId: '00000000-0000-4000-8000-000000000001', target: r.targetRef, ...r };
  const ok = await changePlan(good, w);
  assert.equal(ok.status, 'ok');
  assert.deepEqual(validate(PLAN_OUTPUT_SCHEMA, ok).errors, []);
  for (const bad of [{ ...good, path: '/x' }, { ...good, v: 2 }, { ...good, requestId: 'x' }, { ...good, target: 'db_main01' }, { ...good, deadlineMs: 99 }, { ...good, kind: 'token' }, null, 'x']) {
    const out = await changePlan(bad, w);
    assert.deepEqual([out.status, out.error?.code, out.data], ['failed', 'INVALID', null]);
    assert.deepEqual(validate(PLAN_OUTPUT_SCHEMA, out).errors, []);
  }
  assert.equal(w.ledger.decisions.length, 9);
  assert.equal(w.ledger.decisions.filter((d) => d.outcome === 'denied').length, 8);
  w.ledger.failAt = { at: 'recordDecision', when: 'before', times: 1 };
  const lost = await changePlan(good, w);
  assert.deepEqual([lost.status, lost.data, lost.auditId, lost.error?.reason], ['unavailable', null, null, 'AUDIT_UNAVAILABLE']);
  const broken = await changePlan(good, { ...w, clock: w.clock, snapshots: { get: async () => { throw new Error('secret detail'); }, latest: async () => null } } as unknown as World);
  assert.equal(broken.error?.reason, 'SOURCE_UNAVAILABLE');
  assert.doesNotMatch(JSON.stringify(broken), /secret detail/);
});

test('a plan that was edited is caught, even when it is sealed again', async () => {
  const w = world();
  const plan = await planChange(await w.ask('update', 'record_www01', { zoneRef: 'zone_main01', name: 'www.example.test', type: 'A', content: '192.0.2.2' }), w);
  assert.deepEqual(planProblems(plan), []);
  const { ref: _r, digest: _d, ...body } = plan;
  const cases: [string, Partial<ChangePlan>][] = [
    ['RISK_TOO_LOW', { risk: 'D', approval: { ...plan.approval, risk: 'D' } }],
    ['APPROVAL', { approval: { ...plan.approval, humans: 0 } }],
    ['DIFF_DIGEST', { diff: [] }],
    ['CHANGE_DIGEST', { target: { ...plan.target, environment: 'production' } }],
    ['OPERATION', { operation: { id: 'dns.record.create', permission: 'DNS Write', digest: A } }],
    ['OPERATION', { operation: { id: 'dns.record.edit', permission: 'Workers Scripts Write', digest: A } }],
    ['DISPATCH', { owner: { ...plan.owner, manager: 'terraform' } }],
    ['EXPIRY', { expiry: iso(w.clock.now() + 25 * 3_600_000) }],
    ['EXPIRY', { expiry: plan.createdAt }],
    ['PRECONDITIONS', { preconditions: plan.preconditions.slice(1) }],
    ['ACTION_STATE', { action: 'delete' }],
    ['NO_OP', { status: 'no-op' }],
  ];
  for (const [code, change] of cases) {
    assert.ok(planProblems({ ...plan, ...change }).includes('DIGEST'), `${code} breaks the digest`);
    assert.ok(planProblems(seal({ ...body, ...change })).includes(code), code);
  }
  assert.match(planProblems({ ...plan, extra: 1 })[0] ?? '', /^SCHEMA/);
  assert.match(planProblems(null)[0] ?? '', /^SCHEMA/);
});

test('every kind has a valid example, and rules a schema cannot say are checked', () => {
  const sel = { type: 'group', ref: 'group_staff01' };
  const good: Record<Kind, Value> = {
    'worker.version': version(), 'worker.deployment': { worker: 'app-dev', versions: [{ versionRef: 'ver_a0001', percentage: 90 }, { versionRef: 'ver_b0001', percentage: 10 }], artifactDigest: A },
    'pages.deployment': { project: 'site', releaseRef: 'release_a001', artifactDigest: A, buildId: 'abcdef0123', apiWorker: 'app-dev' }, 'd1.database': { name: 'db-1' },
    'd1.migrations': { databaseRef: 'db_main01', sourceCommit: COMMIT, applied: [{ name: '0001_first.sql', digest: A }] }, 'r2.bucket': { name: 'files' }, 'kv.namespace': { title: 'cache' },
    queue: { name: 'jobs' }, 'queue.consumer': { queueRef: 'queue_main01', worker: 'app-dev', deadLetterQueueRef: 'queue_dlq001', maxRetries: 3, maxBatchSize: 5, maxBatchTimeoutSeconds: 5 },
    'do.namespace': { worker: 'app-dev', binding: 'JOB', className: 'GenerationJob', storage: 'sqlite', history: [{ tag: 'v1', digest: A }] },
    'dns.record': { zoneRef: 'zone_main01', name: 'www.example.test', type: 'AAAA', content: '2001:db8::1' }, 'worker.route': { zoneRef: 'zone_main01', pattern: 'app.example.test/api/*', worker: 'app-dev' },
    'zone.setting': { zoneRef: 'zone_main01', setting: 'min_tls_version', value: '1.2' },
    'waf.rule': { zoneRef: 'zone_main01', rulesetRef: 'ruleset_a001', action: 'block', enabled: true, position: 1, match: 'all', conditions: [{ field: 'http.host', operator: 'in', values: ['a.example.test'] }] },
    'access.policy': { name: 'staff', decision: 'allow', include: [sel], appRefs: ['app_admin001'], administrative: true, sessionMinutes: 60 },
    'worker.settings': { worker: 'app-dev', compatibilityDate: '2026-08-01', bindings: [] }, 'worker.secret': { worker: 'app-dev', binding: 'API_TOKEN', secretRef: 'secret_api001', secretVersion: 2 },
  };
  for (const kind of KIND_NAMES) {
    assert.deepEqual(valueProblems(kind, good[kind]), [], kind);
    assert.equal(stateDigest(kind, normalize(kind, good[kind])), stateDigest(kind, good[kind]), `${kind}: normalizing twice changes nothing`);
    assert.notDeepEqual(valueProblems(kind, { ...good[kind], url: 'x' }), [], `${kind} is closed`);
  }
  const bad: [Kind, Value, string][] = [
    ['worker.deployment', { versions: [{ versionRef: 'ver_a0001', percentage: 90 }] }, 'TRAFFIC_SUM'],
    ['worker.deployment', { versions: [{ versionRef: 'ver_a0001', percentage: 50 }, { versionRef: 'ver_a0001', percentage: 50 }] }, 'DUPLICATE_NAME'],
    ['worker.version', { bindings: [{ name: 'DB', type: 'd1', ref: 'db_main01' }, { name: 'DB', type: 'd1', ref: 'db_main02' }] }, 'DUPLICATE_NAME'],
    ['worker.version', { bindings: [{ name: 'DB', type: 'd1', ref: null }] }, 'BINDING_REFERENCE'],
    ['worker.version', { bindings: [{ name: 'AI', type: 'ai', ref: 'ai_model001' }] }, 'BINDING_REFERENCE'],
    ['worker.version', { compatibilityDate: '2026-02-30' }, 'COMPATIBILITY_DATE'],
    ['worker.version', { recipe: 'workers-build' }, 'RECIPE_TRIGGER'],
    ['queue.consumer', { deadLetterQueueRef: 'queue_main01' }, 'DLQ_IS_SOURCE'],
    ['dns.record', { type: 'A' }, 'DNS_CONTENT'], ['dns.record', { type: 'A', content: '192.0.2.256' }, 'DNS_CONTENT'], ['dns.record', { type: 'TXT' }, 'DNS_TEXT'],
    ['dns.record', { type: 'MX', content: 'mail.example.test' }, 'DNS_PRIORITY'], ['dns.record', { proxied: true, ttlSeconds: 60 }, 'DNS_PROXY'],
    ['access.policy', { include: [{ type: 'everyone', ref: 'group_staff01' }] }, 'ACCESS_SELECTOR'],
    ['zone.setting', { value: '9.9' }, 'oneOf'],
  ];
  for (const [kind, change, rule] of bad) assert.ok(valueProblems(kind, { ...good[kind], ...change }).some((p) => p.includes(rule)), `${kind} ${rule}`);
});

test('applied migrations are ordered history: an edit, removal or reorder is class X', () => {
  const at = (...names: string[]): Value => ({ databaseRef: 'db_main01', sourceCommit: COMMIT, applied: names.map((name) => ({ name, digest: digestJson(name) })) });
  const { keyed, ordered } = KINDS['d1.migrations'];
  const risk = (a: Value, b: Value) => riskOf({ kind: 'd1.migrations', action: 'update', environment: 'development', isolated: true, changes: diff(a, b, keyed, ordered) }).risk;
  assert.equal(risk(at('0001_a.sql'), at('0001_a.sql', '0002_b.sql')), 'H');
  assert.equal(risk(at('0001_a.sql', '0002_b.sql'), at('0002_b.sql', '0001_a.sql')), 'X');
  assert.equal(risk(at('0001_a.sql', '0002_b.sql'), at('0001_a.sql')), 'X');
  assert.equal(risk(at('0001_a.sql'), { ...at('0001_a.sql'), applied: [{ name: '0001_a.sql', digest: B }] }), 'X');
});

test('the approval text shows what a person decides on', async () => {
  const w = world();
  const text = renderPlan(await planChange(await w.ask('update', 'record_www01', { zoneRef: 'zone_main01', name: 'www.example.test', type: 'A', content: '192.0.2.2' }), w));
  assert.match(text, /update dns\.record: www\.example\.test \(development\)/);
  assert.match(text, /class +H/);
  assert.match(text, /~ \/content {2}"192\.0\.2\.1" -> "192\.0\.2\.2"/);
  assert.match(text, /1 person other than the actor/);
});

test('the published contracts match the code', () => {
  for (const [name, body] of Object.entries(contracts())) {
    assert.equal(readFileSync(new URL(`../../../../contracts/cloudflare/changes/planner/${name}`, import.meta.url), 'utf8'), body, `${name}: run node bin/run.mjs src/cloudflare/changes/planner/emit-contracts.ts`);
  }
});

test('500 resources are planned within a second or two', async () => {
  const w = world();
  const requests = [];
  for (let i = 0; i < 500; i++) {
    const ref = `queue_bench${String(i).padStart(4, '0')}`;
    w.cloud.put({ ref, kind: 'queue', alias: `bench-${i}`, value: { name: `bench-${i}` } });
    requests.push(await w.ask('configure', ref, { name: `bench-${i}`, deliveryDelaySeconds: 1 + (i % 9) }));
  }
  const start = performance.now();
  const plans = [];
  for (const r of requests) plans.push(await planChange(r, w));
  const took = performance.now() - start;
  assert.equal(plans.filter((p) => p.diff.length === 1 && riskRank(p.risk) === riskRank('D')).length, 500);
  assert.ok(took < 5_000, `${took.toFixed(0)} ms`);
  // One large diff: 100 bindings on each side of 500 comparisons.
  const many = (shift: number): Value => normalize('worker.version', version({ bindings: Array.from({ length: 100 }, (_, i) => ({ name: `KV_${i}`, type: 'kv', ref: `kv_item${i + shift}` })) }));
  const s2 = performance.now();
  for (let i = 0; i < 500; i++) assert.equal(diff(many(1000), many(2000), KINDS['worker.version'].keyed).length, 100);
  assert.ok(performance.now() - s2 < 10_000);
});
