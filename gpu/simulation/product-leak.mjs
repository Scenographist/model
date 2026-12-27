// Does light pass between the two triangles of a wall? Every ray here crosses the wall well inside its border, so each
// one has to be blocked, whatever way the wall is cut into triangles. Reads the product, never writes to it.
//   node --import tsx gpu/simulation/product-leak.mjs <product checkout with native/compute/light.ts>
//   node gpu/simulation/product-leak.mjs proposed        the replacement in blocks.mjs
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const { blocks } = await import(process.argv[2] === 'proposed' ? './blocks.mjs' : pathToFileURL(resolve(process.argv[2], 'native/compute/light.ts')).href);
const y = 2.0999999999999996, low = [0.12, 1.2799999999999998], high = [1.12, 2.28];
const [a, b, c, d] = [[low[0], y, low[1]], [high[0], y, low[1]], [high[0], y, high[1]], [low[0], y, high[1]]];
const wall = [{ p: [a, b, c] }, { p: [a, c, d] }];
let rays = 0, through = 0, example = null, missed = 0;
for (let lamp = 0; lamp < 200; lamp++) {
  const at = [-2 + 0.031 * lamp, 3 + 0.017 * (lamp % 7), 0.5 + 0.011 * lamp], k = y / (at[1] - y);
  for (let i = 1; i < 200; i++) {
    const s = i / 200, q = [0, 1].map((j) => low[j] + s * (high[j] - low[j]));
    // From the floor to the lamp, through the point q of the diagonal, then the same ray moved 10 cm past the wall.
    const from = [q[0] - (at[0] - q[0]) * k, 0, q[1] - (at[2] - q[1]) * k];
    const ask = (from, at) => { const to = at.map((x, j) => x - from[j]), reach = Math.hypot(...to); return wall.some((t) => blocks(t, from, to.map((x) => x / reach), reach)); };
    rays++;
    if (!ask(from, at)) { through++; example ??= { from, at }; }
    const past = (p) => [p[0] + 1.1 - (q[0] - low[0]), p[1], p[2]];
    if (ask(past(from), past(at))) missed++;
  }
}
console.log(JSON.stringify({ rays, throughTheWall: through, blockedBesideTheWall: missed, example }));
process.exit(through || missed ? 1 : 0);
