// One test for each finding of the second independent review.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Refusal } from '../../../../src/core/refusal.ts';
import { sha256 } from '../../../../src/core/digest.ts';
import { advance, artifactDigest, nextWrite, prepare, workerDeploy, type Approval, type Release, type ReleaseContext, type ReleaseInput } from '../../../../src/cloudflare/changes/dev-release/index.ts';
import { BINDINGS, COMMIT_1, COMMIT_2, payload, PROVIDER_BINDINGS, ReleaseWorld, RUNTIME, TARGETS } from '../../../../src/cloudflare/changes/dev-release/testing.ts';

const ACTOR = { requestId: '00000000-0000-4000-8000-000000000001', projectRef: 'ref_project-synthetic01', actorRef: 'ref_agent-executor01' };
const get = async (w: ReleaseWorld, ref: string): Promise<Release> => await w.releases.get(ref) as Release;
async function approval(w: ReleaseWorld, ref: string): Promise<Approval> {
  const write = nextWrite(await get(w, ref));
  assert.ok(write);
  const { planRef, grantRef } = await w.approved(write.kind, write.value);
  return { ...ACTOR, planRef, grantRef };
}
const next = async (w: ReleaseWorld, ref: string): Promise<string> => { const r = await get(w, ref); return (await advance(ref, !r.steps.some((s) => s.outcome === 'open') && nextWrite(r) ? await approval(w, ref) : null, w.ports)).code; };
const until = async (w: ReleaseWorld, input: ReleaseInput, phase: Release['phase']): Promise<string> => {
  const { ref } = await prepare(input, w.ports);
  for (let i = 0; i < 40 && (await get(w, ref)).phase !== phase; i++) { await next(w, ref); if ((await get(w, ref)).status === 'waiting') w.clock.advance(60_000); }
  assert.equal((await get(w, ref)).phase, phase);
  return ref;
};
const refuses = (code: string) => (e: unknown): boolean => { assert.ok(e instanceof Refusal, String(e)); assert.equal(e.code, code, e.message); return true; };
const upload = (w: ReleaseWorld, text: string, commit: string): string => w.lab.seedVersion({ modules: payload(text).modules, main: 'index.js', runtime: RUNTIME, bindings: PROVIDER_BINDINGS, buildUuid: null, annotations: { 'workers/tag': commit, 'workers/message': `artifact=${artifactDigest(payload(text))}` } });

const newestId = async (w: ReleaseWorld): Promise<string> => w.lab.effects.filter((e) => e.what === 'upload').at(-1)?.id ?? '';

test('a matching traffic projection with uncertain artifact evidence cannot verify the release', async () => {
  const w = new ReleaseWorld();
  const ref = await until(w, w.input(), 'traffic-deployed');
  const version = w.lab.version(w.lab.traffic[0]!.version_id);
  assert.ok(version);
  const label = version.annotations['workers/message'];
  const contradict = () => Object.assign(version.annotations, { 'workers/message': `artifact=${'f'.repeat(64)}` });
  const restore = () => Object.assign(version.annotations, { 'workers/message': label });

  const digest = (await w.adapter.read(TARGETS.deployment, 'worker.deployment')).digest;
  contradict();
  const uncertain = await w.adapter.read(TARGETS.deployment, 'worker.deployment');
  assert.deepEqual([uncertain.digest, uncertain.unknownFields], [digest, ['/artifactDigest']]);
  assert.equal(await next(w, ref), 'DEPLOYMENT_UNKNOWN');
  assert.deepEqual([(await get(w, ref)).phase, (await get(w, ref)).receipt], ['traffic-deployed', null]);

  restore();
  assert.equal(await next(w, ref), 'SERVING');
  contradict();
  assert.equal(await next(w, ref), 'DEPLOYMENT_UNKNOWN');
  assert.deepEqual([(await get(w, ref)).phase, (await get(w, ref)).receipt], ['deployment-observed', null]);

  restore();
  assert.equal(await next(w, ref), 'VERIFIED');
  assert.deepEqual([w.lab.count('upload'), w.lab.count('traffic')], [1, 1]);
});

test('1. another release waits until a lost traffic change can no longer land', async () => {
  const w = new ReleaseWorld();
  const one = await until(w, w.input(), 'version-verified');
  const two = await until(w, w.input(), 'version-verified');
  w.lab.faults.push({ on: 'traffic', fault: 'late', delayMs: 300_000 });
  await next(w, one);
  w.clock.advance(120_000);
  assert.equal(await next(w, one), 'OUTCOME_UNKNOWN');
  assert.equal(await next(w, two), 'TARGET_BUSY');
  w.clock.advance(200_000);
  // It landed, and it is the first release that says so.
  assert.equal(await next(w, one), 'TRAFFIC_MOVED');
  assert.deepEqual([w.lab.count('traffic'), w.lab.log.filter((l) => l.method === 'POST' && l.path.endsWith('/deployments')).length], [1, 1]);
});

