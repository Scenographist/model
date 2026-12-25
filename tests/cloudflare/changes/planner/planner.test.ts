import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { digestJson } from '../../../../src/core/digest.ts';
import { Refusal } from '../../../../src/core/refusal.ts';
import { checkResult, compileCatalog, loadFragments, loadReviewed, resolveCall } from '../../../../src/cloudflare/architecture/catalog/index.ts';
import { contracts } from '../../../../src/cloudflare/changes/planner/contracts.ts';
import {
  changePlan, changeValidate, claimsOf, diff, iso, catalogueOf, KIND_NAMES, KINDS, maxRisk, normalize, planChange, planProblems, planSet, reviewPacket, renderPlan, riskOf, riskRank, scan, seal, stateDigest,
  valueProblems, word, type ChangePlan, type Kind, type Value,  setProblems,
} from '../../../../src/cloudflare/changes/planner/index.ts';
import fragment from '../../../../src/cloudflare/changes/planner/fragment.ts';
import { World } from '../../../../src/cloudflare/changes/planner/testing.ts';

const A = 'a'.repeat(64);
const B = 'b'.repeat(64);
const COMMIT = 'c'.repeat(40);
const refuses = (code: string) => (e: unknown): boolean => { assert.ok(e instanceof Refusal, String(e)); assert.equal(e.code, code, e.message); return true; };

const catalog = compileCatalog(await loadFragments(), { reviewed: loadReviewed() });
/** The catalogue accepts this request and this result. */
const checked = (tool: string, input: unknown, result: unknown): void => { checkResult(resolveCall(catalog, tool, input), result); };

const version = (change: Value = {}): Value => ({
  worker: 'app-dev', artifactDigest: A, sourceCommit: COMMIT, recipe: 'direct-upload', compatibilityDate: '2026-08-01', compatibilityFlags: ['nodejs_compat'],
  bindings: [{ name: 'DB', type: 'd1', ref: 'ref_db-main010000000' }, { name: 'BUCKET', type: 'r2', ref: 'ref_bucket-main01000' }], ...change,
});

function world(): World {
  const w = new World();
  w.cloud.put({ ref: 'ref_db-main010000000', kind: 'd1.database', alias: 'app-dev-db', value: { name: 'app-dev-db' } });
  w.cloud.put({ ref: 'ref_bucket-main01000', kind: 'r2.bucket', alias: 'app-dev-files', value: { name: 'app-dev-files' } });
  w.cloud.put({ ref: 'ref_worker-app010000', kind: 'worker.version', alias: 'app-dev', value: version() });
  w.cloud.put({ ref: 'ref_db-new0010000000', kind: 'd1.database', alias: 'app-dev-extra', value: null });
  w.cloud.put({ ref: 'ref_queue-main010000', kind: 'queue', alias: 'app-dev-jobs', value: { name: 'app-dev-jobs' } });
  w.cloud.put({ ref: 'ref_record-www010000', kind: 'dns.record', alias: 'www.example.test', value: { zoneRef: 'ref_zone-main0100000', name: 'www.example.test', type: 'A', content: '192.0.2.1' } });
  return w;
}

test('a changed upload gives a complete plan that passes its own check', async () => {
  const w = world();
  const plan = await planChange(await w.ask('update', 'ref_worker-app010000', version({ artifactDigest: B })), w);
  assert.deepEqual(planProblems(plan), []);
  assert.equal(plan.status, 'change');
  assert.deepEqual(plan.diff.map((c) => [c.path, c.change]), [['/artifactDigest', 'replace']]);
  assert.equal(plan.artifactDigest, B);
  assert.equal(plan.risk, 'D');
  assert.deepEqual(plan.approval, { risk: 'D', humans: 1, independentConfirmation: false, recoveryEvidence: false, singleUse: true });
  assert.equal(plan.operation?.permission, 'Workers Scripts Write');
  assert.equal(plan.dispatch, 'executor');
  assert.deepEqual(plan.dependencies.map((d) => d.ref).sort(), ['ref_bucket-main01000', 'ref_db-main010000000']);
  assert.equal(w.cloud.reads.length + w.cloud.writes.length, 0, 'planning calls no provider');
});

