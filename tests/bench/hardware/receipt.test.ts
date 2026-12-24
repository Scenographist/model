import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeHost } from '../../../src/bench/hardware/host.ts';
import { available, unavailable } from '../../../src/bench/hardware/observation.ts';
import { type BenchPlan, checkPlan, expandCases } from '../../../src/bench/hardware/plan.ts';
import { buildReceipt, type CaseReceipt, compareWithReference, counterGrowth, type RawCase, summarize } from '../../../src/bench/hardware/receipt.ts';
import { main } from '../../../src/cli/main.ts';
import { Refusal } from '../../../src/core/refusal.ts';
import { syntheticHost, syntheticOutput, syntheticPlan, syntheticResults, syntheticTelemetry } from '../../../src/testing/synthetic-bench.ts';

const code = (fn: () => unknown): string => {
  try { fn(); return 'OK'; } catch (e) { assert.ok(e instanceof Refusal, String(e)); return e.code; }
};
type Completed = Extract<RawCase, { status: 'completed' }>;
/** A one-case plan for a runtime, with its synthetic result changed by `edit`. */
function single(runtime: string, { concurrency = 1, edit = (r: Completed): RawCase => r, plan: extra = {} as Partial<BenchPlan>, host = syntheticHost() } = {}): CaseReceipt {
  const base = syntheticPlan();
  const plan = syntheticPlan({ subjects: base.subjects.filter((s) => s.runtime === runtime).slice(0, 1), contexts: [4096], concurrency: [concurrency], hostFingerprint: host.fingerprint, ...extra });
  const c = expandCases(plan)[0]!;
  const raw: Completed = { status: 'completed', ...syntheticOutput(c, plan), warmups: plan.warmups, coldLoadMs: available(3000), telemetry: syntheticTelemetry() };
  return buildReceipt(plan, host, new Map([[c.id, edit(raw)]])).cases[0]!;
}

test('the matrix covers every context, concurrency and subject, smallest first', () => {
  const cases = expandCases(syntheticPlan());
  assert.equal(cases.length, 5 * 3 * 2);
  assert.deepEqual(cases.slice(0, 6).map((c) => [c.contextTokens, c.concurrency]), [[4096, 1], [16384, 1], [32768, 1], [4096, 2], [16384, 2], [32768, 2]]);
});

test('a plan needs five repetitions, a warm-up, no other load and thresholds chosen in advance', () => {
  const p = syntheticPlan();
  const { thresholds: _, ...without } = p;
  for (const bad of [{ ...p, repetitions: 4 }, { ...p, warmups: 0 }, { ...p, coLoad: 'render' }, { ...p, contexts: [8192] }, { ...p, concurrency: [3] }, without]) {
    assert.equal(code(() => checkPlan(bad)), 'INVALID_BENCH_PLAN');
  }
  assert.equal(code(() => expandCases({ ...p, subjects: [p.subjects[0]!, { ...p.subjects[0]!, runtimeBuild: 'other' }] })), 'INVALID_BENCH_PLAN');
  assert.notEqual(checkPlan(p).digest, checkPlan({ ...p, thresholds: { ...p.thresholds, maxTtftMsP50: 1 } }).digest);
});

test('each runtime gives the hand-computed rates, and unavailable where it measures nothing', () => {
  // 4096 tokens at 1000/s take 4096 ms. llama-bench times 101 tokens in 2020 ms; the others time the 100 gaps after the first token, 2000 ms.
  const expected: Record<string, [number, object]> = {
    'llama.cpp': [1, { ttft: null, prefill: 1000, decode: 50, batch: null }],
    'mlx-lm': [1, { ttft: null, prefill: 1000, decode: 50, batch: 16.568 }], // 101 / 6.096
    vllm: [1, { ttft: 4096, prefill: null, decode: 50, batch: 16.568 }], // 101 / 6.096
    transformers: [1, { ttft: 4096, prefill: null, decode: 50, batch: 16.568 }],
  };
  for (const [runtime, [, want]] of Object.entries(expected)) {
    const r = single(runtime);
    const v = (o: { state: string; value?: number }) => (o.value === undefined ? null : Math.round(o.value * 1000) / 1000);
    const m = r.metrics!;
    assert.deepEqual({ ttft: v(m.ttftMs.p50), prefill: v(m.prefillTokensPerSecond.p50), decode: v(m.decodeTokensPerSecond.p50), batch: v(m.batchOutputTokensPerSecond.p50) }, want, runtime);
    assert.equal(m.decodeTokensPerSecond.samples, 5);
  }
  for (const runtime of ['llama.cpp', 'mlx-lm', 'vllm', 'transformers']) {
    const { p50, samples } = single(runtime, { concurrency: 2 }).metrics!.decodeTokensPerSecond;
    assert.ok(p50.state === 'available' && Math.abs(p50.value - 50) < 0.001, `${runtime}: per request, not per batch`);
    assert.equal(samples, runtime === 'mlx-lm' ? 5 : 10, 'MLX times a batch once, so it is one sample');
  }
});

