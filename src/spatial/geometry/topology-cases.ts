/**
 * Mesh topology cases counted by hand (#61, #23). No value here came from a
 * program: `why` says how each one was counted, so that a reviewer can repeat it.
 */
import type { P3 } from './exact.ts';
import type { Mesh } from './mesh.ts';

export interface Counts {
  readonly vertices: number;
  readonly edges: number;
  readonly faces: number;
  readonly components: number;
  readonly boundaryEdges: number;
  readonly nonManifoldEdges: number;
  readonly nonManifoldVertices: number;
  readonly inconsistentEdges: number;
  readonly degenerateFaces: number;
  readonly duplicateFaces: number;
  readonly eulerCharacteristic: number;
  readonly watertight: boolean;
  readonly genus: number | null;
}
export interface TopologyCase { readonly id: string; readonly mesh: Mesh; readonly expected: Counts; readonly why: string }

const clean = { components: 1, boundaryEdges: 0, nonManifoldEdges: 0, nonManifoldVertices: 0, inconsistentEdges: 0, degenerateFaces: 0, duplicateFaces: 0, watertight: false, genus: null };
/** V, E and F first. The rest is zero unless stated. */
const n = (vertices: number, edges: number, faces: number, eulerCharacteristic: number, rest: Partial<Counts> = {}): Counts => ({ ...clean, vertices, edges, faces, eulerCharacteristic, ...rest });
const c = (id: string, vertices: readonly P3[], triangles: Mesh['triangles'], expected: Counts, why: string): TopologyCase => ({ id, mesh: { vertices, triangles }, expected, why });
type T = Mesh['triangles'];
const shift = (t: T, by: number): T => t.map(([a, b, d]) => [a + by, b + by, d + by] as const);
const back = (t: T): T => t.map(([a, b, d]) => [d, b, a] as const);

const tri: P3[] = [[0, 0, 0], [1, 0, 0], [0, 1, 0]];
const cubeV: P3[] = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]];
const cubeT: T = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
const tetV: P3[] = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1]];
const tetT: T = [[0, 2, 1], [0, 1, 3], [0, 3, 2], [1, 2, 3]];
const moved = (v: readonly P3[], x: number): P3[] => v.map((p) => [p[0] + x, p[1], p[2]]);
/** No three points of the moment curve (t, t², t³) are on one line. */
const curve = (count: number): P3[] => Array.from({ length: count }, (_, t) => [t, t * t, t * t * t]);

