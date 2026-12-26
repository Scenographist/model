/**
 * Four kinds of numbers that must not be mixed: what was measured, what was
 * billed, what an estimate says, and what belongs to nobody in particular.
 * A number that is not known is null with a reason. It is never zero.
 */
import { canonicalJson, isPlainObject } from '../../../core/json-schema.ts';
import { Refusal } from '../../../core/refusal.ts';
import { PRICE_PLACES, QUANTITY_PLACES, amount, divide, parse, quantity, split } from './amount.ts';
import { METRICS, rateFor, RATES, type Metric, type NoRate, type Rate } from './rates.ts';

export interface Period { readonly from: number; readonly to: number }
/** One measured quantity. A later revision of the same id replaces an earlier one. */
export interface Meter { readonly id: string; readonly revision: number; readonly metric: Metric; readonly resourceRef: string; readonly from: number; readonly to: number; readonly quantity: string; readonly final: boolean }
/** One line of what the provider charged. `resourceRef` is null when the provider names no resource. */
export interface Charge { readonly id: string; readonly revision: number; readonly metric: Metric | null; readonly resourceRef: string | null; readonly period: Period; readonly currency: string; readonly amount: string; readonly state: 'invoiced' | 'open' }
export type Coverage = 'complete' | 'partial' | 'missing';
export type Basis = 'measured' | 'billed' | 'estimated';

const plain = (v: unknown): string => canonicalJson(JSON.parse(JSON.stringify(v, (_, x: unknown) => (typeof x === 'bigint' ? `${x}n` : x))));
const whole = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v), text = (v: unknown): v is string => typeof v === 'string' && v !== '';
const span = (v: unknown): boolean => isPlainObject(v) && whole(v['from']) && whole(v['to']) && v['from'] < v['to'];
const reads = (read: (s: string) => bigint, v: unknown): boolean => { try { read(v as string); return typeof v === 'string'; } catch { return false; } };
export const isMetric = (v: unknown): v is Metric => typeof v === 'string' && Object.hasOwn(METRICS, v);
/** A record without a whole revision cannot be put in order, and one without a period belongs nowhere. Neither may vanish. */
export const isMeter = (m: unknown): m is Meter => isPlainObject(m) && text(m['id']) && whole(m['revision']) && isMetric(m['metric']) && text(m['resourceRef']) && span({ from: m['from'], to: m['to'] }) && reads(quantity, m['quantity']) && typeof m['final'] === 'boolean';
export const isCharge = (c: unknown): c is Charge =>
  isPlainObject(c) && text(c['id']) && whole(c['revision']) && (c['metric'] === null || isMetric(c['metric'])) && (c['resourceRef'] === null || text(c['resourceRef'])) && span(c['period']) && typeof c['currency'] === 'string' && reads(amount, c['amount']) && (c['state'] === 'invoiced' || c['state'] === 'open');
/** Splits what can be used from what cannot. */
export function sift<T>(all: readonly T[], ok: (x: unknown) => boolean): { good: T[]; bad: T[] } { const good: T[] = [], bad: T[] = []; for (const x of all) (ok(x) ? good : bad).push(x); return { good, bad }; }
/** Whether an unreadable meter may be about this metric. One that names no known metric may be about any. */
export const mayBe = (m: Partial<Meter> | null, metric: Metric): boolean => !isMetric(m?.metric) || m.metric === metric;

/**
 * Drops repeats and older revisions. Two different contents for the newest
 * revision of an id cannot both be right, so neither is used. The order of
 * arrival does not matter, and a later revision settles it.
 */
export function latest<T extends { readonly id: string; readonly revision: number }>(items: readonly T[]): { items: T[]; repeats: number; conflicts: string[]; /** Every version of what was dropped as contradictory. */ disputed: T[] } {
  const top = new Map<string, Map<string, T>>();
  let repeats = 0;
  for (const x of items) {
    const held = top.get(x.id), revision = held?.values().next().value?.revision ?? -Infinity;
    if (x.revision > revision) top.set(x.id, new Map([[plain(x), x]]));
    else if (x.revision === revision) { const k = plain(x); if (held!.has(k)) repeats++; else held!.set(k, x); }
  }
  const one = [...top.values()].filter((v) => v.size === 1).map((v) => [...v.values()][0]!), more = [...top].filter(([, v]) => v.size > 1);
  return { items: one, repeats, conflicts: more.map(([id]) => id).sort(), disputed: more.flatMap(([, v]) => [...v.values()]) };
}

