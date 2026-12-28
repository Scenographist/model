import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it, test } from 'node:test';
import type { ArtifactFile } from '../../../../src/admission/native-grant.ts';
import { sha256 } from '../../../../src/core/digest.ts';
import { Refusal } from '../../../../src/core/refusal.ts';
import { installNetworkGuard } from '../../../../src/net/guard.ts';
import { checkVllmLaunch, checkCuda, inspectVllm, KV_BLOCK, vllmArguments, vllmLaunch, type VllmFacts } from '../../../../src/runtime/backends/vllm/native.ts';
import type { RuntimeProfile } from '../../../../src/runtime/profile.ts';
import { discoverHost } from '../../../../src/runtime/supervisor/capability.ts';
import { checkLaunch } from '../../../../src/runtime/supervisor/launch.ts';
import { linux, type Platform } from '../../../../src/runtime/supervisor/platform.ts';
import { safetensors, type TensorSpec } from '../../../../src/testing/safetensors.ts';
import { fixtureProfile } from '../../../../src/testing/fixture-backend.ts';
import { PYTHON } from '../../../../src/testing/native-mlx.ts';
import { cudaStandIn, vllmRig, VLLM_STARTER, type VllmRigOptions } from '../../../../src/testing/native-vllm.ts';
import { NEEDS_SANDBOX, refusal } from '../../supervisor/helpers.ts';

installNetworkGuard('local-only', { relax: true });
const text = { kind: 'text' } as const, schema = { type: 'object', additionalProperties: false, required: ['answer'], properties: { answer: { type: 'string' } } } as const;
let made = 0;
const rig = (o: VllmRigOptions = {}) => vllmRig({ name: `v${process.pid}-${++made}`, ...o });
const refusing: Platform = { ...linux, missing: () => [], command: () => { throw new Error('nothing may start'); } };

test('a card, driver or system that cannot run the pinned build is named, and nothing starts', async () => {
  checkCuda(cudaStandIn(), 'cuda:0');
  checkCuda(cudaStandIn({ driver: '610.10', compute: '12.0' }), 'cuda:0');
  const reason = (host = cudaStandIn(), device = 'cuda:0'): string => { try { checkCuda(host, device); return 'accepted'; } catch (e) { return (e as Error).message; } };
  assert.match(reason(cudaStandIn({ driver: '575.99' })), /older than 580/);
  assert.match(reason(cudaStandIn({ compute: '7.0' })), /below 7.5/);
  assert.match(reason(cudaStandIn(), 'cuda:1'), /no cuda:1/);
  assert.match(reason(cudaStandIn(), 'cpu'), /cuda:<number> only/);
  if (process.platform !== 'linux') return;
  const here = discoverHost();
  if (here.gpus.state !== 'available') assert.match(reason(here), /nvidia-smi|x86-64/);
  for (const host of [cudaStandIn({ driver: '575.99' }), cudaStandIn({ compute: '7.0' })]) {
    const r = rig({ host, platform: refusing });
    assert.equal(await refusal(r.gateways[0]!.load()), 'HARDWARE_UNSUPPORTED');
    assert.deepEqual(r.supervisor.receipts, []);
  }
  // Too little free memory on the card stops it before that.
  const small = rig({ host: cudaStandIn({ freeMiB: 100 }), platform: refusing });
  assert.equal(await refusal(small.gateways[0]!.load()), 'INSUFFICIENT_MEMORY');
  const real = rig({ folder: '/nonexistent', profile: { format: 'safetensors' }, platform: refusing });
  assert.equal(await refusal(real.gateways[0]!.load()), 'REAL_MODEL_DISABLED');
  assert.deepEqual([small.supervisor.receipts, real.supervisor.receipts], [[], []]);
});

const dir = mkdtempSync(join(tmpdir(), 'sceno-vllm-'));
after(() => rmSync(dir, { recursive: true, force: true }));
const CONFIG = { model_type: 'qwen3', hidden_size: 1024, num_attention_heads: 16, num_key_value_heads: 8, head_dim: 128, num_hidden_layers: 28, max_position_embeddings: 40_960, torch_dtype: 'bfloat16' }, KV = 28 * 8 * 128 * 4;
const AWQ = { quant_method: 'awq', bits: 4, group_size: 128, version: 'gemm', zero_point: true };
const awq = (name: string, group = 128, bits = 4): TensorSpec[] => [[`${name}.qweight`, 'I32', [256, bits / 4]], [`${name}.qzeros`, 'I32', [256 / group, bits / 4]], [`${name}.scales`, 'F16', [256 / group, 8]]];
const EMBED = (type = 'BF16'): TensorSpec => ['model.embed_tokens.weight', type, [2, 128]], NORM: TensorSpec = ['model.norm.weight', 'BF16', [8]], WEIGHTS = safetensors([EMBED(), NORM]);
const PROFILE = (o: Partial<RuntimeProfile['identity']> = {}, requiredBytes = KV * 4096 * 2 + WEIGHTS.length): RuntimeProfile => ({ ...fixtureProfile(), identity: { ...fixtureProfile().identity, quantization: 'bf16', contextTokens: 4096, ...o }, memory: { requiredBytes, limitBytes: 2 ** 34 } });

