import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { validate } from '../../../../src/core/json-schema.ts';
import { Refusal } from '../../../../src/core/refusal.ts';
import {
  advance, artifactDigest, nextWrite, PHASES, prepare, receiptProblems, STAGE_ONLY_COMMAND, triggerDigest, type Advance, type Approval, type Release, type ReleaseInput,
} from '../../../../src/cloudflare/changes/dev-release/index.ts';
import { contracts, RELEASE_RECEIPT_SCHEMA } from '../../../../src/cloudflare/changes/dev-release/contracts.ts';
import {
  ACCOUNT, COMMIT_1, COMMIT_2, D1, DURABLE_OBJECTS, health, identity, payload, preflight, PROVIDER_BINDINGS, record, ReleaseWorld, RUNTIME, SCRIPT, SECRET, TAG, TARGETS, type WorkerLab,
} from '../../../../src/cloudflare/changes/dev-release/testing.ts';

const ACTOR = { requestId: '00000000-0000-4000-8000-000000000001', projectRef: 'ref_project-synthetic01', actorRef: 'ref_agent-executor01' };
const approval = ({ planRef, grantRef }: { planRef: string; grantRef: string }): Approval => ({ ...ACTOR, planRef, grantRef });
const refuses = (code: string) => (e: unknown): boolean => { assert.ok(e instanceof Refusal, String(e)); assert.equal(e.code, code, e.message); return true; };

/** One look or one approved step. */
async function step(w: ReleaseWorld, ref: string, removes: readonly string[] = []): Promise<Advance> {
  const now = await w.releases.get(ref) as Release;
  const write = now.steps.some((s) => s.outcome === 'open') ? null : nextWrite(now);
  if (!write) return advance(ref, null, w.ports);
  const { planRef, grantRef } = await w.approved(write.kind, write.value, removes);
  return advance(ref, { ...ACTOR, planRef, grantRef }, w.ports);
}
/** Goes on until nothing more happens. Time passes between two looks. */
async function finish(w: ReleaseWorld, ref: string, options: { every?: number; steps?: number; removes?: readonly string[] } = {}): Promise<Release> {
  for (let i = 0; i < (options.steps ?? 60); i++) {
    let done: Advance | null = null;
    try { done = await step(w, ref, options.removes); } catch (e) { if (!(e instanceof Refusal)) throw e; }
    const r = await w.releases.get(ref) as Release;
    if (['done', 'failed', 'held'].includes(r.status)) return r;
    if (done?.status !== 'ok') w.clock.advance(options.every ?? 30_000);
  }
  return await w.releases.get(ref) as Release;
}
/** What holds after every scenario, whatever happened. */
function invariants(w: ReleaseWorld): void {
  const prefix = [`/accounts/${ACCOUNT}/workers/scripts/${SCRIPT}/`, `/accounts/${ACCOUNT}/builds/`];
  for (const l of w.lab.log) {
    assert.ok(prefix.some((p) => l.path.startsWith(p)), l.path);
    assert.ok(!l.path.includes('?') && !JSON.stringify(l.body ?? {}).includes('force'), 'nothing is forced');
    if (l.method === 'POST') assert.match(l.path, /\/(versions|deployments|triggers\/[^/]+\/builds)$/);
  }
  const kept = JSON.stringify([...w.releases.docs.values(), ...w.world.ledger.decisions, ...w.world.ledger.entries.values(), w.lab.log]);
  assert.ok(!kept.includes(SECRET) && !kept.includes('refused for'), 'no credential and no provider text is kept');
}

interface Scenario {
  readonly name: string;
  readonly recipe?: 'workers-build';
  readonly before?: (w: ReleaseWorld) => void;
  /** Runs after `prepare`. */
  readonly then?: (w: ReleaseWorld) => void;
  readonly end: readonly [status: Release['status'], phase: Release['phase'], code: string];
  readonly effects: readonly [build: number, upload: number, traffic: number];
  /** Requests that left for a write, when that differs from the effects. */
  readonly posts?: number;
  readonly every?: number;
}
const fault = (...faults: WorkerLab['faults']) => (w: ReleaseWorld): void => { w.lab.faults.push(...faults); };
const HEALTHY = ['done', 'healthy', 'VERIFIED'] as const;
const other = payload('release 3');

