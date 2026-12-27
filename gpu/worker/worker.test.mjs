// The packed worker under the product's own agent, with the product's stand-in for the control plane.
//   cd <product> && SCENO_JOB_CPU=<file> SCENO_JOB_GPU=<file> node --import tsx --test <model>/gpu/worker/worker.test.mjs
// Both files come from build.sh. The ray tests need a software Vulkan device and no GPU.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, cp, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { pack, workerFiles } from './bundle.mjs';
import { EVIDENCE } from './recipe.mjs';
import { CPU_RECIPES, GPU_RECIPES } from './recipes.mjs';

const programs = { cpu: process.env.SCENO_JOB_CPU, gpu: process.env.SCENO_JOB_GPU };
if (!programs.cpu || !programs.gpu) throw new Error('SCENO_JOB_CPU and SCENO_JOB_GPU name the two programs');
const registry = [...CPU_RECIPES, ...GPU_RECIPES], sha = bytes => createHash('sha256').update(bytes).digest('hex');
const MIB = 1 << 20, limits = { wallClockMs: 60_000, scratchBytes: 200 * MIB, inputBytes: 60 * MIB };
let root, packed, agentCode, product;

before(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'sceno-worker-'));
  packed = {};
  for (const kind of ['cpu', 'gpu']) {
    packed[kind] = await pack(await workerFiles(programs[kind], kind), `test-${kind}`);
    await mkdir(path.join(root, kind));
    await writeFile(path.join(root, `${kind}.tar`), packed[kind].tar);
    execFileSync('tar', ['-xf', path.join(root, `${kind}.tar`), '-C', path.join(root, kind)]);
  }
  // The product as it is, with the unpacked worker beside its agent.
  product = path.join(root, 'install');
  for (const folder of ['native', 'shared']) await cp(folder, path.join(product, folder), { recursive: true });
  await cp('package.json', path.join(product, 'package.json'));
  await symlink(path.resolve('node_modules'), path.join(product, 'node_modules'));
  await cp(path.join(root, 'gpu/native/worker'), path.join(product, 'native/worker'), { recursive: true });
  const load = name => import(pathToFileURL(path.join(product, 'native/agent', name)).href);
  const parts = await Promise.all(['testing/harness.ts', 'testing/mock-control-plane.ts', 'capabilities.ts', 'recipes.ts', '../../shared/fleet.ts'].map(load));
  agentCode = Object.assign({}, ...parts);
});
after(() => rm(root, { recursive: true, force: true }));

const json = value => Buffer.from(JSON.stringify(value));
// 90 cd at 3 m and at 6 m, straight above: 10 and 2.5 lux. The second point lies under a roof.
const small = json({ points: [[0, 0, 0], [50, 0, 0]], normals: [[0, 1, 0], [0, 1, 0]], lights: [[0, 3, 0, 90], [0, 6, 0, 90]], triangles: [[20, -9, -9, 20, 9, -9, 20, 9, 30], [20, -9, -9, 20, 9, 30, 20, -9, 30]] });
// The nearer of two boxes, a miss, a ray that ends too early, and one that starts inside.
const boxes = json({ boxes: [[4, 0, 0, 5, 1, 1], [2, 0, 0, 3, 1, 1]], rays: [[0, 0.5, 0.5, 1, 0, 0, null], [0, 5, 0.5, 1, 0, 0, null], [0, 0.5, 0.5, 1, 0, 0, 1.5], [4.5, 0.5, 0.5, 0, 0, 1, null]] });
const HITS = [[1, 2], null, null, [0, 0]];
/** Seconds of work on one thread: nothing is in the way, so every triangle is tried for every ray. */
const long = (points = 4000) => json({ points: Array.from({ length: points }, (_, i) => [i / 1000, 0, 0]), normals: Array(points).fill([0, 1, 0]),
  lights: Array.from({ length: 50 }, (_, i) => [i / 10, 3, 0, 1]), triangles: Array(20_000).fill([90, 1, 90, 91, 1, 90, 90, 1, 91]) });
const running = () => { try { return execFileSync('pgrep', ['-f', `${root}/install/native/worker/sceno-job`]).toString().trim().split('\n').length; } catch { return 0; } };

