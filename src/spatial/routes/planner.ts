/**
 * Finds a way for the body, or proves there is none.
 *
 * Yes: a float search proposes a polyline and the exact sweep accepts it. The
 * search is never believed on its own.
 *
 * No: let c(p) be the distance from p to the nearest obstacle. c changes by at
 * most |p - q| between two points. Every point of a path lies within h·√2/2 of
 * the centre of its grid cell, so a path with c ≥ r passes only through cells
 * with c(centre) ≥ r - h·√2/2. If the best chain of neighbouring cells has a
 * cell below that, no such path exists.
 *
 * Neither: the grid is refined to a budget and then the answer is unknown.
 */
import type { P2 } from '../geometry/exact.ts';
import { pointSegmentDistance } from '../geometry/polygon.ts';
import { type Footprint, type RouteScene } from './contract.ts';
import { portalCentre } from './graph.ts';
import { sweep, type Obstacle, type Sweep } from './sweep.ts';

const HALF_DIAGONAL = Math.SQRT1_2;
/** Room for rounding in float distances: it can only weaken a claim, never create one. */
const SLACK = 1e-9;
export const MAX_CELLS = 300_000;

interface Shape { readonly id: string; readonly pts: readonly P2[]; readonly box: readonly [number, number, number, number] }
const shape = (o: Obstacle): Shape => {
  const x = o.points.map((p) => p[0]), z = o.points.map((p) => p[1]);
  return { id: o.id, pts: o.points, box: [Math.min(...x), Math.min(...z), Math.max(...x), Math.max(...z)] };
};
function inside(p: P2, r: readonly P2[]): boolean {
  let odd = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const a = r[i]!, b = r[j]!;
    if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) odd = !odd;
  }
  return odd;
}
function distance(p: P2, s: Shape): number {
  if (s.pts.length === 2) return pointSegmentDistance(p, s.pts[0]!, s.pts[1]!);
  if (inside(p, s.pts)) return 0;
  let d = Infinity;
  for (let i = 0; i < s.pts.length; i++) d = Math.min(d, pointSegmentDistance(p, s.pts[i]!, s.pts[(i + 1) % s.pts.length]!));
  return d;
}
/** Distance to the nearest shape, or `cap` when everything is at least that far. */
function clearance(p: P2, shapes: readonly Shape[], cap: number): number {
  let d = cap;
  for (const s of shapes) {
    const [x0, z0, x1, z1] = s.box, dx = Math.max(x0 - p[0], 0, p[0] - x1), dz = Math.max(z0 - p[1], 0, p[1] - z1);
    if (dx * dx + dz * dz < d * d) d = Math.min(d, distance(p, s));
  }
  return d;
}
const crosses = (a: P2, b: P2, c: P2, d: P2) => {
  const o = (p: P2, q: P2, r: P2) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  return o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0;
};
function legClear(a: P2, b: P2, shapes: readonly Shape[], r: number): boolean {
  for (const s of shapes) {
    const [x0, z0, x1, z1] = s.box;
    if (Math.max(a[0], b[0]) < x0 - r || Math.min(a[0], b[0]) > x1 + r || Math.max(a[1], b[1]) < z0 - r || Math.min(a[1], b[1]) > z1 + r) continue;
    if (distance(a, s) < r - SLACK || distance(b, s) < r - SLACK) return false;
    for (let i = 0; i < (s.pts.length === 2 ? 1 : s.pts.length); i++) {
      const c = s.pts[i]!, d = s.pts[(i + 1) % s.pts.length]!;
      if (crosses(a, b, c, d) || pointSegmentDistance(c, a, b) < r - SLACK) return false;
    }
    if (s.pts.length === 2 && pointSegmentDistance(s.pts[1]!, a, b) < r - SLACK) return false;
  }
  return true;
}