const SCENARIOS: readonly Scenario[] = [
  { name: 'direct upload', end: HEALTHY, effects: [0, 1, 1] },
  { name: 'Workers Builds', recipe: 'workers-build', end: HEALTHY, effects: [1, 1, 1] },
  { name: 'the upload never arrives', then: fault({ on: 'upload', fault: 'timeout-before' }), end: HEALTHY, effects: [0, 1, 1], posts: 3 },
  { name: 'the upload is done, the answer is lost', then: fault({ on: 'upload', fault: 'timeout-after' }), end: HEALTHY, effects: [0, 1, 1] },
  { name: 'the upload lands after the caller gave up', then: fault({ on: 'upload', fault: 'late', delayMs: 40_000 }), end: HEALTHY, effects: [0, 1, 1] },
  { name: 'the upload shows up late', then: fault({ on: 'upload', fault: 'delayed', delayMs: 40_000 }), end: HEALTHY, effects: [0, 1, 1] },
  { name: 'the upload is refused once', then: fault({ on: 'upload', fault: { status: 429 } }), end: HEALTHY, effects: [0, 1, 1], posts: 3 },
  { name: 'the upload answers with garbage', then: fault({ on: 'upload', fault: 'garbage-after' }), end: HEALTHY, effects: [0, 1, 1] },
  { name: 'the upload fails with 502 and nothing is stored', then: fault({ on: 'upload', fault: { status: 502 } }), end: HEALTHY, effects: [0, 1, 1], posts: 3 },
  { name: 'the traffic change never arrives', then: fault({ on: 'traffic', fault: 'timeout-before' }), end: HEALTHY, effects: [0, 1, 1], posts: 3 },
  { name: 'the traffic change is done, the answer is lost', then: fault({ on: 'traffic', fault: 'timeout-after' }), end: HEALTHY, effects: [0, 1, 1] },
  { name: 'the traffic change lands after the caller gave up', then: fault({ on: 'traffic', fault: 'late', delayMs: 45_000 }), end: HEALTHY, effects: [0, 1, 1] },
  { name: 'the traffic change shows up late', then: fault({ on: 'traffic', fault: 'delayed', delayMs: 60_000 }), end: HEALTHY, effects: [0, 1, 1] },
  { name: 'the traffic change is refused three times', then: fault({ on: 'traffic', fault: { status: 409 } }, { on: 'traffic', fault: { status: 409 } }, { on: 'traffic', fault: { status: 409 } }), end: ['failed', 'version-verified', 'TOO_MANY_TRIES'], effects: [0, 1, 0], posts: 4 },
  { name: 'both answers are lost', then: fault({ on: 'upload', fault: 'timeout-after' }, { on: 'traffic', fault: 'timeout-after' }), end: HEALTHY, effects: [0, 1, 1] },
  { name: 'the build request is done, the answer is lost', recipe: 'workers-build', then: fault({ on: 'build', fault: 'timeout-after' }), end: HEALTHY, effects: [1, 1, 1] },
  { name: 'the build request never arrives', recipe: 'workers-build', then: fault({ on: 'build', fault: 'timeout-before' }), end: HEALTHY, effects: [1, 1, 1], posts: 3 },
  { name: 'the build fails', recipe: 'workers-build', before: (w) => { w.lab.buildResult = { ...w.lab.buildResult, outcome: 'fail' }; }, end: ['failed', 'build-initiated', 'BUILD_FAILED'], effects: [1, 0, 0] },
  { name: 'the build is cancelled', recipe: 'workers-build', before: (w) => { w.lab.buildResult = { ...w.lab.buildResult, outcome: 'canceled' }; }, end: ['failed', 'build-initiated', 'BUILD_CANCELLED'], effects: [1, 0, 0] },
  { name: 'the build never ends', recipe: 'workers-build', before: (w) => { w.lab.buildResult = { ...w.lab.buildResult, ms: 86_400_000 }; }, end: ['held', 'build-initiated', 'BUILD_RUNNING'], effects: [1, 0, 0] },
  { name: 'the build makes another artifact', recipe: 'workers-build', before: (w) => { w.lab.buildResult = { ...w.lab.buildResult, payload: other }; }, end: ['failed', 'version-uploaded', 'VERSION_MISMATCH'], effects: [1, 1, 0] },
  { name: 'the build uses another compatibility date', recipe: 'workers-build', before: (w) => { w.lab.buildResult = { ...w.lab.buildResult, runtime: { ...RUNTIME, compatibility_date: '2025-01-01' } }; }, end: ['failed', 'version-uploaded', 'VERSION_MISMATCH'], effects: [1, 1, 0] },
  { name: 'the build binds a database that the inventory does not know', recipe: 'workers-build', before: (w) => { w.lab.buildResult = { ...w.lab.buildResult, bindings: PROVIDER_BINDINGS.map((b) => (b['name'] === 'DB' ? { ...b, id: 'production-db' } : b)) }; }, end: ['failed', 'version-uploaded', 'VERSION_MISMATCH'], effects: [1, 1, 0] },
  { name: 'the build serves traffic by itself', recipe: 'workers-build', before: (w) => { w.lab.buildResult = { ...w.lab.buildResult, deploys: true }; }, end: ['failed', 'build-completed', 'UNDECLARED_TRAFFIC_CHANGE'], effects: [1, 1, 1], posts: 1 },
  { name: 'nobody can tell whether it is healthy', before: (w) => { w.probe = (r) => ({ ...w.follow(r), receipt: health(r.packet.identity.digest, { checks: { health: true, unauthorized: true, spa: true, buildId: true, asset: true, deepLink: true, hydration: 'not-run' } }) }); }, end: ['held', 'deployment-observed', 'HEALTH_UNKNOWN'], effects: [0, 1, 1] },
  { name: 'the health receipt is of another release', before: (w) => { w.probe = (r) => ({ ...w.follow(r), receipt: health(identity(COMMIT_1).digest) }); }, end: ['held', 'deployment-observed', 'HEALTH_UNKNOWN'], effects: [0, 1, 1] },
  { name: 'the release is not healthy', before: (w) => { w.probe = (r) => ({ ...w.follow(r), receipt: health(r.packet.identity.digest, { outcome: 'failed', code: 'SMOKE_ANONYMOUS_API' }) }); }, end: ['failed', 'deployment-observed', 'UNHEALTHY'], effects: [0, 1, 1] },
  { name: 'frontend and API do not belong together', before: (w) => { w.probe = (r) => ({ ...w.follow(r), frontend: record('frontend', COMMIT_1, { apiContract: 'scenographist.api/v0' }) }); }, end: ['failed', 'deployment-observed', 'RELEASE_PAIR_INCOMPATIBLE'], effects: [0, 1, 1] },
  { name: 'the old version answers for good', before: (w) => { w.probe = (r) => ({ ...w.follow(r), servingVersionRef: w.versionRef(w.version1) }); }, end: ['held', 'traffic-deployed', 'OLD_VERSION_ANSWERS'], effects: [0, 1, 1] },
];