async function node(options = {}) {
  const { config = {}, mock = new agentCode.MockControlPlane(), agent = {} } = options, stored = new Map(), upload = mock.upload.bind(mock);
  mock.upload = async (identity, a, name, bytes) => { await upload(identity, a, name, bytes); stored.set(`${a.attemptId}/${name}`, Buffer.from(bytes)); };
  const full = await agentCode.tempConfig({ slots: 1, limits: { wallClockMs: 60_000, scratchBytes: 256 * MIB, inputBytes: 64 * MIB }, ...config });
  const made = await agentCode.enrolledAgent({ config: full, mock, agent: { registry, ...agent } });
  const add = (jobId, id, scene, extra = {}) => mock.enqueue({ jobId, recipe: { id, version: '1' }, inputs: [mock.addBlob('scene', scene)], params: {}, limits,
    outputs: registry.find(r => r.id === id).outputs.map(name => ({ name, maxBytes: 8 * MIB, mediaType: 'application/json' })), ...extra });
  const result = jobId => made.agent.results.filter(r => r.jobId === jobId);
  return { ...made, stored, add, result, read: name => JSON.parse(stored.get(name)) };
}

test('the same files give the same bundle, the product accepts it, and it holds five known files', async () => {
  for (const kind of ['cpu', 'gpu']) {
    assert.equal((await pack(await workerFiles(programs[kind], kind), `test-${kind}`)).sha256, packed[kind].sha256);
    const digest = await agentCode.bundleDigest(path.join(root, kind));
    assert.deepEqual(digest, { state: 'available', value: `sha256:${packed[kind].sha256}` });
    assert.deepEqual(packed[kind].manifest.files.map(f => f.path), ['crates.json', 'recipe.mjs', 'recipes.mjs', 'sceno-job'].map(f => `native/worker/${f}`));
    const crates = JSON.parse(await readFile(path.join(root, kind, 'native/worker/crates.json')));
    assert.equal(crates.some(c => c.name === 'wgpu'), kind === 'gpu');
    assert.ok(crates.every(c => c.licence), 'every crate states a licence');
    assert.ok(crates.every(c => (c.source === 'this repository' ? c.sha256 === null : /^[0-9a-f]{64}$/.test(c.sha256))), 'every crate from outside has a digest');
  }
  await assert.rejects(workerFiles(programs.gpu, 'cpu'), /was built as gpu, not cpu/);
  const changed = path.join(root, 'changed');
  await cp(path.join(root, 'cpu'), changed, { recursive: true });
  await writeFile(path.join(changed, 'native/worker/recipe.mjs'), '// changed');
  assert.equal((await agentCode.bundleDigest(changed)).state, 'unavailable');
});

test('the service accepts jobs for every recipe, and says the same about their evidence', async () => {
  for (const r of registry) agentCode.fleetAssignmentSchema.parse({ schema: 'scenographist.fleet-assignment/v1', device: r.device, recipe: { id: r.id, version: r.version }, limits, params: {},
    inputs: [{ name: 'scene', kind: 'scene-package', bytes: small.length, sha256: sha(small) }], outputs: r.outputs.map(name => ({ name, maxBytes: 1000, mediaType: 'application/json' })) });
  assert.deepEqual(EVIDENCE, agentCode.FLEET_EVIDENCE);
});

test('a leased job runs, its files and receipt name each other, and the evidence says CPU', async () => {
  const n = await node();
  n.add('light', 'native.light', small, { params: { threads: 2 } });
  await n.agent.run(1);
  const [final] = n.result('light');
  assert.equal(final.status, 'succeeded', final.reason);
  const { lux } = n.read('light-a1/light'), receipt = n.read('light-a1/receipt');
  assert.ok(Math.abs(lux[0][0] - 10) < 1e-12 && Math.abs(lux[0][1] - 2.5) < 1e-12);
  assert.deepEqual(lux.slice(1), [[0, 0]]);
  assert.equal(receipt.evidence, 'cpu-reference');
  assert.deepEqual(receipt.device, { class: 'cpu', driver: null, name: 'cpu' });
  assert.deepEqual(receipt.inputs, [{ name: 'scene', bytes: small.length, sha256: sha(small) }]);
  assert.equal(receipt.outputs[0].sha256, sha(n.stored.get('light-a1/light')));
  assert.equal(receipt.program.sha256, sha(await readFile(programs.gpu)));
  assert.deepEqual(final.outputs.map(o => o.sha256), ['light', 'receipt'].map(name => sha(n.stored.get(`light-a1/${name}`))));
  assert.deepEqual(n.mock.progressLog.map(p => p.checkpoint), ['accepted', 'inputs-verified', 'running', 'outputs-written', 'uploaded']);
});

