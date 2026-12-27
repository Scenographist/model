/**
 * Exact reference for indexed triangle meshes: adjacency, manifoldness,
 * watertightness, orientation, self-intersection, volume, point location and
 * the volume of Boolean results.
 *
 * Volumes of Booleans need no kernel. A closed, consistently oriented mesh is
 * the signed sum of the tetrahedra from one apex to each triangle, so
 *   vol(A ∩ B) = Σᵢ Σⱼ sᵢ·tⱼ·vol(Aᵢ ∩ Bⱼ),  vol(A ∪ B) = vol A + vol B − vol(A ∩ B)
 * and each term is the intersection of two convex solids.
 */
import { GeometryError, checkCoordinates } from './contract.ts';
import {
  Q, ZERO, cross3, det3, dot3, eq3, lerp3, orient2, orient3, q3, sub3, type P3, type Q2, type Q3,
} from './exact.ts';
import { segmentRelation } from './polygon.ts';

export interface Mesh {
  readonly vertices: readonly P3[];
  readonly triangles: readonly (readonly [number, number, number])[];
}
type Tri = readonly [Q3, Q3, Q3];

export interface Topology {
  readonly vertices: number;
  readonly edges: number;
  readonly faces: number;
  readonly components: number;
  readonly boundaryEdges: number;
  /** Edges used by more than two faces. */
  readonly nonManifoldEdges: number;
  /** Vertices whose faces do not form one fan, so also both ends of a non-manifold edge. */
  readonly nonManifoldVertices: number;
  /** Two-face edges that both faces walk in the same direction. */
  readonly inconsistentEdges: number;
  /** Faces with exactly collinear corners. */
  readonly degenerateFaces: number;
  readonly duplicateFaces: number;
  readonly unusedVertices: number;
  /** Distinct indices at the same position: the seams an importer leaves unwelded. */
  readonly coincidentVertices: number;
  readonly eulerCharacteristic: number;
  readonly watertight: boolean;
  /** Σ over components of (2 − χ)/2, for watertight meshes only. */
  readonly genus: number | null;
}

export function checkMesh(m: Mesh): void {
  checkCoordinates(m.vertices);
  if (m.vertices.some((v) => v.length !== 3)) throw new GeometryError('MALFORMED_INPUT', 'vertices need three coordinates');
  for (const t of m.triangles)
    if (t.length !== 3 || t.some((i) => !Number.isInteger(i) || i < 0 || i >= m.vertices.length))
      throw new GeometryError('MALFORMED_INPUT', `triangle [${t.join(', ')}] refers to a missing vertex`);
}

class Sets {
  private parent: number[];
  constructor(n: number) { this.parent = Array.from({ length: n }, (_, i) => i); }
  find(i: number): number {
    while (this.parent[i] !== i) i = this.parent[i] = this.parent[this.parent[i]!]!;
    return i;
  }
  join(a: number, b: number) { this.parent[this.find(a)] = this.find(b); }
}

