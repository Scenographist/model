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

/** How far from the line where two rooms meet their wall may be drawn, and how thick it can be on either side of that line. */
const BESIDE_M = 0.15, THICK_M = 1;

/**
 * What stays of a wall when a door can be anywhere on the stretch, as convex pieces, or
 * null when the wall is not beside it. The wall is cut into strips across the stretch. A
 * strip next to the line and no more than 1 m deep can hold the door and goes. A deeper one
 * is a wall that meets the stretch and stays, also when both are drawn as one solid.
 */
export function besideDoor(s: Solid, [a, b]: readonly [P2, P2]): readonly (readonly P2[])[] | null {
  if (s.role !== 'wall') return null;
  const l = Math.hypot(b[0] - a[0], b[1] - a[1]), u: P2 = [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
  // [along the stretch, across it]
  const pts = s.outline.map((p): P2 => { const x = p[0] - a[0], y = p[1] - a[1]; return [x * u[0] + y * u[1], y * u[0] - x * u[1]]; }), back = ([x, y]: P2): P2 => [a[0] + x * u[0] - y * u[1], a[1] + x * u[1] + y * u[0]];
  const xs = pts.map((p) => p[0]), lo = Math.min(...xs), hi = Math.max(...xs), cuts = [...xs, ...[0, l].filter((x) => x > lo && x < hi)].sort((x, y) => x - y), kept: (readonly P2[])[] = [];
  let gone = false;
  for (let i = 1; i < cuts.length; i++) {
    const x0 = cuts[i - 1]!, x1 = cuts[i]!, mid = (x0 + x1) / 2;
    // What rounding makes of an edge that runs straight across.
    if (x1 - x0 < 1e-4) continue;
    const edges = pts.flatMap((p, k) => { const q = pts[(k + 1) % pts.length]!, at = (x: number) => p[1] + ((x - p[0]) / (q[0] - p[0])) * (q[1] - p[1]); return (p[0] < mid) !== (q[0] < mid) ? [[at(x0), at(x1), at(mid)] as const] : []; }).sort((p, q) => p[2] - q[2]);
    for (let k = 0; k + 1 < edges.length; k += 2) {
      const [p, q] = [edges[k]!, edges[k + 1]!], low = Math.min(p[0], p[1]), high = Math.max(q[0], q[1]);
      if (mid > 0 && mid < l && low <= BESIDE_M && high >= -BESIDE_M && low >= -THICK_M && high <= THICK_M) gone = true;
      else kept.push([[x0, p[0]], [x1, p[1]], [x1, q[1]], [x0, q[0]]].map((v) => back(v as unknown as P2)));
    }
  }
  return gone ? kept : null;
}
/** The solid without what any of the stretches takes, in pieces with its own id. Itself when nothing goes. */
export const withoutDoors = (s: Solid, stretches: readonly (readonly [P2, P2])[]): readonly Solid[] =>
  stretches.reduce<readonly Solid[]>((parts, at) => parts.flatMap((x) => besideDoor(x, at)?.map((outline) => ({ ...x, outline })) ?? [x]), [s]);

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
