// The packed worker against the product's real fleet service in local emulation: a throwaway database and bucket, no
// account and no network. One thing is broken at a time, and what counts is what the service accepted.
//   cd <product> && SCENO_JOB_GPU=<file> node --import tsx --test <model>/gpu/worker/fleet.test.mjs
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, afterEach, before, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { pack, workerFiles } from './bundle.mjs';
import { CPU_RECIPES, GPU_RECIPES } from './recipes.mjs';

const program = process.env.SCENO_JOB_GPU, registry = [...CPU_RECIPES, ...GPU_RECIPES], MIB = 1 << 20;
if (!program) throw new Error('SCENO_JOB_GPU names the program');
const sha = bytes => createHash('sha256').update(bytes).digest('hex'), json = value => Buffer.from(JSON.stringify(value));
let root, install, code, fleet, isolated;

before(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'sceno-fleet-')); install = path.join(root, 'install');
  for (const name of ['native', 'shared', 'worker', 'migrations', 'deployment', 'scripts']) await cp(name, path.join(install, name), { recursive: true });
  for (const name of ['package.json', 'tsconfig.json']) await cp(name, path.join(install, name));
  await symlink(path.resolve('node_modules'), path.join(install, 'node_modules'));
  const packed = await pack(await workerFiles(program, 'gpu'), 'fleet-test'), tar = path.join(root, 'worker.tar');
  await mkdir(path.join(root, 'bundle')); await writeFile(tar, packed.tar);
  execFileSync('tar', ['-xf', tar, '-C', path.join(root, 'bundle')]);
  await cp(path.join(root, 'bundle/native/worker'), path.join(install, 'native/worker'), { recursive: true });
  // The product's agent with these recipes in its registry, as a process that can be killed.
  await writeFile(path.join(install, 'native/agent/killed-agent.ts'), `import { Agent } from './agent'; import { HttpControlPlane } from './http-client'; import { createLogger } from './log'; import { fakeProbes } from './testing/harness';
const { config, address, code, registry, digest } = JSON.parse(process.env.FLEET_TEST!); let agent!: Agent;
agent = new Agent({ config, registry, probes: { ...fakeProbes, digest: async () => ({ state: 'available', value: 'sha256:' + digest }) }, log: createLogger(line => console.log(line), () => agent.secrets()), control: new HttpControlPlane(config.serviceUrl, (url, init) => fetch(address + new URL(url).pathname, init)) });
await agent.start(code); await agent.run();\n`);
  const load = name => import(pathToFileURL(path.join(install, name)).href);
  code = Object.assign({}, ...await Promise.all(['native/agent/testing/harness.ts', 'native/agent/testing/fleet-service.ts', 'native/agent/isolation.ts', 'native/agent/http-client.ts', 'shared/fleet.ts'].map(load)));
  // The service accepts results only from this bundle.
  fleet = await code.startFleetService(packed.sha256);
  isolated = (await code.probeIsolation(await code.tempConfig({ recipeIsolation: 'required' }))).isolated;
});
after(async () => { await fleet?.stop(); await rm(root, { recursive: true, force: true }); });
afterEach(async () => { fleet.intercept = null; await fleet.sql("UPDATE fleet_fixture_jobs SET status='cancelled',finished_ms=1 WHERE status IN ('queued','leased')"); });