function inspect({ config = CONFIG as object, files = {} as Record<string, [ArtifactFile['role'], string | Buffer]>, profile = PROFILE() } = {}): VllmFacts | string {
  const all: Record<string, [ArtifactFile['role'], string | Buffer]> = { 'config.json': ['config', JSON.stringify(config)], 'tokenizer.json': ['tokenizer', '{}'], 'tokenizer_config.json': ['tokenizer', '{}'], 'chat_template.jinja': ['template', 't'], 'model.safetensors': ['weights', WEIGHTS], ...files };
  const fds: number[] = [];
  try {
    return inspectVllm({ files: Object.entries(all).map(([path, f]) => { const location = join(dir, `${++made}`); writeFileSync(location, f[1]); const fd = openSync(location, 'r'); fds.push(fd); return { path, role: f[0], bytes: Buffer.byteLength(f[1]), sha256: sha256(f[1]), fd, location }; }) }, profile, 2);
  } catch (e) { if (e instanceof Refusal) return e.code; throw e; } finally { fds.forEach((fd) => closeSync(fd)); }
}

test('only plain 16-bit and 4-bit AWQ weights of known architectures are accepted, with room for every answer', () => {
  assert.deepEqual(inspect(), { modelType: 'qwen3', quantization: 'bf16', contextTokens: 40_960, weightsBytes: WEIGHTS.length, kvBytesPerToken: KV, dtype: 'bfloat16' });
  const quantized = (...tensors: TensorSpec[]) => inspect({ config: { ...CONFIG, quantization_config: AWQ }, files: { 'model.safetensors': ['weights', safetensors(tensors)] }, profile: PROFILE({ quantization: 'awq-4bit-g128' }, 2 ** 33) });
  assert.equal((quantized(EMBED('F16'), NORM, ...awq('a')) as VllmFacts).quantization, 'awq-4bit-g128');
  // vLLM would convert or fail on these after minutes; the name in the profile must hold before.
  for (const [what, ...tensors] of [['nothing quantized', EMBED()], ['one layer in 16 bits', ...awq('a'), ['b.weight', 'F16', [8, 8]]], ['8 bits', ...awq('a', 128, 8)], ['another group', ...awq('a', 64)], ['no zero points', ...awq('a').filter(([n]) => !n.endsWith('qzeros'))], ['32 bits', EMBED('F32'), ...awq('a')]] as [string, ...TensorSpec[]][]) assert.equal(quantized(...tensors), 'ARTIFACT_MISMATCH', what);
  assert.equal(inspect({ files: { 'model.safetensors': ['weights', safetensors([EMBED('F32')])] } }), 'ARTIFACT_MISMATCH');
  assert.equal(inspect({ config: { ...CONFIG, model_type: 'qwen2', head_dim: 1 } }), 'HARDWARE_UNSUPPORTED');
  assert.equal(inspect({ profile: PROFILE({}, KV * 4096 * 2 + WEIGHTS.length - 1) }), 'ARTIFACT_MISMATCH');
  assert.equal(inspect({ profile: PROFILE({ quantization: 'awq-4bit-g128' }) }), 'ARTIFACT_MISMATCH');
  assert.equal(inspect({ files: { 'extra_embeddings.safetensors': ['weights', 'x'] } }), 'ARTIFACT_UNEXPECTED');
  for (const c of [{ model_type: 'deepseek_v3' }, { torch_dtype: 'float32' }, { quantization: { bits: 4, group_size: 64 } }, { vision_config: {} }, { quantization_config: { ...AWQ, bits: 8 } }, { quantization_config: { quant_method: 'fp8' } }, { quantization_config: { ...AWQ, modules_to_not_convert: ['lm_head'] } }]) assert.equal(inspect({ config: { ...CONFIG, ...c } }), 'HARDWARE_UNSUPPORTED', JSON.stringify(c));
});

