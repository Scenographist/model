// One test for each finding of the independent review of this code.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '../../../../src/core/json-schema.ts';
import { Refusal } from '../../../../src/core/refusal.ts';
import { execute, QUIET_MS } from '../../../../src/cloudflare/changes/planner/index.ts';
import { advance, artifactDigest, nextWrite, prepare, releasePair, settingRef, workerDeploy, type Approval, type Release, type ReleaseContext, type ReleaseInput } from '../../../../src/cloudflare/changes/dev-release/index.ts';
import { BINDINGS, COMMIT_1, COMMIT_2, payload, preflight, PROVIDER_BINDINGS, record, ReleaseWorld, RUNTIME, TARGETS } from '../../../../src/cloudflare/changes/dev-release/testing.ts';

const ACTOR = { requestId: '00000000-0000-4000-8000-000000000001', projectRef: 'ref_project-synthetic01', actorRef: 'ref_agent-executor01' };
const get = async (w: ReleaseWorld, ref: string): Promise<Release> => await w.releases.get(ref) as Release;
async function approval(w: ReleaseWorld, ref: string): Promise<Approval> {
  const write = nextWrite(await get(w, ref));
  assert.ok(write);
  const { planRef, grantRef } = await w.approved(write.kind, write.value);
  return { ...ACTOR, planRef, grantRef };
}
async function run(w: ReleaseWorld, ref: string, steps = 80): Promise<Release> {
  for (let i = 0; i < steps; i++) {
    const r = await get(w, ref);
    if (['done', 'failed', 'held'].includes(r.status)) return r;
    const write = r.steps.some((s) => s.outcome === 'open') ? null : nextWrite(r);
    let out = null;
    try { out = await advance(ref, write ? await approval(w, ref) : null, w.ports); } catch (e) { if (!(e instanceof Refusal)) throw e; }
    if (out?.status !== 'ok') w.clock.advance(30_000);
  }
  return get(w, ref);
}
const to = async (w: ReleaseWorld, input: ReleaseInput, phase: Release['phase']): Promise<string> => {
  const { ref } = await prepare(input, w.ports);
  while ((await get(w, ref)).phase !== phase) { const r = await get(w, ref); await advance(ref, nextWrite(r) ? await approval(w, ref) : null, w.ports); }
  return ref;
};
const refuses = (code: string) => (e: unknown): boolean => { assert.ok(e instanceof Refusal, String(e)); assert.equal(e.code, code, e.message); return true; };
const changed = (name: string, more: JsonObject): JsonObject[] => PROVIDER_BINDINGS.map((b) => (b['name'] === name ? { ...b, ...more } : b));

test('H1. a binding with anything that the adapter does not know is not equal', async () => {
  for (const [name, more] of [['BUCKET', { jurisdiction: 'eu' }], ['GENERATION_JOB', { script_name: 'scenographist-production' }], ['GENERATION_QUEUE', { delivery_delay: 5 }]] as const) {
    const w = new ReleaseWorld();
    w.lab.buildResult = { ...w.lab.buildResult, bindings: changed(name, more) };
    const r = await run(w, (await prepare(w.buildInput(), w.ports)).ref);
    assert.deepEqual([r.status, r.code, r.fields, w.lab.count('traffic')], ['failed', 'VERSION_MISMATCH', [`/bindings/${name}`], 0]);
  }
});

test('H2. a setting can only be what its type has', async () => {
  const bad = [{ name: 'BACKDOOR', type: 'service', service: 'scenographist-production' }, { namespace_id: '1', simple: { limit: 1, period: 60 }, type: 'service' }, { namespace_id: '1', simple: { limit: 1, period: 60, x: 1 } }, 'text'];
  for (const setting of bad) {
    const w = new ReleaseWorld();
    const p = { ...payload('release 2'), settings: { ENVIRONMENT: 'development', RL_DEFAULT: setting } };
    w.built(p, COMMIT_2);
    const ref = await to(w, w.input({ bindings: BINDINGS.map((b) => (b.name === 'RL_DEFAULT' ? { ...b, ref: settingRef(setting) } : b)) }), 'build-completed');
    assert.equal((await advance(ref, await approval(w, ref), w.ports)).code, 'NOT_SENT');
    assert.equal(w.lab.writes, 0);
  }
});

