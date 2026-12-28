/**
 * The continuous sweep of a disc along a polyline, exact and independent of
 * whatever proposed the path. Squared distances between rational points and
 * segments are rational, so "does it fit" is decided without rounding.
 *
 * The whole of every leg is covered, with a full disc at both ends.
 */
import { Q, ZERO, dotQ, lerp2, q2, sub2, toP2, type P2, type Q2 } from '../geometry/exact.ts';
import { locateQ, pointSegmentDistance, segmentRelation } from '../geometry/polygon.ts';
import { STRAIGHT_M } from './graph.ts';
import { CONTACT_M, type Footprint, type RouteScene, type Solid } from './contract.ts';

/** Something a body cannot pass: a solid, or a room boundary with no opening in it. */
export interface Obstacle {
  readonly id: string;
  /** Three or more points: a filled polygon. Two: a bare segment. */
  readonly points: readonly P2[];
  /** False when a height is unknown, so it might pass over or under. */
  readonly certain: boolean;
}

const split = (a: P2, b: P2, spans: readonly (readonly [P2, P2])[]): (readonly [P2, P2])[] => {
  const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy, l = Math.sqrt(l2);
  const t = (p: P2) => ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2;
  // The part of the edge that the opening covers has to lie on the opening. A short edge says little about the line further on.
  const on = ([p, q]: readonly [P2, P2]) => { const [x, y] = [t(p), t(q)].sort((m, n) => m - n) as [number, number]; return (y - x) * l >= 0.9 * Math.hypot(q[0] - p[0], q[1] - p[1]) && [x, y].every((k) => { const c = Math.min(1, Math.max(0, k)); return pointSegmentDistance([a[0] + c * dx, a[1] + c * dy], p, q) <= STRAIGHT_M; }); };
  const cuts = spans.filter(on).map(([p, q]) => (t(p) < t(q) ? [t(p), p, t(q), q] as const : [t(q), q, t(p), p] as const))
    .filter(([t0, , t1]) => t1 > 0 && t0 < 1).sort((x, y) => x[0] - y[0]);
  const out: (readonly [P2, P2])[] = [];
  let from: P2 | null = a;
  for (const [t0, p, t1, q] of cuts) {
    if (from && t0 > 0 && t0 > t(from)) out.push([from, p]);
    from = t1 >= 1 ? null : q;
    if (!from) break;
  }
  if (from) out.push([from, b]);
  return out;
};

/** Room outlines are solid except across a declared portal: an undeclared gap in a wall is not a way through. */
export function obstacles(scene: RouteScene, f: Footprint): Obstacle[] {
  const out: Obstacle[] = scene.solids.flatMap((s) => {
    const c = blocks(s, f);
    return c === false ? [] : [{ id: s.id, points: s.outline, certain: c === true }];
  });
  for (const r of scene.rooms) {
    const spans = scene.portals.filter((p) => p.rooms.includes(r.id)).map((p) => p.jambs);
    r.outline.forEach((a, i) => {
      for (const s of split(a, r.outline[(i + 1) % r.outline.length]!, spans)) out.push({ id: `boundary:${r.id}`, points: s, certain: true });
    });
  }
  return out;
}
/** true: in the way. false: certainly above the body. null: cannot tell. */
function blocks(s: Solid, f: Footprint): boolean | null {
  // A floor or a carpet: the body stands on 0.
  if (s.top !== null && s.top <= 0) return false;
  if (s.base === null) return s.role === 'wall' ? true : null;
  if (s.base <= 0) return true;
  return f.heightM === null ? null : s.base < f.heightM;
}

