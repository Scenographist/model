/**
 * Writes what the native crates are compared with (#221): the 30 topology cases
 * that were counted by hand, and answers of the exact TypeScript reference on
 * random meshes. `node bin/run.mjs scripts/native-fixtures.ts --write`
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { digestJson } from '../src/core/digest.ts';
import { locateInSolid, boxMesh, plateWithOpening, selfIntersection, solidDefect, topology, type Mesh } from '../src/spatial/geometry/mesh.ts';
import { rotationXYZ } from '../src/spatial/geometry/frames.ts';
import { TOPOLOGY_CASES } from '../src/spatial/geometry/topology-cases.ts';
import type { P3 } from '../src/spatial/geometry/exact.ts';

/** mulberry32 */
function rng(seed: number) {
  return () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32; };
}
const join = (ms: readonly Mesh[]): Mesh => ms.reduce((a, b) => ({ vertices: [...a.vertices, ...b.vertices], triangles: [...a.triangles, ...b.triangles.map(([x, y, z]) => [x + a.vertices.length, y + a.vertices.length, z + a.vertices.length] as const)] }));
const flip = (m: Mesh): Mesh => ({ ...m, triangles: m.triangles.map(([a, b, c]) => [a, c, b] as const) });

/** An octahedron with its corners at different distances. */
const spike = (r: () => number): Mesh => ({
  vertices: [[1 + r(), 0.1, 0], [0, 1 + r(), 0.2], [-1 - r(), 0, 0.1], [0.1, -1 - r(), 0], [0, 0.1, 1 + r()], [0.1, 0, -1 - r()]],
  triangles: [[0, 1, 4], [1, 2, 4], [2, 3, 4], [3, 0, 4], [1, 0, 5], [2, 1, 5], [3, 2, 5], [0, 3, 5]],
});
/** Meshes whose verdicts differ: loose triangles, boxes in and through each other, plates, damaged solids. */
function meshes(): { id: string; mesh: Mesh }[] {
  const r = rng(221), pick = (n: number) => Math.floor(r() * n), out: { id: string; mesh: Mesh }[] = [];
  // Whole numbers in a small range meet in corners, sides and planes all the time. Tenths do so only nearly.
  const grid = (step: number, n: number) => (): number => pick(n) * step, point = (g: () => number): P3 => [g(), g(), g()];
  for (let i = 0; i < 90; i++) {
    const g = [grid(1, 4), grid(0.1, 30), () => r() * 3][i % 3]!, n = 3 + pick(9), vertices = Array.from({ length: n }, () => point(g));
    out.push({ id: `loose/${i}`, mesh: { vertices, triangles: Array.from({ length: 1 + pick(8) }, () => [pick(n), pick(n), pick(n)] as const) } });
  }
  for (let i = 0; i < 90; i++) {
    const g = [grid(1, 6), grid(0.1, 40), grid(0.5, 9)][i % 3]!;
    out.push({ id: `boxes/${i}`, mesh: join(Array.from({ length: 1 + pick(3) }, () => { const a = point(g), size = point(g); const b = boxMesh(a, [a[0] + size[0] + 0.5, a[1] + size[1] + 0.5, a[2] + size[2] + 0.5]); return pick(4) ? b : flip(b); })) });
  }
  // One inside the other, in both directions, and three deep.
  for (let i = 0; i < 40; i++) {
    const deep = 2 + (i % 3), part = Array.from({ length: deep }, (_, k) => { const x = (k + r() * 0.5) * 0.7; const b = boxMesh([x, x, x], [10 - x, 10 - x, 10 - x]); return pick(2) ? flip(b) : b; });
    out.push({ id: `nested/${i}`, mesh: join(part) });
  }
  for (let i = 0; i < 40; i++) {
    const plate = plateWithOpening(3, 2, 0.2 + r(), { x0: 0.5 + r() * 0.5, y0: 0.5, x1: 1.5 + r(), y1: 1.5 }), t = [...plate.triangles], k = pick(t.length), how = i % 5;
    if (how === 1) t.splice(k, 1);
    if (how === 2) t[k] = [t[k]![0], t[k]![2], t[k]![1]];
    if (how === 3) t.push(t[k]!);
    const vertices = plate.vertices.map((p, j): P3 => (how === 4 && j === k % 16 ? [p[0], p[1], p[2] + (r() - 0.5) * 4] : p));
    out.push({ id: `plate/${i}`, mesh: { vertices, triangles: t } });
  }
  return out;
}

