/**
 * Exact plan-polygon reference: orientation, simplicity, containment,
 * intersection area and offset area.
 *
 * Intersection area uses no Boolean kernel. A simple polygon is the signed sum
 * of the triangles fanned from its first vertex: the indicator functions add
 * up to 1 inside and 0 outside, almost everywhere. So
 *   area(P ∩ Q) = Σᵢ Σⱼ sᵢ·tⱼ·area(Pᵢ ∩ Qⱼ)
 * and each term clips one triangle by the three half-planes of another. This
 * holds for concave polygons and needs no special case for shared edges.
 */
import { GeometryError } from './contract.ts';
import { Q, ZERO, cross2, eq2, lerp2, orient2, q2, qmax, qmin, sub2, type P2, type Q2 } from './exact.ts';

export type Polygon = readonly P2[];
const at = <T>(xs: readonly T[], i: number): T => xs[((i % xs.length) + xs.length) % xs.length]!;
const exact = (p: Polygon) => p.map(q2);

/** Exact shoelace area: positive anticlockwise, negative clockwise. */
export function signedAreaQ(p: readonly Q2[]): Q {
  let sum = ZERO;
  for (let i = 1; i + 1 < p.length; i++) sum = sum.add(cross2(sub2(p[i]!, p[0]!), sub2(p[i + 1]!, p[0]!)));
  return sum.div(new Q(2n));
}
export const signedArea = (p: Polygon) => signedAreaQ(exact(p));

export function onSegment2(p: Q2, a: Q2, b: Q2): boolean {
  if (orient2(a, b, p) !== 0) return false;
  return [0, 1].every((k) => {
    const i = k as 0 | 1;
    return p[i].cmp(qmin(a[i], b[i])) >= 0 && p[i].cmp(qmax(a[i], b[i])) <= 0;
  });
}

export type SegmentRelation = 'disjoint' | 'touch' | 'overlap' | 'crossing';
/** Closed segments. 'touch' is one shared point that ends at least one of them. */
export function segmentRelation(a: Q2, b: Q2, c: Q2, d: Q2): SegmentRelation {
  const o1 = orient2(a, b, c), o2 = orient2(a, b, d), o3 = orient2(c, d, a), o4 = orient2(c, d, b);
  if (o1 * o2 < 0 && o3 * o4 < 0) return 'crossing';
  const shared: Q2[] = [];
  for (const [p, u, v] of [[a, c, d], [b, c, d], [c, a, b], [d, a, b]] as const)
    if (onSegment2(p, u, v) && !shared.some((s) => eq2(s, p))) shared.push(p);
  return shared.length === 0 ? 'disjoint' : shared.length === 1 ? 'touch' : 'overlap';
}

export type Defect = 'too-few-vertices' | 'repeated-vertex' | 'zero-area' | 'spike' | 'self-intersection' | 'self-touch';
/** Why a ring is not a simple polygon, or null when it is one. */
export function polygonDefect(p: Polygon): Defect | null {
  if (p.length < 3) return 'too-few-vertices';
  const v = exact(p), n = v.length;
  for (let i = 0; i < n; i++) if (eq2(at(v, i), at(v, i + 1))) return 'repeated-vertex';
  for (let i = 0; i < n; i++) {
    const a = at(v, i - 1), b = at(v, i), c = at(v, i + 1);
    if (orient2(a, b, c) === 0 && (onSegment2(c, a, b) || onSegment2(a, b, c))) return 'spike';
  }
  for (let i = 0; i < n; i++)
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const r = segmentRelation(at(v, i), at(v, i + 1), at(v, j), at(v, j + 1));
      if (r === 'crossing' || r === 'overlap') return 'self-intersection';
      if (r === 'touch') return 'self-touch';
    }
  return signedAreaQ(v).sign() === 0 ? 'zero-area' : null;
}
export function requireSimple(p: Polygon, what = 'polygon'): void {
  const d = polygonDefect(p);
  if (d) throw new GeometryError('MALFORMED_INPUT', `${what} is not simple: ${d}`);
}

export type Location = 'inside' | 'boundary' | 'outside';
/** Even-odd crossing count of the ray towards +x, with exact crossings. */
export const locate = (point: P2, polygon: Polygon): Location => locateQ(q2(point), exact(polygon));
export function locateQ(p: Q2, v: readonly Q2[]): Location {
  let inside = false;
  for (let i = 0; i < v.length; i++) {
    const a = at(v, i), b = at(v, i + 1);
    if (onSegment2(p, a, b)) return 'boundary';
    // Half-open in y, so a vertex on the ray is counted once.
    if (a[1].cmp(p[1]) > 0 !== b[1].cmp(p[1]) > 0) {
      const up = b[1].cmp(a[1]) > 0;
      if (orient2(a, b, p) === (up ? 1 : -1)) inside = !inside;
    }
  }
  return inside ? 'inside' : 'outside';
}