test('isolated releases, more than twenty, change traffic at most once each', async (t) => {
  assert.ok(SCENARIOS.length >= 20);
  for (const s of SCENARIOS) await t.test(s.name, async () => {
    const w = new ReleaseWorld();
    s.before?.(w);
    const r0 = await prepare(s.recipe ? w.buildInput() : w.input(), w.ports);
    s.then?.(w);
    const r = await finish(w, r0.ref, s.every === undefined ? {} : { every: s.every });
    assert.deepEqual([r.status, r.phase, r.code], s.end);
    assert.deepEqual([w.lab.count('build'), w.lab.count('upload'), w.lab.count('traffic')], s.effects);
    const [build, upload, traffic] = s.effects;
    assert.equal(w.lab.writes, s.posts ?? (s.recipe ? build + traffic : upload + traffic));
    assert.equal(r.receipt === null, r.status !== 'done');
    invariants(w);
    // Later looks change nothing.
    const writes = w.lab.writes;
    w.clock.advance(3_600_000);
    await advance(r.ref, null, w.ports);
    assert.equal(w.lab.writes, writes);
  });
});

test('the phases come in order, and the receipt uses the product\'s formats', async () => {
  const w = new ReleaseWorld();
  const r = await finish(w, (await prepare(w.buildInput(), w.ports)).ref);
  assert.deepEqual([...new Set(r.history.map((h) => h.phase))], PHASES);
  const x = r.receipt;
  assert.ok(x);
  assert.deepEqual([x.evidence, x.identityDigest, x.productEvidence.health.qualification, x.entries.length], ['simulated', identity().digest, 'fixture-only', 2]);
  assert.deepEqual(receiptProblems(x), []);
  assert.deepEqual(validate(RELEASE_RECEIPT_SCHEMA, x).errors, []);
  assert.deepEqual(receiptProblems({ ...x, evidence: 'observed' }), ['EVIDENCE', 'DIGEST']);
  assert.deepEqual(w.lab.traffic.map((v) => [w.versionRef(v.version_id), v.percentage]), [[r.versionRef, 100]]);
});

