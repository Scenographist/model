/** Budgets and unusual usage. Both can say "unknown", and neither changes anything. */
import type { Clock } from '../../../core/clock.ts';
import { digestJson } from '../../../core/digest.ts';
import { Refusal } from '../../../core/refusal.ts';
import { amount, divide } from './amount.ts';
import type { Total } from './usage.ts';

/** For one billing period. */
export interface Budget { readonly currency: string; readonly amount: string; /** Percent, rising, for example 50, 80, 100. */ readonly alertAt: readonly number[] }
export interface BudgetSignal { readonly state: 'within' | 'reached' | 'unknown'; readonly percent: number | null; readonly reason: string | null }
/** Missing data can show that a budget is reached, and can never show that it is not. */
export function checkBudget(spent: Total, b: Budget): BudgetSignal {
  const limit = amount(b.amount);
  if (limit <= 0n || !b.alertAt.length || b.alertAt.some((p, i) => !Number.isInteger(p) || p <= 0 || p > 1_000 || (i > 0 && p <= b.alertAt[i - 1]!))) throw new Refusal('USAGE_BUDGET', 'a budget needs an amount above zero and rising whole percents up to 1000');
  if (spent.amount === null) return { state: 'unknown', percent: null, reason: spent.notes[0] ?? 'nothing-known' };
  if (spent.bound === 'unknown') return { state: 'unknown', percent: null, reason: 'data-incomplete' };
  if (spent.currency !== b.currency) return { state: 'unknown', percent: null, reason: 'currency-mismatch' };
  const reached = b.alertAt.filter((p) => spent.amount! * 100n >= limit * BigInt(p)).at(-1) ?? null;
  if (reached !== null) return { state: 'reached', percent: reached, reason: spent.bound === 'exact' ? null : 'at-least' };
  return spent.bound === 'exact' ? { state: 'within', percent: null, reason: null } : { state: 'unknown', percent: null, reason: 'data-incomplete' };
}

/** One window of usage. null is "not measured", which is not zero. */
export interface Sample { readonly from: number; readonly to: number; readonly quantity: bigint | null; readonly final: boolean }
export interface Thresholds { readonly minSamples: number; /** In hundredths: 200 is twice the usual. */ readonly ratioPercent: number; /** Smaller rises are ignored, whatever the ratio. */ readonly minRise: bigint; readonly cooldownMs: number }
export type Anomaly = { readonly state: 'usual' | 'raised' | 'new-usage'; readonly usual: bigint; readonly now: bigint; readonly samples: number } | { readonly state: 'unknown'; readonly reason: 'window-not-final' | 'window-missing' | 'too-few-samples'; readonly samples: number };
/** Compares a window with earlier ones of the same length. The usual value is their median, so one old spike does not hide a new one. */
export function detect(current: Sample, earlier: readonly Sample[], t: Thresholds): Anomaly {
  if (!Number.isInteger(t.minSamples) || t.minSamples < 3 || !Number.isInteger(t.ratioPercent) || t.ratioPercent <= 100 || t.minRise <= 0n || t.cooldownMs < 0) throw new Refusal('USAGE_THRESHOLDS', 'needs at least 3 samples, a ratio above 100 percent and a rise above zero');
  const length = current.to - current.from, seen = new Set<number>(), good: bigint[] = [];
  for (const s of earlier) if (s.to - s.from === length && s.to <= current.from && s.final && s.quantity !== null && !seen.has(s.from)) { seen.add(s.from); good.push(s.quantity); }
  const samples = good.length;
  if (current.quantity === null) return { state: 'unknown', reason: 'window-missing', samples };
  if (!current.final) return { state: 'unknown', reason: 'window-not-final', samples };
  if (samples < t.minSamples) return { state: 'unknown', reason: 'too-few-samples', samples };
  good.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const mid = samples >> 1, usual = samples % 2 ? good[mid]! : divide(good[mid - 1]! + good[mid]!, 2n), now = current.quantity;
  const risen = now - usual >= t.minRise && now * 100n >= usual * BigInt(t.ratioPercent);
  return { state: !risen ? 'usual' : usual === 0n ? 'new-usage' : 'raised', usual, now, samples };
}

/** What an alert is about. The same thing seen again is the same alert. */
export interface AlertKey { readonly project: string; readonly signal: 'budget' | 'usage'; readonly subject: string; /** The percent, the window or the period. */ readonly occasion: string }
const MAX_ALERTS = 1_024;
/** Gives each alert once, and stays quiet about a subject during its cooldown. */
export class Alerts {
  readonly #clock: Clock;
  readonly #seen = new Set<string>();
  readonly #quiet = new Map<string, number>();
  constructor(clock: Clock) { this.#clock = clock; }
  /** `new` once, then `repeat` for the same occasion and `cooldown` for another one that comes too soon. */
  raise(k: AlertKey, cooldownMs: number): 'new' | 'repeat' | 'cooldown' {
    const now = this.#clock.now(), id = digestJson(k), subject = digestJson([k.project, k.signal, k.subject]);
    if (this.#seen.has(id)) return 'repeat';
    // A budget has a higher step for a reason, so its steps do not silence each other.
    if (k.signal === 'usage' && (this.#quiet.get(subject) ?? -Infinity) > now) return 'cooldown';
    this.#seen.add(id); this.#quiet.set(subject, now + cooldownMs);
    if (this.#seen.size > MAX_ALERTS) this.#seen.delete(this.#seen.values().next().value!);
    if (this.#quiet.size > MAX_ALERTS) this.#quiet.delete(this.#quiet.keys().next().value!);
    return 'new';
  }
}