/** Part of a convex ring on the left of, or on, the line a → b. */
export function clipLeft(ring: readonly Q2[], a: Q2, b: Q2): Q2[] {
  const d = sub2(b, a), out: Q2[] = [];
  const side = ring.map((p) => cross2(d, sub2(p, a)));
  ring.forEach((p, i) => {
    const s = side[i]!, t = at(side, i + 1);
    if (s.sign() >= 0) out.push(p);
    if (s.sign() * t.sign() < 0) out.push(lerp2(p, at(ring, i + 1), s.div(s.sub(t))));
  });
  return out;
}

const fan = (v: readonly Q2[]) => {
  const out: { sign: 1 | -1; t: Q2[] }[] = [];
  for (let i = 1; i + 1 < v.length; i++) {
    const [a, b, c] = [v[0]!, v[i]!, v[i + 1]!], s = orient2(a, b, c);
    if (s) out.push({ sign: s, t: s > 0 ? [a, b, c] : [a, c, b] });
  }
  return out;
};
/** Exact area of the intersection of two simple polygons, of either winding. */
export function intersectionAreaQ(p: Polygon, q: Polygon): Q {
  requireSimple(p);
  requireSimple(q);
  const [A, B] = [exact(p), exact(q)].map((v) => fan(signedAreaQ(v).sign() < 0 ? [...v].reverse() : v)) as [ReturnType<typeof fan>, ReturnType<typeof fan>];
  let sum = ZERO;
  for (const a of A)
    for (const b of B) {
      let r = a.t;
      for (let i = 0; i < 3 && r.length > 2; i++) r = clipLeft(r, b.t[i]!, at(b.t, i + 1));
      if (r.length > 2) {
        const area = signedAreaQ(r);
        sum = a.sign === b.sign ? sum.add(area) : sum.sub(area);
      }
    }
  return sum;
}
export const unionAreaQ = (p: Polygon, q: Polygon) => signedArea(p).abs().add(signedArea(q).abs()).sub(intersectionAreaQ(p, q));

export type Containment = 'inside' | 'touching-inside' | 'overlapping' | 'touching-outside' | 'disjoint';
/** Relation of p to q, decided by exact areas and exact boundary contact. */
export function containment(p: Polygon, q: Polygon): Containment {
  const inter = intersectionAreaQ(p, q);
  const a = exact(p), b = exact(q);
  const contact = a.some((u, i) => b.some((v, j) => segmentRelation(u, at(a, i + 1), v, at(b, j + 1)) !== 'disjoint'));
  if (inter.sign() === 0) return contact ? 'touching-outside' : 'disjoint';
  if (inter.eq(signedArea(p).abs())) return contact ? 'touching-inside' : 'inside';
  return 'overlapping';
}

export function isConvex(p: Polygon): boolean {
  if (polygonDefect(p)) return false;
  const v = exact(p), turns = v.map((_, i) => orient2(at(v, i - 1), at(v, i), at(v, i + 1)));
  return !(turns.includes(1) && turns.includes(-1));
}

export const perimeter = (p: Polygon) =>
  p.reduce((n, a, i) => n + Math.hypot(at(p, i + 1)[0] - a[0], at(p, i + 1)[1] - a[1]), 0);

/**
 * Area of a convex polygon grown by r with round joins: A + P·r + π·r²
 * (Steiner). Concave input is refused: its outward offset can close on itself
 * and the formula no longer holds.
 */
export function roundOffsetArea(p: Polygon, r: number): number {
  if (!(r >= 0 && Number.isFinite(r))) throw new GeometryError('MALFORMED_INPUT', 'offset must be finite and not negative');
  if (!isConvex(p)) throw new GeometryError('MALFORMED_INPUT', 'the Steiner reference needs a convex polygon');
  return signedArea(p).abs().toNumber() + perimeter(p) * r + Math.PI * r * r;
}

/** Exact area of a w × d rectangle inset by r on every side; 0 once it vanishes. */
export function rectangleInsetArea(w: Q, d: Q, r: Q): Q {
  const two = new Q(2n), a = w.sub(r.mul(two)), b = d.sub(r.mul(two));
  return a.sign() <= 0 || b.sign() <= 0 ? ZERO : a.mul(b);
}

export function pointSegmentDistance(p: P2, a: P2, b: P2): number {
  const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.min(1, Math.max(0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}

/**
 * Check a candidate round offset vertex by vertex, for any simple source:
 * every vertex must lie outside the source at distance r from it. Returns the
 * largest deviation, or null when a vertex fell inside.
 */
export function offsetDeviation(source: Polygon, r: number, candidate: Polygon): number | null {
  requireSimple(source, 'source');
  let worst = 0;
  for (const v of candidate) {
    if (locate(v, source) !== 'outside') return null;
    const d = Math.min(...source.map((a, i) => pointSegmentDistance(v, a, at(source, i + 1))));
    worst = Math.max(worst, Math.abs(d - r));
  }
  return worst;
}