export function topology(m: Mesh): Topology {
  checkMesh(m);
  const v = m.vertices.map(q3);
  const edges = new Map<string, { faces: number[]; forward: number }>();
  const faceKeys = new Set<string>(), around = new Map<number, number[]>();
  const sets = new Sets(m.triangles.length);
  let degenerateFaces = 0, duplicateFaces = 0;
  m.triangles.forEach((t, f) => {
    const [a, b, c] = t.map((i) => v[i]!) as unknown as Tri;
    if (cross3(sub3(b, a), sub3(c, a)).every((x) => x.sign() === 0)) degenerateFaces++;
    const key = [...t].sort((x, y) => x - y).join();
    if (faceKeys.has(key)) duplicateFaces++;
    faceKeys.add(key);
    for (let k = 0; k < 3; k++) {
      const i = t[k]!, j = t[(k + 1) % 3]!;
      around.set(i, [...(around.get(i) ?? []), f]);
      if (i === j) continue; // a repeated index makes no edge
      const id = i < j ? `${i},${j}` : `${j},${i}`;
      const e = edges.get(id) ?? { faces: [], forward: 0 };
      e.faces.push(f);
      if (i < j) e.forward++;
      edges.set(id, e);
    }
  });
  let boundaryEdges = 0, nonManifoldEdges = 0, inconsistentEdges = 0;
  const links = new Map<number, [number, number][]>(), crowded = new Set<number>();
  for (const [id, e] of edges) {
    if (e.faces.length === 1) boundaryEdges++;
    else if (e.faces.length > 2) nonManifoldEdges++;
    else if (e.forward !== 1) inconsistentEdges++;
    const [i, j] = id.split(',').map(Number) as [number, number];
    if (e.faces.length > 2) crowded.add(i).add(j);
    for (let k = 1; k < e.faces.length; k++) {
      sets.join(e.faces[0]!, e.faces[k]!);
      for (const w of [i, j]) links.set(w, [...(links.get(w) ?? []), [e.faces[0]!, e.faces[k]!]]);
    }
  }
  let nonManifoldVertices = 0;
  for (const [w, faces] of around) {
    const index = new Map([...new Set(faces)].map((f, i) => [f, i])), s = new Sets(index.size);
    for (const [a, b] of links.get(w) ?? []) s.join(index.get(a)!, index.get(b)!);
    if (new Set([...index.values()].map((i) => s.find(i))).size > 1 || crowded.has(w)) nonManifoldVertices++;
  }
  const roots = m.triangles.map((_, f) => sets.find(f));
  const components = new Set(roots).size;
  const used = around.size, faces = m.triangles.length;
  const eulerCharacteristic = used - edges.size + faces;
  const watertight = faces > 0 && !boundaryEdges && !nonManifoldEdges && !nonManifoldVertices && !inconsistentEdges && !degenerateFaces && !duplicateFaces;
  const positions = new Set([...around.keys()].map((i) => v[i]!.join()));
  return {
    vertices: used, edges: edges.size, faces, components, boundaryEdges, nonManifoldEdges, nonManifoldVertices,
    inconsistentEdges, degenerateFaces, duplicateFaces,
    unusedVertices: m.vertices.length - used, coincidentVertices: used - positions.size,
    eulerCharacteristic, watertight, genus: watertight ? components - eulerCharacteristic / 2 : null,
  };
}

/** Faces sharing an edge with each face, in ascending order. */
export function faceAdjacency(m: Mesh): number[][] {
  checkMesh(m);
  const byEdge = new Map<string, number[]>();
  m.triangles.forEach((t, f) => t.forEach((i, k) => {
    const j = t[(k + 1) % 3]!, id = i < j ? `${i},${j}` : `${j},${i}`;
    // A repeated index is no edge, as in `topology`.
    if (i !== j) byEdge.set(id, [...(byEdge.get(id) ?? []), f]);
  }));
  const out = m.triangles.map(() => new Set<number>());
  for (const fs of byEdge.values()) for (const a of fs) for (const b of fs) if (a !== b) out[a]!.add(b);
  return out.map((s) => [...s].sort((a, b) => a - b));
}

const drop = (p: Q3, axis: number): Q2 => p.filter((_, i) => i !== axis) as unknown as Q2;
/** Exact closed segment against closed triangle, coplanar cases included. */
export function segmentHitsTriangle(p: Q3, q: Q3, [a, b, c]: Tri): boolean {
  const sp = orient3(a, b, c, p), sq = orient3(a, b, c, q);
  if (sp * sq > 0) return false;
  if (sp === 0 && sq === 0) {
    const n = cross3(sub3(b, a), sub3(c, a)), axis = n.findIndex((x) => x.sign() !== 0);
    if (axis < 0) return false;
    const [p2, q2_, ...t] = [p, q, a, b, c].map((x) => drop(x, axis)) as [Q2, Q2, Q2, Q2, Q2];
    const turns = [0, 1, 2].map((i) => orient2(t[i]!, t[(i + 1) % 3]!, p2));
    if (!(turns.includes(1) && turns.includes(-1))) return true;
    return [0, 1, 2].some((i) => segmentRelation(p2, q2_, t[i]!, t[(i + 1) % 3]!) !== 'disjoint');
  }
  const s = [orient3(p, q, a, b), orient3(p, q, b, c), orient3(p, q, c, a)];
  return !(s.includes(1) && s.includes(-1));
}

