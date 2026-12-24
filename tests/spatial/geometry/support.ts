import { boxMesh, type Mesh } from '../../../src/spatial/geometry/mesh.ts';
import type { P2, P3 } from '../../../src/spatial/geometry/exact.ts';
import type { Polygon } from '../../../src/spatial/geometry/polygon.ts';

/** Deterministic generator (mulberry32), so a failing seed can be replayed. */
export function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}
export const between = (r: () => number, a: number, b: number) => a + (b - a) * r();

/** A star-shaped, so simple, usually concave polygon. */
export function starPolygon(r: () => number, n: number, centre: P2, radius: number): Polygon {
  return Array.from({ length: n }, (_, i): P2 => {
    const a = ((i + 0.1 + 0.8 * r()) / n) * 2 * Math.PI, l = radius * between(r, 0.3, 1);
    return [centre[0] + l * Math.cos(a), centre[1] + l * Math.sin(a)];
  });
}
export const unitCube = (x = 0, y = 0, z = 0): Mesh => boxMesh([x, y, z], [x + 1, y + 1, z + 1]);
export const join = (a: Mesh, b: Mesh): Mesh => ({
  vertices: [...a.vertices, ...b.vertices],
  triangles: [...a.triangles, ...b.triangles.map((t) => t.map((i) => i + a.vertices.length) as unknown as [number, number, number])],
});
export const tetra = (p: readonly [P3, P3, P3, P3]): Mesh => ({ vertices: p, triangles: [[0, 2, 1], [0, 1, 3], [1, 2, 3], [0, 3, 2]] });
