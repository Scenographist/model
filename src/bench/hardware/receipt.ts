import { digestJson, sha256 } from '../../core/digest.ts';
import { Refusal } from '../../core/refusal.ts';
import { ADAPTERS, type AdapterName, type Repetition, type RequestSample } from './adapters.ts';
import type { HostRecord } from './host.ts';
import { all, available, map, measured, type Observed, unavailable } from './observation.ts';
import { type BenchCase, checkPlan, expandCases } from './plan.ts';

export const RECEIPT_SCHEMA = 'sceno.model.hardware-bench-receipt/v1';
/** Below this many samples the 95th percentile by nearest rank is just the maximum. */
export const MIN_TAIL_SAMPLES = 20;
/** Decode rate of the last third over the first third, below which a run counts as slowing down. */
export const SLOWDOWN_RATIO = 0.85;

export type FailureKind = 'out-of-memory' | 'unsupported-operator' | 'timeout' | 'partial-stream' | 'device-lost' | 'crash' | 'request-failed' | 'unusable-output';

export interface Telemetry {
  readonly atMs: number;
  readonly residentBytes: number | null;
  readonly acceleratorBytes: number | null;
  /** Counters that only grow while the machine stays up. */
  readonly swapOutBytes: number | null;
  readonly energyMillijoules: number | null;
}

/** What a driver hands back for one case. */
export type RawCase =
  | { readonly status: 'untested'; readonly reason: string }
  | { readonly status: 'failed'; readonly kind: FailureKind; readonly detail: string; readonly completedRepetitions: number }
  | {
    readonly status: 'completed';
    readonly adapter: AdapterName;
    /** Repetitions only. Warm-ups are counted here and discarded by the driver. */
    readonly output: string;
    readonly warmups: number;
    readonly coldLoadMs: Observed;
    readonly telemetry: readonly Telemetry[];
  };

export interface Summary { readonly samples: number; readonly p50: Observed; readonly p95: Observed; readonly min: Observed; readonly max: Observed }

export interface CaseReceipt {
  readonly id: string;
  readonly contextTokens: number;
  readonly concurrency: number;
  readonly status: 'completed' | 'failed' | 'untested';
  readonly reason: string | null;
  readonly failure: FailureKind | null;
  readonly repetitions: number;
  readonly outputDigest: string | null;
  /** The build the tool reported and the plan expected. Never proof of which model file ran. */
  readonly runtimeBuild: Observed<string>;
  readonly coldLoadMs: Observed;
  readonly metrics: Readonly<Record<'ttftMs' | 'prefillTokensPerSecond' | 'decodeTokensPerSecond' | 'batchOutputTokensPerSecond' | 'wallMs', Summary>> | null;
  readonly peakBytes: Readonly<Record<'reportedByRuntime' | 'residentSet' | 'accelerator', Observed>> | null;
  readonly swappedOutBytes: Observed;
  readonly energyMillijoules: Observed;
  /** True when the decode rate fell over the run, which is what heat looks like. */
  readonly slowedDown: Observed<boolean>;
  readonly verdict: 'pass' | 'fail' | 'undetermined';
  readonly verdictReasons: readonly string[];
}

export interface BenchReceipt {
  readonly schema: typeof RECEIPT_SCHEMA;
  readonly evidence: 'synthetic';
  readonly planDigest: string;
  readonly host: HostRecord;
  readonly cases: readonly CaseReceipt[];
  readonly counts: Readonly<Record<'completed' | 'failed' | 'untested', number>>;
  /** Always none: synthetic numbers cannot support a purchase or a model choice. */
  readonly decision: 'none';
  readonly digest: string;
}

const largest = (values: readonly number[]): number => values.reduce((a, b) => Math.max(a, b), -Infinity);
const nearestRank = (sorted: readonly number[], p: number): number => sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)] as number;

export function summarize(values: readonly Observed[]): Summary {
  const known = all(values, 'no samples');
  if (known.state === 'unavailable') return { samples: 0, p50: known, p95: known, min: known, max: known };
  const s = [...known.value].sort((a, b) => a - b);
  return {
    samples: s.length, p50: available(nearestRank(s, 0.5)), min: available(s[0] as number), max: available(s.at(-1) as number),
    p95: s.length >= MIN_TAIL_SAMPLES ? available(nearestRank(s, 0.95)) : unavailable(`${s.length} samples; a 95th percentile needs ${MIN_TAIL_SAMPLES}`),
  };
}

