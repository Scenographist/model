/**
 * The mixed load of `benchmarks/capacity/mix.v1.json` in virtual time. It is a simulation: no model, process or
 * device is used, and its times come from the invented rates in that file.
 *
 *   node bin/run.mjs scripts/capacity-load.ts [mix.json]
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { envelope, type LoadResult, type Mix, mixDigest, runLoad } from '../src/testing/capacity-load.ts';

const path = process.argv[2] ?? fileURLToPath(new URL('../benchmarks/capacity/mix.v1.json', import.meta.url)), mix = JSON.parse(readFileSync(path, 'utf8')) as Mix, results: LoadResult[] = [];
for (const clients of mix.concurrency) for (const governed of [true, false]) results.push(await runLoad(mix, { clients }, { governed }));
for (const perMinute of mix.arrivalsPerMinute) results.push(await runLoad(mix, { perMinute }));
// The same load without a governor, where it matters most.
results.push(await runLoad(mix, { perMinute: Math.max(...mix.arrivalsPerMinute) }, { governed: false }));
const sound = results.filter((r) => r.governed).every(({ machine: m }) => !m.overcommitted && !m.startedTwice && !m.foreignScope && !m.ranAfterRefusal && !m.leftOver);
console.log(JSON.stringify({ schema: 'sceno.model.capacity-simulation/v1', evidence: 'simulated: no model, process or device', mix: mixDigest(mix), requests: mix.requests, sound, envelope: envelope(mix, results.filter((r) => r.governed)), results }, null, 1));
process.exitCode = sound ? 0 : 1;