export interface Measured { readonly metric: Metric; readonly unit: string; readonly quantity: bigint | null; readonly coverage: Coverage; readonly provisional: boolean; readonly lagMs: number | null; readonly notes: readonly string[] }
/**
 * Adds up one metric. The meters must lie inside the period and not overlap for
 * a resource. A gap makes the sum partial, and no meter at all makes it missing.
 */
export function measure(metric: Metric, given: readonly Meter[], period: Period, resources: readonly string[], now: number): Measured {
  const { good: meters, bad: unreadable } = sift(given, isMeter), torn = unreadable.some((m) => mayBe(m, metric)), { items, repeats, conflicts } = latest(meters.filter((m) => m.metric === metric && m.from < period.to && m.to > period.from));
  const notes = [...(repeats ? ['repeats-dropped'] : []), ...(conflicts.length ? ['conflicting-meters'] : []), ...(torn ? ['unreadable-meters'] : [])], unit = METRICS[metric];
  let sum = 0n, whole = !conflicts.length && !torn && resources.length > 0, end = 0, bad = false;
  const known = new Set(resources);
  for (const ref of new Set([...resources, ...items.map((m) => m.resourceRef)])) {
    let at = period.from;
    for (const m of items.filter((x) => x.resourceRef === ref).sort((a, b) => a.from - b.from)) {
      const q = quantity(m.quantity);
      if (m.from < period.from || m.to > period.to || m.from < at || q < 0n) { bad = true; continue; }
      if (m.from > at) whole = false;
      at = m.to; end = Math.max(end, m.to); sum += q;
    }
    if (at < period.to) whole = false;
    if (!known.has(ref)) { whole = false; notes.push('unknown-resource'); }
  }
  if (bad) return { metric, unit, quantity: null, coverage: 'missing', provisional: true, lagMs: null, notes: ['meters-do-not-fit', ...new Set(notes)] };
  return { metric, unit, quantity: items.length ? sum : null, coverage: !items.length ? 'missing' : whole ? 'complete' : 'partial', provisional: items.some((m) => !m.final), lagMs: items.length ? Math.max(0, now - end) : null, notes: [...new Set(notes)] };
}

export interface Line {
  readonly metric: Metric | null;
  readonly basis: Basis;
  readonly currency: string | null;
  readonly amount: bigint | null;
  /** `at-least`: part of the usage is missing, and usage only adds up. `unknown` with an amount: something unreadable may also be a correction downwards. */
  readonly bound: 'exact' | 'at-least' | 'unknown';
  readonly coverage: Coverage;
  readonly rateId: string | null;
  readonly notes: readonly string[];
}
/** The price of a quantity under one rate, exact. */
export function price(q: bigint, r: Rate): bigint {
  const over = q - quantity(r.included);
  if (over <= 0n) return 0n;
  const step = r.roundUpTo === null ? 1n : quantity(r.roundUpTo), billed = ((over + step - 1n) / step) * step;
  // Every listed price is a whole number of billionths for one unit, so this division is exact.
  const units = quantity(r.per), one = parse(r.price, PRICE_PLACES, 'a price') * 10n ** BigInt(QUANTITY_PLACES);
  if (one % units) throw new Refusal('USAGE_RATES', `${r.id}: the price of one unit has more than ${PRICE_PLACES} places`);
  return billed * (one / units);
}
/** `m` must cover the whole account: the included quantity is shared by everything in it. */
export function estimate(m: Measured, period: Period, o: { subscribedOn: string | null; rates?: readonly Rate[] }): Line {
  const base = { metric: m.metric, basis: 'estimated', coverage: m.coverage } as const, unknown = (why: string): Line => ({ ...base, currency: null, amount: null, bound: 'unknown', rateId: null, notes: [why, ...m.notes] });
  const r: Rate | NoRate = rateFor(m.metric, period.from, period.to, o.subscribedOn, o.rates ?? RATES);
  if (typeof r === 'string') return unknown(r);
  if (m.quantity === null) return unknown('usage-missing');
  const whole = m.coverage === 'complete' && !m.provisional;
  return { ...base, currency: r.currency, amount: price(m.quantity, r), bound: m.notes.includes('unreadable-meters') ? 'unknown' : whole ? 'exact' : 'at-least', rateId: r.id, notes: [...(m.provisional ? ['provisional'] : []), ...m.notes] };
}