const rate = (count: number, ms: Observed): Observed =>
  map(ms, (t) => (count > 0 && t > 0 ? available((count * 1000) / t) : unavailable('nothing was timed')));

/** Growth of a counter. One that went backwards was reset, so its growth is unknown. */
export function counterGrowth(values: readonly (number | null)[], name: string): Observed {
  if (values.length < 2 || values.includes(null)) return unavailable(`${name} was not recorded`);
  const v = values as readonly number[];
  if (v.some((x, i) => i > 0 && x < (v[i - 1] as number))) return unavailable(`the ${name} counter was reset during the run`);
  return available((v.at(-1) as number) - (v[0] as number));
}

const peak = (values: readonly (number | null)[], name: string): Observed =>
  (!values.length || values.includes(null) ? unavailable(`${name} was not recorded`) : available(largest(values as number[])));

function slowdown(rates: readonly Observed[]): Observed<boolean> {
  return map(all(rates, 'no decode rates'), (v) => {
    const third = Math.floor(v.length / 3);
    if (!third) return unavailable('too few samples');
    const median = (xs: readonly number[]): number => nearestRank([...xs].sort((a, b) => a - b), 0.5);
    return available(median(v.slice(-third)) < SLOWDOWN_RATIO * median(v.slice(0, third)));
  });
}

const notRun = unavailable('the case did not complete');
const empty = (c: BenchCase): Omit<CaseReceipt, 'status' | 'reason'> => ({
  id: c.id, contextTokens: c.contextTokens, concurrency: c.concurrency, failure: null, repetitions: 0, outputDigest: null, runtimeBuild: notRun, coldLoadMs: notRun, metrics: null, peakBytes: null,
  swappedOutBytes: notRun, energyMillijoules: notRun, slowedDown: notRun, verdict: 'undetermined', verdictReasons: ['the case did not complete'],
});

