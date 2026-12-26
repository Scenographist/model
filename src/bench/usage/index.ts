/**
 * What a run of real tasks used: time, model load, tokens, tool calls,
 * retrieval time, memory, money, failures and repeatability. The hardware
 * harness beside this one times a runtime on fixed prompts; this one adds up
 * whole tasks. It starts nothing. A value nobody recorded stays unavailable
 * with its reason, and a planned attempt that is missing counts as a failure.
 */
import { digestJson, HEX64 } from '../../core/digest.ts';
import { validate } from '../../core/json-schema.ts';
import { Refusal } from '../../core/refusal.ts';
import type { HostRecord } from '../hardware/host.ts';
import { all, available, map, type Observed, unavailable } from '../hardware/observation.ts';
import { summarize, type Summary } from '../hardware/receipt.ts';

export const USAGE_SCHEMA = 'sceno.model.run-usage/v1';
/** Attempts per task below which nothing is said about repeatability. */
export const MIN_REPEATS = 3;

export interface UsagePlan {
  readonly id: string;
  /** `measured` only when real programs ran on the host named here. */
  readonly evidence: 'synthetic' | 'measured';
  /** What was run: a model with its runtime, or a program without a model. */
  readonly subject: { readonly name: string; readonly version: string; readonly modelDigest: string | null; readonly quantization: string | null; readonly settingsDigest: string };
  readonly workloadDigest: string;
  readonly taskIds: readonly string[];
  readonly repetitions: number;
  /** Attempts under way at the same time. */
  readonly concurrency: number;
}

/** null means that nobody recorded it. It never means zero. */
export interface Attempt {
  readonly taskId: string;
  readonly repetition: number;
  /** `refused` is an answer. The other two are failures. */
  readonly status: 'completed' | 'refused' | 'failed' | 'timeout';
  readonly failure: string | null;
  readonly wallMs: number | null;
  /** Processor time of the program under test, over all its threads. */
  readonly cpuMs: number | null;
  /** Set on an attempt that had to load the model or index first; that time is not part of wallMs. */
  readonly loadMs: number | null;
  readonly contextTokens: number | null;
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly toolCalls: number | null;
  /** One entry for each retrieval call. */
  readonly retrievalMs: readonly number[] | null;
  readonly peakMemoryBytes: number | null;
  /** Memory of a graphics or neural device. Unified memory counts here only when the runtime reports it apart. */
  readonly peakDeviceMemoryBytes: number | null;
  readonly outputDigest: string | null;
  /** What a provider charged, in the smallest unit of the currency. */
  readonly billed: { readonly currency: string; readonly minorUnits: number } | null;
}

/** A price list somebody looked up. Costs from it are estimates. */
export interface Rate {
  readonly currency: string;
  readonly minorUnitsPerMillionInput: number;
  readonly minorUnitsPerMillionOutput: number;
  readonly source: string;
  readonly readOn: string;
}
export interface Cost { readonly kind: 'billed' | 'estimated'; readonly currency: string; readonly minorUnits: number; readonly basis: string }

export interface UsageReceipt {
  readonly schema: typeof USAGE_SCHEMA;
  readonly planDigest: string;
  readonly plan: UsagePlan;
  readonly host: HostRecord;
  /** The denominator of every count below. */
  readonly planned: number;
  readonly counts: Readonly<Record<'completed' | 'refused' | 'failed' | 'timeout' | 'missing', number>>;
  /** (failed + timeout + missing) / planned. */
  readonly failureRate: number;
  readonly failures: readonly { readonly taskId: string; readonly repetition: number; readonly reason: string }[];
  readonly loadMs: Summary;
  /** Answered attempts only, refusals included: a failure that stops early would look fast. */
  readonly wallMs: Summary;
  readonly cpuMs: Summary;
  readonly retrievalMs: Summary;
  readonly outputTokensPerSecond: Observed;
  readonly largestContextTokens: Observed;
  readonly peakMemoryBytes: Observed;
  readonly peakDeviceMemoryBytes: Observed;
  readonly totals: Readonly<Record<'inputTokens' | 'outputTokens' | 'toolCalls' | 'retrievalCalls', Observed>>;
  readonly cost: Observed<Cost>;
  readonly repeatability: Observed<{
    /** Tasks with enough answered attempts, and those among them whose outputs were all the same bytes. */
    readonly tasks: number;
    readonly sameOutput: Observed;
    /** Middle value over the tasks of (slowest - fastest) / median. */
    readonly medianTimeSpread: Observed;
  }>;
  readonly digest: string;
}

