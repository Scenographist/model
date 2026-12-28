// The reference and the product against scripts/mesh-oracle-exact.py, which uses other mathematics than both (#61, #23).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { P3 } from '../../../src/spatial/geometry/exact.ts';
import { signedVolumeQ, solidDefect, topology, type Mesh } from '../../../src/spatial/geometry/mesh.ts';
import { ORACLE_PATH, plain, type MeshOracle } from '../../../src/spatial/geometry/topology-evidence.ts';
import { productFromEnvironment, type ProductSource } from '../../../src/spatial/geometry/product-modules.ts';

interface Truth extends Mesh { readonly id: string; readonly expected: Record<string, unknown>; readonly solid: string | null; readonly volume6?: string; readonly points?: readonly [...P3, string][] }
const { cases } = JSON.parse(readFileSync(new URL('../../../contracts/native-compute/fixtures/mesh-truth.v1.json', import.meta.url), 'utf8')) as { cases: readonly Truth[] };
const wrong = (count: (m: Mesh) => object, fields: readonly string[]) => cases.filter((c) => fields.some((f) => !Object.is((count(c) as Record<string, unknown>)[f], c.expected[f]))).map((c) => c.id);
const FIELDS = Object.keys(cases[0]!.expected);

test('the reference gives every count and every verdict', () => {
  assert.equal(cases.length, 312);
  assert.deepEqual(wrong(topology, FIELDS), []);
  for (const c of cases) {
    const got = solidDefect(c);
    if (c.solid === 'inside-out-or-nested') assert.ok(got === 'inward-orientation' || got === 'nested-shell', c.id); else assert.equal(got, c.solid, c.id);
    // The sum is exact here, so it is six times the volume as a fraction.
    if (c.volume6) { const [a, b = '1'] = c.volume6.split('/'); assert.equal(signedVolumeQ(c).toNumber(), Number(a) / Number(b) / 6, c.id); }
  }
});

const python = spawnSync('python3', ['--version']).status === 0;
test('the file is what the oracle writes, and the oracle gives the 30 hand counts', { skip: python ? false : 'there is no python3' }, () => {
  const r = spawnSync('python3', ['-I', fileURLToPath(new URL('../../../scripts/mesh-oracle-exact.py', import.meta.url)), '--check'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
});

const checkout = productFromEnvironment();
test('the pinned product is wrong only where #61 says, and not at all from oracle 2.0.0', { skip: 'unavailable' in checkout ? `candidate not run: ${checkout.unavailable}` : false }, async () => {
  const oracle = await (checkout as ProductSource).load(ORACLE_PATH) as unknown as MeshOracle, count = (m: Mesh) => oracle.meshTopology(plain(m)), fixed = Number(oracle.ORACLE.version.split('.')[0]) >= 2;
  assert.deepEqual(wrong(count, FIELDS.filter((f) => fixed || !['duplicateFaces', 'watertight', 'genus'].includes(f))), []);
  if (fixed) return;
  // Before the repair: a repeat turned the other way passes for closed, and a flat face gets a genus.
  const bad = new Set(wrong(count, ['watertight', 'genus']));
  for (const c of cases.filter((x) => bad.has(x.id))) assert.ok(c.expected['duplicateFaces'] || c.expected['degenerateFaces'], c.id);
  assert.equal(wrong(count, ['watertight']).length, 6);
});
