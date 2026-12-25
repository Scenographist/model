// Each check on its own, where another check would usually catch the same fault first.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '../../../../src/core/json-schema.ts';
import type { ChangePlan, DispatchRequest, Value } from '../../../../src/cloudflare/changes/planner/index.ts';
import { advance, artifactDigest, nextWrite, prepare, type Approval, type Release, type ReleaseInput, type WorkerEntry } from '../../../../src/cloudflare/changes/dev-release/index.ts';
import { BINDINGS, COMMIT_1, COMMIT_2, health, payload, PROVIDER_BINDINGS, record, ReleaseWorld, RUNTIME, TARGETS } from '../../../../src/cloudflare/changes/dev-release/testing.ts';

const ACTOR = { requestId: '00000000-0000-4000-8000-000000000001', projectRef: 'ref_project-synthetic01', actorRef: 'ref_agent-executor01' };
const get = async (w: ReleaseWorld, ref: string): Promise<Release> => await w.releases.get(ref) as Release;
const approval = async (w: ReleaseWorld, ref: string): Promise<Approval> => { const n = nextWrite(await get(w, ref)); assert.ok(n); const { planRef, grantRef } = await w.approved(n.kind, n.value); return { ...ACTOR, planRef, grantRef }; };
const to = async (w: ReleaseWorld, input: ReleaseInput, phase: Release['phase']): Promise<string> => {
  const { ref } = await prepare(input, w.ports);
  for (let i = 0; (await get(w, ref)).phase !== phase; i++) { assert.ok(i < 30, (await get(w, ref)).code); const r = await get(w, ref); if ((await advance(ref, nextWrite(r) && !r.steps.some((s) => s.outcome === 'open') ? await approval(w, ref) : null, w.ports)).status === 'pending') w.clock.advance(121_000); }
  return ref;
};
const versionId = (w: ReleaseWorld): string => w.lab.effects.filter((e) => e.what === 'upload').at(-1)?.id ?? '';
const version = async (w: ReleaseWorld): Promise<Value> => (await prepare(w.input(), w.ports)).packet.wanted.version;
const base = (w: ReleaseWorld): Omit<DispatchRequest, 'operationId' | 'targetRef' | 'value'> => ({ environment: 'development', afterDigest: 'a'.repeat(64), idempotencyDigest: 'b'.repeat(64), deadlineMs: 5_000, notAfter: new Date(w.clock.now() + 60_000).toISOString() });

test('an upload is prepared only from exactly what was approved', async () => {
  const cases: [string, (w: ReleaseWorld, q: DispatchRequest) => DispatchRequest][] = [
    ['production', (_w, q) => ({ ...q, environment: 'production' })], ['no value', (_w, q) => ({ ...q, value: null })], ['another Worker', (_w, q) => ({ ...q, value: { ...q.value, worker: 'other' } })],
    ['too late', (w, q) => ({ ...q, notAfter: new Date(w.clock.now()).toISOString() })], ['built elsewhere', (_w, q) => ({ ...q, value: { ...q.value, recipe: 'workers-build' } })], ['another target', (_w, q) => ({ ...q, targetRef: TARGETS.deployment })],
    ['no payload', (w, q) => { w.payloads.clear(); return q; }], ['another payload', (w, q) => { w.payloads.set(String(q.value?.['artifactDigest']), payload('something else')); return q; }],
    ['another setting', (w, q) => { const p = { ...payload('release 2'), settings: { ENVIRONMENT: 'production', RL_DEFAULT: payload('').settings['RL_DEFAULT'] as JsonObject } }; w.payloads.set(artifactDigest(p), p); return { ...q, value: { ...q.value, artifactDigest: artifactDigest(p) } }; }],
    ['unknown resource', (_w, q) => ({ ...q, value: { ...q.value, bindings: BINDINGS.map((b) => (b.name === 'DB' ? { ...b, ref: 'ref_database-other0001' } : { ...b })) } })],
    ...([{ environment: 'preview' }, { environment: 'production' }, { isolated: false }] as Partial<WorkerEntry>[]).map((change): [string, (w: ReleaseWorld, q: DispatchRequest) => DispatchRequest] => [JSON.stringify(change), (w, q) => { w.entry = { ...w.entry, ...change }; return q; }]),
  ];
  for (const [name, change] of [['as approved', (_w: ReleaseWorld, q: DispatchRequest) => q] as const, ...cases]) {
    const w = new ReleaseWorld();
    const q: DispatchRequest = { ...base(w), operationId: 'worker.deploy/version-upload', targetRef: TARGETS.version, value: await version(w) };
    const n = w.lab.writes;
    const r = await w.adapter.dispatch(change(w, q));
    assert.deepEqual([r.kind, w.lab.writes - n], name === 'as approved' ? ['accepted', 1] : ['not-sent', 0], name);
  }
});