test('equivalent desired states give the same plan', async () => {
  const w = world();
  const first = await planChange(await w.ask('update', 'ref_worker-app010000', version({ artifactDigest: B })), w);
  const same = Object.fromEntries(Object.entries({
    ...version({ artifactDigest: B }), migrationTag: null, triggerRef: null, compatibilityFlags: ['nodejs_compat'],
    bindings: [{ ref: 'ref_bucket-main01000', type: 'r2', name: 'BUCKET' }, { type: 'd1', name: 'DB', ref: 'ref_db-main010000000' }],
  }).reverse());
  w.desiredDocs.set(first.desiredRef, { recoveryRef: null, removes: [], value: same, state: 'present', kind: 'worker.version', ref: first.desiredRef });
  const request = { action: 'update', kind: 'worker.version', targetRef: 'ref_worker-app010000', desiredRef: first.desiredRef, snapshotRef: w.observeNow('ref_worker-app010000'), ownerRef: first.owner.ref } as const;
  assert.deepEqual(await planChange(request, w), first);
  w.clock.advance(1000);
  const later = await planChange({ ...request, snapshotRef: w.observeNow('ref_worker-app010000') }, w);
  assert.notEqual(later.ref, first.ref);
  assert.equal(later.changeDigest, first.changeDigest);
});

test('an empty diff is a no-op that nobody can run', async () => {
  const w = world();
  const plan = await planChange(await w.ask('update', 'ref_worker-app010000', version()), w);
  assert.deepEqual([plan.status, plan.dispatch, plan.operation, plan.approval.humans, plan.diff.length], ['no-op', 'none', null, 0, 0]);
  assert.deepEqual(planProblems(plan), []);
});

test('an omitted binding is refused until its removal is named, and then needs a person', async () => {
  const w = world();
  const without = version({ bindings: [{ name: 'DB', type: 'd1', ref: 'ref_db-main010000000' }] });
  await assert.rejects(planChange(await w.ask('update', 'ref_worker-app010000', without), w), refuses('OMITTED_FIELD'));
  const plan = await planChange(await w.ask('update', 'ref_worker-app010000', without, { removes: ['/bindings/BUCKET'] }), w);
  assert.equal(plan.risk, 'H');
  await assert.rejects(planChange(await w.ask('update', 'ref_worker-app010000', version({ artifactDigest: B }), { removes: ['/bindings/DB'] }), w), refuses('DESIRED_INVALID'));
});

test('snapshots that cannot be trusted are refused', async (t) => {
  const cases: [string, string, (w: World) => Promise<Parameters<typeof planChange>[0]>][] = [
    ['old', 'SNAPSHOT_STALE', async (w) => { const r = await w.ask('update', 'ref_worker-app010000', version({ artifactDigest: B })); w.clock.advance(300_001); return r; }],
    ['missing', 'SNAPSHOT_MISSING', async (w) => ({ ...await w.ask('update', 'ref_worker-app010000', version()), snapshotRef: 'ref_snap-missing0100' })],
    ['of another resource', 'SNAPSHOT_MISMATCH', async (w) => ({ ...await w.ask('update', 'ref_worker-app010000', version()), snapshotRef: w.observeNow('ref_db-main010000000') })],
    ['inaccessible', 'SNAPSHOT_INACCESSIBLE', async (w) => { w.cloud.inaccessible.add('ref_worker-app010000'); return w.ask('update', 'ref_worker-app010000', version()); }],
    ['incomplete', 'SNAPSHOT_INCOMPLETE', async (w) => { const r = await w.ask('update', 'ref_worker-app010000', version()); w.addSnapshot({ ...w.cloud.snapshot('ref_worker-app010000'), ref: r.snapshotRef, complete: false }); return r; }],
    ['with an unknown managed field', 'UNKNOWN_MANAGED_FIELD', async (w) => { w.cloud.unknownFields.set('ref_worker-app010000', ['/tailConsumers']); return w.ask('update', 'ref_worker-app010000', version()); }],
    ['with a value outside the schema', 'UNKNOWN_MANAGED_FIELD', async (w) => { const r = await w.ask('update', 'ref_worker-app010000', version()); w.addSnapshot({ ...w.cloud.snapshot('ref_worker-app010000'), ref: r.snapshotRef, value: { ...version(), extra: 1 } }); return r; }],
    ['with a wrong digest', 'SNAPSHOT_MISMATCH', async (w) => { const r = await w.ask('update', 'ref_worker-app010000', version()); w.addSnapshot({ ...w.cloud.snapshot('ref_worker-app010000'), ref: r.snapshotRef, digest: A }); return r; }],
    ['from the future', 'SNAPSHOT_STALE', async (w) => { const r = await w.ask('update', 'ref_worker-app010000', version()); w.addSnapshot({ ...w.cloud.snapshot('ref_worker-app010000'), ref: r.snapshotRef, observedAt: iso(w.clock.now() + 1) }); return r; }],
  ];
  for (const [name, code, make] of cases) await t.test(name, async () => { const w = world(); await assert.rejects(planChange(await make(w), w), refuses(code)); });
});

