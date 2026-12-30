import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { canonicalJson } from '../src/core/json-schema.ts';
import { installNetworkGuard } from '../src/net/guard.ts';
import { runContention } from '../src/runtime/capacity/contention.ts';

const { values } = parseArgs({ options: { offline: { type: 'boolean' }, out: { type: 'string' } } });
if (!values.offline) throw new Error('pass --offline to replay the frozen synthetic grid');
installNetworkGuard('deny-all');
const read = (file: string) => JSON.parse(readFileSync(new URL(`../benchmarks/capacity/${file}`, import.meta.url), 'utf8'));
const receipt = runContention(read('small-model.v1.json'), read('large-model.v1.json'), read('contention/grid.v1.json'));
if (values.out) writeFileSync(values.out, `${canonicalJson(receipt)}\n`);
console.log(JSON.stringify({ evidence: receipt.evidence, digest: receipt.digest, profiles: receipt.profiles.map((profile) => ({ name: profile.name, compared: profile.comparisons.length })), saturation: receipt.saturation }));