/** The first pair of faces that meet anywhere but at the vertices and edges they share. */
export function selfIntersection(m: Mesh, maxPairs = 200_000): [number, number] | null {
  checkMesh(m);
  const n = m.triangles.length;
  if ((n * (n - 1)) / 2 > maxPairs) throw new GeometryError('WORK_BUDGET', `${n} faces exceed ${maxPairs} pairs`);
  const v = m.vertices.map(q3), tri = m.triangles.map((t) => t.map((i) => v[i]!) as unknown as Tri);
  const box = m.triangles.map((t) => [0, 1, 2].map((k) => {
    const xs = t.map((i) => m.vertices[i]![k]!);
    return [Math.min(...xs), Math.max(...xs)] as const;
  }));
  for (let f = 0; f < n; f++)
    for (let g = f + 1; g < n; g++) {
      if ([0, 1, 2].some((k) => box[f]![k]![0] > box[g]![k]![1] || box[g]![k]![0] > box[f]![k]![1])) continue;
      const F = tri[f]!, G = tri[g]!;
      // Shared by position, so an unwelded seam is not reported as a crossing.
      const inF = F.map((p) => G.some((q) => eq3(p, q))), inG = G.map((p) => F.some((q) => eq3(p, q)));
      const shared = inF.filter(Boolean).length;
      if (shared === 3) return [f, g];
      if (shared === 2) {
        const a = F[inF.indexOf(false)]!, b = G[inG.indexOf(false)]!, [s, t] = F.filter((_, i) => inF[i]) as [Q3, Q3];
        // Coplanar with both apexes on the same side of the shared edge: folded over.
        if (orient3(s, t, a, b) === 0 && dot3(cross3(sub3(t, s), sub3(a, s)), cross3(sub3(t, s), sub3(b, s))).sign() > 0) return [f, g];
        continue;
      }
      if (shared === 1) {
        const [a, b] = F.filter((_, i) => !inF[i]) as [Q3, Q3], [c, d] = G.filter((_, i) => !inG[i]) as [Q3, Q3];
        if (segmentHitsTriangle(a, b, G) || segmentHitsTriangle(c, d, F)) return [f, g];
        continue;
      }
      for (let i = 0; i < 3; i++)
        if (segmentHitsTriangle(F[i]!, F[(i + 1) % 3]!, G) || segmentHitsTriangle(G[i]!, G[(i + 1) % 3]!, F)) return [f, g];
    }
  return null;
}

/** Exact signed volume (divergence theorem). Meaningful as a volume only for a solid; see `solidDefect`. */
export function signedVolumeQ(m: Mesh): Q {
  checkMesh(m);
  const v = m.vertices.map(q3), o = v[0];
  if (!o) return ZERO;
  let sum = ZERO;
  for (const [a, b, c] of m.triangles) sum = sum.add(det3(o, v[a]!, v[b]!, v[c]!));
  return sum.div(new Q(6n));
}

export type SolidDefect =
  | 'empty' | 'open' | 'non-manifold' | 'inconsistent-orientation' | 'degenerate-face' | 'duplicate-face' | 'self-intersection' | 'inward-orientation' | 'nested-shell';