test('ownership must be single, confirmed and complete', async (t) => {
  const resource = { ref: 'ref_worker-app010000', kind: 'worker.version', environment: 'development' } as const;
  const cases: [string, string, (w: World) => void][] = [
    ['Wrangler and Terraform', 'OWNER_CONFLICT', (w) => { w.projections.push(w.projection({ ...resource, manager: 'terraform' })); }],
    ['Wrangler and Pulumi on one field', 'OWNER_CONFLICT', (w) => { w.projections.push(w.projection({ ...resource, manager: 'pulumi' }, {}, ['/bindings/DB'])); }],
    ['two Wrangler files', 'OWNER_CONFLICT', (w) => { w.projections.push(w.projection({ ...resource, manager: 'wrangler' }, { stateRef: 'ref_state-other00100' })); }],
    ['an unread manager', 'OWNER_UNVERIFIED', (w) => { w.unreadManager = true; }],
    ['a second state without a version', 'OWNER_UNVERIFIED', (w) => { w.projections.push(w.projection({ ...resource, manager: 'terraform' }, { stateVersion: null })); }],
    ['a second state confirmed long ago', 'OWNER_UNVERIFIED', (w) => { w.projections.push(w.projection({ ...resource, manager: 'terraform' }, { verifiedAt: iso(w.clock.now() - 3_600_001) })); }],
    ['a second state never confirmed', 'OWNER_UNVERIFIED', (w) => { w.projections.push(w.projection({ ...resource, manager: 'terraform' }, { verifiedAt: null })); }],
  ];
  for (const [name, code, change] of cases) await t.test(name, async () => {
    const w = world();
    change(w);
    await assert.rejects(planChange(await w.ask('update', 'ref_worker-app010000', version({ artifactDigest: B })), w), refuses(code));
  });
  await t.test('nobody', async () => {
    const w = world();
    const r = await w.ask('update', 'ref_worker-app010000', version({ artifactDigest: B }));
    await assert.rejects(planChange(r, { ...w, clock: w.clock, ownership: { claims: async () => ({ complete: true, claims: [] }) } } as unknown as World), refuses('OWNER_UNVERIFIED'));
  });
  await t.test('another owner than the caller names', async () => {
    const w = world();
    await assert.rejects(planChange({ ...await w.ask('update', 'ref_worker-app010000', version({ artifactDigest: B })), ownerRef: 'ref_owner-other00100' }, w), refuses('OWNER_MISMATCH'));
  });
  await t.test('an owner of some fields only, or with an unapplied change', async () => {
    const w = world();
    const at = (fields: string[], pending: 'none' | 'update') => claimsOf({ ...w.projection({ ...resource, manager: 'wrangler' }, {}, fields), resources: [{ ref: 'ref_worker-app010000', kind: 'worker.version', fields, pending }] });
    const r = await w.ask('update', 'ref_worker-app010000', version({ artifactDigest: B }));
    for (const [claims, code] of [[at(['/bindings'], 'none'), 'OWNER_PARTIAL'], [at([''], 'update'), 'OWNER_PENDING']] as const) {
      const ctx = { ...w, clock: w.clock, ownership: { claims: async () => ({ complete: true, claims }) } } as unknown as World;
      await assert.rejects(planChange({ ...r, ownerRef: claims[0]?.ref ?? '' }, ctx), refuses(code));
    }
  });
});

test('a resource that Terraform or Pulumi manages gets a review packet, never an executor', async () => {
  for (const manager of ['terraform', 'pulumi'] as const) {
    const w = world();
    w.cloud.put({ ref: 'ref_queue-main010000', kind: 'queue', alias: 'app-dev-jobs', value: { name: 'app-dev-jobs' }, manager });
    const r = await w.ask('configure', 'ref_queue-main010000', { name: 'app-dev-jobs', deliveryDelaySeconds: 5 });
    const out = await changePlan(w.tool(r), w);
    assert.deepEqual([out.status, out.data?.dispatch, out.warnings], ['ok', 'review-only', ['review-only']]);
    const packet = reviewPacket(await w.plans.get(out.data?.ref ?? '') as ChangePlan);
    assert.deepEqual([packet.instruction, packet.applied], ['EDIT_IAC_SOURCE', false]);
    checked('change.plan', w.tool(r), out);
  }
});

