/** The same boxes and questions as `sceno-spatial/examples/measure_spatial.rs`, answered in TypeScript (#223). `node bin/run.mjs scripts/native-boxes-benchmark.ts <boxes>` */
import { performance } from 'node:perf_hooks';
import { aabbOverlap, sweptAabb, type Aabb } from '../src/spatial/geometry/bounds.ts';
import type { P3 } from '../src/spatial/geometry/exact.ts';

const n = Number(process.argv[2] ?? 100_000), side = Math.cbrt(n) * 2;
let seed = 1;
const random = () => (seed = (seed * 48_271) % 2_147_483_647) / 2_147_483_647, point = (): P3 => [random() * side, random() * side, random() * side], grown = (a: P3, by: number): Aabb => ({ min: a, max: [a[0] + by, a[1] + by, a[2] + by] });
const boxes = Array.from({ length: n }, () => grown(point(), 1)), asked = Array.from({ length: 5000 }, () => [point(), point()] as const);
const flat = Float64Array.from(boxes.flatMap((b) => [...b.min, ...b.max]));
/** A loop over plain numbers, which is what a TypeScript caller without an index would write. */
const loop = {
  overlap(p: P3) { const out: number[] = []; for (let i = 0, j = 0; i < n; i++, j += 6) if (flat[j]! <= p[0] + 2 && flat[j + 3]! >= p[0] && flat[j + 1]! <= p[1] + 2 && flat[j + 4]! >= p[1] && flat[j + 2]! <= p[2] + 2 && flat[j + 5]! >= p[2]) out.push(i); return out.length; },
  nearest(p: P3) { let best = Infinity, item = -1; for (let i = 0, j = 0; i < n; i++, j += 6) { let d = 0; for (let k = 0; k < 3; k++) { const x = Math.max(0, flat[j + k]! - p[k as 0], p[k as 0] - flat[j + 3 + k]!); d += x * x; } if (d < best) { best = d; item = i; } } return item; },
  segment(p: P3, q: P3) {
    let best = Infinity, item = -1;
    for (let i = 0, j = 0; i < n; i++, j += 6) {
      let a = 0, b = 1;
      for (let k = 0; k < 3; k++) { const v = q[k as 0] - p[k as 0], s = (flat[j + k]! - p[k as 0]) / v, t = (flat[j + 3 + k]! - p[k as 0]) / v; a = Math.max(a, Math.min(s, t)); b = Math.min(b, Math.max(s, t)); }
      if (a <= b && a < best) { best = a; item = i; }
    }
    return item;
  },
};
const time = (what: string, count: number, f: (p: P3, q: P3) => unknown) => {
  const t = asked.slice(0, count).map(([p, q]) => { const s = performance.now(); f(p, q); return (performance.now() - s) * 1000; }).sort((a, b) => a - b);
  console.log(`${what.padEnd(34)} p50 ${t[count >> 1]!.toFixed(0).padStart(9)} µs  p95 ${t[Math.floor(count * 0.95)]!.toFixed(0).padStart(9)} µs  (${count})`);
};
console.log(`${n} boxes, Node ${process.version}`);
const many = n > 300_000 ? 60 : 300, few = n > 20_000 ? 5 : 20;
time('loop: overlap of 2 m', many, loop.overlap);
time('loop: nearest', many, loop.nearest);
time('loop: first on a segment', many, loop.segment);
if (n <= 100_000) {
  time('exact reference: overlap of 2 m', few, (p) => { const b = grown(p, 2); return boxes.filter((x) => aabbOverlap(x, b).relation !== 'disjoint').length; });
  time('exact reference: first on a segment', few, (p, q) => boxes.map((b) => sweptAabb({ min: p, max: p }, [q[0] - p[0], q[1] - p[1], q[2] - p[2]], b)).filter((x) => x).length);
}
console.log(`peak ${(process.resourceUsage().maxRSS / 1024).toFixed(0)} MB`);