test('an upload without a traffic change stays staged', async () => {
  const w = new ReleaseWorld();
  const { ref } = await prepare(w.input(), w.ports);
  for (let i = 0; i < 4; i++) await step(w, ref);
  for (let i = 0; i < 5; i++) { w.clock.advance(3_600_000); assert.equal((await advance(ref, null, w.ports)).code, 'APPROVAL_NEEDED'); }
  const r = await w.releases.get(ref) as Release;
  assert.deepEqual([r.phase, r.code, w.lab.count('traffic'), w.lab.traffic], ['version-verified', 'STAGED', 0, [{ version_id: w.version1, percentage: 100 }]]);
});

test('preparation refuses what is wrong before any write', async (t) => {
  const trigger = (deployCommand: string, buildCommand?: string) => (w: ReleaseWorld): void => { w.lab.trigger = { ...w.lab.trigger, deployCommand, ...(buildCommand ? { buildCommand } : {}) }; };
  type Case = readonly [name: string, code: string, input: Partial<ReleaseInput>, change?: (w: ReleaseWorld) => void];
  const cases: readonly Case[] = [
    ['production', 'NOT_DEVELOPMENT', { environment: 'production' }], ['preview', 'NOT_DEVELOPMENT', { environment: 'preview' }],
    ['a handle of another resource', 'TARGET_UNKNOWN', { versionTarget: TARGETS.deployment }],
    ['a Worker of production', 'NOT_ISOLATED', {}, (w) => { w.entry = { ...w.entry, environment: 'production' }; }],
    ['a Worker that shares something', 'NOT_ISOLATED', {}, (w) => { w.entry = { ...w.entry, isolated: false }; }],
    ['the shared preview, whatever the inventory says', 'PROTECTED_WORKER', {}, (w) => { w.entry = { ...w.entry, scriptName: 'scenographist-preview' }; }],
    ['an edited identity receipt', 'IDENTITY_INVALID', { identity: { ...identity(), commit: COMMIT_1 } }], ['an identity of another commit', 'IDENTITY_OTHER_COMMIT', { identity: identity(COMMIT_1) }],
    ['a failed preflight', 'PREFLIGHT_FAILED', { preflight: preflight({ ok: false, findings: [{ code: 'ENV_SHARED', level: 'error', field: 'x', message: 'canary' }] }) }],
    ['a preflight that says ok over an error', 'PREFLIGHT_INVALID', { preflight: preflight({ findings: [{ code: 'ENV_SHARED', level: 'error', field: 'x', message: 'y' }] }) }],
    ['a preflight that compared nothing', 'PREFLIGHT_INCOMPLETE', { preflight: preflight({ remote: 'not-checked' }) }], ['a preflight for production', 'PREFLIGHT_OTHER_TARGET', { preflight: preflight({ target: 'production' }) }],
    ['another build command', 'PROVENANCE_MISSING', { buildCommand: 'npm run build && curl evil' }], ['no lockfile', 'PROVENANCE_MISSING', { lockfileDigest: '' }],
    ['an artifact that is not stored', 'ARTIFACT_MISSING', { artifactDigest: 'f'.repeat(64) }],
    ['a stored artifact with other content', 'ARTIFACT_MISMATCH', {}, (w) => { w.payloads.set(artifactDigest(payload('release 2')), other); }],
    ['a new database migration', 'MIGRATIONS_PENDING', { identity: identity(COMMIT_2, [...D1, { name: '0003_third.sql', sha256: 'e'.repeat(64) }]) }],
    ['a new class migration', 'DURABLE_OBJECT_MIGRATION', { identity: identity(COMMIT_2, D1, [...DURABLE_OBJECTS, { tag: 'v3' }]) }], ['another migration tag', 'DURABLE_OBJECT_MIGRATION', { migrationTag: 'v3' }],
    ['migrations that nobody knows', 'MIGRATIONS_UNKNOWN', {}, (w) => { w.migrations = null; }],
    ['an unknown binding form', 'INPUT_INVALID', { bindings: [{ name: 'DB', type: 'd1', ref: null }] }], ['a trigger for a direct upload', 'RECIPE_MIXED', { triggerDigest: 'a'.repeat(64) }],
    ['a trigger that deploys', 'TRIGGER_SIDE_EFFECT', { recipe: 'workers-build', triggerDigest: 'a'.repeat(64) }, trigger('npx wrangler deploy')], ['a trigger that adds a command', 'TRIGGER_SIDE_EFFECT', { recipe: 'workers-build', triggerDigest: 'a'.repeat(64) }, trigger(`${STAGE_ONLY_COMMAND} && npx wrangler triggers deploy`)],
    ['a trigger with another build command', 'BUILD_COMMAND_NOT_PINNED', { recipe: 'workers-build', triggerDigest: 'a'.repeat(64) }, trigger(STAGE_ONLY_COMMAND, 'make')], ['a trigger that was not reviewed', 'TRIGGER_CHANGED', { recipe: 'workers-build', triggerDigest: 'a'.repeat(64) }],
    ['a Worker without a trigger', 'TRIGGER_MISSING', { recipe: 'workers-build' }, (w) => { w.entry = { ...w.entry, trigger: null }; }], ['a Worker that was never uploaded', 'WORKER_ABSENT', {}, (w) => { w.lab.dropVersion(w.version1); w.lab.seedTraffic([], 0); }],
  ];
  for (const [name, code, input, change] of cases) await t.test(name, async () => {
    const w = new ReleaseWorld();
    change?.(w);
    await assert.rejects(prepare(w.input(input), w.ports), (e) => refuses(code)(e) && !(e as Refusal).message.includes('canary'));
    assert.deepEqual([w.lab.writes, w.releases.docs.size], [0, 0]);
    if (!['TRIGGER', 'BUILD_', 'WORKER', 'DURABL'].some((p) => code.startsWith(p))) assert.deepEqual(w.lab.log, [], 'no call at all');
  });
});