const small = json({ points: [[0, 0, 0]], normals: [[0, 1, 0]], lights: [[0, 3, 0, 90]], triangles: [] });
/** About three seconds of work on one thread. */
const long = () => json({ points: Array.from({ length: 1500 }, (_, i) => [i / 1000, 0, 0]), normals: Array(1500).fill([0, 1, 0]), lights: Array.from({ length: 50 }, (_, i) => [i / 10, 3, 0, 1]), triangles: Array(20_000).fill([90, 1, 90, 91, 1, 90, 90, 1, 91]) });
const limits = { wallClockMs: 60_000, scratchBytes: 64 * MIB, inputBytes: 16 * MIB };
const assignment = (scene, id = 'native.light') => {
  const r = registry.find(x => x.id === id);
  return code.fleetAssignmentSchema.parse({ schema: 'scenographist.fleet-assignment/v1', device: r.device, recipe: { id, version: '1' }, params: {}, limits: { ...limits, ...(r.enforcedLimits ? { enforced: true } : {}) },
    inputs: [{ name: 'scene', kind: 'scene-package', bytes: scene.length, sha256: sha(scene) }], outputs: r.outputs.map(name => ({ name, maxBytes: 8 * MIB, mediaType: 'application/json' })) });
};
const admit = async (id, scene, recipe) => { const a = assignment(scene, recipe), r = await fleet.admit(id, a, { scene }); assert.equal(r.status, 200, await r.text()); return a; };
const config = async (over = {}) => code.tempConfig({ environment: 'test', pool: 'local', slots: 1, serviceUrl: code.SERVICE, limits: { ...limits, ...over }, ...(isolated ? { recipeIsolation: 'required' } : {}) });
const node = async (options = {}, over) => {
  const c = await config(over), first = await fleet.agent.call(fleet, { registry, config: c, ...options });
  return { ...first, config: c };
};
const outcomes = async id => (await fleet.attempts(id)).map(a => a.outcome), expire = id => fleet.sql(`UPDATE fleet_fixture_jobs SET deadline_ms=1 WHERE id='${id}'`);
const opened = async (id, name) => { const r = await fleet.open(id, name); return r.status === 200 ? Buffer.from(await r.arrayBuffer()) : null; };
const running = () => { try { return execFileSync('pgrep', ['-f', `${install}/native/worker/sceno-job`]).toString().trim(); } catch { return ''; } };
const files = async folder => (await readdir(folder, { recursive: true, withFileTypes: true }).catch(() => [])).filter(e => e.isFile()).length;

test('one job, one accepted result: the signed receipt names the job, the program, the node and every file', async () => {
  const asked = await admit('one', small), n = await node();
  await n.agent.run(1);
  assert.deepEqual(await outcomes('one'), ['succeeded'], n.lines.join('\n'));
  const [attempt] = await fleet.attempts('one'), signed = await fleet.receipt(attempt.id), light = await opened('one', 'light'), own = JSON.parse(await opened('one', 'receipt'));
  assert.ok(Math.abs(JSON.parse(light).lux[0][0] - 10) < 1e-12);
  assert.equal(await code.verifyFleetReceipt(signed.receipt, signed.publicKey, signed.signature), true);
  assert.deepEqual([signed.receipt.nodeId, signed.receipt.runtimeSha256, signed.receipt.result.outputs.find(o => o.name === 'light').sha256], [n.agent.identity.nodeId, fleet.runtimeSha256, sha(light)]);
  assert.equal(signed.receipt.assignmentSha256, await code.sha256Hex(JSON.stringify(asked)));
  // The recipe's own receipt carries on where that one ends: from the files to the program and the input.
  assert.deepEqual([own.outputs[0].sha256, own.inputs[0].sha256, own.program.sha256], [sha(light), sha(small), sha(await readFile(program))]);
  // Another job, program or file under the same signature is no receipt.
  for (const change of [r => { r.assignmentSha256 = '0'.repeat(64); }, r => { r.runtimeSha256 = '0'.repeat(64); }, r => { r.result.outputs[0].sha256 = '0'.repeat(64); }, r => { r.attemptId = 'other'; }]) {
    const forged = structuredClone(signed.receipt); change(forged);
    assert.equal(await code.verifyFleetReceipt(forged, signed.publicKey, signed.signature), false);
  }
});

test('a killed agent takes its native program with it, and the next node finishes the job once', async () => {
  await admit('crash', long());
  const c = await config(), child = spawn(process.execPath, ['--import', 'tsx', path.join(install, 'native/agent/killed-agent.ts')], { cwd: install, stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, FLEET_TEST: JSON.stringify({ config: c, address: fleet.address, code: await fleet.grant(), registry, digest: fleet.runtimeSha256 }) } });
  child.stdout.resume();
  await code.waitFor(() => running() !== '', 30_000);
  child.kill('SIGKILL');
  // Only the isolation of the agent can promise this: nobody else is left to end it.
  if (isolated) await code.waitFor(() => running() === '', 2000);
  assert.equal(await opened('crash', 'light'), null);
  await expire('crash');
  const second = await node();
  await second.agent.run(1);
  assert.deepEqual(await outcomes('crash'), ['expired', 'succeeded']);
  assert.equal(JSON.parse(await opened('crash', 'light')).lux.length, 1500);
});