test('nothing is adopted: an existing resource or a taken name stops a creation', async () => {
  const w = world();
  await assert.rejects(planChange(await w.ask('create', 'ref_db-main010000000', { name: 'app-dev-db' }), w), refuses('ALREADY_EXISTS'));
  w.cloud.put({ ref: 'ref_db-same001000000', kind: 'd1.database', alias: 'app-dev-extra', value: { name: 'app-dev-extra' } });
  await assert.rejects(planChange(await w.ask('create', 'ref_db-new0010000000', { name: 'app-dev-extra' }), w), refuses('NAME_TAKEN'));
  await assert.rejects(planChange(await w.ask('configure', 'ref_db-new0010000000', { name: 'app-dev-extra' }), w), refuses('TARGET_ABSENT'));
});

test('a dependency must exist, be of the right kind and live in the same environment', async () => {
  const w = world();
  w.cloud.put({ ref: 'ref_db-prod001000000', kind: 'd1.database', alias: 'app-db', value: { name: 'app-db' }, environment: 'production' });
  w.cloud.put({ ref: 'ref_db-other01000000', kind: 'd1.database', alias: 'x-db', value: { name: 'x-db' }, scopeRef: 'ref_acct-other000100' });
  const bound = (ref: string): Value => version({ bindings: [{ name: 'DB', type: 'd1', ref }, { name: 'BUCKET', type: 'r2', ref: 'ref_bucket-main01000' }] });
  for (const [ref, code] of [['ref_db-prod001000000', 'DEPENDENCY_ENVIRONMENT'], ['ref_db-other01000000', 'DEPENDENCY_ENVIRONMENT'], ['ref_db-new0010000000', 'DEPENDENCY_MISSING'], ['ref_bucket-main01000', 'DEPENDENCY_MISSING'], ['ref_db-nobody1000000', 'DEPENDENCY_MISSING']] as const) {
    await assert.rejects(planChange(await w.ask('update', 'ref_worker-app010000', bound(ref)), w), refuses(code), ref);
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
  const after = normalize('worker.version', version({ artifactDigest: B, migrationTag: 'v3', bindings: [{ name: 'DB', type: 'd1', ref: 'ref_db-main010000000' }], compatibilityDate: '2026-09-01' }));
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
    await w.ask('configure', 'ref_queue-main010000', { name: 'app-dev-jobs', deliveryDelaySeconds: 5 }),
    await w.ask('update', 'ref_record-www010000', { zoneRef: 'ref_zone-main0100000', name: 'www.example.test', type: 'A', content: '192.0.2.2' }),
  ], w);
  assert.deepEqual(set.plans.map((p) => p.risk), ['H', 'H']);
  for (const p of set.plans) assert.deepEqual(planProblems(p), []);
});

test('splitting a cost never avoids the budget', async () => {
  const w = world();
  w.priceBook = { ...w.priceBook, entries: [{ kind: 'queue', action: 'configure', monthlyMinor: 600 }] };
  w.cloud.put({ ref: 'ref_queue-two0010000', kind: 'queue', alias: 'app-dev-two', value: { name: 'app-dev-two' } });
  const one = await w.ask('configure', 'ref_queue-main010000', { name: 'app-dev-jobs', deliveryDelaySeconds: 5 });
  const two = await w.ask('configure', 'ref_queue-two0010000', { name: 'app-dev-two', deliveryDelaySeconds: 5 });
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
  const plan = await planChange(await w.ask('update', 'ref_worker-app010000', version({ artifactDigest: B })), w);
  assert.deepEqual(plan.estimatedCost, { status: 'unknown', reason: 'NO_PRICE' });
  assert.match(renderPlan(plan), /cost +UNKNOWN/);
  await assert.rejects(planChange(await w.ask('create', 'ref_db-new0010000000', { name: 'app-dev-extra' }), w), refuses('COST_UNKNOWN'));
});