test('1. a deployment that carries our mark has landed, so nobody has to wait for it', async () => {
  for (const [byHand, code] of [[false, 'APPLIED'], [true, 'APPLIED_WITHOUT_ACK']] as const) {
    const w = new ReleaseWorld();
    const ref = await until(w, w.input(), 'version-verified');
    w.lab.faults.push({ on: 'traffic', fault: byHand ? 'timeout-before' : 'timeout-after' });
    const p = await approval(w, ref);
    if (byHand) { const { dispatch } = w.adapter; w.adapter.dispatch = async (q) => { const v = w.lab.version(w.lab.traffic[0]?.version_id ?? ''); assert.ok(v); w.adapter.dispatch = dispatch; const sent = dispatch.call(w.adapter, q); w.lab.seedTraffic([{ version_id: (await newestId(w)), percentage: 100 }]); return sent; }; }
    await advance(ref, p, w.ports);
    assert.equal((await w.world.ledger.find(p.planRef))?.code, code);
  }
});

test('2. an artifact is only released as what its own build says it is', async () => {
  const w = new ReleaseWorld();
  await assert.rejects(prepare(w.input({ artifactDigest: artifactDigest(payload('release 1')) }), w.ports), refuses('PROVENANCE_OTHER'));
  await assert.rejects(prepare(w.input({ lockfileDigest: 'a'.repeat(64) }), w.ports), refuses('PROVENANCE_OTHER'));
  w.built(payload('release 2'), COMMIT_2, { buildCommand: 'npm run other' });
  await assert.rejects(prepare(w.input(), w.ports), refuses('PROVENANCE_OTHER'));
  w.built(payload('release 2'), COMMIT_2, { artifactDigest: 'b'.repeat(64) });
  await assert.rejects(prepare(w.input(), w.ports), refuses('PROVENANCE_MISSING'));
  w.records.clear();
  await assert.rejects(prepare(w.input(), w.ports), refuses('PROVENANCE_MISSING'));
  assert.equal(w.lab.writes, 0);
});

test('3. a secret that comes or goes is refused before anything is sent', async () => {
  const w = new ReleaseWorld();
  const none = BINDINGS.filter((b) => b.type !== 'secret');
  for (const bindings of [none, [...BINDINGS, { name: 'OTHER_SECRET', type: 'secret', ref: 'ref_dev-lab-secret-002' } as const]]) {
    await assert.rejects(prepare(w.input({ bindings }), w.ports), refuses('SECRETS_DIFFER'));
    await assert.rejects(prepare(w.buildInput({ bindings }), w.ports), refuses('SECRETS_DIFFER'));
  }
});

test('4. a direct upload keeps static files only when they are those of this release', async () => {
  const w = new ReleaseWorld();
  await until(w, w.input(), 'version-uploaded');
  const body = w.lab.log.find((l) => l.method === 'POST' && l.path.endsWith('/versions'))?.body?.['metadata'] as { keep_assets?: boolean };
  assert.equal(body.keep_assets, true);
  for (const assetsDigest of [sha256('other files'), null]) {
    const other = new ReleaseWorld();
    other.built(payload('release 2'), COMMIT_2, { assetsDigest });
    await assert.rejects(prepare(other.input(), other.ports), refuses('ASSETS_DIFFER'));
    // A build uploads its own files.
    assert.equal((await prepare(other.buildInput(), other.ports)).status, 'ready');
  }
  const unknown = new ReleaseWorld();
  unknown.records.delete(artifactDigest(payload('release 1')));
  await assert.rejects(prepare(unknown.input(), unknown.ports), refuses('ASSETS_DIFFER'));
  // Someone uploads after the review. Its files would be kept instead.
  const later = new ReleaseWorld();
  const ref = await until(later, later.input(), 'build-completed');
  upload(later, 'release 9', COMMIT_1);
  assert.equal(await next(later, ref), 'NEWEST_CHANGED');
  assert.deepEqual([(await get(later, ref)).status, later.lab.writes], ['failed', 0]);
});