interface Near { readonly d2: Q; readonly on: Q2 }
function pointToSegment(p: Q2, a: Q2, b: Q2): Near {
  const ab = sub2(b, a), l2 = dotQ(ab, ab);
  let t = l2.sign() === 0 ? ZERO : dotQ(sub2(p, a), ab).div(l2);
  t = t.sign() < 0 ? ZERO : t.cmp(new Q(1n)) > 0 ? new Q(1n) : t;
  const on = lerp2(a, b, t), d = sub2(p, on);
  return { d2: dotQ(d, d), on };
}
/** Smallest squared distance from leg ab to an obstacle, and the point of the leg where it occurs. */
function legToObstacle(a: Q2, b: Q2, ring: readonly Q2[]): { d2: Q; at: Q2 } {
  if (ring.length > 2) for (const p of [a, b]) if (locateQ(p, ring) !== 'outside') return { d2: ZERO, at: p };
  let best: { d2: Q; at: Q2 } | null = null;
  const take = (d2: Q, at: Q2) => { if (!best || d2.cmp(best.d2) < 0) best = { d2, at }; };
  const n = ring.length > 2 ? ring.length : 1;
  for (let i = 0; i < n; i++) {
    const c = ring[i]!, d = ring[(i + 1) % ring.length]!;
    if (segmentRelation(a, b, c, d) !== 'disjoint') {
      const r = sub2(b, a), s = sub2(d, c), den = r[0].mul(s[1]).sub(r[1].mul(s[0])), ca = sub2(c, a);
      // Parallel contact: any shared point will do, and one of the ends is shared.
      const at = den.sign() === 0 ? [a, b, c, d].find((p) => pointToSegment(p, a, b).d2.sign() === 0 && pointToSegment(p, c, d).d2.sign() === 0)! : lerp2(a, b, ca[0].mul(s[1]).sub(ca[1].mul(s[0])).div(den));
      return { d2: ZERO, at };
    }
    for (const p of [a, b]) take(pointToSegment(p, c, d).d2, p);
    for (const p of [c, d]) { const near = pointToSegment(p, a, b); take(near.d2, near.on); }
  }
  return best!;
}

export interface Contact {
  readonly id: string;
  /** Free distance between the body, margin excluded, and the obstacle. */
  readonly clearanceM: number;
  readonly at: P2;
  readonly leg: number;
  readonly certain: boolean;
}
export interface Sweep {
  /** clear: fits with the margin. blocked: does not. contact: touches exactly. uncertain: blocked only by solids of unknown height. */
  readonly result: 'clear' | 'blocked' | 'contact' | 'uncertain';
  /** The tightest obstacle, whatever the result. Null in open space. */
  readonly bottleneck: Contact | null;
  /** Every obstacle closer than required, tightest first, then by id. */
  readonly blockers: readonly Contact[];
}
export function sweep(path: readonly P2[], f: Footprint, around: readonly Obstacle[]): Sweep {
  const legs = path.map(q2), radius = f.diameterM / 2;
  const nearest = new Map<string, Contact>();
  for (const o of around) {
    const ring = o.points.map(q2);
    for (let i = 0; i < Math.max(1, legs.length - 1); i++) {
      const hit = legToObstacle(legs[i]!, legs[i + 1] ?? legs[i]!, ring);
      const clearanceM = Math.sqrt(hit.d2.toNumber()) - radius, old = nearest.get(o.id);
      if (!old || clearanceM < old.clearanceM) nearest.set(o.id, { id: o.id, clearanceM, at: toP2(hit.at), leg: i, certain: o.certain });
    }
  }
  const all = [...nearest.values()].sort((a, b) => a.clearanceM - b.clearanceM || (a.id < b.id ? -1 : 1));
  const blockers = all.filter((c) => c.clearanceM < f.marginM - CONTACT_M || (f.marginM === 0 && c.clearanceM <= CONTACT_M));
  const sure = blockers.filter((c) => c.certain);
  const result = sure.some((c) => c.clearanceM < f.marginM - CONTACT_M) ? 'blocked' : blockers.length === 0 ? 'clear' : sure.length ? 'contact' : 'uncertain';
  return { result, bottleneck: all[0] ?? null, blockers };
}