test('deletion is off by default, needs evidence, no dependents, and two people', async () => {
  const w = world();
  await assert.rejects(planChange(await w.ask('delete', 'ref_queue-main010000', null), w), refuses('DESTRUCTIVE_DISABLED'));
  w.policyNow = { ...w.policyNow, destructive: true };
  await assert.rejects(planChange(await w.ask('delete', 'ref_queue-main010000', null), w), refuses('RECOVERY_REQUIRED'));
  const proof = w.addEvidence('restore-test', 'ref_queue-main010000');
  const plan = await planChange(await w.ask('delete', 'ref_queue-main010000', null, { recoveryRef: proof }), w);
  assert.deepEqual([plan.risk, plan.approval.humans, plan.approval.independentConfirmation, plan.approval.recoveryEvidence], ['X', 2, true, true]);
  assert.ok(plan.expectedEffects.includes('DATA_LOSS'));
  w.cloud.put({ ref: 'ref_queue-main010000', kind: 'queue', alias: 'app-dev-jobs', value: { name: 'app-dev-jobs' }, dependents: ['ref_consumer-main010'] });
  await assert.rejects(planChange(await w.ask('delete', 'ref_queue-main010000', null, { recoveryRef: proof }), w), refuses('DEPENDENTS_EXIST'));
  await assert.rejects(planChange(await w.ask('delete', 'ref_queue-main010000', { name: 'app-dev-jobs' }), w), refuses('DESIRED_MISMATCH'));
});

test('a set orders creations before their users and refuses overlap, cycles and mixed environments', async () => {
  const w = world();
  w.cloud.put({ ref: 'ref_queue-dlq0010000', kind: 'queue', alias: 'app-dev-dlq', value: null });
  w.cloud.put({ ref: 'ref_aconsumer-main01', kind: 'queue.consumer', alias: 'app-dev-jobs', value: null });
  const consumer = await w.ask('create', 'ref_aconsumer-main01', { queueRef: 'ref_queue-main010000', worker: 'app-dev', deadLetterQueueRef: 'ref_queue-dlq0010000', maxRetries: 3, maxBatchSize: 5, maxBatchTimeoutSeconds: 5 });
  await assert.rejects(planChange(consumer, w), refuses('DEPENDENCY_MISSING'));
  const queue = await w.ask('create', 'ref_queue-dlq0010000', { name: 'app-dev-dlq' });
  const set = await planSet([consumer, queue], w);
  assert.deepEqual(set.plans.map((p) => p.target.ref), ['ref_queue-dlq0010000', 'ref_aconsumer-main01']);
  assert.deepEqual(set.plans[1]?.dependencies.map((d) => d.state).sort(), ['planned', 'present']);
  assert.deepEqual((await planSet([queue, consumer], w)), set, 'the order of the requests does not matter');
  assert.deepEqual(setProblems(set), []);
  assert.deepEqual(setProblems({ ...set, plans: set.plans.slice(0, 1) }), ['SET_MEMBERS'], 'one is missing');
  assert.deepEqual(setProblems({ ...set, plans: [...set.plans].reverse() }), ['SET_MEMBERS']);
  assert.deepEqual(setProblems({ ...set, risk: 'R' }), ['SET_MEMBERS']);
  assert.ok(setProblems({ ...set, plans: set.plans.map((p) => ({ ...p, status: 'no-op' as const })) }).includes('DIGEST'));
  await assert.rejects(planSet([queue, queue], w), refuses('SET_OVERLAP'));
  await assert.rejects(planSet([], w), refuses('SET_SIZE'));
  w.cloud.put({ ref: 'ref_queue-prod010000', kind: 'queue', alias: 'app-jobs', value: { name: 'app-jobs' }, environment: 'production' });
  await assert.rejects(planSet([queue, await w.ask('configure', 'ref_queue-prod010000', { name: 'app-jobs', deliveryDelaySeconds: 1 })], w), refuses('SET_SCOPE'));
});

test('immutable fields, unsupported actions and blocked operations are refused', async () => {
  const w = world();
  await assert.rejects(planChange(await w.ask('configure', 'ref_db-main010000000', { name: 'app-dev-db', jurisdiction: 'eu' }), w), refuses('REPLACEMENT_REFUSED'));
  await assert.rejects(planChange(await w.ask('rollback', 'ref_db-main010000000', { name: 'app-dev-db' }), w), refuses('ACTION_UNSUPPORTED'));
  await assert.rejects(planChange({ ...await w.ask('update', 'ref_worker-app010000', version()), kind: 'account.token' as Kind }, w), refuses('KIND_UNKNOWN'));
  w.blocked.add('worker.deploy/version-upload');
  await assert.rejects(planChange(await w.ask('update', 'ref_worker-app010000', version({ artifactDigest: B })), w), refuses('OPERATION_BLOCKED'));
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
    const r = await w.ask('update', 'ref_worker-app010000', value as Value);
    const out = await changeValidate(w.tool(r), w);
    assert.deepEqual([out.data?.valid, out.data?.reason], [false, word(code)], String(bad));
    const refused = await changePlan(w.tool(r), w);
    assert.deepEqual([refused.status, refused.error?.code, refused.warnings], ['denied', 'INVALID', [word(code)]]);
    checked('change.plan', w.tool(r), refused);
    assert.equal(JSON.stringify([out, refused, w.ledger.decisions]).includes(String(bad)), false, 'the text is not echoed');
    checked('change.validate', w.tool(r), out);
  }
  assert.deepEqual(scan({ ref: 'ref_db-main010000000', d: A, c: COMMIT, h: 'www.example.test', p: 'app.example.test/api/*', m: '0001_create_users.sql' }), []);
});

