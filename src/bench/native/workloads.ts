// Inputs with answers from a formula, and a TypeScript baseline that is meant to
// be fast. The exact reference in src/spatial/geometry is slow on purpose, so to
// be faster than that one says little about a language.
import { createHash } from 'node:crypto';

export interface MeshBuffers { readonly positions: Float64Array; readonly triangles: Uint32Array }
export interface FrameAnswer { readonly faces: number; readonly edges: number; readonly vertices: number; readonly components: number; readonly watertight: boolean; readonly genus: number; readonly volume: number }

/**
 * A flat frame: `outer` by `outer` unit squares, one unit high, without the
 * `inner` by `inner` squares in the middle. Many faces lie in one plane, as in
 * decks and walls. All coordinates are whole numbers.
 */
export function frameMesh(outer: number, inner: number): MeshBuffers {
  if (!(inner >= 1 && outer >= inner + 2 && (outer - inner) % 2 === 0)) throw new Error('the hole has to lie inside, in the middle');
  const from = (outer - inner) / 2, solid = (x: number, y: number): boolean => x >= 0 && y >= 0 && x < outer && y < outer && !(x >= from && y >= from && x < from + inner && y < from + inner);
  const side = outer + 1, ids = new Int32Array(2 * side * side).fill(-1), positions: number[] = [], triangles: number[] = [];
  const at = (x: number, y: number, z: number): number => {
    const k = (z * side + y) * side + x;
    if (ids[k] === -1) { ids[k] = positions.length / 3; positions.push(x, y, z); }
    return ids[k] as number;
  };
  const square = (a: number, b: number, c: number, d: number): void => { triangles.push(a, b, c, a, c, d); };
  for (let y = 0; y < outer; y++) for (let x = 0; x < outer; x++) {
    if (!solid(x, y)) continue;
    square(at(x, y, 1), at(x + 1, y, 1), at(x + 1, y + 1, 1), at(x, y + 1, 1));
    square(at(x, y, 0), at(x, y + 1, 0), at(x + 1, y + 1, 0), at(x + 1, y, 0));
    if (!solid(x, y - 1)) square(at(x, y, 0), at(x + 1, y, 0), at(x + 1, y, 1), at(x, y, 1));
    if (!solid(x, y + 1)) square(at(x + 1, y + 1, 0), at(x, y + 1, 0), at(x, y + 1, 1), at(x + 1, y + 1, 1));
    if (!solid(x - 1, y)) square(at(x, y + 1, 0), at(x, y, 0), at(x, y, 1), at(x, y + 1, 1));
    if (!solid(x + 1, y)) square(at(x + 1, y, 0), at(x + 1, y + 1, 0), at(x + 1, y + 1, 1), at(x + 1, y, 1));
  }
  return { positions: Float64Array.from(positions), triangles: Uint32Array.from(triangles) };
}
/** Top and bottom have the cells, the walls 4·outer + 4·inner squares, each square two faces. One hole: genus 1, V − E + F = 0. */
export function frameAnswer(outer: number, inner: number): FrameAnswer {
  const cells = outer ** 2 - inner ** 2, faces = 2 * (2 * cells + 4 * (outer + inner));
  return { faces, edges: (3 * faces) / 2, vertices: faces / 2, components: 1, watertight: true, genus: 1, volume: cells };
}
export const meshSha256 = (m: MeshBuffers): string => {
  const h = createHash('sha256');
  for (const b of [m.positions, m.triangles]) h.update(new Uint8Array(b.buffer, b.byteOffset, b.byteLength));
  return h.digest('hex');
};
export const bytesInput = (n: number): Uint8Array => { const b = new Uint8Array(n); for (let i = 0, x = 1; i < n; i++) { x = (x * 1_103_515_245 + 12_345) >>> 0; b[i] = x >>> 24; } return b; };

function sets(n: number): { join(a: number, b: number): void; find(i: number): number } {
  const parent = new Int32Array(n).map((_, i) => i);
  const find = (i: number): number => { let r = i; while (parent[r] !== r) r = parent[r] = parent[parent[r] as number] as number; return r; };
  return { find, join: (a, b) => { const x = find(a), y = find(b); if (x !== y) parent[x] = y; } };
}
/** The counts that `watertight` and `genus` need, with typed arrays and one table. For faces with three different corners. */
export function fastTopology({ positions, triangles: t }: MeshBuffers): { vertices: number; edges: number; faces: number; components: number; watertight: boolean; genus: number | null } {
  const V = positions.length / 3, H = t.length, F = H / 3;
  let size = 1024;
  while (size < 2 * H) size *= 2;
  const first = new Int32Array(size).fill(-1), uses = new Uint8Array(H), corners = sets(H), faces = sets(F);
  const next = (h: number): number => (h % 3 === 2 ? h - 2 : h + 1);
  let edges = 0, single = 0, many = 0, turned = 0;
  for (let h = 0; h < H; h++) {
    const a = t[h] as number, b = t[next(h)] as number, lo = Math.min(a, b), hi = Math.max(a, b);
    let slot = (Math.imul(lo, 0x9e3779b1) ^ Math.imul(hi, 0x85ebca6b)) >>> 0 & (size - 1), g = first[slot] as number;
    while (g !== -1 && !(Math.min(t[g] as number, t[next(g)] as number) === lo && Math.max(t[g] as number, t[next(g)] as number) === hi)) { slot = (slot + 1) & (size - 1); g = first[slot] as number; }
    if (g === -1) { first[slot] = h; edges++; single++; uses[h] = 1; continue; }
    const n = uses[g] as number;
    if (n === 1) single--; else if (n === 2) many++;
    if (n < 255) uses[g] = n + 1;
    const same = t[g] === a;
    if (same) turned++;
    corners.join(h, same ? g : next(g)); corners.join(next(h), same ? next(g) : g);
    faces.join((h / 3) | 0, (g / 3) | 0);
  }
  // Two faces with the same three corners enclose nothing. Each edge of the second one would meet the first one.
  const seen = new Int32Array(size).fill(-1);
  let repeated = 0;
  const sorted = (f: number): [number, number, number] => { const x = t[3 * f] as number, y = t[3 * f + 1] as number, z = t[3 * f + 2] as number, lo = Math.min(x, y, z), hi = Math.max(x, y, z); return [lo, x + y + z - lo - hi, hi]; };
  for (let f = 0; f < F; f++) {
    const [x, y, z] = sorted(f);
    let slot = (Math.imul(x, 0x9e3779b1) ^ Math.imul(y, 0x85ebca6b) ^ Math.imul(z, 0xc2b2ae35)) >>> 0 & (size - 1), g = seen[slot] as number;
    while (g !== -1) { const [p, q, r] = sorted(g); if (p === x && q === y && r === z) break; slot = (slot + 1) & (size - 1); g = seen[slot] as number; }
    if (g === -1) seen[slot] = f; else repeated++;
  }
  const fan = new Int32Array(V).fill(-1);
  let used = 0, pinched = 0, components = 0;
  for (let h = 0; h < H; h++) { const v = t[h] as number, r = corners.find(h); if (fan[v] === -1) { fan[v] = r; used++; } else if (fan[v] !== r) pinched++; }
  for (let f = 0; f < F; f++) if (faces.find(f) === f) components++;
  const watertight = F > 0 && !single && !many && !turned && !pinched && !repeated;
  return { vertices: used, edges, faces: F, components, watertight, genus: watertight ? components - (used - edges + F) / 2 : null };
}
