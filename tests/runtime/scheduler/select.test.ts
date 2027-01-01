import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ServingCell, ServingReceipt } from '../../../src/bench/hardware/serving.ts';
import { available, unavailable } from '../../../src/bench/hardware/observation.ts';
import { summarize } from '../../../src/bench/hardware/receipt.ts';
import { NativeAdmission } from '../../../src/admission/native-grant.ts';
import { FIXTURE_EPOCH, ManualClock } from '../../../src/core/clock.ts';
import { digestJson, sha256 } from '../../../src/core/digest.ts';
import { sealProfile } from '../../../src/runtime/profile.ts';
import { MAX_RECEIPT_AGE_MS, type Need, type RuntimeOption, type SelectInput, selectRuntime, type Selection } from '../../../src/runtime/scheduler/select.ts';
import { fixtureProfile } from '../../../src/testing/fixture-backend.ts';
import { MACHINE, nativeGrant, SCOPE, syntheticAuthority } from '../../../src/testing/synthetic-authority.ts';
import { checkedFact, fixtureBuild, fixtureCandidate, fixtureRegistry, fixtureResult, fixtureTask } from '../../../src/testing/synthetic-models.ts';

const GIB = 2 ** 30, clock = new ManualClock(FIXTURE_EPOCH), authority = syntheticAuthority();
const build = (id: string, runtime: string, gib: number) => fixtureBuild({
  id, memoryBytes: checkedFact(gib * GIB), tokenizerSha256: checkedFact(sha256(`${id} tokenizer`)), chatTemplateSha256: checkedFact(sha256(`${id} template`)),
  files: checkedFact([{ name: 'w', bytes: 2 * GIB, sha256: sha256(`${id} weights`) }]), runtimes: checkedFact([{ name: runtime, platform: 'cpu', modalities: ['text'] }]),
});
const small = fixtureCandidate({ id: 'small', builds: [build('small-a', 'run-a', 3), build('small-b', 'run-b', 3)] }), large = fixtureCandidate({ id: 'large', builds: [build('large-a', 'run-a', 6)] });
const registry = fixtureRegistry([small, large]);
const results = [fixtureResult(small, { platform: 'cpu', runtime: 'run-a' }, small.builds[0]), fixtureResult(small, { platform: 'cpu', runtime: 'run-b' }, small.builds[1]), fixtureResult(large, { platform: 'cpu', runtime: 'run-a', result: { passes: 50, trials: 50 } }, large.builds[0])];

function option(id: string, candidate: string, runtime: string, more: Partial<RuntimeOption> = {}, grant: Parameters<typeof nativeGrant>[1] = {}): RuntimeOption {
  const base = fixtureProfile(), profile = { ...base, endpoint: `owned:${id}`, runtime: { ...base.runtime, name: runtime }, identity: { ...base.identity, modelId: candidate, modelDigest: sha256(`${id} weights`), tokenizerDigest: sha256(`${id} tokenizer`), chatTemplateDigest: sha256(`${id} template`), contextTokens: 8192 }, memory: { requiredBytes: GIB, limitBytes: 2 * GIB }, ...more.profile };
  const signed = authority.issue(nativeGrant(profile, grant));
  return { id, candidate, build: id, runtime, platform: 'cpu', lanes: 1, structured: 'forced', open: () => [], admission: new NativeAdmission({ signed, authority, scope: SCOPE, purpose: 'evaluation', machine: MACHINE, clock }), ...more, profile };
}
const A = option('small-a', 'small', 'run-a'), B = option('small-b', 'small', 'run-b'), L = option('large-a', 'large', 'run-a');