test('one card, a fixed cache, no sharing and no outside code are part of the approved start', () => {
  const tree = { path: '/opt/sceno/vllm', digest: 'a'.repeat(64) }, python = { path: '/opt/sceno/vllm/bin/python3.13', sha256: 'a'.repeat(64) }, starter = { path: VLLM_STARTER, sha256: 'a'.repeat(64) };
  const options = { tree, python, starter, device: 'cuda:3', profile: PROFILE(), batch: { sequences: 2, queued: 1, stepTokens: 2048 }, kvBytesPerToken: KV, dtype: 'bfloat16', limits: { memoryBytes: 2 ** 34, tasks: 512, startMs: 600_000, lifetimeMs: 1000, strictMemory: false } } as const;
  const l = vllmLaunch(options), value = (flag: string): string | undefined => l.args[l.args.indexOf(flag) + 1];
  checkLaunch(l);
  assert.deepEqual([l.devices, l.env.CUDA_VISIBLE_DEVICES, l.env.VLLM_PLUGINS, l.env.VLLM_NO_USAGE_STATS, l.env.HF_HUB_OFFLINE], [['/dev/nvidia3', '/dev/nvidiactl', '/dev/nvidia-uvm'], '3', 'none', '1', '1']);
  assert.deepEqual([value('--kv-cache-memory-bytes'), value('--max-num-seqs'), value('--max-num-queued-reqs'), value('--uds')], [String(KV * (8192 + 3 * KV_BLOCK)), '2', '5', '{socket}']);
  const facts = { kvBytesPerToken: KV, dtype: 'bfloat16' };
  checkVllmLaunch(l, PROFILE(), options.batch, facts);
  for (const [p, b, f] of [[PROFILE(), options.batch, { ...facts, dtype: 'float16' }], [PROFILE(), options.batch, { ...facts, kvBytesPerToken: KV / 2 }], [PROFILE(), { ...options.batch, sequences: 1 }, facts], [PROFILE({ contextTokens: 8192 }), options.batch, facts]] as const) assert.throws(() => checkVllmLaunch(l, p, b, f), { code: 'ARTIFACT_MISMATCH' });
  assert.ok(l.args.includes('--no-enable-prefix-caching'));
  assert.ok(!l.args.some((a) => /trust|remote-code|^--host|^--port|lora|api-key/.test(a)));
  assert.throws(() => vllmLaunch({ ...options, python: { ...python, path: '/usr/bin/python3' } }), { code: 'LAUNCH_REFUSED' });
  assert.throws(() => vllmLaunch({ ...options, device: 'metal' }), { code: 'LAUNCH_REFUSED' });
  for (const batch of [{ sequences: 0, queued: 0, stepTokens: 2048 }, { sequences: 65, queued: 0, stepTokens: 2048 }, { sequences: 1, queued: 0, stepTokens: 1 }]) assert.throws(() => vllmArguments({ ...options, batch }), { code: 'LAUNCH_REFUSED' });
  assert.throws(() => vllmArguments({ ...options, profile: PROFILE({ contextTokens: 4097 }) }), { code: 'LAUNCH_REFUSED' });
});

test('the starter can be asked and imported anywhere, without vLLM', { skip: PYTHON === null ? 'there is no Python 3.11 or later' : false }, () => {
  const run = (...args: string[]) => spawnSync(PYTHON!, ['-I', '-B', ...args], { encoding: 'utf8', env: {} });
  const probe = JSON.parse(run(VLLM_STARTER, '--probe').stdout) as { schema: string; available: boolean; versions: { vllm: string | null } };
  assert.equal(probe.schema, 'sceno.model.vllm-capability/v1');
  if (probe.versions.vllm === null) {
    assert.equal(probe.available, false);
    const started = run(VLLM_STARTER, '{"version":"0.36.0","cuda":"13.0"}', 'serve', '/model');
    assert.deepEqual([started.status, /^refused: /.test(started.stderr)], [3, true]);
  }
  assert.equal(run('-c', `import runpy, sys; runpy.run_path(${JSON.stringify(VLLM_STARTER)}); print([m for m in sys.modules if m.split('.')[0] in ('vllm', 'torch')])`).stdout.trim(), '[]');
});