test('unknown text in a schema error is not echoed either', async () => {
  const w = world();
  const r = await w.ask('update', 'ref_worker-app010000', { ...version(), canaryfield: 'canaryvalue', worker: 'Canary Upper' });
  const out = await changeValidate(w.tool(r), w);
  assert.equal(out.data?.reason, 'desired-invalid');
  assert.ok(out.data?.problems.length);
  assert.doesNotMatch(JSON.stringify(out), /canary/i);
});

test('the tools refuse open input, audit every call and fail closed without an audit', async () => {
  const w = world();
  const r = await w.ask('update', 'ref_worker-app010000', version({ artifactDigest: B }));
  const good = w.tool(r);
  const ok = await changePlan(good, w);
  assert.equal(ok.status, 'ok');
  checked('change.plan', good, ok);
  assert.deepEqual(planProblems(await w.plans.get(ok.data?.ref ?? '')), [], 'the whole plan is stored under its handle');
  checked('change.validate', good, await changeValidate(good, w));
  for (const bad of [{ ...good, path: '/x' }, { ...good, v: 2 }, { ...good, requestId: 'x' }, { ...good, target: 'db_main01' }, { ...good, deadlineMs: 99 }, { ...good, kind: 'token' }, { ...good, action: 'run' }, { ...good, approved: true }, null, 'x']) {
    await assert.rejects(changePlan(bad, w), refuses('INVALID'));
    assert.throws(() => resolveCall(catalog, 'change.plan', bad), refuses('INVALID'), 'the catalogue refuses the same input');
  }
  assert.deepEqual([w.ledger.decisions.length, w.ledger.decisions.filter((d) => d.outcome === 'denied').length], [12, 10]);
  w.ledger.failAt = { at: 'recordDecision', when: 'before', times: 1 };
  const lost = await changePlan(good, w);
  assert.deepEqual([lost.status, lost.data, lost.warnings], ['unavailable', undefined, ['audit-unavailable']]);
  checked('change.plan', good, lost);
  const broken = await changePlan(good, { ...w, clock: w.clock, snapshots: { get: async () => { throw new Error('secret detail'); }, latest: async () => null } } as unknown as World);
  assert.deepEqual([broken.status, broken.warnings], ['unavailable', ['source-unavailable']]);
  assert.doesNotMatch(JSON.stringify(broken), /secret detail/);
});

test('the catalogue of #73 takes the fragment, and blocks what no executor has published', async () => {
  assert.deepEqual(catalog.fragments.filter((f) => f.issue === 89).map((f) => [f.domain, f.operations.length]), [['change-planner', 12]]);
  assert.ok(!catalog.fragments.some((f) => f.domain === 'change-seed'), 'the seed gives way');
  assert.deepEqual(catalog.unavailable.filter((u) => u.operation.startsWith('change.')), [], 'the review record fits: run generate.ts --records changes/planner after a change');
  const w = world();
  const r = await w.ask('update', 'ref_worker-app010000', version({ artifactDigest: B }));
  await assert.rejects(planChange(r, { ...w, clock: w.clock, catalogue: catalogueOf(compileCatalog([fragment], { ungated: true })) } as unknown as World), refuses('OPERATION_BLOCKED'));
  assert.throws(() => catalogueOf({ ...catalog }), refuses('INVALID_CATALOG'));
});

test('every operation id is a catalogue id for one call', () => {
  const all = Object.values(KINDS).flatMap((k) => Object.values(k.operations));
  const calls = new Map<string, string>();
  for (const o of all) {
    const call = JSON.stringify(o);
    assert.equal(calls.get(o.id) ?? call, call, `${o.id} is one call`);
    calls.set(o.id, call);
  }
  for (const o of all) assert.match(o.id, /^(worker|release|state|edge)\.[a-z]+\/[a-z0-9-]+$/);
  assert.equal(KINDS['worker.route'].operations.create, undefined, 'a person adds a new route');
});