const cell = (o: RuntimeOption, { first = 100, decode = 50, load = 1000, cancel = 50, ...more }: Partial<ServingCell> & { first?: number; decode?: number; load?: number; cancel?: number } = {}): ServingCell => {
  const same = (n: number) => summarize([available(n), available(n)]);
  return { id: `${o.id}/8192/c1`, subject: o.id, runtime: o.runtime, device: 'cpu', contextTokens: 8192, concurrency: 1, outputTokens: 16, state: 'synthetic', reason: null, profileDigest: sealProfile(o.profile).digest, launchDigest: o.admission.grant!.runtime.launchDigest, grantDigest: o.admission.digest, model: null, inputTokens: available(8000), firstLoadMs: available(load), repeatLoadMs: available(load), peakBytes: available(GIB), attempts: 2, failures: {}, metrics: { firstTextMs: same(first), inputTokensPerSecond: same(1), decodeTokensPerSecond: same(decode), wallMs: same(1), cancelMs: same(cancel) }, ...more };
};
const receipt = (cells: readonly ServingCell[], ageMs = 1000, hostFingerprint = MACHINE.fingerprint): ServingReceipt => {
  const body = { schema: 'sceno.model.serving-receipt/v1', measuredAt: new Date(FIXTURE_EPOCH - ageMs).toISOString(), hostFingerprint, plan: { contexts: [...new Set(cells.map((c) => c.contextTokens))], concurrency: [...new Set(cells.map((c) => c.concurrency))], outputTokens: 16, warmups: 1, repetitions: 2, cancellations: 0, seed: 1 }, cells, counts: { measured: 0, synthetic: cells.length, unsupported: 0, blocked: 0, failed: 0 } } as const;
  return { ...body, digest: digestJson(body) };
};
const NEED: Need = { scope: SCOPE, purpose: 'evaluation', task: fixtureTask(), structured: 'forced', concurrency: 1, outputTokens: 16, maxFirstTextMs: 500, minDecodeTokensPerSecond: 10, maxCancelMs: 100, maxMemoryBytes: 4 * GIB };
const pick = ({ need = {}, ...more }: Omit<Partial<SelectInput>, 'need'> & { need?: Partial<Need> } = {}): Selection =>
  selectRuntime({ options: [L, B, A], registry, results, receipts: [receipt([cell(A), cell(B, { decode: 60 }), cell(L, { decode: 500, first: 1 })])], machine: { fingerprint: MACHINE.fingerprint, memory: () => ({ totalBytes: 16 * GIB, freeBytes: 8 * GIB }) }, warm: new Set(), now: FIXTURE_EPOCH, ...more, need: { ...NEED, ...need } });
const chosen = (s: Selection): string => (s.outcome === 'selected' ? s.option : s.reason);
const codes = (s: Selection, id = 'small-a'): readonly string[] => s.rejected.find((r) => r.option === id)?.codes ?? [];

test('measured completion time wins across qualified builds, including startup when cold', () => {
  assert.equal(chosen(pick()), 'large-a');
  assert.equal(chosen(pick({ options: [A, B, L] })), 'large-a');
  assert.deepEqual(pick(), pick());
  const warm = pick({ warm: new Set([A.admission.cacheKey()]) });
  assert.deepEqual([chosen(warm), warm.outcome === 'selected' && warm.warm, warm.outcome === 'selected' && warm.expectedMs], ['small-a', true, 100 + 16 * 20]);
  const slowWarm = pick({ options: [A, L], warm: new Set([A.admission.cacheKey()]), receipts: [receipt([cell(A), cell(L, { first: 10, load: 100, decode: 500 })])] });
  assert.equal(chosen(slowWarm), 'large-a');
  const unmeasured = pick({ receipts: [receipt([cell(A), cell(B, { decode: 60 })])] });
  assert.deepEqual([chosen(unmeasured), codes(unmeasured, 'large-a')], ['small-b', ['NOT_MEASURED']]);
  const s = pick();
  assert.equal(s.outcome === 'selected' && s.evidence, 'synthetic');
});

test('equal completion estimates favor lower observed memory, then stable option id', () => {
  const lessMemory = [receipt([cell(A, { peakBytes: available(2 * GIB) }), cell(L)])];
  assert.equal(chosen(pick({ options: [A, L], receipts: lessMemory })), 'large-a');
  const same = [receipt([cell(A), cell(B)])];
  assert.deepEqual([chosen(pick({ receipts: same })), chosen(pick({ receipts: same, options: [B, A] }))], ['small-a', 'small-a']);
});

