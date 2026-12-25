/**
 * What a geometry verification says, and the rules it cannot break:
 * tolerances are declared with the case, the reference and the candidate are
 * different implementations, and anything the check cannot decide is reported
 * as such instead of as a pass.
 */
import { Refusal } from '../../core/refusal.ts';

export type GeometryErrorCode =
  | 'NON_FINITE'
  | 'DIVISION_BY_ZERO'
  | 'MALFORMED_INPUT'
  | 'OUT_OF_BOUNDS'
  | 'WORK_BUDGET'
  | 'SAME_IMPLEMENTATION'
  | 'UNIT_MISMATCH'
  | 'INVALID_TOLERANCE';
export class GeometryError extends Refusal {
  declare readonly code: GeometryErrorCode;
  constructor(code: GeometryErrorCode, message: string) {
    super(code, message);
    this.name = 'GeometryError';
  }
}

export type Unit = '1' | 'm' | 'm2' | 'm3' | 'mm' | 'mm2' | 'mm3' | 'deg' | 'rad' | 's' | 'count';

/** The allowed error is `abs + rel · |expected|`, in the unit of the quantity. */
export interface Tolerance {
  readonly abs: number;
  readonly rel: number;
}
export const EXACT: Tolerance = Object.freeze({ abs: 0, rel: 0 });

/** Who produced a value. `implementation` is what independence is judged on. */
export interface Source {
  /** For example 'model:exact-rational' or 'product:shared/lens/experience/geometry.ts'. */
  readonly implementation: string;
  readonly version: string;
  /** How the value was obtained: a derivation for a reference, a call for a candidate. */
  readonly method: string;
}

/**
 * pass / fail: decided. unsupported: the operation or input is outside what is
 * covered. inconclusive: covered, but the evidence does not decide it.
 */
export type Status = 'pass' | 'fail' | 'unsupported' | 'inconclusive';

export type Value = number | string | boolean;
export interface Case {
  readonly id: string;
  readonly quantity: string;
  readonly unit: Unit;
  readonly tolerance: Tolerance;
  /** Largest absolute coordinate of the input, in metres: rounding error scales with it. */
  readonly inputScale: number;
  readonly expected: Value;
  readonly reference: Source;
}
export interface Outcome extends Case {
  readonly status: Status;
  readonly observed: Value | null;
  readonly candidate: Source;
  readonly error: number | null;
  readonly allowed: number | null;
  readonly reason: string | null;
}

export function checkTolerance(t: Tolerance): Tolerance {
  if (!(Number.isFinite(t.abs) && Number.isFinite(t.rel) && t.abs >= 0 && t.rel >= 0 && t.rel < 1))
    throw new GeometryError('INVALID_TOLERANCE', `abs ${t.abs}, rel ${t.rel}`);
  return t;
}

/** What a candidate returned: a value with its unit, or an explicit refusal. */
export type Observation = { readonly value: Value; readonly unit: Unit } | { readonly unsupported: string };

export function judge(c: Case, candidate: Source, seen: Observation): Outcome {
  if (candidate.implementation === c.reference.implementation)
    throw new GeometryError('SAME_IMPLEMENTATION', `${c.id}: ${candidate.implementation} cannot be both reference and candidate`);
  checkTolerance(c.tolerance);
  const base = { ...c, candidate, error: null, allowed: null };
  if ('unsupported' in seen) return { ...base, status: 'unsupported', observed: null, reason: seen.unsupported };
  if (seen.unit !== c.unit)
    return { ...base, status: 'fail', observed: seen.value, reason: `unit ${seen.unit}, expected ${c.unit}` };
  if (typeof c.expected !== 'number' || typeof seen.value !== 'number') {
    const same = c.expected === seen.value;
    return { ...base, status: same ? 'pass' : 'fail', observed: seen.value, reason: same ? null : 'values differ' };
  }
  const error = Math.abs(seen.value - c.expected);
  const allowed = c.tolerance.abs + c.tolerance.rel * Math.abs(c.expected);
  // Written so that NaN fails.
  const ok = error <= allowed;
  return { ...base, status: ok ? 'pass' : 'fail', observed: seen.value, error, allowed, reason: ok ? null : 'outside tolerance' };
}

/** Coordinates beyond this are refused: at 10 km a double still resolves about 2 picometres. */
export const MAX_COORDINATE_M = 10_000;
export function checkCoordinates(points: readonly (readonly number[])[], max = MAX_COORDINATE_M): number {
  let scale = 0;
  for (const p of points)
    for (const x of p) {
      if (typeof x !== 'number' || !Number.isFinite(x)) throw new GeometryError('NON_FINITE', `coordinate ${String(x)}`);
      if (Math.abs(x) > max) throw new GeometryError('OUT_OF_BOUNDS', `coordinate ${x} is beyond ±${max}`);
      scale = Math.max(scale, Math.abs(x));
    }
  return scale;
}