export const TOPOLOGY_CASES: readonly TopologyCase[] = Object.freeze([
  c('empty', [], [], n(0, 0, 0, 0, { components: 0 }), 'nothing encloses nothing'),

  c('closed/cube', cubeV, cubeT, n(8, 18, 12, 2, { watertight: true, genus: 0 }), '12 cube edges and 6 diagonals; 8 − 18 + 12 = 2'),
  c('closed/cube-inward', cubeV, back(cubeT), n(8, 18, 12, 2, { watertight: true, genus: 0 }), 'every face reversed, so neighbours still agree; which way is outward is not topology'),
  c('closed/two-cubes', [...cubeV, ...moved(cubeV, 5)], [...cubeT, ...shift(cubeT, 8)], n(16, 36, 24, 4, { components: 2, watertight: true, genus: 0 }), 'twice the cube'),
  c('closed/cube-and-spare-vertex', [...cubeV, [9, 9, 9]], cubeT, n(8, 18, 12, 2, { watertight: true, genus: 0 }), 'a vertex that no face uses is not counted'),
  c('closed/seven-vertex-torus', curve(7), Array.from({ length: 7 }, (_, i) => [[i, (i + 1) % 7, (i + 3) % 7], [i, (i + 3) % 7, (i + 2) % 7]] as const).flat(), n(7, 21, 14, 0, { watertight: true, genus: 1 }),
    'steps +1 +2 −3 and +3 −1 −2 modulo 7: every pair of vertices is an edge, walked once each way. 7 − 21 + 14 = 0. By index only; in these positions the faces cross'),

  c('open/triangle', tri, [[0, 1, 2]], n(3, 3, 1, 1, { boundaryEdges: 3 }), 'three free edges'),
  c('open/square', [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]], [[0, 1, 2], [0, 2, 3]], n(4, 5, 2, 1, { boundaryEdges: 4 }), 'four sides and one shared diagonal'),
  c('open/tube', [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1]], [[0, 1, 4], [0, 4, 3], [1, 2, 5], [1, 5, 4], [2, 0, 3], [2, 3, 5]], n(6, 12, 6, 0, { boundaryEdges: 6 }),
    'a prism without lids: 3 + 3 rim, 3 upright, 3 diagonal. χ is 0 as for a torus, but it is open'),
  c('open/cube-without-one-face', cubeV, cubeT.slice(1), n(8, 18, 11, 1, { boundaryEdges: 3 }), 'the three edges of the missing face stay, with one face each'),
  c('open/cube-unwelded', cubeT.flatMap((t) => t.map((i) => cubeV[i]!)), cubeT.map((_, f) => [3 * f, 3 * f + 1, 3 * f + 2] as const), n(36, 36, 12, 12, { components: 12, boundaryEdges: 36 }), 'closed to the eye; 12 faces that share no index'),

  c('duplicate/reversed', tri, [[0, 1, 2], [2, 1, 0]], n(3, 3, 2, 2, { duplicateFaces: 1 }), 'each edge walked once each way, so only the repeat gives it away. 3 − 3 + 2 = 2'),
  c('duplicate/same-winding', tri, [[0, 1, 2], [1, 2, 0]], n(3, 3, 2, 2, { duplicateFaces: 1, inconsistentEdges: 3 }), 'each edge walked twice the same way'),
  c('duplicate/three-copies', tri, [[0, 1, 2], [2, 1, 0], [0, 1, 2]], n(3, 3, 3, 3, { duplicateFaces: 2, nonManifoldEdges: 3, nonManifoldVertices: 3 }), 'two copies after the first; three faces on each edge'),
  c('duplicate/four-copies', tri, [[0, 1, 2], [2, 1, 0], [0, 1, 2], [2, 1, 0]], n(3, 3, 4, 4, { duplicateFaces: 3, nonManifoldEdges: 3, nonManifoldVertices: 3 }), 'three copies after the first'),
  c('duplicate/cube-face-again', cubeV, [...cubeT, [0, 2, 1]], n(8, 18, 13, 3, { duplicateFaces: 1, nonManifoldEdges: 3, nonManifoldVertices: 3 }), 'the three edges of that face have three faces each'),
  c('duplicate/cube-beside-sheet', [...cubeV, ...moved(tri, 5)], [...cubeT, [8, 9, 10], [10, 9, 8]], n(11, 21, 14, 4, { components: 2, duplicateFaces: 1 }), '8 + 3, 18 + 3, 12 + 2. The good shell does not excuse the sheet'),
  c('duplicate/cube-twice-inside-out', cubeV, [...cubeT, ...back(cubeT)], n(8, 18, 24, 14, { duplicateFaces: 12, nonManifoldEdges: 18, nonManifoldVertices: 8 }), 'every edge has four faces'),
  c('duplicate/separate-indices', [...tri, ...tri], [[0, 1, 2], [5, 4, 3]], n(6, 6, 2, 2, { components: 2, boundaryEdges: 6 }), 'the same place on other indices is two open triangles; coincidence without welding is not a repeated face'),

  c('degenerate/collinear', [[0, 0, 0], [1, 1, 1], [2, 2, 2]], [[0, 1, 2]], n(3, 3, 1, 1, { boundaryEdges: 3, degenerateFaces: 1 }), 'three corners on one line'),
  c('degenerate/one-ulp-off', [[0, 0, 0], [1, 1, 1], [2, 2, 2 + 2 ** -51]], [[0, 1, 2]], n(3, 3, 1, 1, { boundaryEdges: 3 }), 'the last bit of one coordinate gives it an area'),
  c('degenerate/zero-area', [[0, 0, 0], [0, 0, 0], [1, 0, 0]], [[0, 1, 2]], n(3, 3, 1, 1, { boundaryEdges: 3, degenerateFaces: 1 }), 'two corners at one place'),
  c('degenerate/repeated-index', tri, [[0, 1, 1]], n(2, 1, 1, 2, { degenerateFaces: 1 }), 'one edge, out and back. A step from 1 to 1 is no edge. 2 − 1 + 1 = 2 looks like a sphere'),
  c('degenerate/one-index', tri, [[0, 0, 0]], n(1, 0, 1, 2, { degenerateFaces: 1 }), 'no edge at all. 1 − 0 + 1 = 2'),
  c('degenerate/flat-side-of-a-closed-tetrahedron', [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0.5, 0, 0]], tetT, n(4, 6, 4, 2, { degenerateFaces: 1 }), 'closed and oriented by index, but corners 0, 1 and 3 are on one line'),

  c('non-manifold/book', [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1]], [[0, 1, 2], [1, 0, 3], [0, 1, 4]], n(5, 7, 3, 1, { boundaryEdges: 6, nonManifoldEdges: 1, nonManifoldVertices: 2 }), 'three pages on one spine; at both ends of the spine the faces are no single fan'),
  c('non-manifold/tetrahedra-at-a-vertex', [...tetV, [-1, 0, 0], [0, -1, 0], [0, 0, -1]], [...tetT, [0, 4, 5], [0, 6, 4], [0, 5, 6], [4, 6, 5]], n(7, 12, 8, 3, { components: 2, nonManifoldVertices: 1 }), '4 + 4 − 1 vertices, 6 + 6 edges; two fans meet at vertex 0'),
  c('non-manifold/tetrahedra-at-an-edge', [...tetV, [0, -1, 0], [0, 0, -1]], [...tetT, [0, 4, 1], [0, 1, 5], [0, 5, 4], [1, 4, 5]], n(6, 11, 8, 3, { nonManifoldEdges: 1, nonManifoldVertices: 2 }), '4 + 4 − 2 vertices, 6 + 6 − 1 edges; four faces on edge 0–1'),

  c('orientation/one-face-flipped', cubeV, [[0, 1, 2], ...cubeT.slice(1)], n(8, 18, 12, 2, { inconsistentEdges: 3 }), 'its three edges are walked twice the same way'),
  c('orientation/moebius-strip', curve(5), [[0, 1, 2], [1, 2, 3], [2, 3, 4], [3, 4, 0], [4, 0, 1]], n(5, 10, 5, 0, { boundaryEdges: 5, inconsistentEdges: 5 }), 'faces i, i+1, i+2 modulo 5: steps of one are shared and walked the same way, steps of two are free'),
]);