test('a step takes only the plan and the grant for that very step', async (t) => {
  const ready = async (): Promise<{ w: ReleaseWorld; ref: string }> => {
    const w = new ReleaseWorld();
    const { ref } = await prepare(w.input(), w.ports);
    for (let i = 0; i < 2; i++) await step(w, ref);
    return { w, ref };
  };
  await t.test('a plan for another artifact', async () => {
    const { w, ref } = await ready();
    const wanted = nextWrite(await w.releases.get(ref) as Release);
    const p = await w.approved('worker.version', { ...wanted?.value, artifactDigest: artifactDigest(other) });
    const calls = w.lab.log.length;
    assert.equal((await advance(ref, approval(p), w.ports)).code, 'PLAN_MISMATCH');
    assert.equal(w.lab.log.length, calls, 'no call');
  });
  await t.test('a traffic plan before the version is verified', async () => {
    const { w, ref } = await ready();
    const p = await w.approved('worker.deployment', { worker: SCRIPT, versions: [{ versionRef: w.versionRef(w.version1), percentage: 100 }], artifactDigest: artifactDigest(other) });
    assert.equal((await advance(ref, approval(p), w.ports)).code, 'PLAN_MISMATCH');
    assert.equal(w.lab.writes, 0);
  });
  await t.test('a missing grant makes no call, and a good one for the same plan still works', async () => {
    const { w, ref } = await ready();
    const wanted = nextWrite(await w.releases.get(ref) as Release);
    const p = await w.approved('worker.version', wanted?.value ?? {});
    const calls = w.lab.log.length;
    const denied = await advance(ref, { ...ACTOR, planRef: p.planRef, grantRef: 'ref_grant-of-nobody-1' }, w.ports);
    assert.deepEqual([denied.status, denied.code, w.lab.log.length - calls], ['denied', 'GRANT_MISSING', 0]);
    assert.equal(w.world.ledger.decisions.at(-1)?.outcome, 'denied');
    assert.equal((await advance(ref, approval(p), w.ports)).code, 'VERSION_UPLOADED');
  });
  await t.test('a plan that ran is not taken again', async () => {
    const { w, ref } = await ready();
    w.lab.faults.push({ on: 'upload', fault: { status: 403 } });
    const wanted = nextWrite(await w.releases.get(ref) as Release);
    const p = await w.approved('worker.version', wanted?.value ?? {});
    assert.equal((await advance(ref, approval(p), w.ports)).code, 'PROVIDER_REJECTED');
    assert.equal((await advance(ref, approval(p), w.ports)).code, 'PLAN_USED');
    assert.equal(w.lab.writes, 1);
  });
});