test('a software device is never called a GPU, and work for a GPU is refused without one', async () => {
  const n = await node();
  n.add('cpu', 'native.rays', boxes); n.add('soft', 'native.rays.simulated', boxes); n.add('gpu', 'native.rays.gpu', boxes);
  await n.agent.run(3);
  assert.deepEqual([n.result('cpu')[0].status, n.result('soft')[0].status], ['succeeded', 'succeeded'], n.lines.join('\n'));
  for (const id of ['cpu', 'soft']) assert.deepEqual(n.read(`${id}-a1/hits`), { hits: HITS });
  const [cpu, soft] = ['cpu', 'soft'].map(id => n.read(`${id}-a1/receipt`));
  assert.deepEqual([cpu.evidence, soft.evidence, soft.device.class], ['cpu-reference', 'simulated-gpu', 'gpu-simulated']);
  assert.match(soft.device.name, /llvmpipe|SwiftShader/);
  // This node has no limits that the kernel enforces, so its agent never offers to do GPU work.
  assert.deepEqual([n.result('gpu').length, n.mock.jobs.get('gpu').state], [0, 'queued']);
  // Without an agent in the way: the recipe itself finds no GPU, and writes no output.
  const dir = path.join(root, 'direct');
  await mkdir(path.join(dir, 'in'), { recursive: true }); await mkdir(path.join(dir, 'out'));
  await writeFile(path.join(dir, 'in/scene'), boxes);
  await writeFile(path.join(dir, 'job.json'), JSON.stringify({ recipe: { id: 'native.rays.gpu', version: '1' }, params: {}, inputs: [], outputs: ['hits', 'receipt'].map(name => ({ name, path: `out/${name}` })) }));
  const direct = spawnSync(process.execPath, [path.join(product, 'native/worker/recipe.mjs'), dir], { encoding: 'utf8' });
  assert.equal(direct.status, 2);
  assert.match(direct.stderr, /WRONG_DEVICE_KIND|NO_DEVICE/);
  assert.deepEqual(await readdir(path.join(dir, 'out')), []);
  const without = spawnSync(programs.cpu, ['rays', 'cpu', '1', path.join(dir, 'in/scene'), path.join(root, 'out')], { encoding: 'utf8' });
  assert.match(without.stderr, /UNSUPPORTED/);
});

test('a cancelled job stops the native program, publishes nothing and leaves nothing', async () => {
  const n = await node();
  n.add('long', 'native.light', long());
  const work = n.agent.run(1);
  await agentCode.waitFor(() => running() > 0);
  n.mock.cancel('long');
  await work;
  await agentCode.waitFor(() => running() === 0, 2000);
  assert.deepEqual([n.mock.uploads.length, n.mock.finals.length], [0, 0]);
  assert.deepEqual((await readdir(path.join(n.config.scratchRoot, 'long'), { recursive: true }).catch(() => [])), []);
});

test('work taken away from one node and done by the next has one result, with the digests of an undisturbed run', async () => {
  const mock = new agentCode.MockControlPlane(), scene = long(1000);
  const [first, second, alone] = [await node({ mock }), await node({ mock }), await node()];
  first.add('moved', 'native.light', scene);
  const lost = first.agent.run(1);
  await agentCode.waitFor(() => running() > 0);
  mock.reclaim('moved');
  await second.agent.run(1);
  await lost;
  alone.add('moved', 'native.light', scene);
  await alone.agent.run(1);
  assert.deepEqual([mock.finals.map(f => f.attemptId), mock.uploads.map(u => u.attemptId)], [['moved-a2'], ['moved-a2', 'moved-a2']]);
  assert.deepEqual(mock.finals[0].outputs, alone.mock.finals[0].outputs);
});

test('broken transfers and a lost reply are tried again and count once', async () => {
  const n = await node();
  Object.assign(n.mock.faults, { downloadResets: 1, resetAtByte: 0, lostCompleteReplies: 1, uploadFailures: 1 });
  n.add('light', 'native.light', small);
  await n.agent.run(1);
  assert.deepEqual([n.mock.finals.length, n.mock.finals[0].status, n.mock.duplicateFinals, n.mock.uploads.length], [1, 'succeeded', 1, 2]);
});