test('M1. the audit says what the tool says, and does not invent a record', async () => {
  const w = new ReleaseWorld();
  const ctx: ReleaseContext = { ...w.ports, projectRef: ACTOR.projectRef, actorRef: ACTOR.actorRef };
  const ref = await to(w, w.input(), 'version-verified');
  const p = await approval(w, ref);
  const q = { v: 1, requestId: ACTOR.requestId, target: TARGETS.deployment, step: 'traffic', releaseRef: ref, planRef: p.planRef, grantRef: p.grantRef };
  const last = (): string => { const d = w.world.ledger.decisions.at(-1); return `${d?.outcome}:${d?.code}`; };
  w.migrations = null;
  assert.deepEqual([(await workerDeploy(q, ctx)).status, last()], ['failed', 'denied:MIGRATIONS_UNKNOWN']);
  const again = new ReleaseWorld();
  const ref2 = await to(again, again.input(), 'version-verified');
  const p2 = await approval(again, ref2);
  const q2 = { ...q, releaseRef: ref2, planRef: p2.planRef, grantRef: p2.grantRef };
  const ctx2: ReleaseContext = { ...again.ports, projectRef: ACTOR.projectRef, actorRef: ACTOR.actorRef };
  again.lab.faults.push({ on: 'traffic', fault: 'delayed' });
  assert.equal((await workerDeploy(q2, ctx2)).status, 'pending');
  assert.equal((await workerDeploy({ ...q2, grantRef: 'ref_grant-of-nobody-1' }, ctx2)).warnings[0], 'other-actor');
  assert.equal((await workerDeploy(q2, { ...ctx2, actorRef: 'ref_agent-other000001' })).warnings[0], 'other-actor');
  again.clock.advance(40_000);
  assert.equal((await workerDeploy(q2, ctx2)).status, 'ok');
  assert.equal(again.world.ledger.decisions.at(-1)?.outcome, 'allowed');
  again.world.ledger.failAt = { at: 'recordDecision', when: 'before', times: 1 };
  assert.deepEqual((await workerDeploy(q2, ctx2)).status, 'unavailable');
});

test('M2. no text of a caller or of Cloudflare is stored', async () => {
  const canary = 'token=canary-secret';
  const w = new ReleaseWorld();
  const { ref } = await prepare(w.input({ preflight: preflight({ findings: [{ code: canary, level: 'warning', field: canary, message: canary }] }) }), w.ports);
  assert.equal((await advance(ref, { ...ACTOR, planRef: 'ref_plan-000000000001', grantRef: canary }, w.ports)).code, 'APPROVAL_INVALID');
  w.lab.buildResult = { ...w.lab.buildResult, bindings: changed('DB', { name: canary }) };
  const r = await run(w, (await prepare(w.buildInput(), w.ports)).ref);
  assert.deepEqual([r.code, r.fields.includes('/bindings/UNREADABLE')], ['VERSION_MISMATCH', true]);
  const other = new ReleaseWorld();
  other.lab.seedTraffic([{ version_id: other.lab.seedVersion({ modules: payload('x').modules, main: 'index.js', runtime: RUNTIME, bindings: PROVIDER_BINDINGS, buildUuid: null, annotations: { 'workers/tag': canary, 'workers/message': `artifact=${artifactDigest(payload('x'))}` } }), percentage: 100 }]);
  for (const input of [other.input(), other.buildInput()]) await assert.rejects(prepare(input, other.ports), (e) => refuses('SERVING_VERSION_UNKNOWN')(e) && !String(e).includes('canary'));
  assert.ok(!JSON.stringify([...w.releases.docs.values(), ...other.releases.docs.values()]).includes('canary'));
});

