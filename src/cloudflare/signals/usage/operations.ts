/**
 * What one operation used and what that costs at list prices, from records of
 * the operations themselves. A meter counts a resource and a bill counts an
 * account, so neither can say what one plan or one import costs.
 *
 * Offline: it reads what it is given. Time on a machine of one's own is a
 * measured unit without a price here, and no price for it is made up.
 */
import { isPlainObject } from '../../../core/json-schema.ts';
import { Refusal } from '../../../core/refusal.ts';
import { divide, quantity, QUANTITY_PLACES, show } from './amount.ts';
import { METRICS, rateFor, RATES, type Metric, type Rate } from './rates.ts';
import { costPerTask, latest, price, sift, type Measured, type Period, type UnitCost } from './usage.ts';

/** Work on a local machine. None of these has a price. */
export const LOCAL_METRICS = { 'local.cpu-ms': 'cpu-ms', 'local.gpu-ms': 'gpu-ms' } as const;
export type OperationMetric = Metric | keyof typeof LOCAL_METRICS;
const UNITS: Readonly<Record<OperationMetric, string>> = { ...METRICS, ...LOCAL_METRICS };
/** Storage is kept for a time and not used by an operation. */
const canBeUsed = (m: unknown): m is OperationMetric => typeof m === 'string' && Object.hasOwn(UNITS, m) && UNITS[m as OperationMetric] !== 'gb-month';

export interface Operation {
  readonly id: string;
  /** A later revision replaces an earlier one, for example once the result was checked. */
  readonly revision: number;
  readonly kind: string;
  readonly from: number;
  readonly to: number;
  /** `verified` only when something other than the operation checked its result. A refusal that was right counts as well. */
  readonly outcome: 'verified' | 'unverified' | 'failed';
  /** Measured quantities. A metric that is left out was not recorded, which is not zero. */
  readonly used: Readonly<Partial<Record<OperationMetric, string>>>;
}
/** The metrics that each kind of operation uses. Without this list, a forgotten metric would look free. */
export type Uses = Readonly<Record<string, readonly OperationMetric[]>>;

export interface UnitUse {
  readonly metric: OperationMetric;
  readonly unit: string;
  /** Operations with a number for this metric, and those without one. */
  readonly recorded: number;
  readonly missing: number;
  /** Over the recorded ones. All are null when there is none. The total is a lower bound when some are missing. */
  readonly total: string | null;
  readonly mean: string | null;
  readonly median: string | null;
  readonly p95: string | null;
  readonly largest: string | null;
}
export interface KindReport {
  readonly kind: string;
  readonly operations: number;
  readonly verified: number;
  readonly failed: number;
  readonly units: readonly UnitUse[];
  /** All spending on this kind, failures included, for each verified result. */
  readonly perVerified: UnitCost;
  /** Metrics that kept the cost of an operation unknown, with the reason. */
  readonly unpriced: readonly { readonly metric: OperationMetric; readonly reason: string }[];
}
/** How much of a meter the operations explain. */
export interface Explained { readonly metric: Metric; readonly measured: string | null; readonly byOperations: string; readonly unexplained: string | null; readonly state: 'explained' | 'partly' | 'more-than-measured' | 'unknown' }
export interface OperationReport {
  readonly basis: 'list-price';
  readonly period: Period;
  readonly kinds: readonly KindReport[];
  readonly explained: readonly Explained[];
  readonly coverage: 'complete' | 'partial' | 'missing';
  readonly notes: readonly string[];
}

const whole = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v), text = (v: unknown): v is string => typeof v === 'string' && v !== '';
const counted = (v: unknown): boolean => { try { return typeof v === 'string' && quantity(v) >= 0n; } catch { return false; } };
export const isOperation = (o: unknown): o is Operation =>
  isPlainObject(o) && text(o['id']) && whole(o['revision']) && text(o['kind']) && whole(o['from']) && whole(o['to']) && o['from'] <= o['to'] && ['verified', 'unverified', 'failed'].includes(o['outcome'] as string)
  && isPlainObject(o['used']) && Object.entries(o['used']).every(([m, q]) => canBeUsed(m) && counted(q));

/** The smallest value that at least this share of the values do not exceed. */
const rank = (sorted: readonly bigint[], percent: number): bigint => sorted[Math.max(0, Math.ceil((sorted.length * percent) / 100) - 1)]!;
const shown = (n: bigint): string => show(n, QUANTITY_PLACES);

function unitUse(metric: OperationMetric, all: readonly Operation[]): UnitUse {
  const v = all.flatMap((o) => (o.used[metric] === undefined ? [] : [quantity(o.used[metric])])).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const base = { metric, unit: UNITS[metric], recorded: v.length, missing: all.length - v.length };
  if (!v.length) return { ...base, total: null, mean: null, median: null, p95: null, largest: null };
  const sum = v.reduce((a, b) => a + b, 0n);
  return { ...base, total: shown(sum), mean: shown(divide(sum, BigInt(v.length))), median: shown(rank(v, 50)), p95: shown(rank(v, 95)), largest: shown(v.at(-1)!) };
}

/**
 * `measured` are the meters of the same resources and the same period. They
 * show what no operation accounts for.
 *
 * The price is that of one more unit after the included quantity. Included
 * quantities and rounding belong to the account and its whole period, so the
 * sum over operations is not the bill.
 */
