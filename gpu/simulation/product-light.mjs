// Compares the reference scene with the product's own shadow test. Reads the product, never writes to it.
//   node --import tsx gpu/simulation/product-light.mjs <product checkout with native/compute/light.ts> [scene.json]
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const { blocks } = await import(pathToFileURL(resolve(process.argv[2], 'native/compute/light.ts')).href);
const { points, normals, lights, candela, triangles, lux } = JSON.parse(readFileSync(process.argv[3] ?? new URL('../../native/crates/sceno-simulation/tests/reference.json', import.meta.url), 'utf8')).light;
const solid = triangles.map((p) => ({ p }));
let worst = 0, wrong = 0, dark = 0;
const start = performance.now();
points.forEach((p, i) => lights.forEach((at, k) => {
  const to = at.map((x, j) => x - p[j]), d = Math.hypot(...to), dir = to.map((x) => x / d), cos = dir.reduce((s, x, j) => s + x * normals[i][j], 0) / Math.hypot(...normals[i]);
  const hidden = cos > 0 && solid.some((t) => blocks(t, p, dir, d)), got = cos > 0 && !hidden ? (candela[k] * cos) / d ** 2 : 0, want = lux[i][k];
  if (hidden) dark++;
  if ((got === 0) !== (want === 0)) wrong++;
  else if (want) worst = Math.max(worst, Math.abs(got - want) / want);
}));
const ms = performance.now() - start;
console.log(JSON.stringify({ rays: points.length * lights.length, inShadow: dark, litInOneOnly: wrong, largestRelativeDifference: worst, milliseconds: Math.round(ms) }));
process.exit(wrong || worst > 1e-12 ? 1 : 0);
