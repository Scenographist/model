/** Interval and paired statistics. Small samples stay visibly uncertain. */
import { EvaluationRefused, isUint, problem } from '../contracts/check.ts';

export interface Interval { lower: number; upper: number }
const count = (...n: number[]): void => { if (!n.every((x) => isUint(x))) throw new EvaluationRefused([problem('count', 'stats', 'whole numbers from 0')]); };

/** Wilson score interval. With no trials it is the whole range, not a rate of zero. */
export function wilson(passes: number, trials: number, z = 1.96): Interval {
  count(passes, trials);
  if (passes > trials) throw new EvaluationRefused([problem('count', 'stats', 'more passes than trials')]);
  if (!trials) return { lower: 0, upper: 1 };
  const p = passes / trials, z2 = z * z, centre = p + z2 / (2 * trials), margin = z * Math.sqrt((p * (1 - p) + z2 / (4 * trials)) / trials), d = 1 + z2 / trials;
  return { lower: Math.max(0, (centre - margin) / d), upper: Math.min(1, (centre + margin) / d) };
}

export interface Paired {
  n: number;
  both: number;
  onlyA: number;
  onlyB: number;
  neither: number;
  /** Pass rate of A minus pass rate of B on the same tasks. null with no tasks. */
  difference: number | null;
  /** 95% interval by Agresti and Min (2005): half a task is added to each cell. */
  interval: Interval | null;
  /** Exact two-sided McNemar test on the tasks where the two differ. */
  p: number;
}
export function paired(both: number, onlyA: number, onlyB: number, neither: number, z = 1.96): Paired {
  count(both, onlyA, onlyB, neither);
  const n = both + onlyA + onlyB + neither, m = onlyA + onlyB, k = Math.min(onlyA, onlyB);
  // Sum of binomial(m, i) / 2^m for i up to k, built in logs so that large m does not overflow.
  let log = -m * Math.LN2, tail = 0;
  for (let i = 0; i <= k; i++) { tail += Math.exp(log); log += Math.log((m - i) / (i + 1)); }
  const N = n + 2, a = onlyA + 0.5, b = onlyB + 0.5, d = (a - b) / N, half = z * Math.sqrt(Math.max(0, a + b - (a - b) ** 2 / N)) / N;
  return { n, both, onlyA, onlyB, neither, difference: n ? (onlyA - onlyB) / n : null, interval: n ? { lower: Math.max(-1, d - half), upper: Math.min(1, d + half) } : null, p: Math.min(1, 2 * tail) };
}