/** Combines a plan with what a driver returned. Every planned case appears in the receipt. */
export function buildReceipt(planValue: unknown, host: HostRecord, raw: ReadonlyMap<string, RawCase>): BenchReceipt {
  const { plan, digest: planDigest } = checkPlan(planValue);
  if (plan.hostFingerprint !== host.fingerprint) throw new Refusal('HOST_MISMATCH', 'the plan was made for another machine');
  const planned = expandCases(plan);
  const unknown = [...raw.keys()].filter((id) => !planned.some((c) => c.id === id));
  if (unknown.length) throw new Refusal('UNPLANNED_CASE', unknown);

  const cases = planned.map((c): CaseReceipt => {
    const r = raw.get(c.id) ?? { status: 'untested', reason: 'no result was returned' } as const;
    if (r.status === 'untested') return { ...empty(c), status: 'untested', reason: r.reason };
    if (r.status === 'failed') return { ...empty(c), status: 'failed', reason: r.detail, failure: r.kind, repetitions: r.completedRepetitions };

    const adapter = ADAPTERS[r.adapter];
    if (adapter.runtime !== c.subject.runtime) throw new Refusal('ADAPTER_MISMATCH', `${r.adapter} cannot describe ${c.subject.runtime}`);
    if (c.concurrency > adapter.maxConcurrency) return { ...empty(c), status: 'untested', reason: `${r.adapter} cannot run ${c.concurrency} requests at once` };
    let reps: Repetition[];
    let build: Observed<string>;
    try {
      reps = adapter.parse(r.output, c, plan);
      build = adapter.build(r.output);
      if (build.state === 'available' && build.value !== c.subject.runtimeBuild) throw new Refusal('UNUSABLE_BENCH_OUTPUT', 'the output is from another runtime build');
      checkTelemetry(r.telemetry);
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      return { ...empty(c), status: 'failed', failure: error.code === 'BENCH_REQUEST_FAILED' ? 'request-failed' : 'unusable-output', reason: error.message, outputDigest: sha256(r.output) };
    }
    if (reps.some((x) => x.wallMs.state === 'available' && x.wallMs.value > plan.timeoutMs)) {
      return { ...empty(c), status: 'failed', failure: 'timeout', reason: `a repetition took longer than ${plan.timeoutMs} ms`, repetitions: reps.length, outputDigest: sha256(r.output) };
    }
    const problem = checkRepetitions(reps, c, plan.outputTokens);
    if (problem) return { ...empty(c), status: 'failed', failure: 'partial-stream', reason: problem, repetitions: reps.length, outputDigest: sha256(r.output) };
    if (reps.length !== plan.repetitions || r.warmups !== plan.warmups) {
      return { ...empty(c), status: 'failed', failure: 'partial-stream', reason: `the plan needs ${plan.warmups} warm-ups and ${plan.repetitions} repetitions; got ${r.warmups} and ${reps.length}`, repetitions: reps.length, outputDigest: sha256(r.output) };
    }

    // A batch timed as one is one sample, however many requests were in it.
    const samplesOf = (x: Repetition): readonly RequestSample[] => (x.timing === 'batch' ? x.requests.slice(0, 1) : x.requests);
    const requests = reps.flatMap(samplesOf);
    const decodeRate = (q: RequestSample): Observed => rate(q.decodedTokens, q.decodeMs);
    const decode = requests.map(decodeRate);
    // One value for each repetition, so that a request that is always slower is not mistaken for a trend.
    const trend = reps.map((x) => map(all(samplesOf(x).map(decodeRate), 'no requests'), (v) => available(v.reduce((a, b) => a + b, 0) / v.length)));
    const metrics = {
      ttftMs: summarize(requests.map((q) => q.ttftMs)),
      prefillTokensPerSecond: summarize(requests.map((q) => rate(q.inputTokens, q.prefillMs))),
      decodeTokensPerSecond: summarize(decode),
      batchOutputTokensPerSecond: summarize(reps.map((x) => rate(x.requests.reduce((n, q) => n + q.outputTokens, 0), x.wallMs))),
      wallMs: summarize(reps.map((x) => x.wallMs)),
    };
    const t = r.telemetry;
    const peakBytes = {
      reportedByRuntime: map(all(reps.map((x) => x.peakMemoryBytes), 'no samples'), (v) => available(largest(v))),
      residentSet: peak(t.map((x) => x.residentBytes), 'the resident set'),
      accelerator: peak(t.map((x) => x.acceleratorBytes), 'accelerator memory'),
    };

    const failures: string[] = [];
    const missing: string[] = [];
    const judge = (name: string, value: Observed, good: (v: number) => boolean): void => {
      if (value.state === 'unavailable') missing.push(`${name}: ${value.reason}`);
      else if (!good(value.value)) failures.push(`${name} is ${value.value}`);
    };
    const limits = plan.thresholds;
    judge('ttftMs p50', metrics.ttftMs.p50, (v) => v <= limits.maxTtftMsP50);
    judge('decodeTokensPerSecond p50', metrics.decodeTokensPerSecond.p50, (v) => v >= limits.minDecodeTokensPerSecondP50);
    // On unified memory the process and the device share one pool, so the largest reading is the one that counts.
    // On a dedicated card only the device's own readings do.
    const unified = host.accelerator.state === 'available' && host.accelerator.value.unifiedMemory;
    const readings = [peakBytes.reportedByRuntime, peakBytes.accelerator, ...(unified ? [peakBytes.residentSet] : [])]
      .flatMap((o) => (o.state === 'available' ? [o.value] : []));
    const pool = map(host.accelerator, (a) => (a.unifiedMemory ? host.memoryBytes : a.memoryBytes));
    judge('peak memory fraction', map(pool, (bytes) => (readings.length ? available(largest(readings) / bytes) : unavailable('no memory reading'))), (v) => v <= limits.maxPeakMemoryFraction);
    // A low reading proves nothing while another part of the same pool was not read.
    if (peakBytes.accelerator.state === 'unavailable' && peakBytes.reportedByRuntime.state === 'unavailable') missing.push(`device memory: ${peakBytes.accelerator.reason}`);
    if (unified && peakBytes.residentSet.state === 'unavailable') missing.push(`process memory: ${peakBytes.residentSet.reason}`);
    missing.push('quality: scored separately, not by this harness');

    return {
      id: c.id, contextTokens: c.contextTokens, concurrency: c.concurrency, status: 'completed', reason: null, failure: null, repetitions: reps.length,
      outputDigest: sha256(r.output), runtimeBuild: build, coldLoadMs: map(r.coldLoadMs, (v) => measured(v, 'not a duration', Number.MIN_VALUE)), metrics, peakBytes,
      swappedOutBytes: counterGrowth(t.map((x) => x.swapOutBytes), 'swap'), energyMillijoules: counterGrowth(t.map((x) => x.energyMillijoules), 'energy'),
      slowedDown: slowdown(trend), verdict: failures.length ? 'fail' : missing.length ? 'undetermined' : 'pass', verdictReasons: [...failures, ...missing],
    };
  });

  const counts = { completed: 0, failed: 0, untested: 0 };
  for (const c of cases) counts[c.status]++;
  const body = { schema: RECEIPT_SCHEMA, evidence: 'synthetic', planDigest, host, cases, counts, decision: 'none' } as const;
  return { ...body, digest: digestJson(body) };
}

