/**
 * Exact numbers. A quantity has 6 decimal places and a price for one unit has
 * 9, so their product has 15 and is held whole in a BigInt. No floating point
 * and no rounding happens before an amount is shown.
 */
import { Refusal } from '../../../core/refusal.ts';

export const QUANTITY_PLACES = 6, PRICE_PLACES = 9, AMOUNT_PLACES = 15;

/** Reads a plain decimal such as `12.5`. Anything longer than the places is refused, never cut. */
export function parse(text: string, places: number, what = 'number'): bigint {
  const m = /^(-?)(0|[1-9]\d{0,17})(?:\.(\d+))?$/.exec(text);
  if (!m || (m[3]?.length ?? 0) > places) throw new Refusal('USAGE_NUMBER', `${what} must be a plain decimal with at most ${places} places`);
  const n = BigInt(m[2]! + (m[3] ?? '').padEnd(places, '0'));
  return m[1] ? -n : n;
}
/** Half to even, as in accounting. */
export function divide(n: bigint, by: bigint): bigint {
  if (by <= 0n) throw new RangeError('the divisor must be above zero');
  const q = n / by, r = n % by, twice = (r < 0n ? -r : r) * 2n;
  return twice > by || (twice === by && q % 2n !== 0n) ? q + (n < 0n ? -1n : 1n) : q;
}
export function show(n: bigint, from: number, places = from): string {
  const x = divide(n, 10n ** BigInt(from - places)), s = (x < 0n ? -x : x).toString().padStart(places + 1, '0'), whole = s.slice(0, s.length - places), rest = s.slice(s.length - places);
  return `${x < 0n ? '-' : ''}${whole}${places ? `.${rest}` : ''}`;
}
export const quantity = (text: string): bigint => parse(text, QUANTITY_PLACES, 'a quantity');
export const amount = (text: string): bigint => parse(text, AMOUNT_PLACES, 'an amount');
const SHOWN = 10n ** BigInt(AMOUNT_PLACES - 4);
/** Four places, as in the plan of #73. Always down, so that "at least" this much stays true. */
export const money = (n: bigint): string => show(n - ((n % SHOWN) + SHOWN) % SHOWN, AMOUNT_PLACES, 4);
/** Whether `money` leaves nothing out. */
export const isShownWhole = (n: bigint): boolean => n % SHOWN === 0n;

/** Splits an amount by weights, a credit like a cost. The parts always add up to the whole; what is left over goes to the largest remainders. */
export function split(total: bigint, weights: readonly bigint[]): bigint[] {
  const sum = weights.reduce((a, b) => a + b, 0n);
  if (sum <= 0n || weights.some((w) => w < 0n) ) throw new RangeError('weights must be zero or more, with one above zero');
  if (total < 0n) return split(-total, weights).map((p) => -p);
  const parts = weights.map((w, i) => ({ i, whole: (total * w) / sum, rest: (total * w) % sum }));
  let left = total - parts.reduce((a, p) => a + p.whole, 0n);
  for (const p of [...parts].sort((a, b) => (a.rest === b.rest ? a.i - b.i : a.rest > b.rest ? -1 : 1))) { if (left <= 0n) break; p.whole++; left--; }
  return parts.map((p) => p.whole);
}
