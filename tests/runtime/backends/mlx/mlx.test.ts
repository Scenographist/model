import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it, test } from 'node:test';
import type { ArtifactFile, NativeGrant } from '../../../../src/admission/native-grant.ts';
import { sha256 } from '../../../../src/core/digest.ts';
import { Refusal } from '../../../../src/core/refusal.ts';
import { installNetworkGuard } from '../../../../src/net/guard.ts';
import { checkMlxLaunch, inspectMlx, MLX_CONVERTER, type MlxFacts, mlxLaunch } from '../../../../src/runtime/backends/mlx/native.ts';
import type { RuntimeProfile } from '../../../../src/runtime/profile.ts';
import { discoverHost } from '../../../../src/runtime/supervisor/capability.ts';
import { checkLaunch } from '../../../../src/runtime/supervisor/launch.ts';
import { linux, type Platform } from '../../../../src/runtime/supervisor/platform.ts';
import { fixtureProfile } from '../../../../src/testing/fixture-backend.ts';
import { safetensors, type TensorSpec } from '../../../../src/testing/safetensors.ts';
import { MLX_WORKER, mlxRig, type MlxRigOptions, PYTHON } from '../../../../src/testing/native-mlx.ts';
import { NEEDS_SANDBOX, refusal } from '../../supervisor/helpers.ts';

installNetworkGuard('local-only', { relax: true });
const text = { kind: 'text' } as const;
let made = 0;
const rig = (o: MlxRigOptions = {}) => mlxRig({ name: `m${process.pid}-${++made}`, ...o });
const refusing: Platform = { ...linux, missing: () => [], command: () => { throw new Error('nothing may start'); } };

test('a machine that is not a Mac says so, and nothing is started or used instead', { skip: process.platform === 'darwin' ? 'this is a Mac' : false }, async () => {
  const r = rig({ host: discoverHost(), platform: refusing });
  assert.equal(await refusal(r.gateway.load()), 'HARDWARE_UNSUPPORTED');
  assert.deepEqual([r.supervisor.receipts, r.backend.process], [[], null]);
  const cpu = rig({ device: 'cpu', platform: refusing });
  assert.equal(await refusal(cpu.gateway.load()), 'HARDWARE_UNSUPPORTED');
  assert.deepEqual(cpu.supervisor.receipts, []);
});

test('a real model is refused before anything is opened or started', async () => {
  const r = rig({ folder: '/nonexistent', profile: { format: 'safetensors' }, platform: refusing });
  assert.equal(await refusal(r.gateway.load()), 'REAL_MODEL_DISABLED');
  assert.deepEqual(r.supervisor.receipts, []);
});

test('the worker can be asked and imported anywhere, without MLX', { skip: PYTHON === null ? 'there is no Python 3.11 or later' : false }, () => {
  const run = (...args: string[]) => spawnSync(PYTHON!, ['-I', '-B', ...args], { encoding: 'utf8', env: {} });
  const probe = JSON.parse(run(MLX_WORKER, '--probe').stdout) as { available: boolean; reason: string; schema: string };
  if (process.platform !== 'darwin') assert.deepEqual([probe.available, probe.schema, /only on macOS with Apple silicon/.test(probe.reason)], [false, 'sceno.model.mlx-capability/v1', true]);
  const imported = run('-c', `import runpy, sys; runpy.run_path(${JSON.stringify(MLX_WORKER)}); print([m for m in sys.modules if m.split('.')[0] in ('mlx', 'mlx_lm', 'transformers', 'numpy')])`);
  assert.deepEqual([imported.status, imported.stdout.trim(), imported.stderr], [0, '[]', '']);
  // A text that looks like the start of a stop text is held back, never lost.
  const stops = run('-c', `import runpy; S = runpy.run_path(${JSON.stringify(MLX_WORKER)})['StopAt']
for stops, parts in [(['END'], ['a E', 'N', 'D b']), (['END'], ['a E', 'N', 'x']), (['aab'], ['aa', 'ab']), ([], ['x']), (['b', 'abc'], ['ab', 'c']), (['END'], ['EN'])]:
    s = S(stops); out = []
    for p in parts:
        out.append(s.add(p))
        if s.hit: break
    print(repr(''.join(out) + ('' if s.hit else s.rest())), s.hit)`);
  const busy = run('-c', `import runpy; m = runpy.run_path(${JSON.stringify(MLX_WORKER)}); w = m['Worker']({}); w.active = 1
try: w.submit(None)
except m['Refused'] as e: print(e.failure, w.active, w.jobs.qsize())`);
  assert.equal(busy.stdout.trim(), 'REQUEST_TOO_LARGE 1 0', busy.stderr);
  assert.deepEqual(stops.stdout.trim().split('\n'), ["'a ' True", "'a ENx' False", "'a' True", "'x' False", "'a' True", "'EN' False"], stops.stderr);
});

