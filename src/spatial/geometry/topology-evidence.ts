/**
 * Compares a product commit's mesh oracle with the hand-counted cases (#61).
 *   node bin/run.mjs src/spatial/geometry/topology-evidence.ts [product commit]...
 */
import { pathToFileURL } from 'node:url';
import { digestJson } from '../../core/digest.ts';
import { Refusal } from '../../core/refusal.ts';
import { PRODUCT_SHA } from '../../product/pin.ts';
import type { Mesh } from './mesh.ts';
import { productSource } from './product-modules.ts';
import { TOPOLOGY_CASES, type Counts } from './topology-cases.ts';

export const ORACLE_PATH = 'scripts/intelligence/geometry-oracles.mjs';
export interface MeshOracle {
  readonly ORACLE: { readonly name: string; readonly version: string };
  meshTopology(mesh: { vertices: number[][]; triangles: number[][] }): Record<string, unknown>;
}
export const plain = (m: Mesh) => ({ vertices: m.vertices.map((v) => [...v]), triangles: m.triangles.map((t) => [...t]) });

export interface Difference { readonly id: string; readonly field: keyof Counts; readonly expected: unknown; readonly observed: unknown }
/** A field that the oracle does not report counts as a difference. */
export function compareTopology(measure: (m: Mesh) => Partial<Record<keyof Counts, unknown>>): Difference[] {
  return TOPOLOGY_CASES.flatMap(({ id, mesh, expected }) => {
    const seen = measure(mesh);
    return (Object.keys(expected) as (keyof Counts)[]).filter((f) => !Object.is(seen[f], expected[f])).map((field) => ({ id, field, expected: expected[field], observed: seen[field] ?? null }));
  });
}
export const casesDigest = () => digestJson(JSON.parse(JSON.stringify(TOPOLOGY_CASES)));
/** The verdicts a caller acts on. The other fields are diagnostics. */
export const wrongVerdicts = (d: readonly Difference[]) => d.filter((x) => x.field === 'watertight' || x.field === 'genus');
/** One line of the evidence file. The tests make the pinned one again and compare. */
export function evidenceOf(oracle: MeshOracle, commit: string) {
  const differences = compareTopology((m) => oracle.meshTopology(plain(m))), wrong = wrongVerdicts(differences);
  return { commit, pinned: commit === PRODUCT_SHA, oracle: { ...oracle.ORACLE }, wrongVerdicts: wrong, otherDifferences: differences.length - wrong.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const repository = process.env['SCENO_PRODUCT_PATH'];
  if (!repository) throw new Refusal('PRODUCT_NOT_CONFIGURED', 'set SCENO_PRODUCT_PATH to a product checkout');
  const commits = process.argv.slice(2);
  const runs = [];
  for (const commit of commits.length ? commits : [PRODUCT_SHA]) {
    runs.push(evidenceOf(await productSource(repository, undefined, commit).load(ORACLE_PATH) as unknown as MeshOracle, commit));
  }
  console.log(JSON.stringify({ schema: 'sceno.spatial.mesh-topology-evidence/v1', cases: TOPOLOGY_CASES.length, casesSha256: casesDigest(), synthetic: true, runs }, null, 2));
}