test('a build starts only from the approved trigger', async () => {
  const start = async (change: (w: ReleaseWorld) => void, redigest = false): Promise<string> => {
    const w = new ReleaseWorld();
    let value = (await prepare(w.buildInput(), w.ports)).packet.wanted.build as Value;
    change(w);
    // Even an approval of a wrong trigger does not make it a good one.
    if (redigest) value = { ...value, triggerDigest: w.buildInput().triggerDigest };
    const { kind } = await w.adapter.dispatch({ ...base(w), operationId: 'worker.build/trigger', targetRef: TARGETS.trigger, value });
    assert.equal(w.lab.writes, kind === 'accepted' ? 1 : 0);
    return kind;
  };
  assert.equal(await start(() => {}), 'accepted');
  assert.equal(await start((w) => { w.lab.trigger = { ...w.lab.trigger, branch: 'main' }; }), 'not-sent');
  assert.equal(await start((w) => { w.lab.trigger = { ...w.lab.trigger, deployCommand: 'npx wrangler deploy' }; }, true), 'not-sent');
});

test('traffic goes only to a readable version with the approved artifact', async () => {
  for (const [name, bindings, digest, kind] of [['good', PROVIDER_BINDINGS, null, 'accepted'], ['unreadable', [...PROVIDER_BINDINGS, { name: 'X', type: 'new_kind' }], null, 'not-sent'], ['another artifact', PROVIDER_BINDINGS, 'c'.repeat(64), 'not-sent']] as const) {
    const w = new ReleaseWorld();
    const p = payload('release 2');
    const id = w.lab.seedVersion({ modules: p.modules, main: p.main, runtime: RUNTIME, bindings, buildUuid: null, annotations: { 'workers/tag': COMMIT_2, 'workers/message': `artifact=${artifactDigest(p)}` } });
    const r = await w.adapter.dispatch({ ...base(w), operationId: 'worker.deploy/traffic', targetRef: TARGETS.deployment, value: { worker: w.entry.scriptName, versions: [{ versionRef: w.versionRef(id), percentage: 100 }], artifactDigest: digest ?? artifactDigest(p) } });
    assert.deepEqual([r.kind, w.lab.writes], [kind, kind === 'accepted' ? 1 : 0], name);
  }
});

test('whatever cannot be read for certain is named', async () => {
  const p = payload('release 2');
  const facts = async (bindings: readonly JsonObject[], annotations: JsonObject): Promise<readonly string[]> => {
    const w = new ReleaseWorld();
    w.lab.seedVersion({ modules: p.modules, main: p.main, runtime: RUNTIME, bindings, buildUuid: null, annotations });
    return (await w.adapter.newest(TARGETS.version))?.unknownFields ?? [];
  };
  const own = { 'workers/tag': COMMIT_2, 'workers/message': `artifact=${artifactDigest(p)}` };
  assert.deepEqual(await facts(PROVIDER_BINDINGS, own), []);
  assert.deepEqual(await facts([{ name: 'X', type: 'new_kind' }], own), ['/bindings/X']);
  assert.deepEqual(await facts([{ name: 'DB', type: 'd1', id: 'production-database' }], own), ['/bindings/DB/ref']);
  assert.deepEqual(await facts([], { ...own, 'workers/message': `artifact=${'c'.repeat(64)}` }), ['/artifactDigest']);
  assert.deepEqual(await facts([], {}), ['/sourceCommit']);
});

test('a build by another trigger, or with other commands, does not count', async () => {
  const other = new ReleaseWorld();
  await to(other, other.buildInput(), 'version-uploaded');
  other.entry = { ...other.entry, trigger: { ref: TARGETS.trigger, uuid: '00000000-0000-4000-8000-0000000000a9' } };
  assert.deepEqual((await other.adapter.newest(TARGETS.version))?.unknownFields, ['/sourceCommit']);
  for (const change of [{ buildCommand: 'npm run other' }, { deployCommand: 'npx wrangler deploy' }]) {
    const w = new ReleaseWorld();
    const wanted = (await prepare(w.buildInput(), w.ports)).packet.wanted.build as Value;
    w.lab.trigger = { ...w.lab.trigger, ...change };
    await w.lab.send({ operationId: 'x', method: 'POST', path: `/accounts/${w.entry.accountId}/builds/triggers/${w.entry.trigger?.uuid ?? ''}/builds`, body: { commit_hash: COMMIT_2 } }, { credential: { ref: 'x', secret: 'synthetic-credential-dev' }, requestId: 'x' });
    assert.equal((await w.adapter.build(TARGETS.trigger, wanted)).code, 'BUILD_OTHER_COMMANDS');
  }
});