test('peak memory uses each tool\'s own unit and never invents a reading', () => {
  assert.deepEqual(single('mlx-lm').peakBytes!.reportedByRuntime, available(8_000_000_000)); // decimal GB
  assert.equal(single('llama.cpp').peakBytes!.reportedByRuntime.state, 'unavailable');
  const blind = single('llama.cpp', { edit: (r) => ({ ...r, telemetry: [] }) });
  assert.deepEqual([blind.peakBytes!.residentSet.state, blind.swappedOutBytes.state, blind.energyMillijoules.state, blind.verdict], ['unavailable', 'unavailable', 'unavailable', 'undetermined']);
  const gap = single('llama.cpp', { edit: (r) => ({ ...r, telemetry: syntheticTelemetry().map((t, i) => ({ ...t, residentBytes: i ? t.residentBytes : null })) }) });
  assert.equal(gap.peakBytes!.residentSet.state, 'unavailable', 'a gap could hide the peak');
});

test('a tail estimate needs twenty samples', () => {
  const s = (n: number) => summarize(Array.from({ length: n }, (_, i) => available(i + 1)));
  assert.deepEqual([s(19).p95.state, s(20).p95, s(20).p50, s(20).max], ['unavailable', available(19), available(10), available(20)]);
  assert.equal(summarize([available(1), unavailable('x')]).p50.state, 'unavailable', 'a missing sample is not skipped');
  assert.equal(summarize([]).samples, 0);
});

test('a counter that goes backwards was reset, so its growth is unknown', () => {
  assert.deepEqual(counterGrowth([5, 5, 9], 'swap'), available(4));
  for (const v of [[5, 9, 1], [5, null, 9], [5]]) assert.equal(counterGrowth(v, 'swap').state, 'unavailable');
});

test('failures and gaps stay in the receipt with their reason', () => {
  const plan = syntheticPlan();
  const results = syntheticResults(plan);
  const ids = [...results.keys()];
  results.set(ids[0]!, { status: 'failed', kind: 'unsupported-operator', detail: 'x', completedRepetitions: 0 });
  results.set(ids[1]!, { status: 'failed', kind: 'timeout', detail: 'x', completedRepetitions: 2 });
  results.delete(ids[2]!);
  const r = buildReceipt(plan, syntheticHost(), results);
  assert.equal(r.cases.length, 30);
  assert.deepEqual(r.cases.slice(0, 3).map((c) => [c.status, c.failure, c.repetitions, c.metrics]), [['failed', 'unsupported-operator', 0, null], ['failed', 'timeout', 2, null], ['untested', null, 0, null]]);
  assert.deepEqual(r.counts, { completed: 25, failed: 3, untested: 2 });
  assert.deepEqual([r.evidence, r.decision], ['synthetic', 'none']);
  assert.equal(r.digest, buildReceipt(plan, syntheticHost(), results).digest);
});