test('M3. a change that landed for another caller, or late, is noticed', async () => {
  const w = new ReleaseWorld();
  const ref = await to(w, w.input(), 'version-verified');
  const p = await approval(w, ref);
  // The first caller stops between its check and its reservation. A second one is refused and closes the step.
  const { reserve } = w.world.ledger;
  let second: Promise<unknown> | null = null;
  w.world.ledger.reserve = async function (e) {
    w.world.ledger.reserve = reserve;
    const approvals = w.world.grants.get(p.grantRef);
    w.world.grants.delete(p.grantRef);
    second = advance(ref, null, w.ports);
    await second;
    if (approvals) w.world.grants.set(p.grantRef, approvals);
    return reserve.call(w.world.ledger, e);
  };
  await advance(ref, p, w.ports);
  assert.equal(w.lab.count('traffic'), 1);
  assert.deepEqual([(await run(w, ref)).status, w.lab.count('traffic')], ['done', 1]);
  assert.ok((await get(w, ref)).history.some((h) => h.code === 'REOPENED'), 'the attempt that did land is the one on record');

  for (const delayMs of [120_000, 600_000]) for (const on of ['upload', 'traffic'] as const) {
    const late = new ReleaseWorld();
    late.lab.faults.push({ on, fault: 'late', delayMs });
    const r = await run(late, (await prepare(late.input(), late.ports)).ref);
    assert.deepEqual([r.status, late.lab.count('upload'), late.lab.count('traffic')], ['done', 1, 1], `${on} ${delayMs}`);
    assert.ok(!r.history.some((h) => h.code === 'NOT_APPLIED'), 'the attempt itself is still open that long');
  }
  // One that lands even later is found before anything is sent again.
  for (const [on, phase, code] of [['upload', 'build-completed', 'ALREADY_UPLOADED'], ['traffic', 'version-verified', 'ALREADY_SERVING']] as const) {
    const late = new ReleaseWorld();
    const ref = await to(late, late.input(), phase);
    late.lab.faults.push({ on, fault: 'late', delayMs: QUIET_MS + 60_000 });
    await advance(ref, await approval(late, ref), late.ports);
    late.clock.advance(QUIET_MS);
    assert.equal((await advance(ref, null, late.ports)).code, 'NOT_APPLIED');
    late.clock.advance(60_000);
    assert.equal((await advance(ref, await approval(late, ref).catch(() => null), late.ports)).code, code);
    assert.equal(late.lab.count(on), 1);
  }
});

test('M4. a change without an answer is not sent again while it may still land', async () => {
  const w = new ReleaseWorld();
  const ref = await to(w, w.input(), 'version-verified');
  w.lab.faults.push({ on: 'traffic', fault: 'timeout-before' });
  await advance(ref, await approval(w, ref), w.ports);
  w.clock.advance(14 * 60_000);
  assert.equal((await advance(ref, null, w.ports)).code, 'OUTCOME_UNKNOWN');
  assert.equal(w.lab.writes, 2);
  w.clock.advance(60_000);
  assert.equal((await advance(ref, null, w.ports)).code, 'NOT_APPLIED');
  assert.equal((await advance(ref, await approval(w, ref), w.ports)).code, 'TRAFFIC_MOVED');
});

test('M5. a frontend that is old, or does not say what it is, is not healthy', async () => {
  const { revision: _r, artifactId: _a, ...nameless } = record('frontend');
  for (const frontend of [record('frontend', COMMIT_1), nameless as never, record('frontend', COMMIT_2, { builtAt: '' })]) {
    const w = new ReleaseWorld();
    w.probe = (r) => ({ ...w.follow(r), frontend });
    const r = await run(w, (await prepare(w.input(), w.ports)).ref);
    assert.deepEqual([r.status, r.receipt], ['held', null]);
  }
  assert.equal(releasePair(record('frontend', COMMIT_2, { apiContract: '' }), record('api')).state, 'unknown');
});

