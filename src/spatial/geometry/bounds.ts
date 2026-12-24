/**
 * Bounding volumes and swept collision. Axis-aligned answers are exact.
 * Oriented boxes carry irrational rotations, so their separating-axis gap is a
 * float with a stated error band, inside which the answer is 'inconclusive'.
 *
 * An AABB overlap never proves a collision: it only fails to rule one out.
 */
import { GeometryError, checkCoordinates } from './contract.ts';
import { ONE, Q, ZERO, q3, qmax, qmin, type P3 } from './exact.ts';
import { transform, transpose, type Mat3 } from './frames.ts';

export interface Aabb { readonly min: P3; readonly max: P3 }
export interface Obb { readonly centre: P3; readonly half: P3; readonly rotation: Mat3 }

export function checkAabb(b: Aabb): Aabb {
  checkCoordinates([b.min, b.max]);
  if (b.min.some((x, i) => x > b.max[i as 0]!)) throw new GeometryError('MALFORMED_INPUT', 'box minimum exceeds its maximum');
  return b;
}
export function aabbOf(points: readonly P3[]): Aabb {
  if (!points.length) throw new GeometryError('MALFORMED_INPUT', 'no points to bound');
  checkCoordinates(points);
  const pick = (f: (...xs: number[]) => number) => [0, 1, 2].map((k) => points.reduce((m, p) => f(m, p[k as 0]!), p0(points, k))) as unknown as P3;
  return { min: pick(Math.min), max: pick(Math.max) };
}
const p0 = (points: readonly P3[], k: number) => points[0]![k as 0]!;

export type Overlap = 'disjoint' | 'touch' | 'overlap';
export function aabbOverlap(a: Aabb, b: Aabb): { relation: Overlap; volume: Q } {
  checkAabb(a);
  checkAabb(b);
  let volume = ONE, relation: Overlap = 'overlap';
  for (const k of [0, 1, 2] as const) {
    const e = qmin(Q.of(a.max[k]), Q.of(b.max[k])).sub(qmax(Q.of(a.min[k]), Q.of(b.min[k])));
    if (e.sign() < 0) return { relation: 'disjoint', volume: ZERO };
    if (e.sign() === 0) relation = 'touch';
    volume = volume.mul(e);
  }
  return { relation, volume };
}

/** Eight corners of an oriented box. */
export const obbCorners = (o: Obb): P3[] =>
  [0, 1, 2, 3, 4, 5, 6, 7].map((i) => {
    const r = transform(o.rotation, [i & 1 ? o.half[0] : -o.half[0], i & 2 ? o.half[1] : -o.half[1], i & 4 ? o.half[2] : -o.half[2]]);
    return [r[0] + o.centre[0], r[1] + o.centre[1], r[2] + o.centre[2]];
  });

/** Separation band for oriented boxes: 1e-12 of the coordinates involved, far above rounding. */
export const OBB_BAND = 1e-12;
/**
 * Separating-axis test of two oriented boxes over the 15 candidate axes. `gap`
 * is the largest separation over unit axes: positive proves the boxes apart,
 * negative on all 15 proves they overlap.
 */
export function obbSeparation(a: Obb, b: Obb): { relation: 'disjoint' | 'overlap' | 'inconclusive'; gap: number; axis: P3 } {
  const scale = checkCoordinates([a.centre, b.centre, a.half, b.half]);
  const A = transpose(a.rotation), B = transpose(b.rotation); // rows are the box axes
  const cross = (u: P3, v: P3): P3 => [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  const dot = (u: P3, v: P3) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  const d: P3 = [b.centre[0] - a.centre[0], b.centre[1] - a.centre[1], b.centre[2] - a.centre[2]];
  const axes: P3[] = [...A, ...B, ...A.flatMap((u) => B.map((v) => cross(u, v)))];
  let gap = -Infinity, axis: P3 = [1, 0, 0];
  for (const raw of axes) {
    const l = Math.hypot(...raw);
    // Parallel edges give no axis of their own; the face axes already cover them.
    if (l < 1e-9) continue;
    const u: P3 = [raw[0] / l, raw[1] / l, raw[2] / l];
    const reach = (o: Obb, rows: Mat3) => [0, 1, 2].reduce((n, k) => n + o.half[k as 0]! * Math.abs(dot(rows[k as 0], u)), 0);
    const g = Math.abs(dot(d, u)) - reach(a, A) - reach(b, B);
    if (g > gap) [gap, axis] = [g, u];
  }
  const band = OBB_BAND * Math.max(1, scale);
  return { relation: gap > band ? 'disjoint' : gap < -band ? 'overlap' : 'inconclusive', gap, axis };
}

export interface Impact {
  /** Fraction of the motion at first contact, exact. */
  readonly t: Q;
  /** Contact is grazing: the interiors never meet during the motion. */
  readonly grazing: boolean;
}
/**
 * First contact of a box translating by `motion` with a fixed box, exact.
 * The moving box shrinks to its minimum corner while the fixed one grows by
 * its size (Minkowski difference), leaving a segment against a box. Testing
 * the start and end positions only would miss a thin wall crossed in between.
 */
export function sweptAabb(moving: Aabb, motion: P3, fixed: Aabb): Impact | null {
  checkAabb(moving);
  checkAabb(fixed);
  checkCoordinates([motion]);
  const v = q3(motion);
  let closed: [Q, Q] = [ZERO, ONE], open: [Q, Q] | null = [ZERO, ONE];
  for (const k of [0, 1, 2] as const) {
    const p = Q.of(moving.min[k]);
    const lo = Q.of(fixed.min[k]).sub(Q.of(moving.max[k]).sub(p)), hi = Q.of(fixed.max[k]);
    if (v[k].sign() === 0) {
      if (p.cmp(lo) < 0 || p.cmp(hi) > 0) return null;
      if (p.cmp(lo) === 0 || p.cmp(hi) === 0) open = null;
      continue;
    }
    let t0 = lo.sub(p).div(v[k]), t1 = hi.sub(p).div(v[k]);
    if (t0.cmp(t1) > 0) [t0, t1] = [t1, t0];
    closed = [qmax(closed[0], t0), qmin(closed[1], t1)];
    if (open) open = [qmax(open[0], t0), qmin(open[1], t1)];
  }
  if (closed[0].cmp(closed[1]) > 0) return null;
  return { t: closed[0], grazing: !open || open[0].cmp(open[1]) >= 0 };
}