test('5. builds are counted over all pages', async () => {
  for (const n of [49, 50, 120]) {
    const w = new ReleaseWorld();
    for (let i = 0; i < n; i++) w.lab.seedBuild(i % 2 ? COMMIT_2 : COMMIT_1);
    assert.equal(await w.adapter.builds(TARGETS.version, COMMIT_2), Math.floor(n / 2));
    const ref = await until(w, w.buildInput({ buildRun: Math.floor(n / 2) + 1 }), 'version-verified');
    assert.equal((await get(w, ref)).code, 'STAGED');
  }
  const many = new ReleaseWorld();
  for (let i = 0; i < 1_000; i++) many.lab.seedBuild(COMMIT_1);
  await assert.rejects(many.adapter.builds(TARGETS.version, COMMIT_2));
});

test('6. the same call after its step has ended gives its outcome', async () => {
  const w = new ReleaseWorld();
  const ctx: ReleaseContext = { ...w.ports, projectRef: ACTOR.projectRef, actorRef: ACTOR.actorRef };
  const ref = await until(w, w.input(), 'version-verified');
  const p = await approval(w, ref);
  const q = { v: 1, requestId: ACTOR.requestId, target: TARGETS.deployment, step: 'traffic', releaseRef: ref, planRef: p.planRef, grantRef: p.grantRef };
  assert.equal((await workerDeploy(q, ctx)).status, 'ok');
  const n = w.lab.writes;
  const again = await workerDeploy(q, ctx);
  assert.deepEqual([again.status, w.lab.writes, w.world.ledger.decisions.at(-1)?.outcome], ['ok', n, 'allowed']);
  for (const change of [{ grantRef: 'ref_grant-of-nobody-1' }, { step: 'version-upload' }, { target: TARGETS.version }]) assert.equal((await workerDeploy({ ...q, ...change }, ctx)).status, 'denied');
  assert.equal((await workerDeploy(q, { ...ctx, actorRef: 'ref_agent-other000001' })).status, 'denied');
  const bad = new ReleaseWorld();
  const ref2 = await until(bad, bad.input(), 'version-verified');
  const p2 = await approval(bad, ref2);
  bad.lab.faults.push({ on: 'traffic', fault: { status: 409 } });
  const [q2, ctx2] = [{ ...q, releaseRef: ref2, planRef: p2.planRef, grantRef: p2.grantRef }, { ...bad.ports, projectRef: ACTOR.projectRef, actorRef: ACTOR.actorRef }];
  assert.deepEqual([(await workerDeploy(q2, ctx2)).status, (await workerDeploy(q2, ctx2)).status], ['failed', 'failed']);
});

test('7. an upload by someone else right after ours does not take its place', async () => {
  const w = new ReleaseWorld();
  const ref = await until(w, w.input(), 'build-completed');
  w.lab.faults.push({ on: 'upload', fault: 'timeout-after' });
  const find = w.adapter.find.bind(w.adapter);
  // It comes after the executor has read our version, and before the release looks for it.
  w.adapter.find = async (target, fits) => { if (w.lab.count('upload') === 1 && w.world.ledger.entries.size && [...w.world.ledger.entries.values()].every((e) => e.state === 'succeeded')) { w.adapter.find = find; upload(w, 'release 9', COMMIT_1); } return find(target, fits); };
  await next(w, ref);
  const r = await get(w, ref);
  assert.equal(r.phase, 'version-uploaded');
  assert.equal(await next(w, ref), 'STAGED');
  assert.notEqual(r.versionRef, (await w.adapter.newest(TARGETS.version))?.versionRef);
});

test('8. a build that somebody else started is not ours', async () => {
  const w = new ReleaseWorld();
  const { ref } = await prepare(w.buildInput(), w.ports);
  w.lab.seedBuild(COMMIT_2);
  assert.equal((await advance(ref, null, w.ports)).code, 'BUILD_RUN_TAKEN');
  const r = await get(w, ref);
  assert.deepEqual([r.status, w.lab.writes], ['failed', 0]);
});

test('an old version without a runtime does not stop a release', async () => {
  const w = new ReleaseWorld();
  const id = w.lab.traffic[0]?.version_id ?? '';
  const first = w.lab.version(id);
  assert.ok(first);
  const { id: _id, ...like } = first;
  w.lab.seedVersion({ ...like, runtime: {}, annotations: {} });
  w.lab.seedVersion(like);
  const ref = await until(w, w.input(), 'build-completed');
  const p = await approval(w, ref);
  const refused = { ...p, grantRef: 'ref_grant-that-is-not-there' };
  assert.deepEqual([(await advance(ref, refused, w.ports)).code, (await advance(ref, refused, w.ports)).code], ['GRANT_MISSING', 'GRANT_MISSING']);
  assert.equal((await advance(ref, p, w.ports)).status, 'ok');
  assert.equal(w.lab.count('upload'), 1);
});