test('bad input, parameters, time and space end as failures with their reason', async () => {
  const n = await node(), bad = (id, scene, extra) => n.add(id, 'native.light', scene, extra);
  bad('text', Buffer.from('no scene')); bad('short', json({ points: [[0, 0]], normals: [[0, 1, 0]], lights: [], triangles: [] }));
  bad('on-light', json({ points: [[0, 3, 0]], normals: [[0, 1, 0]], lights: [[0, 3, 0, 1]], triangles: [] }));
  bad('key', json({ points: [], normals: [], lights: [], triangles: [], more: [] }));
  bad('too-bright', json({ points: [[0, 0, 0]], normals: [[0, 1, 0]], lights: [[0, 0.00001, 0, 1e300]], triangles: [] }));
  bad('too-many', json({ points: Array(3000).fill([0, 0, 0]), normals: Array(3000).fill([0, 1, 0]), lights: Array(3000).fill([0, 3, 0, 1]), triangles: [] }));
  n.add('too-far', 'native.rays', json({ boxes: [[5, 0, 0, 6, 1, 1]], rays: [[0, 0.5, 0.5, 1e-310, 0, 0, null]] }));
  for (const one of ['light', 'receipt']) bad(`only-${one}`, small, { outputs: [{ name: one, maxBytes: 4000, mediaType: 'application/json' }] });
  bad('param', small, { params: { program: '/bin/sh' } }); bad('threads', small, { params: { threads: 1000 } });
  bad('time', long(), { limits: { ...limits, wallClockMs: 1500 } });
  bad('output', small, { outputs: [{ name: 'light', maxBytes: 4, mediaType: 'application/json' }, { name: 'receipt', maxBytes: 4000, mediaType: 'application/json' }] });
  n.mock.jobs.get('threads').assignment.inputs[0].sha256 = '0'.repeat(64);
  await n.agent.run(13);
  const said = Object.fromEntries(n.agent.results.map(r => [r.jobId, `${r.status} ${r.reason}`]));
  for (const [id, why] of Object.entries({ text: /recipe: .*BAD_INPUT/s, short: /every row of normals|every row of points/, 'on-light': /Singular/, key: /holds exactly/, 'too-bright': /NOT_FINITE/, 'too-many': /OVER_LIMIT/, 'too-far': /NOT_FINITE|recipe/, 'only-light': /BAD_OUTPUTS/, 'only-receipt': /BAD_OUTPUTS/, param: /BAD_PARAMS/, threads: /sha256/, time: /timeout/, output: /output/ }))
    assert.match(said[id], why, id);
  assert.ok(n.agent.results.every(r => r.status === 'failed'));
  assert.deepEqual([n.stored.size, running()], [0, 0]);
});

test('a program that ends without a whole and plausible answer is a failure, whatever it says', async () => {
  const program = path.join(product, 'native/worker/sceno-job'), good = await readFile(program);
  const report = (items, kind = 'cpu') => `echo '{"items":${items},"device":{"class":"${kind}","name":"x","driver":null}}'`;
  const lux = rows => `echo "{\\"lux\\":[${rows}]}" > "$5"`;
  const cases = {
    silent: 'exit 0', nothing: report(2), fewer: `${lux('[1,1]')}; ${report(1)}`, cut: `printf '{"lux":[[1,' > "$5"; ${report(2)}`, flat: `${lux('1,2')}; ${report(2)}`,
    narrow: `${lux('[1],[1]')}; ${report(2)}`, empty: `${lux('[1,null],[1,1]')}; ${report(2)}`, negative: `${lux('[1,-1],[1,1]')}; ${report(2)}`,
    device: `${lux('[1,2],[3,4]')}; ${report(2, 'gpu')}`, killed: `${lux('[1,2],[3,4]')}; ${report(2)}; kill -9 $$`, code: `${lux('[1,2],[3,4]')}; ${report(2)}; exit 3`,
  };
  try {
    const n = await node();
    for (const [id, script] of Object.entries(cases)) {
      await rm(program); await writeFile(program, `#!/bin/sh\n${script}\n`); await chmod(program, 0o755);
      n.add(id, 'native.light', small);
      await n.agent.run(1);
      assert.deepEqual([id, n.result(id)[0]?.status], [id, 'failed']);
    }
    // The control: a stand-in that does everything right is accepted, so the cases above fail for their own reason.
    await writeFile(program, `#!/bin/sh\n${lux('[$3,2],[3,4]')}; ${report(2)}\n`);
    n.add('control', 'native.light', small, { params: { threads: 3 } });
    await n.agent.run(1);
    assert.equal(n.result('control')[0].status, 'succeeded', n.result('control')[0].reason);
    assert.equal(n.stored.size, 2);
    // The stand-in answers with the number of threads that it was started with.
    assert.deepEqual([n.read('control-a1/light').lux[0][0], n.read('control-a1/receipt').params], [3, { threads: 3 }]);
  } finally { await rm(program); await writeFile(program, good, { mode: 0o755 }); }
});

test('the worker needs no network: it runs where the kernel gives it none', async t => {
  if (!agentCode.kernelIsolates()) return t.skip('this kernel allows no user namespaces');
  const n = await node({ config: { recipeIsolation: 'required' } });
  n.add('light', 'native.light', small); n.add('rays', 'native.rays', boxes);
  await n.agent.run(2);
  assert.deepEqual(n.agent.results.map(r => [r.status, r.reason]), [['succeeded', undefined], ['succeeded', undefined]]);
  assert.deepEqual(n.read('rays-a1/hits'), { hits: HITS });
});