export function perOperation(given: readonly Operation[], o: { period: Period; uses: Uses; subscribedOn: string | null; measured?: readonly Measured[]; rates?: readonly Rate[] }): OperationReport {
  if (Object.values(o.uses).some((m) => !m.length || m.some((x) => !canBeUsed(x)))) throw new Refusal('USAGE_OPERATIONS', 'each kind needs at least one metric that an operation can use');
  const { good, bad } = sift(given, isOperation), { items, repeats, conflicts } = latest(good), { from, to } = o.period;
  const inside = items.filter((x) => x.from >= from && x.to <= to), over = items.filter((x) => !inside.includes(x) && x.from < to && x.to > from);
  const known = inside.filter((x) => Object.hasOwn(o.uses, x.kind)), rates = new Map<OperationMetric, Rate | string>();
  const rate = (m: OperationMetric): Rate | string => {
    if (!rates.has(m)) rates.set(m, m in LOCAL_METRICS ? 'no-price-for-own-machine' : rateFor(m as Metric, from, to, o.subscribedOn, o.rates ?? RATES));
    return rates.get(m)!;
  };
  // A record that can't be used may be about any kind, and may have cost anything.
  const lost = bad.length > 0 || conflicts.length > 0 || over.length > 0;
  const sure = (c: UnitCost): UnitCost => (lost && c.state === 'known' ? { ...c, value: null, state: 'incomplete', reason: 'operations-left-out' } : c);
  const kinds = Object.keys(o.uses).sort().flatMap((kind): KindReport[] => {
    const all = known.filter((x) => x.kind === kind);
    if (!all.length) return [];
    // A metric that an operation reports beyond the list is counted too.
    const metrics = [...new Set([...o.uses[kind]!, ...all.flatMap((x) => Object.keys(x.used) as OperationMetric[])])].sort(), open = new Map<OperationMetric, string>();
    const cost = (x: Operation): bigint | null => {
      let sum: bigint | null = 0n;
      for (const m of metrics) {
        const r = rate(m), q = x.used[m];
        if (typeof r === 'string') open.set(m, r);
        else if (q === undefined) open.set(m, 'not-recorded');
        sum = typeof r === 'string' || q === undefined || sum === null ? null : sum + price(quantity(q), { ...r, included: '0', roundUpTo: null });
      }
      return sum;
    };
    const tasks = all.map((x) => ({ id: x.id, revision: x.revision, verified: x.outcome === 'verified', cost: cost(x), currency: 'USD' }));
    return [{ kind, operations: all.length, verified: tasks.filter((t) => t.verified).length, failed: all.filter((x) => x.outcome === 'failed').length, units: metrics.map((m) => unitUse(m, all)), perVerified: sure(costPerTask(tasks)), unpriced: [...open].map(([metric, reason]) => ({ metric, reason })) }];
  });
  const explained = (o.measured ?? []).filter((m) => canBeUsed(m.metric)).map((m): Explained => {
    const by = inside.reduce((a, x) => a + quantity(x.used[m.metric] ?? '0'), 0n), base = { metric: m.metric, measured: m.quantity === null ? null : shown(m.quantity), byOperations: shown(by) };
    const settled = m.quantity !== null && m.coverage === 'complete' && !m.provisional;
    if (!settled) return { ...base, unexplained: null, state: 'unknown' };
    // More than was measured: an operation was counted twice, or ran on something else.
    if (by > m.quantity!) return { ...base, unexplained: null, state: 'more-than-measured' };
    return { ...base, unexplained: shown(m.quantity! - by), state: by === m.quantity ? 'explained' : 'partly' };
  });
  const notes = [
    ...(repeats ? ['repeats-dropped'] : []), ...(conflicts.length ? ['conflicting-operations'] : []), ...(bad.length ? ['unreadable-operations'] : []), ...(over.length ? ['crosses-the-period'] : []),
    ...(known.length < inside.length ? ['kind-not-listed'] : []), ...(kinds.some((k) => k.units.some((u) => u.missing)) ? ['usage-not-recorded'] : []), ...(explained.some((e) => e.state === 'more-than-measured') ? ['more-than-measured'] : []),
  ];
  return { basis: 'list-price', period: o.period, kinds, explained, coverage: !kinds.length ? 'missing' : lost || notes.some((n) => n !== 'repeats-dropped') ? 'partial' : 'complete', notes };
}

/** The part of an attempt in `src/bench/usage` that is used here. Connector code imports nothing from there. */
export interface LocalAttempt { readonly taskId: string; readonly repetition: number; readonly status: 'completed' | 'refused' | 'failed' | 'timeout'; readonly cpuMs: number | null }
/** Attempts of a local run as operations. `verified` names the attempts whose result a separate check accepted. */
export function fromAttempts(kind: string, attempts: readonly LocalAttempt[], verified: ReadonlySet<string>, period: Period): Operation[] {
  return attempts.map((a) => {
    const id = `${a.taskId}#${a.repetition}`, answered = a.status === 'completed' || a.status === 'refused';
    if (!answered && verified.has(id)) throw new Refusal('USAGE_OPERATIONS', `${id} gave no result, so nothing could be verified`);
    return { id, revision: 1, kind, ...period, outcome: !answered ? 'failed' : verified.has(id) ? 'verified' : 'unverified', used: a.cpuMs === null ? {} : { 'local.cpu-ms': a.cpuMs.toFixed(QUANTITY_PLACES) } };
  });
}