/** Why a volume may not be claimed for a mesh, or null when it bounds a solid with outward faces. */
export function solidDefect(m: Mesh): SolidDefect | null {
  const t = topology(m);
  if (!t.faces) return 'empty';
  if (t.degenerateFaces) return 'degenerate-face';
  if (t.duplicateFaces) return 'duplicate-face';
  if (t.boundaryEdges) return 'open';
  if (t.nonManifoldEdges || t.nonManifoldVertices) return 'non-manifold';
  if (t.inconsistentEdges) return 'inconsistent-orientation';
  if (selfIntersection(m) || crossesAlongSides(m)) return 'self-intersection';
  const parts = shells(m);
  if (parts.length === 1) return signedVolumeQ(m).sign() > 0 ? null : 'inward-orientation';
  // The total can be positive although one shell is counted wrongly. Shells that do not cross can touch at corners and sides. They are each wholly inside or outside another one,
  // so one point of each is enough: an outward shell has to lie outside the solid, a cavity inside it. Only then is every point counted 0 or 1 times.
  const v = m.vertices.map(q3), faces = parts.map((p) => p.triangles.map((x) => x.map((i) => v[i]!) as unknown as Tri)), third = new Q(1n, 3n);
  for (const [i, p] of parts.entries()) {
    const [a, b, c] = faces[i]![0]!, middle = [0, 1, 2].map((k) => a[k]!.add(b[k]!).add(c[k]!).mul(third)) as unknown as Q3, depth = winding(middle, faces.flatMap((f, j) => (j === i ? [] : f)));
    if (signedVolumeQ(p).sign() > 0) { if (depth !== 0) return 'nested-shell'; } else if (depth !== 1) return 'inward-orientation';
  }
  return null;
}
/**
 * Whether surfaces pass through each other exactly along sides at equal positions. No pair of faces shows it, because each pair meets only where it
 * may. Around such a side the faces of two surfaces take turns if these cross. For closed manifold meshes without another crossing.
 */
function crossesAlongSides(m: Mesh): boolean {
  const v = m.vertices.map(q3), name = v.map((p) => p.join()), places = new Map<string, { from: Q3; to: Q3; faces: { side: string; apex: Q3 }[] }>();
  for (const t of m.triangles) for (let k = 0; k < 3; k++) {
    const i = t[k]!, j = t[(k + 1) % 3]!, [a, b] = name[i]! < name[j]! ? [i, j] : [j, i], at = `${name[a]};${name[b]}`;
    const place = places.get(at) ?? { from: v[a]!, to: v[b]!, faces: [] };
    place.faces.push({ side: i < j ? `${i},${j}` : `${j},${i}`, apex: v[t[(k + 2) % 3]!]! }); places.set(at, place);
  }
  for (const { from, to, faces } of places.values()) {
    if (faces.length < 3) continue;
    // Turning around the side from the first face: that face, the half turn after it, straight on, the half turn before it.
    const zero = faces[0]!.apex, part = (p: Q3) => (eq3(p, zero) ? 0 : [3, 2, 1][orient3(from, to, zero, p) + 1]!);
    faces.sort((a, b) => part(a.apex) - part(b.apex) || -orient3(from, to, a.apex, b.apex));
    const open: string[] = [];
    for (const { side } of faces) if (open.at(-1) === side) open.pop(); else open.push(side);
    if (open.length) return true;
  }
  return false;
}
/** The parts of a mesh that no edge joins. */
function shells(m: Mesh): Mesh[] {
  const near = faceAdjacency(m), seen = new Set<number>(), out: Mesh[] = [];
  for (const f of near.keys()) {
    if (seen.has(f)) continue;
    const part = [f]; seen.add(f);
    for (const g of part) for (const h of near[g]!) if (!seen.has(h)) { seen.add(h); part.push(h); }
    out.push({ vertices: m.vertices, triangles: part.map((g) => m.triangles[g]!) });
  }
  return out;
}
/** The same mesh with every face reversed. A mirrored placement needs this to face outward again. */
export const reversed = (m: Mesh): Mesh => ({ vertices: m.vertices, triangles: m.triangles.map(([a, b, c]) => [a, c, b] as const) });

function requireSolid(m: Mesh, what: string) {
  const d = solidDefect(m);
  if (d) throw new GeometryError('MALFORMED_INPUT', `${what} does not bound a solid: ${d}`);
}
export function volumeQ(m: Mesh): Q {
  requireSolid(m, 'mesh');
  return signedVolumeQ(m);
}