function checkTelemetry(rows: readonly Telemetry[]): void {
  const usable = (v: unknown): boolean => typeof v === 'number' && Number.isFinite(v) && v >= 0;
  rows.forEach((t, i) => {
    const readings = [t.residentBytes, t.acceleratorBytes, t.swapOutBytes, t.energyMillijoules];
    if (!usable(t.atMs) || readings.some((v) => v !== null && !usable(v))) throw new Refusal('UNUSABLE_BENCH_OUTPUT', `telemetry row ${i + 1} is not numeric`);
    if (i > 0 && t.atMs < (rows[i - 1] as Telemetry).atMs) throw new Refusal('UNUSABLE_BENCH_OUTPUT', 'telemetry is out of order');
  });
}

export interface ReferenceComparison {
  readonly candidate: string;
  readonly reference: string | null;
  /** False when a different runtime is part of the difference. */
  readonly sameRuntime: boolean | null;
  readonly decodeRateRatio: Observed;
  readonly quality: Observed;
}

/** Candidates beside the reference for the same model, context and load. */
export function compareWithReference(planValue: unknown, receipt: BenchReceipt): ReferenceComparison[] {
  const { plan, digest } = checkPlan(planValue);
  if (digest !== receipt.planDigest) throw new Refusal('PLAN_MISMATCH', 'the receipt is for another plan');
  const planned = expandCases(plan);
  const decode = (id: string): Observed => {
    const c = receipt.cases.find((x) => x.id === id);
    return c?.metrics ? c.metrics.decodeTokensPerSecond.p50 : unavailable(`${id} did not complete`);
  };
  return planned.filter((c) => c.subject.role === 'candidate').map((c) => {
    const peers = planned.filter((r) => r.subject.role === 'reference' && r.subject.modelId === c.subject.modelId && r.contextTokens === c.contextTokens && r.concurrency === c.concurrency);
    const reference = peers.find((r) => r.subject.runtime === c.subject.runtime) ?? peers[0];
    const quality = unavailable('scored separately, not by this harness');
    if (!reference) return { candidate: c.id, reference: null, sameRuntime: null, decodeRateRatio: unavailable('the plan has no reference for this model'), quality };
    return {
      candidate: c.id, reference: reference.id, sameRuntime: reference.subject.runtime === c.subject.runtime, quality,
      decodeRateRatio: map(decode(c.id), (a) => map(decode(reference.id), (b) => available(a / b))),
    };
  });
}

function checkRepetitions(reps: readonly Repetition[], c: BenchCase, outputTokens: number): string | null {
  for (const [i, rep] of reps.entries()) {
    if (rep.requests.length !== c.concurrency) return `repetition ${i + 1} has ${rep.requests.length} requests, not ${c.concurrency}`;
    for (const q of rep.requests) {
      if (q.outputTokens !== outputTokens) return `repetition ${i + 1} produced ${q.outputTokens} of ${outputTokens} output tokens`;
      if (q.inputTokens !== c.contextTokens) return `repetition ${i + 1} read ${q.inputTokens} of ${c.contextTokens} input tokens`;
    }
  }
  return null;
}