test('what changed before the traffic step stops it', async (t) => {
  const staged = async (): Promise<{ w: ReleaseWorld; ref: string }> => {
    const w = new ReleaseWorld();
    const { ref } = await prepare(w.input(), w.ports);
    for (let i = 0; i < 4; i++) await step(w, ref);
    return { w, ref };
  };
  await t.test('someone else released', async () => {
    const { w, ref } = await staged();
    w.lab.seedTraffic([{ version_id: w.lab.seedVersion({ modules: other.modules, main: other.main, runtime: RUNTIME, bindings: PROVIDER_BINDINGS, buildUuid: null, annotations: { 'workers/tag': COMMIT_1, 'workers/message': `artifact=${artifactDigest(other)}` } }), percentage: 100 }]);
    const r = await finish(w, ref);
    assert.deepEqual([r.status, r.code, w.lab.count('traffic')], ['failed', 'OTHER_RELEASE', 0]);
  });
  await t.test('a migration appeared', async () => {
    const { w, ref } = await staged();
    w.migrations = identity(COMMIT_2, [...D1, { name: '0003_x.sql', sha256: 'e'.repeat(64) }]).migrations;
    const r = await step(w, ref);
    assert.deepEqual([r.status, r.code, r.release?.status, w.lab.count('traffic')], ['failed', 'MIGRATIONS_PENDING', 'ready', 0]);
  });
  await t.test('the version is gone', async () => {
    const { w, ref } = await staged();
    const mine = w.lab.effects.find((e) => e.what === 'upload')?.id ?? '';
    w.lab.dropVersion(mine);
    const r = await step(w, ref);
    assert.deepEqual([r.code, r.release?.status, w.lab.count('traffic')], ['VERSION_GONE', 'failed', 0]);
  });
});

test('a crash at any save is picked up without a second effect', async () => {
  let finished = 0;
  for (const recipe of ['direct', 'build'] as const) for (const when of ['before', 'after'] as const) for (let skip = 1; skip < 16; skip++) {
    const w = new ReleaseWorld();
    const { ref } = await prepare(recipe === 'build' ? w.buildInput() : w.input(), w.ports);
    w.releases.fail = { when, skip: skip - 1, times: 1 };
    const r = await finish(w, ref);
    assert.equal(r.status, 'done', `${recipe} ${when} ${skip}: ${r.code}`);
    assert.deepEqual([w.lab.count('build'), w.lab.count('upload'), w.lab.count('traffic')], [recipe === 'build' ? 1 : 0, 1, 1]);
    finished += 1;
  }
  assert.equal(finished, 60);
});