test('M6. everything about a trigger is reviewed, and it is the only one', async () => {
  const w = new ReleaseWorld();
  const { triggerDigest } = w.buildInput();
  w.lab.triggerMore = { ...w.lab.triggerMore, path_includes: ['worker/*'] };
  await assert.rejects(prepare(w.input({ recipe: 'workers-build', triggerDigest }), w.ports), refuses('TRIGGER_CHANGED'));
  w.lab.otherTriggers = [{ trigger_uuid: 'x', branch_includes: ['*'], deploy_command: 'npx wrangler deploy' }];
  await assert.rejects(prepare(w.buildInput(), w.ports), refuses('TRIGGER_OTHERS'));
  w.lab.otherTriggers = [];
  for (const branch of ['*', '', 'feature/*']) { w.lab.trigger = { ...w.lab.trigger, branch }; await assert.rejects(prepare(w.buildInput(), w.ports), refuses('TRIGGER_BRANCH')); }
  assert.equal(w.lab.writes, 0);
});

test('M7. the number of a build must be the next one, also right before it starts', async () => {
  const w = new ReleaseWorld();
  for (const buildRun of [2, 3]) await assert.rejects(prepare(w.buildInput({ buildRun }), w.ports), refuses('BUILD_RUN_WRONG'));
  const { ref } = await prepare(w.buildInput(), w.ports);
  const p = await approval(w, ref);
  let once = true;
  const { applied } = w.ports.migrations;
  // Someone else builds the same commit between the check of the plan and the write.
  w.ports.migrations.applied = async (t) => { if (once) { once = false; await w.lab.send({ operationId: 'x', method: 'POST', path: `/accounts/ac00000000000000000000000000de01/builds/triggers/00000000-0000-4000-8000-0000000000a1/builds`, body: { commit_hash: COMMIT_2 } }, { credential: { ref: 'x', secret: 'synthetic-credential-dev' }, requestId: 'x' }); } return applied(t); };
  const r = await advance(ref, p, w.ports);
  assert.deepEqual([r.code, r.release?.status, w.lab.count('build')], ['BUILD_RUN_TAKEN', 'failed', 1]);
});

test('L1 and L2. the input is copied, and checked before any call', async () => {
  const w = new ReleaseWorld();
  const input = { ...w.input() } as { -readonly [K in keyof ReleaseInput]: ReleaseInput[K] };
  const waiting = prepare(input, w.ports);
  input.sourceCommit = '3'.repeat(40);
  assert.equal((await waiting).packet.wanted.version['sourceCommit'], COMMIT_2);
  const calls = w.lab.log.length;
  await assert.rejects(prepare(w.buildInput({ compatibilityDate: '2026-02-31' }), w.ports), refuses('INPUT_INVALID'));
  assert.equal(w.lab.log.length, calls);
});

test('L3. a build is recognized by itself, not by its commit', async () => {
  const w = new ReleaseWorld();
  w.lab.buildResult = { ...w.lab.buildResult, runtime: { ...RUNTIME, compatibility_date: '2025-01-01' } };
  assert.equal((await run(w, (await prepare(w.buildInput(), w.ports)).ref)).code, 'VERSION_MISMATCH');
  w.lab.buildResult = { ...w.lab.buildResult, payload: null };
  const { ref } = await prepare(w.buildInput({ buildRun: 2 }), w.ports);
  await advance(ref, await approval(w, ref), w.ports);
  w.clock.advance(121_000);
  await advance(ref, null, w.ports);
  assert.equal((await advance(ref, null, w.ports)).code, 'VERSION_NOT_LISTED', 'the version of the first build is not taken');
});

test('L4. the adapter itself refuses the shared Workers', async () => {
  const w = new ReleaseWorld();
  const ref = await to(w, w.input(), 'build-completed');
  const { planRef, grantRef } = await approval(w, ref);
  w.entry = { ...w.entry, scriptName: 'scenographist-preview' };
  const calls = w.lab.log.length;
  assert.equal((await execute({ ...ACTOR, plan: await w.ports.plans.get(planRef), grantRef }, w.ports)).code, 'UNREADABLE');
  assert.equal(w.lab.log.length, calls);
});