test('a plan that was edited is caught, even when it is sealed again', async () => {
  const w = world();
  const plan = await planChange(await w.ask('update', 'ref_record-www010000', { zoneRef: 'ref_zone-main0100000', name: 'www.example.test', type: 'A', content: '192.0.2.2' }), w);
  assert.deepEqual(planProblems(plan), []);
  const { ref: _r, digest: _d, ...body } = plan;
  const cases: [string, Partial<ChangePlan>][] = [
    ['RISK_TOO_LOW', { risk: 'D', approval: { ...plan.approval, risk: 'D' } }],
    ['APPROVAL', { approval: { ...plan.approval, humans: 0 } }],
    ['DIFF_DIGEST', { diff: [] }],
    ['CHANGE_DIGEST', { target: { ...plan.target, environment: 'production' } }],
    ['OPERATION', { operation: { id: 'edge.configure/dns-create', permission: 'DNS Write', digest: A } }],
    ['OPERATION', { operation: { id: 'edge.configure/dns-edit', permission: 'Workers Scripts Write', digest: A } }],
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
  const sel = { type: 'group', ref: 'ref_group-staff01000' };
  const good: Record<Kind, Value> = {
    'worker.build': { worker: 'app-dev', triggerRef: 'ref_trigger-dev00001', triggerDigest: A, sourceCommit: COMMIT, run: 1 },
    'worker.version': version(), 'worker.deployment': { worker: 'app-dev', versions: [{ versionRef: 'ref_ver-a00010000000', percentage: 90 }, { versionRef: 'ref_ver-b00010000000', percentage: 10 }], artifactDigest: A },
    'pages.deployment': { project: 'site', releaseRef: 'ref_release-a0010000', artifactDigest: A, buildId: 'abcdef0123', apiWorker: 'app-dev' }, 'd1.database': { name: 'db-1' },
    'd1.migrations': { databaseRef: 'ref_db-main010000000', sourceCommit: COMMIT, applied: [{ name: '0001_first.sql', digest: A }] }, 'r2.bucket': { name: 'files' }, 'kv.namespace': { title: 'cache' },
    queue: { name: 'jobs' }, 'queue.consumer': { queueRef: 'ref_queue-main010000', worker: 'app-dev', deadLetterQueueRef: 'ref_queue-dlq0010000', maxRetries: 3, maxBatchSize: 5, maxBatchTimeoutSeconds: 5 },
    'do.namespace': { worker: 'app-dev', binding: 'JOB', className: 'GenerationJob', storage: 'sqlite', history: [{ tag: 'v1', digest: A }] },
    'dns.record': { zoneRef: 'ref_zone-main0100000', name: 'www.example.test', type: 'AAAA', content: '2001:db8::1' }, 'worker.route': { zoneRef: 'ref_zone-main0100000', pattern: 'app.example.test/api/*', worker: 'app-dev' },
    'zone.setting': { zoneRef: 'ref_zone-main0100000', setting: 'min_tls_version', value: '1.2' },
    'waf.rule': { zoneRef: 'ref_zone-main0100000', rulesetRef: 'ref_ruleset-a0010000', action: 'block', enabled: true, position: 1, match: 'all', conditions: [{ field: 'http.host', operator: 'in', values: ['a.example.test'] }] },
    'access.policy': { name: 'staff', decision: 'allow', include: [sel], appRefs: ['ref_app-admin0010000'], administrative: true, sessionMinutes: 60 },
    'worker.settings': { worker: 'app-dev', compatibilityDate: '2026-08-01', bindings: [] }, 'worker.secret': { worker: 'app-dev', binding: 'API_TOKEN', secretRef: 'ref_secret-api001000', secretVersion: 2 },
  };
  for (const kind of KIND_NAMES) {
    assert.deepEqual(valueProblems(kind, good[kind]), [], kind);
    assert.equal(stateDigest(kind, normalize(kind, good[kind])), stateDigest(kind, good[kind]), `${kind}: normalizing twice changes nothing`);
    assert.notDeepEqual(valueProblems(kind, { ...good[kind], url: 'x' }), [], `${kind} is closed`);
  }
  const bad: [Kind, Value, string][] = [
    ['worker.deployment', { versions: [{ versionRef: 'ref_ver-a00010000000', percentage: 90 }] }, 'TRAFFIC_SUM'],
    ['worker.deployment', { versions: [{ versionRef: 'ref_ver-a00010000000', percentage: 50 }, { versionRef: 'ref_ver-a00010000000', percentage: 50 }] }, 'DUPLICATE_NAME'],
    ['worker.version', { bindings: [{ name: 'DB', type: 'd1', ref: 'ref_db-main010000000' }, { name: 'DB', type: 'd1', ref: 'ref_db-main020000000' }] }, 'DUPLICATE_NAME'],
    ['worker.version', { bindings: [{ name: 'DB', type: 'd1', ref: null }] }, 'BINDING_REFERENCE'],
    ['worker.version', { bindings: [{ name: 'AI', type: 'ai', ref: 'ref_ai-model00100000' }] }, 'BINDING_REFERENCE'],
    ['worker.version', { compatibilityDate: '2026-02-30' }, 'COMPATIBILITY_DATE'],
    ['worker.version', { recipe: 'workers-build' }, 'RECIPE_TRIGGER'],
    ['queue.consumer', { deadLetterQueueRef: 'ref_queue-main010000' }, 'DLQ_IS_SOURCE'],
    ['dns.record', { type: 'A' }, 'DNS_CONTENT'], ['dns.record', { type: 'A', content: '192.0.2.256' }, 'DNS_CONTENT'], ['dns.record', { type: 'TXT' }, 'DNS_TEXT'],
    ['dns.record', { type: 'MX', content: 'mail.example.test' }, 'DNS_PRIORITY'], ['dns.record', { proxied: true, ttlSeconds: 60 }, 'DNS_PROXY'],
    ['access.policy', { include: [{ type: 'everyone', ref: 'ref_group-staff01000' }] }, 'ACCESS_SELECTOR'],
    ['zone.setting', { value: '9.9' }, 'oneOf'],
  ];
  for (const [kind, change, rule] of bad) assert.ok(valueProblems(kind, { ...good[kind], ...change }).some((p) => p.includes(rule)), `${kind} ${rule}`);
});

test('applied migrations are ordered history: an edit, removal or reorder is class X', () => {
  const at = (...names: string[]): Value => ({ databaseRef: 'ref_db-main010000000', sourceCommit: COMMIT, applied: names.map((name) => ({ name, digest: digestJson(name) })) });
  const { keyed, ordered } = KINDS['d1.migrations'];
  const risk = (a: Value, b: Value) => riskOf({ kind: 'd1.migrations', action: 'update', environment: 'development', isolated: true, changes: diff(a, b, keyed, ordered) }).risk;
  assert.equal(risk(at('0001_a.sql'), at('0001_a.sql', '0002_b.sql')), 'H');
  assert.equal(risk(at('0001_a.sql', '0002_b.sql'), at('0002_b.sql', '0001_a.sql')), 'X');
  assert.equal(risk(at('0001_a.sql', '0002_b.sql'), at('0001_a.sql')), 'X');
  assert.equal(risk(at('0001_a.sql'), { ...at('0001_a.sql'), applied: [{ name: '0001_a.sql', digest: B }] }), 'X');
});

test('the approval text shows what a person decides on', async () => {
  const w = world();
  const text = renderPlan(await planChange(await w.ask('update', 'ref_record-www010000', { zoneRef: 'ref_zone-main0100000', name: 'www.example.test', type: 'A', content: '192.0.2.2' }), w));
  assert.match(text, /update dns\.record: www\.example\.test \(development\)/);
  assert.match(text, /class +H/);
  assert.match(text, /~ \/content {2}"192\.0\.2\.1" -> "192\.0\.2\.2"/);
  assert.match(text, /1 person other than the actor/);
});

test('the published contracts match the code', () => {
  for (const [name, body] of Object.entries(contracts())) {
    assert.ok(readFileSync(new URL(`../../../../contracts/cloudflare/changes/planner/${name}`, import.meta.url), 'utf8') === body, `${name}: run node bin/run.mjs src/cloudflare/changes/planner/emit-contracts.ts`);
  }
});

test('500 resources are planned within a second or two', async () => {
  const w = world();
  const requests = [];
  for (let i = 0; i < 500; i++) {
    const ref = `ref_queue-bench-${String(i).padStart(8, '0')}`;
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
  const many = (shift: number): Value => normalize('worker.version', version({ bindings: Array.from({ length: 100 }, (_, i) => ({ name: `KV_${i}`, type: 'kv', ref: `ref_kv-item-00000${i + shift}` })) }));
  const s2 = performance.now();
  for (let i = 0; i < 500; i++) assert.equal(diff(many(1000), many(2000), KINDS['worker.version'].keyed).length, 100);
  assert.ok(performance.now() - s2 < 10_000);
});