test('partial streams, short runs and unreadable output fail the case', () => {
  const edit = (from: string | RegExp, to: string) => (r: Completed): RawCase => ({ ...r, output: r.output.replace(from, to) });
  const cases: [string, number, (r: Completed) => RawCase, string][] = [
    ['transformers', 1, edit('"outputTokens":101', '"outputTokens":60'), 'partial-stream'],
    ['vllm', 1, edit('"input_lens":[4096]', '"input_lens":[4000]'), 'partial-stream'],
    ['mlx-lm', 1, edit(/\nTrial 5:.*/, ''), 'partial-stream'],
    ['mlx-lm', 1, edit(/\nTrial 3:.*/, ''), 'unusable-output'],
    ['mlx-lm', 1, edit('batch_size=1', 'batch_size=2'), 'unusable-output'],
    ['llama.cpp', 1, edit('"n_depth":4096', '"n_depth":0'), 'unusable-output'],
    ['llama.cpp', 1, edit('[', '{'), 'unusable-output'],
    ['vllm', 2, edit('"errors":["",""]', '"errors":["","boom"]'), 'request-failed'],
    ['vllm', 2, edit('"max_concurrency":2', '"max_concurrency":1'), 'unusable-output'],
    ['llama.cpp', 1, edit(/"build_commit":"synthetic-1"/g, '"build_commit":"other"'), 'unusable-output'],
    ['vllm', 1, edit('"duration":6.096', '"duration":601'), 'timeout'],
    ['vllm', 1, (r) => ({ ...r, telemetry: [{ ...syntheticTelemetry()[0]!, residentBytes: Number.NaN }] }), 'unusable-output'],
    ['vllm', 1, (r) => ({ ...r, telemetry: syntheticTelemetry().reverse() }), 'unusable-output'],
    ['vllm', 1, (r) => ({ ...r, warmups: 0 }), 'partial-stream'],
  ];
  for (const [runtime, concurrency, change, failure] of cases) {
    const r = single(runtime, { concurrency, edit: change });
    assert.deepEqual([r.status, r.failure, r.metrics], ['failed', failure, null], `${runtime} ${failure}: ${r.reason}`);
  }
});

test('a reused prompt cache hides no prefill cost', () => {
  const r = single('llama.cpp', { concurrency: 2, edit: (x) => ({ ...x, output: x.output.replaceAll('"cache_n":0,"prompt_n":4096', '"cache_n":4000,"prompt_n":96') }) });
  assert.deepEqual([r.status, r.metrics!.prefillTokensPerSecond.p50.state], ['completed', 'unavailable']);
});

test('a falling decode rate is reported as a slowdown', () => {
  const slow = (r: Completed): RawCase => {
    const doc = JSON.parse(r.output);
    doc[1].samples_ns = doc[1].samples_ns.map((n: number, i: number) => n * (1 + i * 0.1));
    return { ...r, output: JSON.stringify(doc) };
  };
  assert.deepEqual(single('llama.cpp').slowedDown, available(false));
  assert.deepEqual(single('llama.cpp', { edit: slow }).slowedDown, available(true)); // last sample runs at 1/1.4 = 0.71 of the first
});

test('a request that is always slower is not a slowdown', () => {
  const edit = (r: Completed): RawCase => {
    const doc = JSON.parse(r.output);
    for (const rep of doc.repetitions) rep.timings[1].predicted_ms *= 1.6;
    return { ...r, output: JSON.stringify(doc) };
  };
  assert.deepEqual(single('llama.cpp', { concurrency: 2, edit }).slowedDown, available(false));
});

test('numbers that overflow or were never measured become unavailable, not a crash', () => {
  const huge = single('vllm', { edit: (r) => ({ ...r, output: r.output.replaceAll('"ttfts":[4.096]', '"ttfts":[1e306]'), coldLoadMs: { state: 'available', value: Number.NaN } }) });
  assert.deepEqual([huge.status, huge.metrics!.ttftMs.p50.state, huge.coldLoadMs.state], ['completed', 'unavailable', 'unavailable']);
  const tiny = single('llama.cpp', { concurrency: 2, edit: (r) => ({ ...r, output: r.output.replaceAll('"predicted_ms":2000', '"predicted_ms":1e-320') }) });
  assert.equal(tiny.metrics!.decodeTokensPerSecond.p50.state, 'unavailable');
  const many = single('vllm', { edit: (r) => ({ ...r, telemetry: Array.from({ length: 200_000 }, (_, i) => ({ ...syntheticTelemetry()[0]!, atMs: i })) }) });
  assert.equal(many.status, 'completed');
});