interface Node { readonly at: P2; readonly key: string; /** Portal centres join only their own approach points, so a door is crossed square and centred. */ readonly only?: string }
/** Shortest chain of legs that keep the body clear. Ties go to the lower key. */
function shortest(nodes: readonly Node[], shapes: readonly Shape[], r: number): P2[] | null {
  const n = nodes.length, dist = new Float64Array(n).fill(Infinity), from = new Int32Array(n).fill(-1), done = new Uint8Array(n);
  const len = (i: number, j: number) => Math.hypot(nodes[i]!.at[0] - nodes[j]!.at[0], nodes[i]!.at[1] - nodes[j]!.at[1]);
  dist[0] = 0;
  for (;;) {
    let u = -1;
    for (let i = 0; i < n; i++) if (!done[i] && dist[i]! < Infinity && (u < 0 || dist[i]! + len(i, 1) < dist[u]! + len(u, 1) - 1e-12)) u = i;
    if (u < 0) return null;
    if (u === 1) break;
    done[u] = 1;
    for (let v = 0; v < n; v++) {
      if (done[v] || (nodes[u]!.only ?? nodes[v]!.only) !== undefined && !(nodes[u]!.key.startsWith(nodes[v]!.only ?? '\0') || nodes[v]!.key.startsWith(nodes[u]!.only ?? '\0'))) continue;
      const d = dist[u]! + len(u, v);
      if (d < dist[v]! - 1e-12 && legClear(nodes[u]!.at, nodes[v]!.at, shapes, r)) { dist[v] = d; from[v] = u; }
    }
  }
  const path: P2[] = [];
  for (let i = 1; i >= 0; i = from[i]!) path.push(nodes[i]!.at);
  return path.reverse();
}

/** Square-on approach points for each portal, and then the corners the body can turn round. */
function proposals(scene: RouteScene, from: P2, to: P2, shapes: readonly Shape[], r: number): P2[] | null {
  const ends: Node[] = [{ at: from, key: 'a' }, { at: to, key: 'b' }];
  const doors: Node[] = [...scene.portals].sort((a, b) => (a.id < b.id ? -1 : 1)).flatMap((p) => {
    const [a, b] = p.jambs, w = Math.hypot(b[0] - a[0], b[1] - a[1]), n: P2 = [-(b[1] - a[1]) / w, (b[0] - a[0]) / w], c = portalCentre(p);
    return [{ at: c, key: `p:${p.id}:c`, only: `p:${p.id}:` }, ...[-2, -1.01, 1.01, 2].map((k): Node => ({ at: [c[0] + n[0] * k * r, c[1] + n[1] * k * r], key: `p:${p.id}:${k}` }))];
  });
  const free = (xs: Node[]) => xs.filter((x) => clearance(x.at, shapes, 2 * r) >= r - SLACK);
  // Far approaches first: turning close to a door costs clearance at its corners.
  for (const set of [doors.filter((d) => !d.key.includes('1.01')), doors]) {
    const centred = shortest([...ends, ...free(set)], shapes, r);
    if (centred) return centred;
  }
  // The octagon round a corner touches the circle of radius r from outside.
  const reach = r / Math.cos(Math.PI / 8) + 1e-6, seen = new Set<string>(), corners: Node[] = [];
  for (const s of shapes) for (const p of s.pts) for (let k = 0; k < 8; k++) {
    const a = ((k + 0.5) * Math.PI) / 4, at: P2 = [p[0] + reach * Math.cos(a), p[1] + reach * Math.sin(a)], key = `c:${at[0].toFixed(9)},${at[1].toFixed(9)}`;
    if (!seen.has(key)) { seen.add(key); corners.push({ at, key }); }
  }
  return shortest([...ends, ...free([...doors.map(({ at, key }) => ({ at, key })), ...corners])], shapes, r);
}

interface Widest { /** Least clearance along the best chain of cells. */ readonly value: number; readonly at: P2; readonly chain: P2[]; readonly h: number }
/** The chain of neighbouring cells whose tightest cell is as open as possible. */
function widest(from: P2, to: P2, shapes: readonly Shape[], h: number, cap: number, box: readonly [number, number, number, number]): Widest {
  const nx = Math.ceil((box[2] - box[0]) / h), nz = Math.ceil((box[3] - box[1]) / h), n = nx * nz;
  const cell = (p: P2) => Math.min(nx - 1, Math.max(0, Math.floor((p[0] - box[0]) / h))) + nx * Math.min(nz - 1, Math.max(0, Math.floor((p[1] - box[1]) / h)));
  const centre = (i: number): P2 => [box[0] + ((i % nx) + 0.5) * h, box[1] + (Math.floor(i / nx) + 0.5) * h];
  const best = new Float64Array(n).fill(-1), via = new Int32Array(n).fill(-1), done = new Uint8Array(n), own = new Float64Array(n).fill(-1);
  const at = (i: number) => (own[i]! >= 0 ? own[i]! : (own[i] = clearance(centre(i), shapes, cap)));
  const heap: number[] = [], over = (a: number, b: number) => best[a]! > best[b]! || (best[a] === best[b] && a < b);
  const push = (x: number) => { let i = heap.push(x) - 1; while (i) { const p = (i - 1) >> 1; if (!over(heap[i]!, heap[p]!)) break; [heap[i], heap[p]] = [heap[p]!, heap[i]!]; i = p; } };
  const pop = () => {
    const top = heap[0]!, last = heap.pop()!;
    if (heap.length) { heap[0] = last; for (let i = 0; ;) { let m = i; for (const c of [2 * i + 1, 2 * i + 2]) if (c < heap.length && over(heap[c]!, heap[m]!)) m = c; if (m === i) break; [heap[i], heap[m]] = [heap[m]!, heap[i]!]; i = m; } }
    return top;
  };
  const start = cell(from), goal = cell(to);
  best[start] = at(start); push(start);
  while (heap.length) {
    const u = pop();
    if (done[u]) continue;
    done[u] = 1;
    if (u === goal) break;
    const ux = u % nx, uz = Math.floor(u / nx);
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
      const x = ux + dx, z = uz + dz, v = x + nx * z;
      if ((!dx && !dz) || x < 0 || z < 0 || x >= nx || z >= nz || done[v]) continue;
      const b = Math.min(best[u]!, at(v));
      if (b > best[v]!) { best[v] = b; via[v] = u; push(v); }
    }
  }
  const chain: number[] = [];
  for (let i = goal; i >= 0; i = via[i]!) chain.push(i);
  chain.reverse();
  const tight = chain.reduce((a, b) => (at(b) < at(a) ? b : a), chain[0]!);
  return { value: best[goal]!, at: centre(tight), chain: chain.map(centre), h };
}

