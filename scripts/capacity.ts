/**
 * Simulated mixed work through the real capacity gate, in virtual time:
 *   node bin/run.mjs scripts/capacity.ts <plan.json> [receipt.json]
 * Prints a table. The receipt holds every cell and can be made again, byte for byte, from the same plan.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import type { Observed } from '../src/bench/hardware/observation.ts';
import { canonicalJson } from '../src/core/json-schema.ts';
import { runCapacity } from '../src/runtime/capacity/load.ts';

const [planFile, out] = process.argv.slice(2);
if (!planFile) throw new Error('usage: capacity.ts <plan.json> [receipt.json]');
const receipt = runCapacity(JSON.parse(readFileSync(planFile, 'utf8'))), s = (o: Observed): string => (o.state === 'available' ? (o.value / 1000).toFixed(1) : '-'), gib = (n: number): string => (n / 2 ** 30).toFixed(1);
console.log(`SIMULATED. No model ran and no hardware was measured. Plan ${receipt.planSha256.slice(0, 12)}, receipt ${receipt.digest.slice(0, 12)}\n`);
console.log('| Context | Answers at once | Load | Within limits | Done a minute | Refused | First text p50 / p95 / p99, s | Interactive wait p95, s | Peak GiB | Fairness | Model loads |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
for (const c of receipt.cells) {
  if (c.state === 'refused') { if (c.load === 1) console.log(`| ${c.contextTokens} | ${c.concurrency} | any | refused | - | all | - | - | needs ${gib(c.peakBytes['needed']!)} | - | - |`); continue; }
  console.log(`| ${c.contextTokens} | ${c.concurrency} | ${c.load} | ${c.withinLimits ? 'yes' : 'no'} | ${c.completedPerMinute.toFixed(1)} | ${(c.refusedShare * 100).toFixed(1)}% | ${s(c.firstTextMs.p50)} / ${s(c.firstTextMs.p95)} / ${s(c.firstTextMs.p99)} | ${s(c.waitMs.interactive.p95)} | ${Object.values(c.peakBytes).map(gib).join(' + ')} | ${c.fairness.state === 'available' ? c.fairness.value.toFixed(3) : '-'} | ${c.modelLoads} |`);
}
console.log('');
for (const e of receipt.saturation) console.log(`${e.contextTokens} tokens, ${e.concurrency} at once: ${e.lastGood === null ? 'no load was within the limits' : `within the limits up to load ${e.lastGood}`}${e.firstBad === null ? ', and none was too much' : `, not at ${e.firstBad}`}`);
if (out) writeFileSync(out, `${canonicalJson(receipt)}\n`);