test('candidates are set beside the reference only where both completed', () => {
  const plan = syntheticPlan();
  const receipt = buildReceipt(plan, syntheticHost(), syntheticResults(plan));
  const rows = compareWithReference(plan, receipt);
  assert.equal(rows.length, 4 * 6);
  const q4 = rows.find((r) => r.candidate === 'llama.cpp/synthetic-model/q4_0/4096/c1')!;
  assert.deepEqual([q4.reference, q4.sameRuntime, q4.decodeRateRatio, q4.quality.state], ['transformers/synthetic-model/bf16/4096/c1', false, available(1), 'unavailable']);
  assert.match(JSON.stringify(rows.find((r) => r.candidate.endsWith('q4_0/32768/c1'))!.decodeRateRatio), /did not complete/);
  assert.equal(code(() => compareWithReference({ ...plan, timeoutMs: 1 }, receipt)), 'PLAN_MISMATCH');
});

test('verdicts use only the thresholds in the plan and never pass on missing evidence', () => {
  const t = syntheticPlan().thresholds;
  const ok = single('transformers');
  assert.equal(ok.verdict, 'undetermined');
  assert.deepEqual(ok.verdictReasons, ['quality: scored separately, not by this harness']);
  assert.equal(single('transformers', { plan: { thresholds: { ...t, maxTtftMsP50: 4095 } } }).verdict, 'fail');
  assert.equal(single('transformers', { plan: { thresholds: { ...t, minDecodeTokensPerSecondP50: 50.0001 } } }).verdict, 'fail', 'compared before any rounding');
  assert.match(single('mlx-lm', { edit: (r) => ({ ...r, telemetry: [] }) }).verdictReasons.join(), /process memory/, 'part of a shared pool was not read');
  assert.equal(single('transformers', { plan: { thresholds: { ...t, maxPeakMemoryFraction: 0.15 } } }).verdict, 'fail'); // resident 10 of 64 GiB
});

test('a host without an accelerator says so, and a plan is tied to one host', () => {
  const host = describeHost({ probe: { cpus: () => [], platform: () => 'darwin', release: () => '1', arch: () => 'arm64', totalmem: () => 1024 } });
  assert.deepEqual([host.accelerator.state, host.cpu.state, host.storage.state], ['unavailable', 'unavailable', 'unavailable'], 'Apple hardware is not assumed to have a usable GPU');
  assert.match(single('transformers', { host }).verdictReasons.join(), /no accelerator was probed/);
  assert.equal(code(() => buildReceipt(syntheticPlan(), host, new Map())), 'HOST_MISMATCH');
  assert.equal(code(() => buildReceipt(syntheticPlan(), syntheticHost(), new Map([['x', { status: 'untested', reason: '' }]]))), 'UNPLANNED_CASE');
  assert.equal(code(() => single('vllm', { edit: (r) => ({ ...r, adapter: 'mlx-lm' }) })), 'ADAPTER_MISMATCH');
  const base = syntheticPlan();
  const plan = syntheticPlan({ subjects: [base.subjects[1]!], contexts: [4096], concurrency: [2] });
  const id = expandCases(plan)[0]!.id;
  const one = buildReceipt(plan, syntheticHost(), new Map([[id, { status: 'completed', adapter: 'llama-bench', output: '[]', warmups: 1, coldLoadMs: available(1), telemetry: [] }]]));
  assert.deepEqual([one.cases[0]!.status, one.cases[0]!.reason], ['untested', 'llama-bench cannot run 2 requests at once']);
});

test('the CLI replays the fixture and refuses a live benchmark', async () => {
  const run = async (argv: string[]) => { let text = ''; const exit = await main(argv, { print: (t) => { text = t; }, env: {} }); return { exit, text }; };
  const a = await run(['bench-hardware', '--offline', '--fixture']);
  assert.equal(a.exit, 0);
  assert.equal(a.text, (await run(['bench-hardware', '--offline', '--fixture'])).text);
  const live = await run(['bench-hardware', '--offline']);
  assert.deepEqual([live.exit, JSON.parse(live.text).code], [2, 'LIVE_BENCHMARK_DISABLED']);
});