const closed = (properties: Record<string, unknown>) => ({ type: 'object', additionalProperties: false, required: Object.keys(properties), properties });
const orNull = (schema: Record<string, unknown>) => ({ anyOf: [schema, { type: 'null' }] });
const sha = { type: 'string', pattern: HEX64.source }, name = { type: 'string', minLength: 1, maxLength: 200 };
const count = { type: 'integer', minimum: 0 }, duration = { type: 'number', minimum: 0 }, currency = { type: 'string', pattern: '^[A-Z]{3}$' };
const PLAN = closed({
  id: name, evidence: { enum: ['synthetic', 'measured'] },
  subject: closed({ name, version: name, modelDigest: orNull(sha), quantization: orNull(name), settingsDigest: sha }),
  workloadDigest: sha, taskIds: { type: 'array', minItems: 1, uniqueItems: true, items: name }, repetitions: { type: 'integer', minimum: 1, maximum: 1000 }, concurrency: { type: 'integer', minimum: 1, maximum: 1000 },
});
const ATTEMPT = closed({
  taskId: name, repetition: { type: 'integer', minimum: 1 }, status: { enum: ['completed', 'refused', 'failed', 'timeout'] }, failure: orNull(name),
  wallMs: orNull(duration), cpuMs: orNull(duration), loadMs: orNull(duration), contextTokens: orNull(count), inputTokens: orNull(count), outputTokens: orNull(count), toolCalls: orNull(count),
  retrievalMs: orNull({ type: 'array', items: duration }), peakMemoryBytes: orNull({ type: 'integer', minimum: 1 }), peakDeviceMemoryBytes: orNull({ type: 'integer', minimum: 1 }), outputDigest: orNull(sha), billed: orNull(closed({ currency, minorUnits: count })),
});
const RATE = closed({ currency, minorUnitsPerMillionInput: duration, minorUnitsPerMillionOutput: duration, source: name, readOn: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' } });
const check = (schema: object, value: unknown, code: string): void => {
  const { valid, errors } = validate(schema as Parameters<typeof validate>[0], value);
  if (!valid) throw new Refusal(code, errors.map((e) => `${e.path || '/'} ${e.message}`));
};

const observed = (v: number | null, what: string): Observed => (v === null ? unavailable(`${what} was not recorded`) : available(v));
const sum = (v: readonly number[]): number => v.reduce((a, b) => a + b, 0);
/** One missing part makes the total unknown: a partial sum would look like a small one. */
const total = (list: readonly Attempt[], what: string, of: (a: Attempt) => number | null): Observed =>
  map(all(list.map((a) => observed(of(a), what)), 'no attempts'), (v) => available(sum(v)));

function costOf(list: readonly Attempt[], input: Observed, output: Observed, rate: Rate | null): Observed<Cost> {
  const billed = list.filter((a) => a.billed !== null);
  if (billed.length) {
    if (billed.length !== list.length) return unavailable(`${billed.length} of ${list.length} attempts have a billed amount`);
    const currencies = new Set(billed.map((a) => a.billed!.currency));
    if (currencies.size > 1) return unavailable('the amounts are in different currencies');
    return available({ kind: 'billed', currency: [...currencies][0]!, minorUnits: sum(billed.map((a) => a.billed!.minorUnits)), basis: 'amounts the provider charged' });
  }
  if (!rate) return unavailable('no billed amounts and no price list');
  return map(input, (i) => map(output, (o) => available({
    kind: 'estimated' as const, currency: rate.currency, minorUnits: (i * rate.minorUnitsPerMillionInput + o * rate.minorUnitsPerMillionOutput) / 1e6, basis: `${rate.source}, read on ${rate.readOn}; tokens only`,
  })));
}

const middle = (v: readonly number[]): number => [...v].sort((a, b) => a - b)[Math.ceil(v.length / 2) - 1]!;

function repeatability(answered: readonly Attempt[], plan: UsagePlan): UsageReceipt['repeatability'] {
  if (plan.repetitions < MIN_REPEATS) return unavailable(`the plan has ${plan.repetitions} repetitions; ${MIN_REPEATS} are needed`);
  const groups = plan.taskIds.map((id) => answered.filter((a) => a.taskId === id)).filter((g) => g.length >= MIN_REPEATS);
  if (!groups.length) return unavailable(`no task was answered ${MIN_REPEATS} times`);
  return available({
    tasks: groups.length,
    sameOutput: groups.some((g) => g.some((a) => a.outputDigest === null)) ? unavailable('an output digest was not recorded') : available(groups.filter((g) => new Set(g.map((a) => a.outputDigest)).size === 1).length),
    medianTimeSpread: map(all(groups.map((g) => map(all(g.map((a) => observed(a.wallMs, 'wall time')), 'no attempts'), (v) => (middle(v) > 0 ? available((Math.max(...v) - Math.min(...v)) / middle(v)) : unavailable('nothing was timed')))), 'no tasks'), (v) => available(middle(v))),
  });
}

export function usageReceipt(plan: UsagePlan, host: HostRecord, attempts: readonly Attempt[], rate: Rate | null = null): UsageReceipt {
  check(PLAN, plan, 'INVALID_USAGE_PLAN');
  if (rate) check(RATE, rate, 'INVALID_RATE');
  const seen = new Set<string>();
  for (const a of attempts) {
    check(ATTEMPT, a, 'INVALID_ATTEMPT');
    const key = `${a.taskId}#${a.repetition}`;
    if (!plan.taskIds.includes(a.taskId) || a.repetition > plan.repetitions) throw new Refusal('UNPLANNED_ATTEMPT', key);
    if (seen.has(key)) throw new Refusal('ATTEMPT_REPEATED', key);
    if ((a.status === 'failed' || a.status === 'timeout') !== (a.failure !== null)) throw new Refusal('INVALID_ATTEMPT', `${key}: a failure, and only a failure, needs its reason`);
    seen.add(key);
  }
  const missing = plan.taskIds.flatMap((taskId) => Array.from({ length: plan.repetitions }, (_, i) => ({ taskId, repetition: i + 1 }))).filter((x) => !seen.has(`${x.taskId}#${x.repetition}`));
  const planned = plan.taskIds.length * plan.repetitions, of = (s: Attempt['status']): number => attempts.filter((a) => a.status === s).length;
  const counts = { completed: of('completed'), refused: of('refused'), failed: of('failed'), timeout: of('timeout'), missing: missing.length };
  const answered = attempts.filter((a) => a.status === 'completed' || a.status === 'refused');
  // Failed attempts used tokens and money too, so totals run over every attempt. Missing ones make a total or a maximum unknown: the attempt that ran out of memory may be the one that returned nothing.
  const whole = (o: Observed): Observed => (missing.length ? unavailable(`${missing.length} of ${planned} attempts are missing`) : o);
  const input = whole(total(attempts, 'input tokens', (a) => a.inputTokens)), output = whole(total(attempts, 'output tokens', (a) => a.outputTokens));
  const retrieval = all(attempts.map((a): Observed<readonly number[]> => (a.retrievalMs ? available(a.retrievalMs) : unavailable('retrieval time was not recorded'))), 'no attempts');
  const loads = attempts.filter((a) => a.loadMs !== null);
  const body = {
    schema: USAGE_SCHEMA, planDigest: digestJson(plan), plan, host, planned, counts, failureRate: (counts.failed + counts.timeout + counts.missing) / planned,
    failures: [...attempts.filter((a) => a.failure !== null).map((a) => ({ taskId: a.taskId, repetition: a.repetition, reason: `${a.status}: ${a.failure}` })), ...missing.map((x) => ({ ...x, reason: 'no result was returned' }))],
    loadMs: summarize(loads.length ? loads.map((a) => available(a.loadMs!)) : [unavailable('no load was recorded')]),
    wallMs: summarize(answered.map((a) => observed(a.wallMs, 'wall time'))),
    cpuMs: summarize(answered.map((a) => observed(a.cpuMs, 'processor time'))),
    retrievalMs: summarize(retrieval.state === 'available' ? retrieval.value.flat().map((ms) => available(ms)) : [retrieval]),
    // One after the other, tokens over summed time is the rate of one stream. Side by side it is neither that nor the rate of the machine.
    outputTokensPerSecond: plan.concurrency > 1 ? unavailable('attempts ran side by side') : map(total(answered, 'output tokens', (a) => a.outputTokens), (n) => map(total(answered, 'wall time', (a) => a.wallMs), (ms) => (ms > 0 && n > 0 ? available((n * 1000) / ms) : unavailable('no tokens were timed')))),
    largestContextTokens: whole(map(all(attempts.map((a) => observed(a.contextTokens, 'context length')), 'no attempts'), (v) => available(Math.max(...v)))),
    peakMemoryBytes: whole(map(all(attempts.map((a) => observed(a.peakMemoryBytes, 'peak memory')), 'no attempts'), (v) => available(Math.max(...v)))),
    peakDeviceMemoryBytes: whole(map(all(attempts.map((a) => observed(a.peakDeviceMemoryBytes, 'peak device memory')), 'no attempts'), (v) => available(Math.max(...v)))),
    totals: { inputTokens: input, outputTokens: output, toolCalls: whole(total(attempts, 'tool calls', (a) => a.toolCalls)), retrievalCalls: whole(map(retrieval, (v) => available(v.flat().length))) },
    cost: missing.length ? unavailable(`${missing.length} of ${planned} attempts are missing`) : costOf(attempts, input, output, rate),
    repeatability: repeatability(answered, plan),
  } as const;
  return { ...body, digest: digestJson(body) };
}