// --- convex pieces ---------------------------------------------------------------------------

/** A tetrahedron as four outward faces. */
const tetraFaces = ([o, a, b, c]: readonly [Q3, Q3, Q3, Q3]): Tri[] => [[a, b, c], [o, b, a], [o, c, b], [o, a, c]];
function tetrahedra(m: Mesh) {
  const v = m.vertices.map(q3), o = v[0]!, out: { sign: 1 | -1; faces: Tri[] }[] = [];
  for (const [i, j, k] of m.triangles) {
    const [a, b, c] = [v[i]!, v[j]!, v[k]!], s = orient3(o, a, b, c);
    if (s) out.push({ sign: s, faces: tetraFaces(s > 0 ? [o, a, b, c] : [o, a, c, b]) });
  }
  return out;
}
/** Part of a flat convex ring on the inner side of an outward face. */
function clipInside(ring: readonly Q3[], [a, b, c]: Tri): Q3[] {
  const n = cross3(sub3(b, a), sub3(c, a)), side = ring.map((p) => dot3(n, sub3(p, a))), out: Q3[] = [];
  ring.forEach((p, i) => {
    const j = (i + 1) % ring.length, s = side[i]!, t = side[j]!;
    if (s.sign() <= 0) out.push(p);
    if (s.sign() * t.sign() < 0) out.push(lerp3(p, ring[j]!, s.div(s.sub(t))));
  });
  return out;
}
/** True when two outward faces lie in one plane and look the same way. */
function sameFacing(f: Tri, g: Tri) {
  if (g.some((p) => orient3(f[0], f[1], f[2], p) !== 0)) return false;
  return dot3(cross3(sub3(f[1], f[0]), sub3(f[2], f[0])), cross3(sub3(g[1], g[0]), sub3(g[2], g[0]))).sign() > 0;
}
/**
 * Volume of the intersection of two convex solids given by outward faces.
 * Every face of the intersection lies in a face of one of them, so clipping
 * each solid's faces by the other yields the whole boundary. A plane the two
 * share, facing the same way, is taken from the first only.
 */
function convexIntersectionVolume(A: readonly Tri[], B: readonly Tri[]): Q {
  const o = A[0]![0];
  let six = ZERO;
  const boundary = (faces: readonly Tri[], by: readonly Tri[], skip: readonly Tri[]) => {
    for (const f of faces) {
      if (skip.some((g) => sameFacing(g, f))) continue;
      let ring: Q3[] = [...f];
      for (const g of by) if (ring.length > 2) ring = clipInside(ring, g);
      for (let i = 1; i + 1 < ring.length; i++) six = six.add(det3(o, ring[0]!, ring[i]!, ring[i + 1]!));
    }
  };
  boundary(A, B, []);
  boundary(B, A, A);
  return six.div(new Q(6n));
}

export interface BooleanVolumes {
  readonly a: Q;
  readonly b: Q;
  readonly intersection: Q;
  readonly union: Q;
  /** A minus B. */
  readonly difference: Q;
}
/** Exact volumes of every Boolean of two solids. Refuses inputs that do not bound a solid. */
export function booleanVolumes(A: Mesh, B: Mesh, maxPairs = 100_000): BooleanVolumes {
  requireSolid(A, 'A');
  requireSolid(B, 'B');
  const ta = tetrahedra(A), tb = tetrahedra(B);
  if (ta.length * tb.length > maxPairs) throw new GeometryError('WORK_BUDGET', `${ta.length * tb.length} tetrahedron pairs exceed ${maxPairs}`);
  let intersection = ZERO;
  for (const x of ta)
    for (const y of tb) {
      const vol = convexIntersectionVolume(x.faces, y.faces);
      intersection = x.sign === y.sign ? intersection.add(vol) : intersection.sub(vol);
    }
  const a = signedVolumeQ(A), b = signedVolumeQ(B);
  return { a, b, intersection, union: a.add(b).sub(intersection), difference: a.sub(intersection) };
}

