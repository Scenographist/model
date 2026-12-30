/** The same boxes and questions as `sceno-spatial/examples/measure_spatial.rs`, answered in TypeScript (#223). `node bin/run.mjs scripts/native-boxes-benchmark.ts <boxes>` */
import { performance } from 'node:perf_hooks';
import { aabbOverlap, sweptAabb, type Aabb } from '../src/spatial/geometry/bounds.ts';
import type { P3 } from '../src/spatial/geometry/exact.ts';

const packedOnly = process.argv.includes('--packed-only');
const n = Number(process.argv[2] ?? 100_000), side = Math.cbrt(n) * 2;
let seed = 1;
const random = () => (seed = (seed * 48_271) % 2_147_483_647) / 2_147_483_647, point = (): P3 => [random() * side, random() * side, random() * side], grown = (a: P3, by: number): Aabb => ({ min: a, max: [a[0] + by, a[1] + by, a[2] + by] });
const boxes = Array.from({ length: n }, () => grown(point(), 1)), asked = Array.from({ length: 5000 }, () => [point(), point()] as const);
const moved = boxes.map(({ min }) => grown([min[0] + 0.1, min[1], min[2] - 0.1], 1));
const pack = (target: Float64Array, source: readonly Aabb[]) => {
  for (let i = 0, j = 0; i < source.length; i++, j += 6) {
    const { min, max } = source[i]!;
    target[j] = min[0];
    target[j + 1] = min[1];
    target[j + 2] = min[2];
    target[j + 3] = max[0];
    target[j + 4] = max[1];
    target[j + 5] = max[2];
  }
};
const sample = (what: string, values: number[], unit: string) => {
  const count = values.length;
  values.sort((a, b) => a - b);
  console.log(`${what.padEnd(34)} p50 ${values[count >> 1]!.toFixed(2).padStart(9)} ${unit}  p95 ${values[Math.floor(count * 0.95)]!.toFixed(2).padStart(9)} ${unit}  (${count})`);
};
let flat = new Float64Array(n * 6);
pack(flat, boxes);
pack(flat, moved);
const builds = [], refreshes = [];
for (let i = 0; i < (n > 300_000 ? 5 : 15); i++) {
  let start = performance.now();
  flat = new Float64Array(n * 6);
  pack(flat, boxes);
  builds.push(performance.now() - start);
  start = performance.now();
  pack(flat, moved);
  refreshes.push(performance.now() - start);
}
/** A loop over plain numbers, which is what a TypeScript caller without an index would write. */
const loop = {
  overlap(p: P3) { const out: number[] = []; for (let i = 0, j = 0; i < n; i++, j += 6) if (flat[j]! <= p[0] + 2 && flat[j + 3]! >= p[0] && flat[j + 1]! <= p[1] + 2 && flat[j + 4]! >= p[1] && flat[j + 2]! <= p[2] + 2 && flat[j + 5]! >= p[2]) out.push(i); return out.length; },
  nearest(p: P3) { let best = Infinity, item = -1; for (let i = 0, j = 0; i < n; i++, j += 6) { let d = 0; for (let k = 0; k < 3; k++) { const x = Math.max(0, flat[j + k]! - p[k as 0], p[k as 0] - flat[j + 3 + k]!); d += x * x; } if (d < best) { best = d; item = i; } } return item; },
  segment(p: P3, q: P3, side = 0) {
    let best = Infinity, item = -1;
    for (let i = 0, j = 0; i < n; i++, j += 6) {
      let a = 0, b = 1;
      for (let k = 0; k < 3; k++) { const v = q[k as 0] - p[k as 0], s = (flat[j + k]! - side - p[k as 0]) / v, t = (flat[j + 3 + k]! - p[k as 0]) / v; a = Math.max(a, Math.min(s, t)); b = Math.min(b, Math.max(s, t)); }
      if (a <= b && a < best) { best = a; item = i; }
    }
    return item;
  },
};
let checksum = 0;
const time = (what: string, count: number, f: (p: P3, q: P3) => number) => {
  const measure = ([p, q]: readonly [P3, P3]) => {
    const start = performance.now();
    const result = f(p, q);
    const elapsed = (performance.now() - start) * 1000;
    checksum += result;
    return elapsed;
  };
  if (count > 100) for (const [p, q] of asked.slice(0, 100)) checksum += f(p, q);
  sample(what, asked.slice(0, count).map(measure), 'µs');
};
console.log(`${n} boxes, Node ${process.version}`);
sample('packed array: build', builds, 'ms');
sample('packed array: refresh', refreshes, 'ms');
const many = n > 300_000 ? 60 : 5000, few = n > 20_000 ? 5 : 20;
time('loop: overlap of 2 m', many, loop.overlap);
time('loop: nearest', many, loop.nearest);
time('loop: first on a segment', many, loop.segment);
// Moving a 0.5 m box is equivalent to moving its minimum corner against the expanded obstacle.
time('loop: first for a moving box', many, (p, q) => loop.segment(p, q, 0.5));
console.log(`packed loop peak ${process.resourceUsage().maxRSS} KiB; checksum ${checksum}`);
if (!packedOnly && n <= 100_000) {
  time('exact reference: overlap of 2 m', few, (p) => { const b = grown(p, 2); return moved.filter((x) => aabbOverlap(x, b).relation !== 'disjoint').length; });
  time('exact reference: first on a segment', few, (p, q) => moved.map((b) => sweptAabb({ min: p, max: p }, [q[0] - p[0], q[1] - p[1], q[2] - p[2]], b)).filter((x) => x).length);
  console.log(`peak with exact oracle ${process.resourceUsage().maxRSS} KiB; checksum ${checksum}`);
}
