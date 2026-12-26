/** Which rooms open onto which. Topology only: a link says nothing about what fits through it. */
import { locate, pointSegmentDistance } from '../geometry/polygon.ts';
import type { P2 } from '../geometry/exact.ts';
import { RouteError, type ClaimResult, type Portal, type RouteScene, type Solid } from './contract.ts';

const byId = <T extends { id: string }>(xs: readonly T[]) => [...xs].sort((a, b) => (a.id < b.id ? -1 : 1));
export const portalWidth = (p: Portal) => Math.hypot(p.jambs[1][0] - p.jambs[0][0], p.jambs[1][1] - p.jambs[0][1]);
export const portalCentre = (p: Portal): P2 => [(p.jambs[0][0] + p.jambs[1][0]) / 2, (p.jambs[0][1] + p.jambs[1][1]) / 2];

/** Rooms holding a point. On a shared boundary that is more than one. */
export function roomsAt(scene: RouteScene, p: P2): string[] {
  const inside = scene.rooms.filter((r) => locate(p, r.outline) !== 'outside').map((r) => r.id).sort();
  if (!inside.length) throw new RouteError('MALFORMED_REQUEST', `(${p.join(', ')}) is in no room`);
  return inside;
}

/** Fewest portals between two sets of rooms, breadth first, ties by portal id. Null when there is no way. */
export function portalChain(portals: readonly Portal[], from: readonly string[], to: readonly string[]): readonly Portal[] | null {
  const seen = new Set(from), queue = from.map((room) => ({ room, via: [] as readonly Portal[] })), links = byId(portals);
  for (let i = 0; i < queue.length; i++) {
    const { room, via } = queue[i]!;
    if (to.includes(room)) return via;
    for (const p of links) {
      const next = p.rooms[0] === room ? p.rooms[1] : p.rooms[1] === room ? p.rooms[0] : null;
      if (next === null || seen.has(next)) continue;
      seen.add(next);
      queue.push({ room: next, via: [...via, p] });
    }
  }
  return null;
}

/** Corners this near to a straight line are on it. Rounded coordinates of a turned room are never exactly straight. */
export const STRAIGHT_M = 1e-3;

/** The whole stretch of wall that two rooms share where this portal is drawn. A door that nobody measured can be anywhere on it. */
export function sharedWall(scene: RouteScene, p: Portal): readonly [P2, P2] {
  // From the room edge that holds the jambs, on over corners in the middle of a straight wall. Its ends are real corners, so a short door does not set the direction.
  const runs = p.rooms.map((id): readonly [P2, P2] => {
    const ring = scene.rooms.find((r) => r.id === id)!.outline, n = ring.length, at = (i: number) => ring[((i % n) + n) % n]!;
    const reach = (i: number) => Math.max(...p.jambs.map((j) => pointSegmentDistance(j, at(i), at(i + 1))));
    let from = ring.reduce((best, _, i) => (reach(i) < reach(best) ? i : best), 0), to = from + 1;
    const straight = (a: number, b: number) => b - a < n && Array.from({ length: b - a - 1 }, (_, k) => at(a + 1 + k)).every((c) => pointSegmentDistance(c, at(a), at(b)) <= STRAIGHT_M);
    while (straight(from, to + 1)) to++;
    while (straight(from - 1, to)) from--;
    return [at(from), at(to)];
  });
  const [a, b] = p.jambs, u: P2 = [b[0] - a[0], b[1] - a[1]], along = (q: P2) => (q[0] - a[0]) * u[0] + (q[1] - a[1]) * u[1];
  const ends = runs.map(([c, d]) => (along(c) < along(d) ? [c, d] as const : [d, c] as const));
  return [ends.map((e) => e[0]).reduce((c, d) => (along(c) >= along(d) ? c : d)), ends.map((e) => e[1]).reduce((c, d) => (along(c) <= along(d) ? c : d))];
}

const crosses = ([a, b]: readonly [P2, P2], [c, d]: readonly [P2, P2]) => { const side = (p: P2, q: P2, r: P2) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])); return side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0; };
export const segmentGap = (s: readonly [P2, P2], t: readonly [P2, P2]) => (crosses(s, t) ? 0 : Math.min(...s.map((p) => pointSegmentDistance(p, ...t)), ...t.map((p) => pointSegmentDistance(p, ...s))));

/**
 * Whether this wall solid stands along the stretch where the door is. All such walls are
 * in doubt, not only the one at a jamb: a wall may be drawn in pieces, or end short of the
 * door. One that only meets the stretch, longer than 1 m across it and at most 1 m along it, stays.
 */
export function alongDoor(s: Solid, stretch: readonly [P2, P2]): boolean {
  if (s.role !== 'wall') return false;
  const gap = s.outline.some((_, i) => segmentGap([s.outline[i]!, s.outline[(i + 1) % s.outline.length]!], stretch) <= 0.25) || locate(stretch[0], s.outline) !== 'outside';
  if (!gap) return false;
  const [a, b] = stretch, l = Math.hypot(b[0] - a[0], b[1] - a[1]), u: P2 = [(b[0] - a[0]) / l, (b[1] - a[1]) / l], size = (f: (p: P2) => number) => Math.max(...s.outline.map(f)) - Math.min(...s.outline.map(f));
  return size((p) => p[0] * u[1] - p[1] * u[0]) <= 1 || size((p) => p[0] * u[0] + p[1] * u[1]) > 1;
}

/** Whether some way that enters no room twice goes through this portal. It picks the doors that a missing chain names, and proves nothing: a way may leave a room and come back. */
export function couldCarry(portals: readonly Portal[], through: Portal, from: readonly string[], to: readonly string[]): boolean {
  let steps = 0;
  const walk = (room: string, seen: ReadonlySet<string>, used: boolean): boolean => {
    // Too many ways to list: say it could, which can only turn a no into an unknown.
    if (++steps > 10_000) return true;
    if (used && to.includes(room)) return true;
    return portals.some((p) => {
      const next = p.rooms[0] === room ? p.rooms[1] : p.rooms[1] === room ? p.rooms[0] : null;
      return next !== null && !seen.has(next) && walk(next, new Set([...seen, next]), used || p === through);
    });
  };
  return from.some((r) => walk(r, new Set([r]), false));
}

export function connectivity(scene: RouteScene, from: P2, to: P2): ClaimResult {
  const a = roomsAt(scene, from), b = roomsAt(scene, to), chain = portalChain(scene.portals, a, b);
  const base = { claim: 'connectivity' as const, unknowns: [], assumptions: ['Only declared portals join rooms. An undeclared gap in a wall is not a way through.'] };
  if (!chain) return { ...base, answer: 'no', witnesses: [{ kind: 'missing-link', ids: [...a, ...b], at: null, clearanceM: null, detail: `no chain of portals joins ${a.join('/')} to ${b.join('/')}` }] };
  return {
    ...base, answer: 'yes',
    witnesses: chain.map((p) => ({ kind: 'portal' as const, ids: [p.id], at: portalCentre(p), clearanceM: null, detail: `${p.rooms.join(' to ')}, ${p.provenance}, ${portalWidth(p).toFixed(3)} m between jambs` })),
  };
}