const dir = mkdtempSync(join(tmpdir(), 'sceno-mlx-'));
after(() => rmSync(dir, { recursive: true, force: true }));
const CONFIG = { model_type: 'qwen3', hidden_size: 1024, num_attention_heads: 16, num_key_value_heads: 8, head_dim: 128, num_hidden_layers: 28, max_position_embeddings: 40_960, dtype: 'bfloat16', quantization: { group_size: 64, bits: 4 } };
const CONVERTED: NativeGrant['lineage'] = { kind: 'converted', sourceDigest: 'a'.repeat(64), sourceRevision: 'a'.repeat(40), converter: MLX_CONVERTER, converterDigest: 'a'.repeat(64), argumentsDigest: 'a'.repeat(64), reviewedBy: 'reviewer' };
/** One layer of 128 inputs, quantized as MLX does it. */
const layer = (name: string, bits: number, group = 64): TensorSpec[] => [[`${name}.weight`, 'U32', [2, (128 * bits) / 32]], [`${name}.scales`, 'BF16', [2, 128 / group]], [`${name}.biases`, 'BF16', [2, 128 / group]]];
const NORM: TensorSpec = ['model.norm.weight', 'BF16', [8]], WEIGHTS = safetensors([...layer('model.layers.0.mlp.up_proj', 4), ...layer('model.embed_tokens', 4), NORM]);
const PLAIN = (type: string): Buffer => safetensors([['model.embed_tokens.weight', type, [2, 128]], NORM]);
const KV = 28 * 8 * 128 * 4, PROFILE = (o: Partial<RuntimeProfile['identity']> = {}, requiredBytes = KV * 4096 + WEIGHTS.length): RuntimeProfile => ({ ...fixtureProfile(), identity: { ...fixtureProfile().identity, quantization: 'mlx-4bit-g64', contextTokens: 4096, ...o }, memory: { requiredBytes, limitBytes: 2 ** 32 } });

function inspect({ config = CONFIG as object, tokenizer = {} as object, files = {} as Record<string, [ArtifactFile['role'], string | Buffer] | null>, profile = PROFILE(), lineage = CONVERTED } = {}): MlxFacts | string {
  const all: Record<string, [ArtifactFile['role'], string | Buffer] | null> = { 'config.json': ['config', JSON.stringify(config)], 'tokenizer.json': ['tokenizer', '{}'], 'tokenizer_config.json': ['tokenizer', JSON.stringify(tokenizer)], 'chat_template.jinja': ['template', 't'], 'model.safetensors': ['weights', WEIGHTS], ...files };
  const fds: number[] = [];
  try {
    return inspectMlx({ files: Object.entries(all).flatMap(([path, f]) => { if (!f) return []; const location = join(dir, `${++made}`); writeFileSync(location, f[1]); const fd = openSync(location, 'r'); fds.push(fd); return [{ path, role: f[0], bytes: Buffer.byteLength(f[1]), sha256: sha256(f[1]), fd, location }]; }) }, profile, lineage);
  } catch (e) { if (e instanceof Refusal) return e.code; throw e; } finally { fds.forEach((fd) => closeSync(fd)); }
}

