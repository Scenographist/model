// From the rows of one answer to one point for each step of the window.
//
// A step without a row is not a zero, and a step whose rows cannot be trusted
// is not a step without a row. Nothing is filled in or smoothed.
import type { JsonObject } from '../../../core/json-schema.ts';

export const POINT_STATES = [
  /** The provider returned rows for this step. The value may be zero. */
  'measured',
  /** The answer is whole and has no row for this step. The provider does not say whether that means zero. */
  'no-rows',
  /** Something is missing or contradictory, or the rate has no denominator. */
  'unknown',
  /** The value can still grow: the step has not ended, or it ended less than SETTLE_MS ago. */
  'open',
  /** Older than what the provider keeps for this plan. It was not asked for. */
  'not-retained',
] as const;
/** How long the provider may take to count. An assumption, on the careful side: its documentation gives no delay. */
export const SETTLE_MS = 3_600_000;
export type PointState = (typeof POINT_STATES)[number];

export interface Row {
  /** Start of the step. */
  readonly at: number;
  /** The provider's own grouping within the step. Seen twice, neither can be trusted. */
  readonly key: string;
  /** Null when a field was missing or impossible. */
  readonly n: Readonly<Record<string, number>> | null;
  /** The name to add it up under. */
  readonly group?: string;
}
export interface Point { readonly at: number; readonly state: PointState; /** Null when there is nothing to show. */ readonly fields: JsonObject | null; readonly rows: readonly Row[] }

export interface Window { readonly from: number; readonly to: number; readonly step: number }
export interface Plan extends Window {
  readonly now: number;
  /** The first step that was asked for. */
  readonly askedFrom: number;
  readonly rows: readonly Row[];
  /** False when any part of the answer was lost, so a missing row proves nothing. */
  readonly whole: boolean;
  /** Rows were lost, and a step can have several. So no step can be trusted to have all of its own. */
  readonly holes: boolean;
  /** The answer reached its row limit. */
  readonly cut: boolean;
  /** Turns the rows of one step into fields. Null when they give no answer, for example a rate of nothing. */
  readonly fold: (rows: readonly Row[]) => { readonly fields: JsonObject; readonly known: boolean };
}
/** Steps start at round UTC times, so windows that touch cannot share one. */
export const isAligned = ({ from, to, step }: Window): boolean => from % step === 0 && to % step === 0;

export function pointsOf(p: Plan): { readonly points: readonly Point[]; readonly strays: number } {
  const steps = new Map<number, Row[]>();
  for (let at = p.from; at < p.to; at += p.step) steps.set(at, []);
  let strays = 0;
  let last = -Infinity;
  for (const r of p.rows) {
    last = Math.max(last, r.at);
    const step = r.at < p.askedFrom ? undefined : steps.get(r.at);
    if (step) step.push(r); else strays += 1;
  }
  // A row for another time means that the answer is not the one asked for.
  const whole = p.whole && strays === 0;
  const points = [...steps].map(([at, rows]): Point => {
    if (at < p.askedFrom) return { at, state: 'not-retained', fields: null, rows: [] };
    const trusted = rows.every((r) => r.n !== null) && new Set(rows.map((r) => r.key)).size === rows.length && !(p.cut && at >= last) && !p.holes;
    if (!trusted) return { at, state: 'unknown', fields: null, rows: [] };
    const open = at + p.step + SETTLE_MS > p.now;
    if (!rows.length) return { at, state: open ? 'open' : whole ? 'no-rows' : 'unknown', fields: null, rows };
    const { fields, known } = p.fold(rows);
    return { at, state: open ? 'open' : known ? 'measured' : 'unknown', fields, rows };
  });
  return { points, strays };
}

export const sum = (rows: readonly Row[], key: string): number => rows.reduce((t, r) => t + (r.n?.[key] ?? 0), 0);
/** Totals by name, largest first. */
export function grouped(rows: readonly Row[], key: string): { readonly name: string; readonly value: number }[] {
  const by = new Map<string, number>();
  for (const r of rows) by.set(r.group!, (by.get(r.group!) ?? 0) + r.n![key]!);
  return [...by].map(([name, value]) => ({ name, value })).sort((a, b) => b.value - a.value || (a.name < b.name ? -1 : 1));
}
/** A rate from counts, never from other rates. Nothing divided by nothing is not zero. */
export const rate = (numerator: number, denominator: number): JsonObject => ({ numerator, denominator, ...(denominator > 0 ? { value: numerator / denominator } : {}) });