export type Plan =
  | { readonly result: 'path'; readonly path: readonly P2[]; readonly sweep: Sweep }
  /** No path of the required clearance exists. `limitM` bounds the distance to an obstacle at the tightest place any path must pass. */
  | { readonly result: 'proven-blocked'; readonly at: P2; readonly limitM: number; readonly near: readonly string[]; readonly cellM: number }
  | { readonly result: 'undecided'; readonly reason: 'contact' | 'budget'; readonly at: P2 | null; readonly near: readonly string[]; readonly cellM: number };

export function plan(scene: RouteScene, from: P2, to: P2, f: Footprint, around: readonly Obstacle[], maxCells = MAX_CELLS): Plan {
  const r = f.diameterM / 2 + f.marginM, shapes = around.map(shape);
  let contact: Sweep | null = null;
  const accept = (path: P2[] | null): Plan | null => {
    if (!path) return null;
    const s = sweep(path, f, around);
    if (s.result === 'contact') contact = s;
    // Which solids are certain is the caller's question; here every one given counts.
    return s.blockers.length === 0 ? { result: 'path', path, sweep: s } : null;
  };
  const direct = accept(proposals(scene, from, to, shapes, r));
  if (direct) return direct;
  const near = (p: P2, d: number) => [...new Set(shapes.map((s) => ({ id: s.id, d: distance(p, s) })).filter((x) => x.d <= d).sort((a, b) => a.d - b.d || (a.id < b.id ? -1 : 1)).map((x) => x.id))];
  const xs = [...scene.rooms.flatMap((x) => x.outline), from, to];
  const box = [Math.min(...xs.map((p) => p[0])) - r, Math.min(...xs.map((p) => p[1])) - r, Math.max(...xs.map((p) => p[0])) + r, Math.max(...xs.map((p) => p[1])) + r] as const;
  const area = (box[2] - box[0]) * (box[3] - box[1]);
  let last: Widest | null = null;
  for (let h = Math.max(r / 3, Math.sqrt(area / maxCells)); area / (h * h) <= maxCells * 1.001; h /= 2) {
    const w = widest(from, to, shapes, h, 2 * r, box), limitM = w.value + h * HALF_DIAGONAL + SLACK;
    last = w;
    if (limitM < r) return { result: 'proven-blocked', at: w.at, limitM, near: near(w.at, r + h), cellM: h };
    if (w.value >= r) {
      const found = accept([from, ...w.chain, to]);
      if (found) return found;
    }
  }
  const c = (contact as Sweep | null)?.bottleneck;
  if (c) return { result: 'undecided', reason: 'contact', at: c.at, near: (contact as unknown as Sweep).blockers.map((b) => b.id), cellM: last?.h ?? 0 };
  return { result: 'undecided', reason: 'budget', at: last?.at ?? null, near: last ? near(last.at, r + last.h) : [], cellM: last?.h ?? 0 };
}
export const pathLength = (p: readonly P2[]) => p.reduce((s, a, i) => (i ? s + Math.hypot(a[0] - p[i - 1]![0], a[1] - p[i - 1]![1]) : 0), 0);
