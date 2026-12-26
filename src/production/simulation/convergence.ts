/**
 * Does a solver approach the right answer at the rate it should?
 *
 * It is run at h, h/2 and h/4. With an error of C·hᵖ, successive errors fall by
 * 2ᵖ, so log2(e₁/e₂) and log2(e₂/e₃) are both p. The runs can also agree with
 * each other while approaching a wrong value. That shows as an error that stops
 * falling while the differences between runs keep falling.
 */
import { Refusal } from '../../core/refusal.ts';

export interface Reference { readonly value: readonly number[]; readonly source: 'closed-form' | 'independent-solver'; readonly by: string }
export interface Refinement {
  readonly solver: string;
  readonly expectedOrder: number;
  /** Coarsest first; each half of the one before. */
  readonly steps: readonly number[];
  readonly results: readonly (readonly number[])[];
  readonly reference: Reference;
  /** Largest error allowed at the finest step. Set before the run. */
  readonly tolerance: number;
  readonly orderTolerance?: number;
  /** Errors at or below this are rounding, and give no order. */
  readonly floor?: number;
}
export type Verdict = 'converged' | 'exact' | 'unstable' | 'wrong-limit' | 'wrong-order' | 'above-tolerance' | 'below-rounding';
/** `solver` says whose runs these were. */
export interface Convergence { readonly solver: string; readonly verdict: Verdict; readonly errors: readonly number[]; readonly orders: readonly number[]; readonly selfOrder: number | null; readonly why: string }

const gap = (a: readonly number[], b: readonly number[]) => Math.hypot(...a.map((x, i) => x - b[i]!));
export function refine(r: Refinement): Convergence {
  const { steps, results, reference } = r, floor = r.floor ?? 1e-12;
  if (steps.length < 3 || results.length !== steps.length) throw new Refusal('TOO_FEW_LEVELS', 'convergence needs results at h, h/2 and h/4');
  if (steps.some((h, i) => !(h > 0) || (i > 0 && Math.abs(h / steps[i - 1]! - 0.5) > 1e-9))) throw new Refusal('INVALID_STEP', 'each step has to be half of the one before');
  if (!reference.value.length || !reference.value.every(Number.isFinite)) throw new Refusal('INVALID_REFERENCE', 'the reference is not a number');
  if (reference.by === r.solver) throw new Refusal('INVALID_REFERENCE', `${r.solver} cannot be its own reference`);
  if (!(r.tolerance > 0) || !(r.expectedOrder > 0)) throw new Refusal('INVALID_TOLERANCE', 'the tolerance and the expected order have to be set and positive');
  const size = gap(reference.value, reference.value.map(() => 0));
  const errors = results.map((x) => { if (x.length !== reference.value.length) throw new Refusal('INVALID_REFERENCE', 'the result and the reference have different sizes'); return gap(x, reference.value); });
  const done = (verdict: Verdict, why: string, orders: number[] = [], selfOrder: number | null = null): Convergence => ({ solver: r.solver, verdict, errors, orders, selfOrder, why });
  if (!errors.every(Number.isFinite)) return done('unstable', 'a run is not finite');
  if (errors.every((e) => e <= floor)) return done('exact', 'every run is right to rounding, so there is no order to observe');
  if (errors.some((e) => e <= floor)) return done('below-rounding', 'one run is right to rounding; use larger steps to see the order');
  const orders = errors.slice(1).map((e, i) => Math.log2(errors[i]! / e)), tol = r.orderTolerance ?? 0.2, last = errors.at(-1)!;
  const moves = results.slice(1).map((x, i) => gap(x, results[i]!)), selfOrder = moves.at(-1)! > floor ? Math.log2(moves.at(-2)! / moves.at(-1)!) : null;
  if (errors.some((e) => e > 1e3 * Math.max(size, 1))) return done('unstable', 'the error is far larger than the answer', orders, selfOrder);
  if (orders.every((p) => Math.abs(p - r.expectedOrder) <= tol)) return last <= r.tolerance ? done('converged', `order ${orders.map((p) => p.toFixed(2)).join(' and ')}, ${r.expectedOrder} expected`, orders, selfOrder) : done('above-tolerance', `the finest error is ${last}, ${r.tolerance} allowed`, orders, selfOrder);
  // The runs close on something, and it is not the reference.
  if (selfOrder !== null && selfOrder > r.expectedOrder - 2 * tol && orders.at(-1)! < r.expectedOrder / 2) return done('wrong-limit', `the runs agree with each other at order ${selfOrder.toFixed(2)} and stay ${last} from the reference`, orders, selfOrder);
  return done('wrong-order', `order ${orders.map((p) => p.toFixed(2)).join(' and ')}, ${r.expectedOrder} expected`, orders, selfOrder);
}