describe('the real starter over a stand-in for vLLM', { skip: NEEDS_SANDBOX || (PYTHON === null && 'there is no Python 3.11 or later'), concurrency: 3 }, () => {
  const one = async (mode: string, prompt = 'one two', output: Parameters<ReturnType<typeof rig>['gateways'][0]['generate']>[0]['output'] = text) => { const r = rig({ mode }), g = r.gateways[0]!; await g.load(); return { r, g, a: await g.generate({ prompt, output }) }; };

  it('answers in text and in a schema, and measures', async () => {
    const { r, g, a } = await one('good');
    assert.deepEqual([a.ok && a.output, a.record.usage, a.record.evidence], [{ kind: 'text', text: 'stand-in answer' }, { inputTokens: 2, outputTokens: 2 }, 'synthetic']);
    const json = await g.generate({ prompt: 'q', output: { kind: 'json', schema } });
    assert.deepEqual(json.ok && json.output, { kind: 'json', value: { answer: 'stand-in' } });
    assert.deepEqual(r.timings[0], { queueMs: 0.5, firstTokenMs: 1.5, outputMs: 2.5, outputTokens: 2 });
    const salt = await g.generate({ prompt: 'salt', output: text });
    assert.deepEqual(salt.ok && salt.output, { kind: 'text', text: r.cacheKey });
    const env = await g.generate({ prompt: 'env', output: text });
    assert.ok(env.ok && env.output.kind === 'text' && !/TOKEN|SECRET|KEY|PROXY|AWS|ANTHROPIC/.test(env.output.text), JSON.stringify(env));
    await g.unload();
    assert.equal(r.vllm.process!.state, 'stopped');
  });

  it('answers several requests at once in one process, which ends with the last lane', async () => {
    const r = rig({ batch: { sequences: 3 } }), [a, b, c] = r.gateways as [typeof r.gateways[0], typeof r.gateways[0], typeof r.gateways[0]];
    await Promise.all([a.load(), b.load(), c.load()]);
    assert.equal(r.supervisor.status().length, 1);
    // The same words twice: each still gets its own answer.
    const all = await Promise.all([a.generate({ prompt: 'together', output: text }), b.generate({ prompt: 'together', output: text }), c.generate({ prompt: 'together now', output: text })]);
    assert.ok(all.every((x) => x.ok), JSON.stringify(all));
    const most = await a.generate({ prompt: 'most', output: text });
    assert.deepEqual(most.ok && most.output, { kind: 'text', text: '3' });
    await a.unload(); await b.unload();
    assert.equal(r.vllm.process!.state, 'running');
    assert.ok((await c.generate({ prompt: 'x', output: text })).ok);
    assert.notEqual(await refusal(a.generate({ prompt: 'x', output: text })), null);
    await c.unload();
    assert.equal(r.vllm.process!.state, 'stopped');
  });

  for (const [mode, code] of [['version', 'RUNTIME_UNREACHABLE'], ['cuda', 'RUNTIME_UNREACHABLE'], ['cards', 'RUNTIME_UNREACHABLE'], ['oom-start', 'RUNTIME_UNREACHABLE'], ['old-server', 'IDENTITY_MISMATCH'], ['short', 'IDENTITY_MISMATCH'], ['adapter', 'IDENTITY_MISMATCH']] as const) {
    it(`does not become ready: ${mode}`, async () => {
      const r = rig({ mode });
      assert.equal(await refusal(r.gateways[0]!.load()), code);
      assert.deepEqual(r.supervisor.status().map((p) => p.state), ['stopped']);
    });
  }
  for (const [mode, code] of [['redirect', 'REDIRECT_REFUSED'], ['full', 'RUNTIME_UNAVAILABLE'], ['crash', 'RUNTIME_UNREACHABLE'], ['id', 'PROTOCOL_ERROR'], ['cached', 'PROTOCOL_ERROR'], ['error', 'PROTOCOL_ERROR']] as const) {
    it(`gives no answer: ${mode}`, async () => {
      const { r, a } = await one(mode);
      assert.equal(!a.ok && a.code, code);
      assert.ok(!JSON.stringify([a, r.supervisor.receipts]).includes('secret'));
      await r.gateways[0]!.unload().catch(() => {});
      assert.equal(r.vllm.process!.state, 'stopped');
    });
  }
  it('goes on when its own model has taken the memory that was free', async () => {
    let free = 20_000;
    const r = rig({ host: () => cudaStandIn({ freeMiB: free }) }), g = r.gateways[0]!;
    await g.load();
    free = 1;
    const a = await g.generate({ prompt: 'x', output: text });
    assert.ok(a.ok, JSON.stringify(a));
    await g.unload();
  });
  it('refuses an answer outside the schema, ends a cancelled one and stops when the permission goes', async () => {
    const { g: bad, a: wrong } = await one('invalid', 'q', { kind: 'json', schema });
    assert.equal(wrong.ok, false);
    await bad.unload();
    const r = rig(), g = r.gateways[0]!, stop = new AbortController();
    await g.load();
    const asked = g.generate({ prompt: 'forever', output: text, signal: stop.signal, maxOutputTokens: 16 });
    setTimeout(() => stop.abort(), 100);
    assert.equal((await asked).record.outcome, 'CANCELLED');
    const x = await g.generate({ prompt: 'x', output: text }); assert.ok(x.ok, JSON.stringify(x));
    r.authority.revoke();
    assert.equal(await refusal(g.generate({ prompt: 'x', output: text })), 'ADMISSION_REVOKED');
    assert.equal(r.vllm.process!.state, 'stopped');
  });
});