export interface Total { readonly currency: string | null; readonly amount: bigint | null; readonly bound: 'exact' | 'at-least' | 'unknown'; readonly unknownLines: number; readonly notes: readonly string[] }
/** Adds lines of one basis and one currency. Unknown lines are counted, and make the total a lower bound. */
export function total(lines: readonly Line[]): Total {
  if (new Set(lines.map((l) => l.basis)).size > 1) throw new Refusal('USAGE_BASIS', 'measured, billed and estimated amounts are never added up');
  const known = lines.filter((l) => l.amount !== null), currencies = [...new Set(known.map((l) => l.currency))], unknownLines = lines.length - known.length;
  if (currencies.length > 1) return { currency: null, amount: null, bound: 'unknown', unknownLines, notes: ['currency-mismatch'] };
  if (!known.length) return { currency: null, amount: null, bound: 'unknown', unknownLines, notes: ['nothing-known'] };
  return { currency: currencies[0]!, amount: known.reduce((a, l) => a + l.amount!, 0n), bound: known.some((l) => l.bound === 'unknown') ? 'unknown' : unknownLines || known.some((l) => l.bound !== 'exact') ? 'at-least' : 'exact', unknownLines, notes: unknownLines ? ['lines-unknown'] : [] };
}

const READABLE = /^[A-Z]{3}$/;
/**
 * Charges of one billing period. Only the source can say that a period is
 * closed, so that no line is still to come. No charge does not mean free.
 */
export function billed(given: readonly Charge[], period: Period, closed = false): { lines: (Line & { readonly resourceRef: string | null })[]; coverage: Coverage; notes: string[]; /** Credits whose amount for this period is not known. They can lower the total. */ credits: Pick<Charge, 'metric' | 'resourceRef'>[]; /** The resource of each charge that could not be read, or null. */ unreadable: (string | null)[] } {
  const { good: charges, bad } = sift(given, isCharge), { items, repeats, conflicts, disputed } = latest(charges), inside = items.filter((c) => c.period.from === period.from && c.period.to === period.to);
  const near = (c: Charge): boolean => c.period.from < period.to && c.period.to > period.from, torn = bad.filter((c) => !span(c?.period) || near(c));
  const notes = [...(repeats ? ['repeats-dropped'] : []), ...(conflicts.length ? ['conflicting-charges'] : []), ...(torn.length ? ['unreadable-charges'] : []), ...(items.some((c) => c.period.from < period.to && c.period.to > period.from && !inside.includes(c)) ? ['other-billing-period'] : [])];
  const credits = [...disputed, ...items.filter((c) => !inside.includes(c) || c.state === 'open' || !READABLE.test(c.currency))].filter((c) => near(c) && c.amount.startsWith('-')).map(({ metric, resourceRef }) => ({ metric, resourceRef }));
  const open = !closed || inside.some((c) => c.state === 'open') || conflicts.length > 0 || torn.length > 0 || notes.includes('other-billing-period');
  const lines = inside.map((c) => {
    const ok = READABLE.test(c.currency);
    return { metric: c.metric, basis: 'billed', currency: ok ? c.currency : null, amount: ok ? amount(c.amount) : null, bound: !ok ? 'unknown' : c.state === 'open' ? 'at-least' : 'exact', coverage: c.state === 'open' ? 'partial' : 'complete', rateId: null, notes: ok ? [] : ['currency-unreadable'], resourceRef: c.resourceRef } as const;
  });
  return { lines, credits, unreadable: torn.map((c) => (text(c?.resourceRef) ? c.resourceRef : null)), coverage: !inside.length ? 'missing' : open ? 'partial' : 'complete', notes: [...notes, ...(!inside.length ? ['not-billed-yet'] : closed ? [] : ['period-not-closed'])] };
}