test('the settings beside the weights must be the ones in the profile', () => {
  assert.deepEqual(inspect(), { modelType: 'qwen3', quantization: 'mlx-4bit-g64', contextTokens: 40_960, weightsBytes: WEIGHTS.length, kvBytesPerToken: KV, dtype: 'bfloat16' });
  const { quantization: _q, ...plain } = CONFIG;
  assert.equal((inspect({ config: plain, files: { 'model.safetensors': ['weights', PLAIN('BF16')] }, profile: PROFILE({ quantization: 'mlx-bf16' }, 2 ** 31), lineage: { kind: 'original' } }) as MlxFacts).quantization, 'mlx-bf16');
  const cases: [string, Parameters<typeof inspect>[0]][] = [
    ['ARTIFACT_MISMATCH', { lineage: { kind: 'original' } }], ['ARTIFACT_MISMATCH', { lineage: { ...CONVERTED, converter: 'mlx-lm-0.31.0' } }], ['ARTIFACT_MISMATCH', { profile: PROFILE({ quantization: 'mlx-8bit-g64' }) }],
    ['ARTIFACT_MISMATCH', { profile: PROFILE({ contextTokens: 65_536 }, 2 ** 31) }], ['ARTIFACT_MISMATCH', { profile: PROFILE({}, KV * 4096 + WEIGHTS.length - 1) }], ['ARTIFACT_MISMATCH', { tokenizer: { chat_template: 'other' } }], ['ARTIFACT_MISMATCH', { config: { ...CONFIG, num_hidden_layers: 0 } }],
    ['ARTIFACT_MISSING', { files: { 'chat_template.jinja': null } }], ['ARTIFACT_MISSING', { files: { 'tokenizer.json': null } }], ['ARTIFACT_MISSING', { files: { 'config.json': null } }],
    ['ARTIFACT_UNEXPECTED', { files: { 'adapters.safetensors': ['weights', 'x'] } }], ['ARTIFACT_UNEXPECTED', { files: { 'hf_quant_config.json': ['config', '{}'] } }], ['ARTIFACT_UNEXPECTED', { files: { 'chat_template.jinja': ['tokenizer', 't'] } }],
    ...([{ model_type: 'gemma3' }, { vision_config: {} }, { text_config: {} }, { quantization_config: { quant_method: 'awq' } }, { quantize_activations: true }, { use_sliding_window: true }, { layer_types: ['full_attention', 'sliding_attention'] },
      { quantization: { group_size: 64, bits: 4, mode: 'nvfp4' } }, { quantization: { group_size: 64, bits: 4, 'model.layers.0.mlp': { bits: 8 } } }, { quantization: undefined, dtype: 'float32' }] as object[]).map((c) => ['HARDWARE_UNSUPPORTED', { config: { ...CONFIG, ...c } }] as [string, Parameters<typeof inspect>[0]]),
  ];
  for (const [code, options] of cases) assert.equal(inspect(options), code, JSON.stringify(options));
});

test('the weights must have the quantization that the settings claim', () => {
  const as = (...tensors: TensorSpec[]) => inspect({ files: { 'model.safetensors': ['weights', safetensors(tensors)] }, profile: PROFILE({}, 2 ** 31) }), good = layer('a', 4);
  assert.equal(typeof as(...good, NORM), 'object');
  for (const [what, ...tensors] of [
    ['one layer in 8 bits', ...good, ...layer('b', 8)], ['one in 2 bits', ...good, ...layer('b', 2)], ['another group', ...good, ...layer('b', 4, 32)], ['one not quantized', ...good, ['b.weight', 'BF16', [2, 128]]],
    ['no scales', good[0]!, good[2]!], ['no biases', good[0]!, good[1]!], ['only norms', NORM],
  ] as [string, ...TensorSpec[]][]) assert.equal(as(...tensors), 'ARTIFACT_MISMATCH', what);
  const { quantization: _q, ...plain } = CONFIG;
  assert.equal(inspect({ config: plain, files: { 'model.safetensors': ['weights', PLAIN('F32')] }, profile: PROFILE({ quantization: 'mlx-bf16' }, 2 ** 31), lineage: { kind: 'original' } }), 'ARTIFACT_MISMATCH');
  assert.equal(inspect({ files: { 'model.safetensors': ['weights', 'x'.repeat(16)] } }), 'UNTRUSTED_FORMAT');
});

test('a head size that MLX-LM would not use is refused', () => {
  const { head_dim: _h, ...without } = CONFIG, qwen2 = { ...without, model_type: 'qwen2' };
  assert.equal((inspect({ config: qwen2 }) as MlxFacts).kvBytesPerToken, KV / 2);
  assert.equal(inspect({ config: { ...qwen2, head_dim: 1 } }), 'HARDWARE_UNSUPPORTED');
  assert.equal(inspect({ config: without }), 'ARTIFACT_MISMATCH');
});

test('the worker is started from its own Python, offline and with no outside settings', () => {
  const tree = { path: '/opt/sceno/mlx', digest: 'a'.repeat(64) }, python = { path: '/opt/sceno/mlx/bin/python3.13', sha256: 'a'.repeat(64) };
  const make = (path = python.path) => mlxLaunch({ tree, python: { ...python, path }, worker: { path: MLX_WORKER, sha256: 'a'.repeat(64) }, profile: PROFILE(), kvBytesPerToken: KV, limits: { memoryBytes: 2 ** 32, tasks: 64, startMs: 1000, lifetimeMs: 1000, strictMemory: false } });
  const l = make();
  checkLaunch(l);
  assert.deepEqual([l.args.slice(0, 3), l.env.HF_HUB_OFFLINE, (JSON.parse(l.args[5]!) as { kvBytesPerToken: number }).kvBytesPerToken], [['-I', '-B', '{support:mlx_backend.py}'], '1', KV]);
  assert.throws(() => make('/usr/bin/python3'), { code: 'LAUNCH_REFUSED' });
  checkMlxLaunch(l, PROFILE(), { kvBytesPerToken: KV });
  assert.throws(() => checkMlxLaunch(l, PROFILE(), { kvBytesPerToken: KV + 1 }), { code: 'ARTIFACT_MISMATCH' });
  assert.throws(() => checkMlxLaunch(l, PROFILE({ contextTokens: 8192 }), { kvBytesPerToken: KV }), { code: 'ARTIFACT_MISMATCH' });
});

