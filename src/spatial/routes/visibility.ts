/**
 * Can an eye see a target? Each line of sight is cut against every solid as an
 * upright prism in exact arithmetic. What the camera frames is a different
 * question, answered in framing.ts.
 */
import { ONE, Q, ZERO, cross2, lerp2, orient2, q2, sub2, toP3, type P2, type P3, type Q2, type Q3 } from '../geometry/exact.ts';
import { locateQ, pointSegmentDistance } from '../geometry/polygon.ts';
import { checkCoordinates } from '../geometry/contract.ts';
import { besideDoor, sharedWall, withoutDoors } from './graph.ts';
import { RouteError, type ClaimResult, type RouteScene, type Solid, type Unknown, type Witness } from './contract.ts';

export interface Sight {
  /** [x, y, z], y up. Use null when the observer height is unknown. */
  readonly eye: readonly [x: number, y: number | null, z: number];
  /** The solid looked at, which never hides itself, and the points of it that must be seen. */
  readonly target: { readonly id: string; readonly points: readonly P3[] };
}
const q3y = (p: P3): Q3 => [Q.of(p[0]), Q.of(p[1]), Q.of(p[2])];
type Hit = { readonly kind: 'through' | 'graze'; readonly at: P3 } | null;

/** Where, if anywhere, the open segment passes through the prism. Touching a face or edge is a graze. */
export function segmentThroughPrism(a: P3, b: P3, outline: readonly P2[], base: number, top: number): Hit {
  const A = q3y(a), B = q3y(b), p: Q2 = [A[0], A[2]], q: Q2 = [B[0], B[2]], ring = outline.map(q2), d = sub2(q, p), dy = B[1].sub(A[1]);
  const lo = Number.isFinite(base) ? Q.of(base) : null, hi = Number.isFinite(top) ? Q.of(top) : null;
  const cuts: Q[] = [ZERO, ONE];
  const add = (t: Q) => { if (t.sign() > 0 && t.cmp(ONE) < 0) cuts.push(t); };
  ring.forEach((c, i) => {
    const e = sub2(ring[(i + 1) % ring.length]!, c), den = cross2(d, e), ca = sub2(c, p);
    if (den.sign() !== 0) add(cross2(ca, e).div(den));
    // Along an edge line: its corner is a cut as well.
    else if (d[0].sign() !== 0) add(ca[0].div(d[0]));
    else if (d[1].sign() !== 0) add(ca[1].div(d[1]));
  });
  if (dy.sign() !== 0) for (const y of [lo, hi]) if (y) add(y.sub(A[1]).div(dy));
  cuts.sort((x, y) => x.cmp(y));
  const point = (t: Q): P3 => { const h = lerp2(p, q, t); return toP3([h[0], A[1].add(dy.mul(t)), h[1]]); };
  const where = (t: Q): 'inside' | 'boundary' | 'outside' => {
    const plan = locateQ(lerp2(p, q, t), ring), y = A[1].add(dy.mul(t));
    if (plan === 'outside' || (lo && y.cmp(lo) < 0) || (hi && y.cmp(hi) > 0)) return 'outside';
    return plan === 'inside' && (!lo || y.cmp(lo) > 0) && (!hi || y.cmp(hi) < 0) ? 'inside' : 'boundary';
  };
  let graze: Q | null = null;
  const half = Q.of(0.5);
  for (let i = 0; i < cuts.length; i++) {
    if (!graze && where(cuts[i]!) === 'boundary') graze = cuts[i]!;
    const next = cuts[i + 1];
    if (!next || next.eq(cuts[i]!)) continue;
    const w = where(cuts[i]!.add(next).mul(half));
    if (w === 'inside') return { kind: 'through', at: point(cuts[i]!) };
    if (w === 'boundary' && !graze) graze = cuts[i]!;
  }
  return graze ? { kind: 'graze', at: point(graze) } : null;
}
/** An eye or a target this near to a line or a face is on it. Turned and rounded coordinates never are exactly. */
const NEAR_M = 1e-5;
const extent = (s: Solid) => [s.base ?? -Infinity, s.top ?? Infinity] as const;

