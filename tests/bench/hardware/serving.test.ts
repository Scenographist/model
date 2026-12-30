import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NativeAdmission } from '../../../src/admission/native-grant.ts';
import { nativeSubjects } from '../../../src/bench/hardware/native-subjects.ts';
import { compareRuntimes, runServing, SERVING_PLAN, type ServingPlan, type ServingSubject, stateOf, wordsFor } from '../../../src/bench/hardware/serving.ts';
import { FIXTURE_EPOCH, systemClock } from '../../../src/core/clock.ts';
import { digestJson, sha256 } from '../../../src/core/digest.ts';
import { installNetworkGuard } from '../../../src/net/guard.ts';
import { BackendError } from '../../../src/runtime/backend.ts';
import { Gateway } from '../../../src/runtime/gateway.ts';
import { discoverHost } from '../../../src/runtime/supervisor/capability.ts';
import { fixtureBackend, type FixtureBackendOptions, fixtureProfile } from '../../../src/testing/fixture-backend.ts';
import { servingStandIns } from '../../../src/testing/serving-subjects.ts';
import { PYTHON } from '../../../src/testing/native-mlx.ts';
import { MACHINE, nativeGrant, SCOPE, syntheticAuthority } from '../../../src/testing/synthetic-authority.ts';
import { cudaStandIn } from '../../../src/testing/native-vllm.ts';
import { NEEDS_SANDBOX } from '../../runtime/supervisor/helpers.ts';

installNetworkGuard('local-only', { relax: true });
const PLAN: ServingPlan = { contexts: [64, 128], concurrency: [1, 2], outputTokens: 4, warmups: 1, repetitions: 3, cancellations: 1, seed: 7 }, HOST = sha256('host');

function subject(id: string, options: FixtureBackendOptions = {}, prompts: string[] = []): ServingSubject {
  return {
    id, runtime: 'fixture-runtime', device: 'cpu', open: (contextTokens, concurrency) => {
      const base = fixtureProfile(), profile = fixtureProfile({ identity: { ...base.identity, contextTokens }, limits: { ...base.limits, maxWallMs: 5000 } }), authority = syntheticAuthority(), now = Date.now();
      const grant = new NativeAdmission({ signed: authority.issue(nativeGrant(profile, { notBefore: now - 1000, expiresAt: now + 100_000 })), authority, scope: SCOPE, purpose: 'evaluation', machine: MACHINE, clock: systemClock });
      const respond: FixtureBackendOptions['respond'] = (r) => { prompts.push(r.prompt); return [{ text: 'a b ' }, { text: 'c d' }]; };
      return { peakBytes: () => 1000, grantDigest: grant.digest, launchDigest: () => sha256('launch'), gateways: Array.from({ length: concurrency }, () => new Gateway({ profile, backend: fixtureBackend(profile, { respond, ...options }), grant, epoch: () => 1, deviceBytes: 2 ** 30, clock: systemClock })) };
    },
  };
}

test('every planned cell is there, with samples, a prompt of the right size and never the same prompt twice', async () => {
  const prompts: string[] = [], r = await runServing([subject('one', {}, prompts)], PLAN, HOST, () => new Date(FIXTURE_EPOCH));
  assert.deepEqual([r.cells.map((c) => c.id), r.counts], [['one/64/c1', 'one/128/c1', 'one/64/c2', 'one/128/c2'], { measured: 0, synthetic: 4, unsupported: 0, blocked: 0, failed: 0 }]);
  for (const c of r.cells) {
    assert.equal(c.reason, null);
    assert.equal(c.outputTokens, 4);
    assert.match(c.grantDigest ?? '', /^[0-9a-f]{64}$/);
    assert.ok(c.inputTokens.state === 'available' && c.inputTokens.value <= c.contextTokens - 4 && c.inputTokens.value >= (c.contextTokens - 4) * 0.98);
    assert.deepEqual([c.metrics.wallMs.samples, c.metrics.firstTextMs.samples, c.metrics.firstTextMs.p95.state, c.failures, c.repeatLoadMs.state, c.metrics.cancelMs.samples], [3 * c.concurrency, 3 * c.concurrency, 'unavailable', {}, 'available', 1]);
  }
  // Each cell starts its own process, so a prompt may only repeat between cells.
  const starts = prompts.map((p) => p.split(' ')[0]!), once = starts.slice(0, starts.lastIndexOf(starts[0]!) > 0 ? starts.indexOf(starts[0]!, 1) : undefined);
  assert.equal(new Set(once).size, once.length);
  const { digest, ...body } = r;
  assert.equal(digest, digestJson(body));
  assert.equal(wordsFor(3, 50), wordsFor(3, 50));
  assert.notEqual(wordsFor(3, 50).split(' ')[0], wordsFor(4, 50).split(' ')[0]);
  assert.equal(wordsFor(3, 50).split(' ').length, 50);
});

test('a tokenizer that needs more tokens for some words does not make a sound runtime fail', async () => {
  const tokens = (text: string): number => text.split(' ').reduce((n, w) => n + (w.length > 5 ? 2 : 1), 0);
  const r = await runServing([subject('one', { tokens })], { ...PLAN, contexts: [1024, 4096], repetitions: 12 }, HOST);
  for (const c of r.cells) {
    assert.deepEqual([c.state, c.reason, c.failures, c.metrics.wallMs.samples], ['synthetic', null, {}, 12 * c.concurrency], c.id);
    assert.ok(c.inputTokens.state === 'available' && c.inputTokens.value >= c.contextTokens * 0.9 && c.launchDigest !== null, JSON.stringify(c.inputTokens));
  }
});

