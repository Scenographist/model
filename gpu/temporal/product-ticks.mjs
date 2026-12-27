// Writes what the product's own clock answers, for the Rust test. Reads the product, never writes to it.
//   node --import tsx gpu/temporal/product-ticks.mjs <product checkout> <its commit> > native/crates/sceno-temporal/tests/product-ticks.json
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const p = await import(pathToFileURL(resolve(process.argv[2], 'shared/playback/ticks.ts')).href);
let state = 241;
const next = (n) => { state = (state * 48271) % 2147483647; return state % n; };
const rows = [], answer = (f) => { try { return f(); } catch { return null; } };
for (const [num, den] of [[24, 1], [24000, 1001], [25, 1], [30000, 1001], [60, 1], [60000, 1001], [11, 3], [999, 1000], [1, 1000000]]) {
  const rate = { num, den }, most = Math.floor((p.MAX_TICK / p.TICKS_PER_SECOND) * (num / den));
  for (const frame of [0, 1, 2, next(most + 1), next(most + 1), most, most + 2]) for (const how of ['floor', 'ceil', 'nearest']) rows.push(['to', num, den, how, frame, answer(() => p.framesToTicks(frame, rate, how))]);
  for (const tick of [0, 1, next(1e9), next(1e9) * 4e6, p.MAX_TICK, p.MAX_TICK + 1]) for (const how of ['floor', 'ceil', 'nearest']) rows.push(['from', num, den, how, tick, answer(() => p.ticksToFrames(tick, rate, how))]);
}
console.log(JSON.stringify({ product: process.argv[3], file: 'shared/playback/ticks.ts', rows }));