export function visibility(scene: RouteScene, { eye: [x, y, z], target }: Sight): ClaimResult {
  const base = {
    claim: 'visibility' as const,
    assumptions: [
      'Straight lines of sight from one eye point. Lighting, contrast, distance and attention are not considered.',
      'Openings are clear to full height. A header must be modelled as a solid.',
      ...scene.solids.filter((s) => s.opaque === false).map((s) => `${s.id} is seen through.`),
    ],
  };
  if (y === null) {
    checkCoordinates([[x, z], ...target.points]);
    return { ...base, answer: 'unknown', witnesses: [], unknowns: [{ code: 'UNKNOWN_HEIGHT', subject: 'observer', detail: 'the observer height was not supplied' }] };
  }
  const eye: P3 = [x, y, z];
  checkCoordinates([eye, ...target.points]);
  const solid = scene.solids.find((s) => s.id === target.id);
  if (!solid || !target.points.length)
    return { ...base, answer: 'unknown', witnesses: [], unknowns: [{ code: 'MISSING_TARGET', subject: target.id, detail: target.points.length ? 'not in this revision of the scene' : 'no target points were given' }] };
  // Seeing a point beside the target is not seeing the target.
  const off = target.points.findIndex((p) => {
    const q: P2 = [p[0], p[2]], near = locateQ(q2(q), solid.outline.map(q2)) !== 'outside' || solid.outline.some((a, i) => pointSegmentDistance(q, a, solid.outline[(i + 1) % solid.outline.length]!) <= NEAR_M);
    return !near || (solid.base !== null && p[1] < solid.base - NEAR_M) || (solid.top !== null && p[1] > solid.top + NEAR_M);
  });
  if (off >= 0) return { ...base, answer: 'unknown', witnesses: [], unknowns: [{ code: 'MISSING_TARGET', subject: target.id, detail: `point ${off + 1} is not on it` }] };
  if (target.points.some((p) => p.every((v, i) => v === eye[i]))) throw new RouteError('MALFORMED_REQUEST', 'the eye is on the target point');
  const witnesses: Witness[] = [], unknowns = new Map<string, Unknown>();
  let seen = 0, hidden = 0;
  const stretches = scene.portals.filter((p) => p.provenance === 'unknown').map((p) => ({ id: p.id, at: sharedWall(scene, p) }));
  target.points.forEach((point, n) => {
    const doubt: Unknown[] = [], walls: Witness[] = [], length = Math.hypot(...point.map((v, i) => v - eye[i]!));
    for (const s of scene.solids) {
      if (s.id === target.id || s.opaque === false) continue;
      const hit = segmentThroughPrism(eye, point, s.outline, ...extent(s));
      if (!hit) continue;
      // A part of the wall where the door cannot be hides whatever the door is like.
      const door = stretches.find(({ at }) => besideDoor(s, at)), sure = door && withoutDoors(s, stretches.map((x) => x.at)).some((x) => segmentThroughPrism(eye, point, x.outline, ...extent(s))?.kind === 'through');
      if (door && !sure) doubt.push({ code: 'UNMEASURED_PORTAL', subject: door.id, detail: `it can be anywhere along ${s.id}, and its width was never measured or authored` });
      else if (s.base === null || s.top === null) doubt.push({ code: 'UNKNOWN_HEIGHT', subject: s.id, detail: 'in the line of sight in plan' });
      else if (s.opaque === null) doubt.push({ code: 'UNKNOWN_OPACITY', subject: s.id, detail: 'in the line of sight' });
      else if (hit.kind === 'graze') doubt.push({ code: 'GRAZING_RAY', subject: s.id, detail: 'the line of sight touches it without passing through' });
      else walls.push({ kind: 'occluder', ids: [s.id], at: hit.at, clearanceM: null, detail: `hides point ${n + 1}, ${Math.hypot(...hit.at.map((v, i) => v - eye[i]!)).toFixed(3)} m along a ${length.toFixed(3)} m line` });
    }
    if (!walls.length) doubt.push(...undrawnWalls(scene, eye, point));
    if (walls.length) { hidden++; witnesses.push(...walls); } else if (doubt.length) for (const u of doubt) unknowns.set(`${u.code}:${u.subject}`, u); else seen++;
  });
  const total = target.points.length;
  const answer = seen === total ? 'yes' : hidden === total ? 'no' : seen && hidden ? 'partial' : 'unknown';
  return { ...base, answer, witnesses, unknowns: [...unknowns.values()] };
}

/** Room boundaries the line crosses where no wall is drawn, outside every door or through one that nobody measured. */
function undrawnWalls(scene: RouteScene, eye: P3, to: P3): Unknown[] {
  const a: P2 = [eye[0], eye[2]], b: P2 = [to[0], to[2]], out = new Map<string, Unknown>();
  for (const r of scene.rooms) r.outline.forEach((c, i) => {
    const d = r.outline[(i + 1) % r.outline.length]!, e: P2 = [d[0] - c[0], d[1] - c[1]], u: P2 = [b[0] - a[0], b[1] - a[1]], den = u[0] * e[1] - u[1] * e[0];
    if (den === 0) return;
    const end = NEAR_M / Math.hypot(...u), t = ((c[0] - a[0]) * e[1] - (c[1] - a[1]) * e[0]) / den;
    if (t <= end || t >= 1 - end) return;
    // Exact, so that a line through a corner crosses one of its two edges.
    if (orient2(q2(a), q2(b), q2(c)) === orient2(q2(a), q2(b), q2(d))) return;
    const x: P2 = [a[0] + t * u[0], a[1] + t * u[1]];
    // On the opening itself, not only near its middle: another wall can pass close to a door.
    const doors = scene.portals.filter((p) => p.rooms.includes(r.id) && pointSegmentDistance(x, ...p.jambs) <= 1e-6), vague = doors.find((p) => p.provenance === 'unknown');
    if (doors.length && !vague) return;
    // A drawn wall there already gave its answer: over it, through it or against it. A bench or the target says nothing about the wall.
    if (scene.solids.some((s) => s.role === 'wall' && locateQ(q2(x), s.outline.map(q2)) !== 'outside')) return;
    const subject = vague ? vague.id : `boundary:${r.id}`;
    out.set(subject, vague ? { code: 'UNMEASURED_PORTAL', subject, detail: 'the line goes through it, and its width was never measured or authored' } : { code: 'UNKNOWN_HEIGHT', subject, detail: 'the line crosses a room boundary where no wall is drawn' });
  });
  return [...out.values()].sort((p, q) => (p.subject < q.subject ? -1 : 1));
}