export function fixtures(): Readonly<Record<string, unknown>> {
  const plate = plateWithOpening(3, 2, 0.5, { x0: 1, y0: 0.5, x1: 2, y1: 1.5 }), hollow = join([boxMesh([0, 0, 0], [4, 4, 4]), flip(boxMesh([1, 1, 1], [3, 3, 3]))]), r = rng(5);
  const half = (n: number) => Math.floor(r() * n) / 2;
  return {
    'topology-cases.v1.json': { source: 'src/spatial/geometry/topology-cases.ts', how: 'counted by hand; "why" says how', sha256: digestJson(JSON.parse(JSON.stringify(TOPOLOGY_CASES))), cases: TOPOLOGY_CASES },
    'mesh-reference.v1.json': {
      source: 'src/spatial/geometry/mesh.ts', how: 'answers of the exact rational TypeScript reference',
      // The reference looks for crossings only between faces with an area, as `solidDefect` does.
      meshes: meshes().map(({ id, mesh }) => { const t = topology(mesh); return { id, mesh, topology: t, defect: solidDefect(mesh), ...(t.degenerateFaces ? {} : { crossing: selfIntersection(mesh) }) }; }),
      places: [...[['plate', plate, 7] as const, ['hollow', hollow, 9] as const].map(([id, mesh, n]) => ({ id, mesh, points: Array.from({ length: 150 }, () => { const p: P3 = [half(n), half(n), half(id === 'plate' ? 3 : n) / (id === 'plate' ? 2 : 1)]; return { p, place: locateInSolid(p, mesh) }; }) })),
      // Slanted faces: a face can be behind a point although its box is around the point.
      ...[1, 2, 3].map((k) => { const q = rng(k), mesh = spike(q); return { id: `spike/${k}`, mesh, points: Array.from({ length: 100 }, () => { const p: P3 = [q() * 4 - 2, q() * 4 - 2, q() * 4 - 2]; return { p, place: locateInSolid(p, mesh) }; }) }; })],
    },
    'rotations.v1.json': {
      source: 'src/spatial/geometry/frames.ts', how: 'rotationXYZ in Node; nine numbers, rows first',
      turns: Array.from({ length: 400 }, (_, i) => { const deg = [0, 1, 2].map(() => (i % 4 === 0 ? 90 * Math.floor(r() * 9 - 4) : i % 4 === 1 ? Math.floor(r() * 720 - 360) : (r() - 0.5) * 10 ** (1 + (i % 4)))) as unknown as P3; return { deg, matrix: rotationXYZ(deg).flat() }; }),
    },
  };
}
export const FIXTURE_DIR = new URL('../contracts/native-compute/fixtures/', import.meta.url);
/** One entry of a list on each line, so that a change can be read. */
export const written = (v: unknown): string => JSON.stringify(v, (_, x) => (Object.is(x, -0) ? 0 : x)).replace(/\},\{"(id|deg)"/g, '},\n{"$1"').replace(/\[\{"id"/g, '[\n{"id"') + '\n';

if (process.argv[1]?.endsWith('native-fixtures.ts')) {
  for (const [name, value] of Object.entries(fixtures())) {
    const text = written(value), url = new URL(name, FIXTURE_DIR);
    if (process.argv.includes('--write')) writeFileSync(url, text);
    else if (readFileSync(url, 'utf8') !== text) { console.error(`${name} is not what its source gives`); process.exitCode = 1; }
    console.log(`${name} ${text.length} bytes`);
  }
}