/** How a shared charge may be divided. Someone must have agreed to it, for a period and a metric. */
export interface Rule { readonly id: string; readonly metric: Metric; /** Set for a rule about one shared resource. Without it, the rule is for costs that name no resource. */ readonly resourceRef?: string; readonly from: number; readonly to: number; readonly approvalRef: string; readonly method: { readonly kind: 'measured-share' } | { readonly kind: 'fixed-share'; /** Millionths for each project. The rest stays unallocated. */ readonly shares: Readonly<Record<string, number>> } }
export interface Allocation { readonly project: string | null; readonly amount: bigint; readonly how: 'resource' | 'rule' | 'none'; readonly ruleId: string | null; readonly notes: readonly string[] }
export interface AllocationInput {
  readonly line: Pick<Line, 'metric' | 'amount' | 'bound'> & { readonly resourceRef?: string | null };
  readonly period: Period;
  /** Which project owns a resource. A resource that several projects use is not in here. */
  readonly owner: ReadonlyMap<string, string>;
  readonly rules: readonly Rule[];
  /** For a measured share: the usage of each project, and whether that is everybody's. */
  readonly usage?: { readonly byProject: ReadonlyMap<string, bigint>; readonly complete: boolean };
}
/** The parts always add up to the amount. Without a resource or a rule, all of it stays with `project: null`. */
export function allocate(o: AllocationInput): Allocation[] {
  const { amount: whole, metric, resourceRef } = o.line, rest = (n: bigint, note: string): Allocation => ({ project: null, amount: n, how: 'none', ruleId: null, notes: [note] });
  if (whole === null) return [];
  const owner = resourceRef ? o.owner.get(resourceRef) : undefined;
  if (owner !== undefined) return [{ project: owner, amount: whole, how: 'resource', ruleId: null, notes: [] }];
  const named = resourceRef ?? null, rules = o.rules.filter((r) => r.metric === metric && (r.resourceRef ?? null) === named && r.from <= o.period.from && r.to >= o.period.to && /^ref_/.test(r.approvalRef));
  if (rules.length !== 1) return [rest(whole, rules.length ? 'rules-conflict' : named === null ? 'no-rule' : 'resource-without-owner')];
  const rule = rules[0]!, m = rule.method;
  if (m.kind === 'measured-share') {
    // Usage is known for a metric, not for one shared resource.
    if (named !== null) return [rest(whole, 'rule-invalid')];
    if (!o.usage?.complete) return [rest(whole, 'usage-incomplete')];
    const projects = [...o.usage.byProject].sort(([a], [b]) => (a < b ? -1 : 1)), weights = projects.map(([, q]) => q);
    if (!weights.some((w) => w > 0n)) return [rest(whole, 'no-usage')];
    return split(whole, weights).map((n, i) => ({ project: projects[i]![0], amount: n, how: 'rule', ruleId: rule.id, notes: [] }));
  }
  const shares = Object.entries(m.shares).sort(([a], [b]) => (a < b ? -1 : 1)), sum = shares.reduce((a, [, s]) => a + s, 0);
  if (shares.some(([, s]) => !Number.isInteger(s) || s < 0) || sum > 1_000_000) return [rest(whole, 'rule-invalid')];
  const parts = split(whole, [...shares.map(([, s]) => BigInt(s)), BigInt(1_000_000 - sum)]);
  return [...shares.map(([project], i): Allocation => ({ project, amount: parts[i]!, how: 'rule', ruleId: rule.id, notes: [] })), ...(sum < 1_000_000 ? [rest(parts.at(-1)!, 'outside-the-rule')] : [])];
}
/** What one project may see: its own part, and only the fact that something is unallocated. */
export const forProject = (parts: readonly Allocation[], project: string): { own: Allocation[]; hasUnallocated: boolean } => ({ own: parts.filter((p) => p.project === project), hasUnallocated: parts.some((p) => p.project === null && p.amount !== 0n) });

export interface Task { readonly id: string; readonly revision: number; readonly verified: boolean; /** Exact amount, or null when the cost of this task is not known. */ readonly cost: bigint | null; readonly currency: string }
export interface UnitCost { readonly value: bigint | null; readonly state: 'known' | 'not-applicable' | 'incomplete'; readonly reason: string | null; readonly numerator: bigint | null; readonly denominator: number; readonly missingCosts: number; readonly currency: string | null }
/** Everything spent, failed tasks included, for each verified result. */
export function costPerTask(tasks: readonly Task[]): UnitCost {
  const { good, bad } = sift(tasks, (t) => isPlainObject(t) && text(t['id']) && whole(t['revision'])), { items, conflicts } = latest(good), denominator = items.filter((t) => t.verified).length, missingCosts = items.filter((t) => t.cost === null).length + conflicts.length + bad.length, currencies = [...new Set(items.map((t) => t.currency))];
  const mixed = currencies.length > 1, numerator = mixed ? null : items.reduce((a, t) => a + (t.cost ?? 0n), 0n);
  const out = (state: UnitCost['state'], reason: string | null, value: bigint | null = null): UnitCost => ({ value, state, reason, numerator, denominator, missingCosts, currency: mixed ? null : currencies[0] ?? null });
  if (mixed) return out('incomplete', 'currency-mismatch');
  // Zero results make the cost undefined, however much was spent.
  if (!denominator) return conflicts.length ? out('incomplete', 'conflicting-tasks') : bad.length ? out('incomplete', 'unreadable-tasks') : out('not-applicable', 'no-verified-task');
  if (missingCosts) return out('incomplete', 'costs-missing');
  return out('known', null, divide(numerator!, BigInt(denominator)));
}