test('a stored plan of another kind or target, or a rollback, is not the plan of the step', async () => {
  for (const change of [(p: ChangePlan) => ({ ...p, target: { ...p.target, kind: 'worker.build' as const } }), (p: ChangePlan) => ({ ...p, target: { ...p.target, ref: TARGETS.deployment } }), (p: ChangePlan) => ({ ...p, action: 'rollback' as const })]) {
    const w = new ReleaseWorld();
    const ref = await to(w, w.input(), 'build-completed');
    const a = await approval(w, ref);
    w.world.planDocs.set(a.planRef, change(w.world.planDocs.get(a.planRef) as ChangePlan));
    assert.deepEqual([(await advance(ref, a, w.ports)).code, w.lab.writes], ['PLAN_MISMATCH', 0]);
  }
});

test('what changes between two steps is noticed at the next one', async () => {
  const stranger = (w: ReleaseWorld): void => w.lab.seedTraffic([{ version_id: w.version1, percentage: 100 }]);
  // The version changes after it was verified, right before traffic goes to it.
  const w = new ReleaseWorld();
  const ref = await to(w, w.input(), 'version-verified');
  const a = await approval(w, ref);
  Object.assign(w.lab.version(versionId(w)) as object, { bindings: PROVIDER_BINDINGS.slice(1) });
  const r = await advance(ref, a, w.ports);
  assert.deepEqual([r.code, r.release?.status, w.lab.count('traffic')], ['VERSION_MISMATCH', 'failed', 0]);

  const early = new ReleaseWorld();
  const one = await to(early, early.input(), 'version-uploaded');
  early.lab.seedTraffic([{ version_id: early.version1, percentage: 50 }, { version_id: versionId(early), percentage: 50 }]);
  assert.equal((await advance(one, null, early.ports)).code, 'UNDECLARED_TRAFFIC_CHANGE');

  const moved = new ReleaseWorld();
  const two = await to(moved, moved.input(), 'traffic-deployed');
  stranger(moved);
  assert.equal((await advance(two, null, moved.ports)).code, 'SUPERSEDED');

  // Someone else releases while the health check runs.
  const during = new ReleaseWorld();
  const three = await to(during, during.input(), 'deployment-observed');
  during.probe = (x) => { const answer = during.follow(x); stranger(during); return answer; };
  assert.deepEqual([(await advance(three, null, during.ports)).code, (await get(during, three)).receipt], ['SUPERSEDED', null]);
});

test('a health receipt of another environment or commit is not ours', async () => {
  for (const [change, code] of [[(x: Release) => ({ receipt: health(x.packet.identity.digest, { environment: 'production' }) }), 'HEALTH_UNKNOWN'], [() => ({ api: record('api', COMMIT_1) }), 'OLD_VERSION_ANSWERS']] as const) {
    const w = new ReleaseWorld();
    const ref = await to(w, w.input(), 'deployment-observed');
    w.probe = (x) => ({ ...w.follow(x), ...change(x) });
    assert.deepEqual([(await advance(ref, null, w.ports)).code, (await get(w, ref)).receipt], [code, null]);
  }
});

test('a stored packet that was edited is not followed', async () => {
  const w = new ReleaseWorld();
  const { ref } = await prepare(w.input(), w.ports);
  const doc = w.releases.docs.get(ref) as Release;
  w.releases.docs.set(ref, { ...doc, packet: { ...doc.packet, worker: 'other' } });
  const r = await advance(ref, null, w.ports).catch((e: Error) => ({ status: 'refused', code: e.message }));
  assert.notEqual(r.status, 'ok');
  assert.equal(w.lab.writes, 0);
});

test('a version with something unreadable is not taken for ours', async () => {
  const w = new ReleaseWorld();
  const ref = await to(w, w.input(), 'build-completed');
  const p = payload('release 2');
  w.lab.seedVersion({ modules: p.modules, main: p.main, runtime: RUNTIME, bindings: PROVIDER_BINDINGS.map((b) => (b['name'] === 'BUCKET' ? { ...b, jurisdiction: 'eu' } : b)), buildUuid: null, annotations: { 'workers/tag': COMMIT_2, 'workers/message': `artifact=${artifactDigest(p)}` } });
  assert.equal((await advance(ref, null, w.ports)).code, 'APPROVAL_NEEDED');
});