test('without a fresh, whole and complete measurement of the same thing here, an option is out', () => {
  const only = (r: ServingReceipt | null): readonly string[] => { const s = pick({ options: [A], receipts: r ? [r] : [] }); assert.equal(chosen(s), 'NONE_ELIGIBLE'); return codes(s); };
  assert.deepEqual(only(null), ['NOT_MEASURED']);
  assert.deepEqual(only(receipt([cell(B)])), ['NOT_MEASURED']);
  assert.deepEqual(only(receipt([cell(A, { concurrency: 2 })])), ['NOT_MEASURED']);
  assert.deepEqual(only(receipt([cell(A, { device: 'cuda:0' })])), ['NOT_MEASURED']);
  assert.deepEqual(only(receipt([cell(A, { launchDigest: sha256('another batch') })])), ['NOT_MEASURED']);
  assert.deepEqual(only(receipt([cell(A, { launchDigest: null })])), ['NOT_MEASURED']);
  assert.deepEqual(only(receipt([cell(A, { grantDigest: null })])), ['NOT_MEASURED']);
  assert.deepEqual(only(receipt([cell(A)], 1000, sha256('another machine'))), ['MEASURED_ON_OTHER_HARDWARE']);
  assert.deepEqual(only(receipt([cell(A)], MAX_RECEIPT_AGE_MS + 1)), ['STALE_MEASUREMENT']);
  assert.deepEqual(only(receipt([cell(A)], -1000)), ['STALE_MEASUREMENT']);
  assert.deepEqual(only({ ...receipt([cell(A)]), cells: [cell(A, { decode: 9999 })] }), ['INVALID_RECEIPT']);
  assert.deepEqual(only(receipt([cell(A, { peakBytes: unavailable('x') })])), ['METRIC_MISSING']);
  assert.deepEqual(only(receipt([cell(A, { firstLoadMs: unavailable('x') })])), ['METRIC_MISSING']);
  assert.deepEqual(only(receipt([cell(A, { state: 'failed' })])), ['MEASUREMENT_FAILED']);
  assert.deepEqual(only(receipt([cell(A, { state: 'blocked' })])), ['MEASUREMENT_BLOCKED']);
  assert.deepEqual(only(receipt([cell(A, { failures: { OUT_OF_MEMORY: 1 } })])), ['FAILED_WHILE_MEASURED']);
  // One start with two lanes is measured with two requests, which also covers one.
  const two = { ...A, lanes: 2 };
  assert.equal(chosen(pick({ options: [two], receipts: [receipt([cell(two, { concurrency: 2 })])] })), 'small-a');
  assert.deepEqual(codes(pick({ options: [two], need: { concurrency: 2 }, receipts: [receipt([cell(two)])] })), ['NOT_MEASURED']);
  // The newest one counts, also when it is worse.
  assert.equal(chosen(pick({ options: [A], receipts: [receipt([cell(A)], 5000), receipt([cell(A, { decode: 1 })], 1000)] })), 'NONE_ELIGIBLE');
});

test('budgets, device memory and the form of the answer are limits, not wishes', () => {
  const out = (need: Partial<Need>, more: Partial<SelectInput> = {}): readonly string[] => { const s = pick({ options: [A], ...more, need }); assert.equal(chosen(s), 'NONE_ELIGIBLE'); return codes(s); };
  assert.deepEqual(out({ maxFirstTextMs: 99 }), ['TOO_SLOW_TO_START']);
  assert.deepEqual(out({ minDecodeTokensPerSecond: 51 }), ['TOO_SLOW']);
  assert.deepEqual(out({ maxCancelMs: 49 }), ['TOO_SLOW_TO_STOP']);
  // An answer that nobody managed to stop was not measured.
  assert.deepEqual(out({}, { receipts: [receipt([{ ...cell(A), metrics: { ...cell(A).metrics, cancelMs: summarize([]) } }])] }), ['METRIC_MISSING']);
  assert.deepEqual(out({}, { receipts: [receipt([cell(A, { load: -1 })])] }), ['METRIC_INVALID']);
  assert.deepEqual(out({}, { receipts: [receipt([cell(A, { peakBytes: available(0) })])] }), ['METRIC_INVALID']);
  assert.deepEqual(out({ minDecodeTokensPerSecond: 0 }, { receipts: [receipt([cell(A, { decode: 0 })])] }), ['METRIC_INVALID']);
  assert.deepEqual(out({ maxMemoryBytes: GIB - 1 }), ['OVER_MEMORY_BUDGET']);
  assert.deepEqual(out({}, { receipts: [receipt([cell(A, { load: 60_000 })])] }), ['OVER_BUDGET']);
  assert.deepEqual(out({ concurrency: 2 }).includes('TOO_FEW_LANES'), true);
  assert.deepEqual(out({ outputTokens: 17 }), ['OUTPUT_EXCEEDED']);
  assert.ok(out({ task: fixtureTask({ contextTokens: 8193 }) }).includes('CONTEXT_EXCEEDED'));
  assert.deepEqual(out({}, { options: [option('small-a', 'small', 'run-a', { structured: 'checked' })] }), ['SCHEMA_NOT_FORCED']);
  const tight = { fingerprint: MACHINE.fingerprint, memory: () => ({ totalBytes: 16 * GIB, freeBytes: GIB }) };
  assert.deepEqual(out({}, { machine: tight }), ['INSUFFICIENT_MEMORY']);
  // What is loaded already has its memory.
  assert.equal(chosen(pick({ options: [A], machine: tight, warm: new Set([A.admission.cacheKey()]) })), 'small-a');
  assert.ok(out({}, { machine: { ...tight, memory: () => null } }).includes('MEMORY_UNKNOWN'));
});

