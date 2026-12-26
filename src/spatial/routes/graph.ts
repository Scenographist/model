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

/** The whole stretch of wall that two rooms share where this portal is drawn. A door that nobody measured can be anywhere on it. */
export function sharedWall(scene: RouteScene, p: Portal): readonly [P2, P2] {
  const [a, b] = p.jambs, w = portalWidth(p), u: P2 = [(b[0] - a[0]) / w, (b[1] - a[1]) / w];
  const along = (q: P2) => (q[0] - a[0]) * u[0] + (q[1] - a[1]) * u[1], off = (q: P2) => Math.abs((q[0] - a[0]) * u[1] - (q[1] - a[1]) * u[0]);
  const spans = p.rooms.map((id) => {
    const ring = scene.rooms.find((r) => r.id === id)!.outline, edges = ring.flatMap((c, i) => { const d = ring[(i + 1) % ring.length]!; return off(c) <= 1e-6 && off(d) <= 1e-6 ? [[Math.min(along(c), along(d)), Math.max(along(c), along(d))] as const] : []; });
    let lo = 0, hi = w;
    // An outline may have corners in the middle of a straight wall.
    for (let grown = true; grown;) { grown = false; for (const [x, y] of edges) if (x <= hi + 1e-6 && y >= lo - 1e-6 && (x < lo || y > hi)) { lo = Math.min(lo, x); hi = Math.max(hi, y); grown = true; } }
    return [lo, hi] as const;
  });
  const lo = Math.max(...spans.map((s) => s[0])), hi = Math.min(...spans.map((s) => s[1]));
  return [[a[0] + u[0] * lo, a[1] + u[1] * lo], [a[0] + u[0] * hi, a[1] + u[1] * hi]];
}

/** The unmeasured door that this wall ends at. Such a wall is what draws the door, so where it ends is not known either. */
export const vagueEnd = (scene: RouteScene, s: Solid): Portal | undefined =>
  s.role !== 'wall' ? undefined : scene.portals.find((p) => p.provenance === 'unknown' && p.jambs.some((j) => locate(j, s.outline) !== 'outside' || s.outline.some((a, i) => pointSegmentDistance(j, a, s.outline[(i + 1) % s.outline.length]!) <= 1e-6)));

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