describe('the real worker over a stand-in for MLX', { skip: NEEDS_SANDBOX || (PYTHON === null && 'there is no Python 3.11 or later'), concurrency: 3 }, () => {
  it('answers, stops at a stop text, measures and ends', async () => {
    const r = rig({ mode: 'slow' });
    await r.gateway.load();
    const ask = async (prompt: string, output: Parameters<typeof r.gateway.generate>[0]['output'] = text) => { const a = await r.gateway.generate({ prompt, output }); assert.ok(a.ok, JSON.stringify(a)); return a; };
    assert.deepEqual((await ask('one two')).output, { kind: 'text', text: 'stand-in answer' });
    assert.deepEqual((await ask('stop')).output, { kind: 'text', text: 'one ' });
    assert.deepEqual((await ask('half')).output, { kind: 'text', text: 'one ENX' });
    const json = await ask('json', { kind: 'json', schema: { type: 'object', additionalProperties: false, required: ['answer'], properties: { answer: { type: 'string' } } } });
    assert.deepEqual([json.output, json.record.usage?.inputTokens, json.record.evidence], [{ kind: 'json', value: { answer: 'mlx' } }, 1, 'synthetic']);
    assert.deepEqual([r.timings.length, r.timings[0]!.peakBytes], [4, 12345]);
    await r.gateway.unload();
    assert.deepEqual([r.gateway.state, r.backend.process!.state], ['closed', 'stopped']);
  });
  it('gives each request its own seed and cache, and counts and times what it did', async () => {
    const r = rig();
    await r.gateway.load();
    const ask = async (prompt: string, maxOutputTokens = 16) => { const a = await r.gateway.generate({ prompt, output: text, maxOutputTokens }); assert.ok(a.ok, JSON.stringify(a)); return a; };
    // The stand-in fails when a cache comes back or a limit was not set before the load.
    for (let i = 0; i < 2; i++) assert.deepEqual((await ask('report')).output, { kind: 'text', text: `seed=42 memory=${512 * 1024 ** 2}` });
    const all = await ask('timed'), cut = await ask('timed', 2);
    assert.deepEqual([all.record.usage?.outputTokens, all.record.stopReason, cut.record.usage?.outputTokens, cut.record.stopReason], [4, 'stop', 2, 'length']);
    const t = r.timings[2]!;
    assert.ok(t.prefillMs >= 100 && t.firstTokenMs >= t.prefillMs && t.decodeMs >= 40, JSON.stringify(t));
    await r.gateway.unload();
  });
  for (const [mode, code] of [['small', 'OUT_OF_MEMORY'], ['oom-load', 'OUT_OF_MEMORY'], ['no-metal', 'HARDWARE_UNSUPPORTED'], ['version', 'ARTIFACT_REFUSED'], ['template', 'ARTIFACT_REFUSED'], ['rotating', 'HARDWARE_UNSUPPORTED'], ['missing', 'PROTOCOL_ERROR']] as const) {
    it(`does not become ready: ${mode}`, async () => {
      const r = rig({ mode });
      assert.equal(await refusal(r.gateway.load()), code);
      assert.deepEqual(r.supervisor.status().map((p) => p.state), ['stopped']);
    });
  }
  it('names a failure and never its text', async () => {
    for (const [prompt, code] of [['oom', 'OUT_OF_MEMORY'], ['error', 'PROTOCOL_ERROR']] as const) {
      const r = rig();
      await r.gateway.load();
      const a = await r.gateway.generate({ prompt, output: text });
      assert.deepEqual([!a.ok && a.code, r.gateway.state], [code, 'closed']);
      assert.ok(!JSON.stringify([a, r.supervisor.receipts]).includes('secret'));
    }
  });
  it('a cancelled answer stops, while reading the prompt as well as while writing', async () => {
    const r = rig();
    await r.gateway.load();
    for (const prompt of ['prefill', 'forever']) {
      const stop = new AbortController(), asked = r.gateway.generate({ prompt, output: text, signal: stop.signal });
      setTimeout(() => stop.abort(), 200);
      assert.equal((await asked).record.outcome, 'CANCELLED');
      // The same process answers the next one, so the last one has ended.
      assert.ok((await r.gateway.generate({ prompt: 'p', output: text, maxWallMs: 3000 })).ok);
    }
    r.authority.revoke();
    assert.equal(await refusal(r.gateway.generate({ prompt: 'p', output: text })), 'ADMISSION_REVOKED');
    assert.equal(r.backend.process!.state, 'stopped');
  });
});