// --- point location ----------------------------------------------------------------------------

/** Rational ray directions, tried in order until one misses every edge and vertex. */
const DIRECTIONS: readonly P3[] = [[1, 0, 0], [1009, 211, 97], [-313, 1013, 151], [127, -331, 1019], [-1021, -509, 263], [617, 859, -1031]];
/** Location of a point relative to a closed solid, by exact signed ray crossings. */
export function locateInSolid(point: P3, m: Mesh): 'inside' | 'boundary' | 'outside' {
  requireSolid(m, 'mesh');
  const p = q3(point), v = m.vertices.map(q3), tris = m.triangles.map((t) => t.map((i) => v[i]!) as unknown as Tri);
  if (tris.some((t) => segmentHitsTriangle(p, p, t))) return 'boundary';
  return winding(p, tris) === 0 ? 'outside' : 'inside';
}
/** How many times closed shells enclose a point that lies on none of them. Outward faces count +1, inward ones −1. */
function winding(p: Q3, tris: readonly Tri[]): number {
  next: for (const dir of DIRECTIONS) {
    const d = q3(dir), q: Q3 = [p[0].add(d[0]), p[1].add(d[1]), p[2].add(d[2])];
    let turns = 0;
    for (const [a, b, c] of tris) {
      const s = [orient3(p, q, a, b), orient3(p, q, b, c), orient3(p, q, c, a)];
      if (s.includes(1) && s.includes(-1)) continue;
      if (s.includes(0)) continue next; // the line meets an edge or lies in the plane
      const n = cross3(sub3(b, a), sub3(c, a)), along = dot3(n, d);
      if (dot3(n, sub3(a, p)).sign() === along.sign()) turns += along.sign();
    }
    return turns;
  }
  throw new GeometryError('WORK_BUDGET', 'every ray direction met an edge');
}

// --- fixtures every module needs ---------------------------------------------------------------

/** An axis-aligned box as twelve outward triangles. */
export function boxMesh(min: P3, max: P3): Mesh {
  const vertices = [0, 1, 2, 3, 4, 5, 6, 7].map((i): P3 => [i & 1 ? max[0] : min[0], i & 2 ? max[1] : min[1], i & 4 ? max[2] : min[2]]);
  return {
    vertices,
    triangles: [[0, 2, 1], [1, 2, 3], [4, 5, 6], [5, 7, 6], [0, 1, 4], [1, 5, 4], [2, 6, 3], [3, 6, 7], [0, 4, 2], [2, 4, 6], [1, 3, 5], [3, 7, 5]],
  };
}

/**
 * A w × h plate in the XY plane, thickness t along z, with one rectangular
 * through opening. A closed genus-1 solid of volume (w·h − opening)·t. The
 * opening must stay clear of the plate boundary.
 */
export function plateWithOpening(w: number, h: number, t: number, o: { x0: number; y0: number; x1: number; y1: number }): Mesh {
  if (!(o.x0 > 0 && o.y0 > 0 && o.x1 < w && o.y1 < h && o.x0 < o.x1 && o.y0 < o.y1 && t > 0))
    throw new GeometryError('MALFORMED_INPUT', 'the opening must lie strictly inside the plate');
  const ring = (z: number): P3[] => [[0, 0, z], [w, 0, z], [w, h, z], [0, h, z], [o.x0, o.y0, z], [o.x1, o.y0, z], [o.x1, o.y1, z], [o.x0, o.y1, z]];
  const triangles: [number, number, number][] = [];
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4, [a, b, c, d] = [i, j, 4 + j, 4 + i];
    triangles.push([a + 8, b + 8, c + 8], [a + 8, c + 8, d + 8]); // front, +z
    triangles.push([a, c, b], [a, d, c]); // back, −z
    triangles.push([a, b, b + 8], [a, b + 8, a + 8]); // outer side
    triangles.push([d, c + 8, c], [d, d + 8, c + 8]); // side of the opening, facing into it
  }
  return { vertices: [...ring(0), ...ring(t)], triangles };
}
