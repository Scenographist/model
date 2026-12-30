// Offline execution of immutable Product plan services over a disposable SQLite database.
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { performance } from 'node:perf_hooks';
import { digestJson } from '../src/core/digest.ts';
import { deniedTargets, installNetworkGuard } from '../src/net/guard.ts';
import { GitObjectReader, productModules } from '../src/product/index.ts';
import { PRODUCT_SHA } from '../src/product/pin.ts';

const PROBED = '17b573409847dc2ae2caa032d9b2bea22985da61';
const MIGRATION = 'migrations/0072_generation_plans.sql';
const PATHS = ['worker/services/plans.ts', 'shared/generation-plan.ts', 'shared/plan-status.ts', MIGRATION];
const fixture = JSON.parse(readFileSync(new URL('../contracts/testing/plan-revisions/branching.v1.json', import.meta.url), 'utf8'));
const { values } = parseArgs({ options: {
  offline: { type: 'boolean' }, product: { type: 'string', default: PROBED },
  clone: { type: 'string', default: process.env.SCENO_PRODUCT_PATH }, out: { type: 'string' }, 'probe-unfollowed-scene': { type: 'boolean' },
} });
if (!values.offline || !values.clone || !/^[0-9a-f]{40}$/.test(values.product)) {
  throw new Error('use --offline --clone <git-repository> [--product <full-SHA>] [--out <receipt>]');
}
installNetworkGuard('deny-all');
const reader = new GitObjectReader(values.clone, values.product);
const pinned = new GitObjectReader(values.clone, PRODUCT_SHA);
const missingAt = (object) => PATHS.filter((path) => !object.has(path));
const output = (report) => {
  const text = JSON.stringify(report, null, 2) + '\n';
  if (values.out) writeFileSync(values.out, text);
  process.stdout.write(text);
};
const missing = missingAt(reader);
if (missing.length) {
  output({ status: 'blocked', product: values.product, missing, supportedPin: { sha: PRODUCT_SHA, missing: missingAt(pinned) } });
  process.exitCode = 3;
} else {
  output(await replay(reader, values['probe-unfollowed-scene']));
}

// Translate D1's small prepare/bind/batch surface to real statements and transactions.
function database(raw) {
  return {
    prepare(sql) {
      const statement = raw.prepare(sql);
      return {
        bind(...args) {
          return {
            async first() { return statement.get(...args) ?? null; },
            async all() { return { results: statement.all(...args) }; },
            write() { return { meta: { changes: Number(statement.run(...args).changes) } }; },
          };
        },
      };
    },
    async batch(statements) {
      raw.exec('BEGIN IMMEDIATE');
      try {
        const result = statements.map((s) => s.write());
        raw.exec('COMMIT');
        return result;
      } catch (error) {
        raw.exec('ROLLBACK');
        throw error;
      }
    },
  };
}

