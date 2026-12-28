// The adapter against a real process that speaks llama-server's HTTP and holds no model.
import assert from 'node:assert/strict';
import { readFileSync, realpathSync } from 'node:fs';
import { describe, it, test } from 'node:test';
import { sha256 } from '../../../../src/core/digest.ts';
import { installNetworkGuard } from '../../../../src/net/guard.ts';
import { probeLlamaServer } from '../../../../src/runtime/backends/llama-cpp/native.ts';
import { linux, type Platform } from '../../../../src/runtime/supervisor/platform.ts';
import { llamaRig, type LlamaRigOptions } from '../../../../src/testing/native-llama.ts';
import { NEEDS_SANDBOX, refusal } from '../../supervisor/helpers.ts';

installNetworkGuard('local-only', { relax: true });
const text = { kind: 'text' } as const, json = { kind: 'json', schema: { type: 'object', additionalProperties: false, required: ['answer'], properties: { answer: { type: 'string' } } } } as const;
let made = 0;
const rig = (o: LlamaRigOptions = {}) => llamaRig({ name: `l${process.pid}-${++made}`, ...o });
const refusing: Platform = { ...linux, missing: () => [], command: () => { throw new Error('nothing may start'); } };

test('a real model format is refused by the authority before anything is opened or started', async () => {
  const r = rig({ profile: { format: 'gguf' }, folder: '/nonexistent', platform: refusing });
  assert.equal(await refusal(r.gateway.load()), 'REAL_MODEL_DISABLED');
  await assert.rejects(r.backend.load(r.profile, AbortSignal.timeout(5000)), { failure: 'NOT_AUTHORIZED' });
  assert.deepEqual([r.supervisor.receipts, r.backend.process], [[], null]);
  // Nor does the contract server pass for a real one, or the other way round.
  assert.equal(await refusal(rig({ folder: '/nonexistent', platform: refusing }).gateway.load()), 'IDENTITY_MISMATCH');
});

describe('the contract server as a confined process', { skip: NEEDS_SANDBOX, concurrency: 3 }, () => {
  it('loads, streams, constrains and ends', async () => {
    const r = rig({ mode: 'loading' });
    await r.gateway.load();
    const a = await r.gateway.generate({ prompt: 'one two', output: text }), b = await r.gateway.generate({ prompt: 'q', output: json });
    assert.ok(a.ok && b.ok, JSON.stringify([a, b]));
    assert.deepEqual([a.output, b.output, a.record.usage], [{ kind: 'text', text: 'contract answer' }, { kind: 'json', value: { answer: 'contract' } }, { inputTokens: 2, outputTokens: 2 }]);
    assert.equal(a.record.evidence, 'synthetic');
    assert.deepEqual(r.timings.map((t) => t.promptTokens), [2, 1]);
    await r.gateway.unload();
    assert.deepEqual([r.gateway.state, r.backend.process!.state], ['closed', 'stopped']);
  });
  for (const [mode, code, state] of [['crash', 'RUNTIME_UNREACHABLE', 'closed'], ['oom', 'OUT_OF_MEMORY', 'closed'], ['redirect', 'REDIRECT_REFUSED', 'closed'], ['invalid', 'MALFORMED_JSON', 'ready']] as const) {
    it(`${mode}: ${code}`, async () => {
      const r = rig({ mode });
      await r.gateway.load();
      const a = await r.gateway.generate({ prompt: 'p', output: json });
      assert.deepEqual([!a.ok && a.code, r.gateway.state], [code, state]);
      await r.supervisor.endAll();
    });
  }
  it('refuses another template or launch before any prompt', async () => {
    assert.equal(await refusal(rig({ mode: 'template' }).gateway.load()), 'IDENTITY_MISMATCH');
    assert.equal(await refusal(rig({ settings: { launchDigest: 'a'.repeat(64) } }).gateway.load()), 'IDENTITY_MISMATCH');
  });
  it('a cancelled answer is waited for, and one that does not stop costs the process', async () => {
    for (const [mode, ok] of [['good', true], ['deaf', false]] as const) {
      const r = rig({ mode });
      await r.gateway.load();
      const stop = new AbortController(), asked = r.gateway.generate({ prompt: 'stall', output: text, signal: stop.signal });
      setTimeout(() => stop.abort(), 200);
      assert.equal((await asked).record.outcome, 'CANCELLED');
      const next = await r.gateway.generate({ prompt: 'p', output: text, maxWallMs: 1500 });
      assert.deepEqual([next.ok, r.gateway.state], [ok, ok ? 'ready' : 'closed']);
      await r.supervisor.endAll();
      assert.equal(r.backend.process!.state, 'stopped');
    }
  });
  it('a program that is no llama-server is not taken for one', async () => {
    const path = realpathSync(process.execPath);
    assert.equal(await refusal(probeLlamaServer({ path, sha256: sha256(readFileSync(path)) }, AbortSignal.timeout(20_000))), 'RUNTIME_MISMATCH');
    assert.equal(await refusal(probeLlamaServer({ path, sha256: 'a'.repeat(64) }, AbortSignal.timeout(20_000))), 'RUNTIME_MISMATCH');
  });
});
