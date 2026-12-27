// How long the product's conversion takes for a million frames.
//   node --import tsx gpu/temporal/bench-ticks.mjs <product checkout>
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const { framesToTicks } = await import(pathToFileURL(resolve(process.argv[2], 'shared/playback/ticks.ts')).href);
for (const [num, den] of [[30000, 1001], [11, 3]]) {
  const ms = [];
  for (let k = 0; k < 7; k++) { const start = performance.now(); let sum = 0; for (let f = 0; f < 1e6; f++) sum += framesToTicks(f, { num, den }); ms.push(performance.now() - start); if (!sum) process.exit(1); }
  console.log(JSON.stringify({ frames: 1e6, rate: `${num}/${den}`, ms: Number(ms.sort((a, b) => a - b)[3].toFixed(1)) }));
}
