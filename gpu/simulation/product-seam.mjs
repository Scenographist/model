// The wall of two triangles, with its corners in every order. Reads the product, never writes to it.
//   node --import tsx gpu/simulation/product-seam.mjs <product checkout with native/compute/light.ts>
//   node gpu/simulation/product-seam.mjs proposed        the replacement in blocks.mjs
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const { blocks } = await import(process.argv[2] === 'proposed' ? './blocks.mjs' : pathToFileURL(resolve(process.argv[2], 'native/compute/light.ts')).href);
const { walls, triangles } = JSON.parse(readFileSync(new URL('../../native/crates/sceno-simulation/tests/seam.json', import.meta.url), 'utf8'));
const orders = [[0, 1, 2], [1, 2, 0], [2, 0, 1], [1, 0, 2], [0, 2, 1], [2, 1, 0]], wrong = {}, firsts = {};
let asked = 0;
for (const { name, corners, rays } of walls) for (const one of orders) for (const two of orders) {
  const wall = [one, two].map((order, i) => ({ p: order.map(k => corners[triangles[i][k]]) }));
  for (const r of rays) {
    const to = r.to.map((x, j) => x - r.from[j]), reach = Math.hypot(...to), got = wall.some(t => blocks(t, r.from, to.map(x => x / reach), reach));
    asked++;
    if (got === r.blocked) continue;
    const kind = `${r.kind}: ${r.blocked ? 'light passes' : 'blocked without a wall'}`;
    wrong[kind] = (wrong[kind] ?? 0) + 1;
    firsts[kind] ??= { wall: name, from: r.from, to: r.to, orders: [one, two] };
  }
}
console.log(JSON.stringify({ asked, wrong, firsts }));
process.exit(Object.keys(wrong).length ? 1 : 0);