test('a failure ends its cell, is counted, and memory that ran out blocks the larger ones', async () => {
  let n = 0;
  const r = await runServing([subject('oom', { respond: () => (++n > 3 ? [{ fail: new BackendError('OUT_OF_MEMORY') }] : 'a b c d') })], { ...PLAN, concurrency: [1] }, HOST);
  assert.deepEqual(r.cells.map((c) => [c.state, c.reason]), [['failed', 'OUT_OF_MEMORY'], ['blocked', 'it ran out of memory with 64 tokens']]);
  assert.deepEqual([r.cells[0]!.failures, r.cells[0]!.repeatLoadMs.state], [{ OUT_OF_MEMORY: 1 }, 'unavailable']);
  const cell = async (o: FixtureBackendOptions) => { const c = (await runServing([subject('x', o)], { ...PLAN, contexts: [64], concurrency: [1] }, HOST)).cells[0]!; return [c.state, c.reason]; };
  assert.deepEqual(await cell({ load: async () => { throw new BackendError('HARDWARE_UNSUPPORTED'); } }), ['unsupported', 'HARDWARE_UNSUPPORTED']);
  assert.deepEqual(await cell({ load: async () => { throw new BackendError('NOT_AUTHORIZED'); } }), ['blocked', 'NOT_AUTHORIZED']);
  assert.deepEqual(await cell({ identity: { modelId: 'other' } }), ['failed', 'IDENTITY_MISMATCH']);
  assert.deepEqual(await cell({ unload: async () => ({ released: false }) }), ['failed', 'the memory was not seen to be given back']);
  assert.deepEqual(await cell({ respond: () => '' }), ['synthetic', null]);
  assert.deepEqual(['REAL_MODEL_DISABLED', 'ADMISSION_REVOKED', 'INSUFFICIENT_MEMORY', 'LOAD_TIMEOUT'].map(stateOf), ['blocked', 'blocked', 'unsupported', 'failed']);
});

test('the first text is reported once, without the text, and a caller that throws changes nothing', async () => {
  const session = subject('one').open(64, 1);
  assert.ok('gateways' in session);
  const [g] = session.gateways, calls: unknown[][] = [];
  await g!.load();
  const a = await g!.generate({ prompt: 'x', output: { kind: 'text' }, onFirstText: (...given: unknown[]) => { calls.push(given); throw new Error('mine'); } });
  assert.deepEqual([a.ok && a.output, calls], [{ kind: 'text', text: 'a b c d' }, [[]]]);
  await g!.unload();
});

test('runtimes are compared only when they served the same thing', async () => {
  const { cells } = await runServing([subject('one'), subject('two')], { ...PLAN, contexts: [64], concurrency: [1] }, HOST);
  const [same] = compareRuntimes({ cells });
  assert.deepEqual([same!.comparable, same!.differs, same!.decodeRatio.state === 'available' || /too short/.test((same!.decodeRatio as { reason: string }).reason)], [true, [], true]);
  const other = { ...cells[1]!, model: { ...cells[1]!.model!, quantization: 'q8' } };
  assert.deepEqual(compareRuntimes({ cells: [cells[0]!, other] })[0]!.differs, ['quantization']);
  const shorter = { ...cells[1]!, outputTokens: 2 };
  assert.deepEqual(compareRuntimes({ cells: [cells[0]!, shorter] })[0]!.differs, ['output cap']);
  assert.equal(compareRuntimes({ cells: [cells[0]!, { ...cells[1]!, contextTokens: 128 }] }).length, 0);
});

test('on this machine and on invented ones, no real cell is ever measured', async () => {
  for (const host of [discoverHost(), cudaStandIn(), cudaStandIn({ driver: '570.1' })]) {
    const r = await runServing(nativeSubjects(host), SERVING_PLAN, host.fingerprint);
    assert.deepEqual([r.cells.length, r.counts.unsupported + r.counts.blocked], [30, 30]);
    assert.ok(r.cells.every((c) => c.reason));
  }
  const card = await runServing(nativeSubjects({ ...cudaStandIn(), sandbox: { name: 'bubblewrap', missing: [] } }), SERVING_PLAN, HOST);
  assert.deepEqual(card.cells.filter((c) => c.subject === 'vllm@cuda:0').map((c) => c.state), Array(6).fill('blocked'));
});

test('the driver measures all three stand-ins as real processes', { skip: NEEDS_SANDBOX || (PYTHON === null && 'there is no Python 3.11 or later') }, async () => {
  const r = await runServing(servingStandIns(), { ...PLAN, contexts: [4096], outputTokens: 16 }, HOST);
  assert.deepEqual(r.cells.map((c) => [c.id, c.state]), [['llama.cpp-stand-in/4096/c1', 'synthetic'], ['llama.cpp-stand-in/4096/c2', 'unsupported'], ['mlx-stand-in/4096/c1', 'synthetic'], ['mlx-stand-in/4096/c2', 'unsupported'], ['vllm-stand-in/4096/c1', 'synthetic'], ['vllm-stand-in/4096/c2', 'synthetic']]);
  assert.ok(r.cells.filter((c) => c.state === 'synthetic').every((c) => c.peakBytes.state === 'available' && c.metrics.wallMs.samples === 3 * c.concurrency));
});