test('a lease that ends stops the program, and a late answer of that node is refused', async () => {
  await admit('lease', long());
  const first = await node({ renewEveryMs: 100 }), work = first.agent.run(1);
  await code.waitFor(() => running() !== '');
  const [{ id }] = await fleet.attempts('lease');
  await expire('lease');
  await work;
  assert.deepEqual([first.agent.results, running(), await files(first.config.scratchRoot)], [[], '', 0]);
  const second = await node();
  await second.agent.run(1);
  await assert.rejects(new code.HttpControlPlane(code.SERVICE, fleet.wire).complete(first.agent.identity, { jobId: 'lease', attemptId: id, status: 'succeeded', binding: { assignmentSha256: '0'.repeat(64), runtimeSha256: fleet.runtimeSha256 }, outputs: [{ name: 'light', bytes: 1, sha256: sha('x') }] }));
  const all = await fleet.attempts('lease');
  assert.deepEqual([all.map(a => a.outcome), all[1].nodeId], [['expired', 'succeeded'], second.agent.identity.nodeId]);
});

test('requests that arrive twice, and one lost of each kind, still give one accepted result', async () => {
  const broken = new Set(), ways = {
    twice: async (_p, send) => { await (await send()).arrayBuffer(); return send(); },
    lost: async (p, send) => { const kind = p.split('/').at(-1); if (broken.has(kind) || kind === 'heartbeat') return send(); broken.add(kind); await send(); throw new Error('connection reset'); },
  };
  for (const [id, way] of Object.entries(ways)) {
    fleet.intercept = null;
    await admit(id, small);
    const n = await node();
    fleet.intercept = way;
    for (let i = 0; i < 5 && !n.agent.results.length; i++) await n.agent.run(1);
    const all = await fleet.attempts(id), done = all.filter(a => a.outcome === 'succeeded');
    assert.deepEqual([id, done.length], [id, 1], n.lines.join('\n'));
    const signed = await fleet.receipt(done[0].id);
    assert.equal(await code.verifyFleetReceipt(signed.receipt, signed.publicKey, signed.signature), true);
  }
  assert.ok(['claim', 'scene', 'light', 'receipt', 'result'].every(kind => broken.has(kind)), [...broken].join());
  assert.deepEqual(await opened('twice', 'receipt'), await opened('lost', 'receipt'), 'the same question has the same receipt from the recipe, however often it was tried');
});

test('an answer changed on its way is refused, and the next attempt delivers the right one', async () => {
  await admit('changed', small);
  const n = await node();
  let changed = 0;
  fleet.intercept = async (p, send, init) => { if (!p.endsWith('/outputs/light') || changed++) return send(); const body = Buffer.from(init.body); body[body.length >> 1] ^= 1; return send({ ...init, body }); };
  await n.agent.run(2);
  assert.deepEqual(await outcomes('changed'), ['failed', 'succeeded']);
  assert.ok(Math.abs(JSON.parse(await opened('changed', 'light')).lux[0][0] - 10) < 1e-12);
});

test('a program that uses more memory than the node allows is stopped, and nothing of it is accepted', async () => {
  // Node itself needs about 100 MB. The scene makes the program hold far more than what is left.
  const wide = json({ points: Array(2000).fill([0, 0, 0]), normals: Array(2000).fill([0, 1, 0]), lights: Array(2000).fill([0, 3, 0, 1]), triangles: Array(20).fill([90, 1, 90, 91, 1, 90, 90, 1, 91]) });
  await admit('memory', wide);
  const n = await node({ pollMs: 5 }, { recipe: { memoryBytes: 110 * MIB, processes: 64, tasks: 512, cpuMs: 60_000, cpus: 4 } });
  await n.agent.run(1);
  const [first] = await fleet.attempts('memory');
  assert.deepEqual([first.outcome, first.failure], ['failed', 'memory'], n.lines.join('\n'));
  assert.equal(await opened('memory', 'light'), null);
});

test('work for a GPU is never given to a node without one, and its place is not taken by the CPU', async () => {
  const scene = json({ boxes: [[2, 0, 0, 3, 1, 1]], rays: [[0, 0.5, 0.5, 1, 0, 0, null]] });
  // Asked first, so it would be taken first. The node says that it has a GPU, and has no limits that the kernel enforces.
  await admit('gpu', scene, 'native.rays.gpu');
  // The same question for a software device is answered, and says so.
  await admit('soft', scene, 'native.rays.simulated');
  const n = await node();
  await n.agent.run(1);
  assert.deepEqual([await outcomes('gpu'), (await fleet.jobs()).find(j => j.id === 'gpu').status, await opened('gpu', 'hits')], [[], 'queued', null]);
  assert.deepEqual(await outcomes('soft'), ['succeeded'], n.lines.join('\n'));
  assert.equal(JSON.parse(await opened('soft', 'receipt')).evidence, 'simulated-gpu');
});