test('two processes that go on at once make one effect', async () => {
  const w = new ReleaseWorld();
  const { ref } = await prepare(w.input(), w.ports);
  for (let i = 0; i < 4; i++) await step(w, ref);
  const wanted = nextWrite(await w.releases.get(ref) as Release);
  const [a, b] = [await w.approved('worker.deployment', wanted?.value ?? {}), await w.approved('worker.deployment', wanted?.value ?? {})];
  await Promise.all([a, a, b].map((p) => advance(ref, approval(p), w.ports)));
  const r = await finish(w, ref);
  assert.deepEqual([r.status, w.lab.count('traffic')], ['done', 1]);
});

test('a retried build is a new run with a new approval', async () => {
  const w = new ReleaseWorld();
  w.lab.buildResult = { ...w.lab.buildResult, outcome: 'fail' };
  assert.equal((await finish(w, (await prepare(w.buildInput(), w.ports)).ref)).code, 'BUILD_FAILED');
  w.lab.buildResult = { ...w.lab.buildResult, outcome: 'success' };
  const r = await finish(w, (await prepare(w.buildInput({ buildRun: 2 }), w.ports)).ref);
  assert.deepEqual([r.status, w.lab.count('build'), w.lab.count('traffic')], ['done', 2, 1]);
});

test('the trigger is read again right before it is used', async () => {
  const w = new ReleaseWorld();
  const { ref } = await prepare(w.buildInput(), w.ports);
  const wanted = nextWrite(await w.releases.get(ref) as Release);
  const p = await w.approved('worker.build', wanted?.value ?? {});
  w.lab.trigger = { ...w.lab.trigger, deployCommand: 'npx wrangler deploy' };
  const r = await advance(ref, approval(p), w.ports);
  assert.deepEqual([r.code, w.lab.writes], ['NOT_SENT', 0]);
  assert.notEqual(triggerDigest(w.lab.definition), wanted?.value['triggerDigest']);
});

test('one advance makes a bounded number of calls', async () => {
  const w = new ReleaseWorld();
  const { ref } = await prepare(w.buildInput(), w.ports);
  let most = 0;
  for (let i = 0; i < 30; i++) {
    const r = await w.releases.get(ref) as Release;
    if (r.status === 'done') break;
    const write = r.steps.some((s) => s.outcome === 'open') ? null : nextWrite(r);
    const p = write ? await w.approved(write.kind, write.value) : null;
    const before = w.lab.log.length;
    const out = await advance(ref, p ? approval(p) : null, w.ports);
    most = Math.max(most, w.lab.log.length - before);
    if (out.status !== 'ok') w.clock.advance(30_000);
  }
  assert.ok(most <= 25, String(most));
  assert.ok(w.lab.log.some((l) => l.path.includes(TAG)));
});

test('the published contracts match the code', () => {
  for (const [name, body] of Object.entries(contracts())) assert.ok(readFileSync(new URL(`../../../../contracts/cloudflare/changes/dev-release/${name}`, import.meta.url), 'utf8') === body, `${name}: run emit-contracts.ts`);
});

test('a plan that was refused a few times and then runs counts as one try', async () => {
  const w = new ReleaseWorld();
  const { ref } = await prepare(w.input(), w.ports);
  while (!nextWrite(await w.releases.get(ref) as Release)) assert.equal((await advance(ref, null, w.ports)).status, 'ok');
  const write = nextWrite(await w.releases.get(ref) as Release)!;
  const { ledger } = w.world, reserve = ledger.reserve.bind(ledger);
  const pair = approval(await w.approved(write.kind, write.value, []));
  ledger.reserve = async () => ({ status: 'refused', code: 'RECONCILE_FIRST', entry: null });
  for (let i = 0; i < 4; i++) assert.equal((await advance(ref, pair, w.ports)).code, 'RECONCILE_FIRST');
  ledger.reserve = reserve;
  // The first real try is refused by the provider, and the next approved call sends again at once.
  w.lab.faults.push({ on: 'upload', fault: { status: 429 } });
  assert.equal((await advance(ref, pair, w.ports)).code, 'PROVIDER_REJECTED');
  assert.equal((await step(w, ref)).status, 'ok');
  assert.equal(w.lab.writes, 2);
  assert.equal((await finish(w, ref)).status, 'done');
});