async function replay(object, probeUnfollowedScene) {
  const { DatabaseSync } = await import('node:sqlite');
  const started = performance.now();
  const modules = productModules(object, ['zod', 'node:crypto', 'node:fs', 'node:path', 'node:url', 'node:zlib']);
  const planModule = await modules.load('shared/generation-plan.ts');
  const service = await modules.load('worker/services/plans.ts');
  const dir = mkdtempSync(join(tmpdir(), 'sceno-plan-replay-')), path = join(dir, 'plans.sqlite');
  let raw = new DatabaseSync(path);
  const owner = 'fixture-owner', file = (n) => n.toString(16).padStart(64, '0');
  const states = (record) => Object.fromEntries(record.steps.map((s) => [s.step, s.status]));
  const step = (record, id) => record.steps.find((s) => s.step === id);
  const bound = (record, id) => {
    const { operation, fingerprint, outputs, attempt } = step(record, id);
    return { operation, fingerprint, outputs, attempt, seed: record.plan.steps.find((s) => s.id === id).seed };
  };
  const expected = fixture.expected;
  let env;
  try {
    raw.exec([
      'PRAGMA foreign_keys=ON',
      'CREATE TABLE users(id TEXT PRIMARY KEY)',
      'CREATE TABLE projects(id TEXT PRIMARY KEY)',
      'CREATE TABLE scenes(id TEXT PRIMARY KEY, user_id TEXT, revision INTEGER, deleted_at TEXT)',
      'CREATE TABLE generation_jobs(id TEXT PRIMARY KEY, user_id TEXT, status TEXT, progress INTEGER, created_at TEXT)',
      'CREATE TABLE breakdowns(id TEXT PRIMARY KEY)',
      "INSERT INTO users VALUES ('fixture-owner'), ('another-owner')",
      "INSERT INTO scenes VALUES ('forest','fixture-owner',7,NULL)",
    ].join(';'));
    raw.exec(object.text(MIGRATION));
    env = { DB: database(raw) };
    const plan = planModule.planSchema.parse({
      contract: planModule.PLAN_CONTRACT, scene: fixture.scene, requestDigest: file(88), style: { words: ['matte'] },
      masterSeed: fixture.masterSeed,
      steps: await Promise.all(fixture.steps.map(async (s) => ({ ...s, seed: await planModule.stepSeed(fixture.masterSeed, s.id), inputs: [] }))),
    });
    const input = { requestId: 'offline-1', request: 'original public fixture', plan, projectId: null, origin: null };
    const { record: initial, created } = await service.savePlan(env, owner, input);
    assert.ok(created);
    const id = initial.id;
    assert.deepEqual(states(initial), expected.initial);
    assert.equal((await service.savePlan(env, owner, input)).created, false);
    await assert.rejects(service.readPlan(env, 'another-owner', id));
    const read = () => service.readPlan(env, owner, id);
    const claim = (s, retry = false) => service.claimStep(env, owner, id, s, retry);
    const finish = (operation, n) => service.finishStep(env, owner, id, operation, { state: 'done', outputs: [file(n)] });
    const start = async (s) => { const result = await claim(s); assert.equal(result.started, true); return result.operation; };
    const done = async (s, n) => { const operation = await start(s); assert.equal((await finish(operation, n)).taken, true); return operation; };
    const untouched = await done('soundscape', 1);
    await done('layout', 2);
    await done('props', 3);
    await done('light', 4);
    const previous = await start('still'), saved = await read();
    const competing = await Promise.allSettled([
      service.supplyValues(env, owner, id, saved.version, 'layout', { width: 15 }),
      service.supplyValues(env, owner, id, saved.version, 'layout', { width: 16 }),
    ]);
    assert.equal(competing.filter((r) => r.status === 'fulfilled').length, 1);
    const revised = await read();
    assert.deepEqual(states(revised), expected.afterWidth);
    assert.deepEqual(revised.steps.filter((s) => s.outdated).map((s) => s.step), expected.invalidate);
    assert.deepEqual(bound(revised, 'soundscape'), bound(saved, 'soundscape'));
    assert.equal((await claim('soundscape')).operation, untouched);
    const late = await finish(previous, 99);
    assert.deepEqual(late, { taken: false, because: 'outdated' });
    assert.equal((await claim('still')).because, 'waiting');

    const checkEdges = (p) => assert.deepEqual(p.steps.map((s) => s.dependsOn), fixture.steps.map((s) => s.dependsOn));
    const checkLate = (r) => assert.deepEqual(r, { taken: false, because: 'outdated' });
    checkEdges(revised.plan);
    checkLate(late);
    const mutated = { ...revised.plan, steps: revised.plan.steps.map((s) => s.id === 'still' ? { ...s, dependsOn: ['soundscape'] } : s) };
    assert.throws(() => checkEdges(mutated));
    assert.throws(() => checkLate({ taken: true, because: null }));
    const missingPlan = {
      ...plan, steps: plan.steps.map((s) => s.id === 'layout' ? { ...s, slots: [{ name: 'width', value: null, source: 'unresolved' }] } : s),
    };
    const needs = (await service.savePlan(env, owner, { ...input, requestId: 'offline-needs', plan: missingPlan })).record;
    assert.deepEqual(step(needs, 'layout').missing, expected.missing);
    assert.equal((await service.claimStep(env, owner, needs.id, 'layout')).because, 'needs-values');
    assert.equal((await service.claimStep(env, owner, needs.id, 'props')).because, 'waiting');

    await done('layout', 5);
    await done('props', 6);
    await done('light', 7);
    const fresh = await start('still');
    assert.notEqual(fresh, previous);
    raw.close();
    raw = new DatabaseSync(path);
    raw.exec('PRAGMA foreign_keys=ON');
    env = { DB: database(raw) };
    const restarted = await read();
    const unresolved = await claim('still', true);
    assert.deepEqual(unresolved, { started: false, because: 'running', operation: fresh });
    assert.equal(step(restarted, 'still').attempt, 2);

    raw.exec("UPDATE scenes SET revision = 8 WHERE id = 'forest'");
    const beforeFollow = await read();
    assert.equal(beforeFollow.sceneChanged, true);
    // This control exists only on a disposable DB. The harness never uses its output as evidence.
    const unfollowedScene = probeUnfollowedScene ? await finish(fresh, 101) : null;
    const followVersion = unfollowedScene?.taken ? (await read()).version : beforeFollow.version;
    const followed = await service.followScene(env, owner, id, followVersion, 8);
    assert.deepEqual(bound(followed, 'soundscape'), bound(saved, 'soundscape'));
    const staleScene = await finish(fresh, 100);
    checkLate(staleScene);
    assert.deepEqual(followed.jobs, []);
    assert.deepEqual(deniedTargets(), []);
    return {
      status: 'replayed', evidence: 'Product services from Git objects, disposable SQLite with D1-shaped statements',
      product: object.commit, fixture: digestJson(fixture), supportedPin: { sha: PRODUCT_SHA, missing: missingAt(pinned) },
      initial: states(initial), revised: states(revised), invalidated: expected.invalidate, kept: expected.keep,
      late, staleScene, ...(unfollowedScene ? { unfollowedScene } : {}), historicalOutputUsed: false,
      restart: unresolved.because, concurrentWrites: 1, mutationsDetected: 2,
      referencedOutputDigests: step(revised, 'soundscape').outputs,
      ms: Math.round((performance.now() - started) * 100) / 100, peakRssKiB: process.resourceUsage().maxRSS,
    };
  } finally {
    raw.close();
    rmSync(dir, { recursive: true, force: true });
  }
}