test('a whole receipt for another context cannot qualify this request', () => {
  const elsewhere = receipt([cell(A, { contextTokens: 4096 })]);
  const choice = pick({ options: [A], receipts: [elsewhere] });
  assert.equal(chosen(choice), 'NONE_ELIGIBLE');
  assert.deepEqual(codes(choice), ['NOT_MEASURED']);
});

test('a whole receipt for a lower output cap cannot qualify this request', () => {
  const { digest: _digest, ...body } = receipt([cell(A)]);
  const shorter = { ...body, plan: { ...body.plan, outputTokens: 4 }, cells: [cell(A, { outputTokens: 4 })] };
  const choice = pick({ options: [A], receipts: [{ ...shorter, digest: digestJson(shorter) }] });
  assert.equal(chosen(choice), 'NONE_ELIGIBLE');
  assert.deepEqual(codes(choice), ['NOT_MEASURED']);
});

test('an unchanged profile needs evidence for the grant that is in use', () => {
  const renewed = option('small-a', 'small', 'run-a', {}, { approvedBy: 'another-owner' });
  assert.equal(sealProfile(renewed.profile).digest, sealProfile(A.profile).digest);
  assert.notEqual(renewed.admission.digest, A.admission.digest);
  const choice = pick({ options: [renewed], receipts: [receipt([cell(A)])] });
  assert.equal(chosen(choice), 'NONE_ELIGIBLE');
  assert.deepEqual(codes(choice), ['NOT_MEASURED']);
});

test('a fixture receipt cannot give a qualified option measured evidence', () => {
  const choice = pick({ options: [A], receipts: [receipt([cell(A, { state: 'measured' })])] });
  assert.equal(chosen(choice), 'NONE_ELIGIBLE');
  assert.deepEqual(codes(choice), ['EVIDENCE_MISMATCH']);
});

test('another project, purpose, machine or model is refused, and so is anything real', () => {
  const out = (more: Partial<SelectInput>, need: Partial<Need> = {}): readonly string[] => { const s = pick({ options: [A], ...more, need }); assert.equal(chosen(s), 'NONE_ELIGIBLE'); return codes(s); };
  assert.deepEqual(out({}, { scope: { ...SCOPE, project: 'other' } }), ['SCOPE_MISMATCH']);
  assert.deepEqual(out({}, { purpose: 'serving' }), ['PURPOSE_MISMATCH']);
  assert.ok(out({ machine: { fingerprint: sha256('x'), memory: () => ({ totalBytes: 16 * GIB, freeBytes: 8 * GIB }) } }).includes('MACHINE_MISMATCH'));
  // The profile of the large model under the name of the small one.
  assert.ok(out({ options: [{ ...L, id: 'small-a', candidate: 'small', build: 'small-a' }] }).includes('MODEL_MISMATCH'));
  const { build: _b, ...real } = option('small-a', 'small', 'run-a', { profile: { format: 'gguf' } as never });
  const s = pick({ options: [{ ...real, build: 'small-a' }] });
  assert.ok(codes(s).includes('REAL_MODEL_DISABLED'));
  assert.deepEqual(out({ results: [] }), ['NOT_EVALUATED']);
  // The router still requires verified model sizing as a qualification input.
  const unsized = fixtureCandidate({ id: 'small', builds: [{ ...small.builds[0]!, memoryBytes: { status: 'unknown', reason: 'nobody measured it' } }] });
  const s2 = pick({ options: [A, L], registry: fixtureRegistry([unsized, large]) });
  assert.deepEqual([chosen(s2), codes(s2).length > 0], ['large-a', true]);
  assert.equal(chosen(pick({ options: [] })), 'NO_OPTION');
  assert.throws(() => pick({ options: [A, A] }), RangeError);
  const mine = syntheticAuthority(), revoked: RuntimeOption = { ...A, admission: new NativeAdmission({ signed: mine.issue(nativeGrant(A.profile)), authority: mine, scope: SCOPE, purpose: 'evaluation', machine: MACHINE, clock }) };
  assert.equal(chosen(pick({ options: [revoked] })), 'small-a');
  mine.revoke();
  assert.deepEqual(out({ options: [revoked], warm: new Set([revoked.admission.cacheKey()]) }), ['ADMISSION_REVOKED']);
});
