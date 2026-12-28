// The native geometry program (#221) against the TypeScript reference, through its real input and output.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { FIXTURE_DIR, fixtures, written } from '../../scripts/native-fixtures.ts';
import { frame, readFrames, type Answer, type Section } from '../../scripts/native-client.ts';
import { meshDigest } from '../../src/spatial/geometry/acceleration.ts';
import { boxMesh, plateWithOpening, signedVolumeQ, solidDefect, topology, type Mesh } from '../../src/spatial/geometry/mesh.ts';

const program = ['release', 'debug'].map((p) => fileURLToPath(new URL(`../../native/target/${p}/sceno-native`, import.meta.url))).find(existsSync);
const skip = program ? false : 'native/target has no sceno-native; run "cargo build --locked" in native/';

test('the shared fixtures are what their TypeScript source gives', () => {
  for (const [name, value] of Object.entries(fixtures())) assert.equal(readFileSync(new URL(name, FIXTURE_DIR), 'utf8'), written(value), `${name}: run node bin/run.mjs scripts/native-fixtures.ts --write`);
});

const sections = (m: Mesh): Section[] => [{ tag: 1, kind: 'f64', data: Float64Array.from(m.vertices.flat()) }, { tag: 2, kind: 'u32', data: Uint32Array.from(m.triangles.flat()) }];
const ask = (requests: readonly { what: number; sections: readonly Section[]; steps?: number }[]): Answer[] => {
  const r = spawnSync(program!, [], { input: Buffer.concat(requests.map((q, i) => frame({ ...q, id: i + 1 }))), maxBuffer: 1 << 26 });
  assert.equal(r.status, 0, r.stderr.toString());
  const all = readFrames(r.stdout);
  assert.deepEqual(all.map((a) => a.id), requests.map((_, i) => i + 1));
  return all;
};
const say = (a: Answer, tag: number) => a.sections.get(tag)?.bytes.toString('utf8');
const counts = (a: Answer) => {
  const b = a.sections.get(1)!.bytes, n = (i: number) => Number(b.readBigUInt64LE(8 * i));
  return {
    vertices: n(0), edges: n(1), faces: n(2), components: n(3), boundaryEdges: n(4), nonManifoldEdges: n(5), nonManifoldVertices: n(6), inconsistentEdges: n(7), degenerateFaces: n(8), duplicateFaces: n(9),
    unusedVertices: n(10), coincidentVertices: n(11), eulerCharacteristic: Number(b.readBigInt64LE(96)), watertight: n(13) === 1, genus: n(14) ? Number(b.readBigInt64LE(120)) : null,
  };
};
const box = boxMesh([0.1, 0.2, 0.3], [1.1, 1.7, 2.3]), plate = plateWithOpening(3, 2, 0.5, { x0: 1, y0: 0.5, x1: 2, y1: 1.5 });
const cases: Mesh[] = [box, plate, { ...box, triangles: box.triangles.slice(1) }, { ...box, triangles: box.triangles.map(([a, b, c]) => [a, c, b] as const) }, { vertices: [[0, 0, 0], [1, 0, 0], [0, 1, 0]], triangles: [[0, 1, 2], [2, 1, 0]] },
  // Two pairs of cones over one triangle that pass through each other exactly along its sides.
  { vertices: [1, 2].flatMap((h) => [[0, 0, 0], [3, 0, 0], [0, 3, 0], [1, 1, h], [1, 1, h - 3]] as [number, number, number][]), triangles: [0, 5].flatMap((n) => [[0, 1, 3], [1, 2, 3], [2, 0, 3], [1, 0, 4], [2, 1, 4], [0, 2, 4]].map((t) => t.map((i) => i + n) as [number, number, number])) }];

test('the program gives the digest, the counts, the verdict and the volume of the reference', { skip }, () => {
  const all = ask(cases.flatMap((m) => [2, 3, 4].map((what) => ({ what, sections: sections(m) }))));
  cases.forEach((m, i) => {
    const [digest, topo, solid] = all.slice(3 * i, 3 * i + 3) as [Answer, Answer, Answer], why = solidDefect(m);
    assert.ok([digest, topo, solid].every((a) => a.what === 0));
    assert.equal(say(digest, 1), meshDigest(m));
    assert.deepEqual(counts(topo), topology(m));
    assert.deepEqual(counts(solid), topology(m));
    assert.equal(say(solid, 3) ?? null, why);
    if (why) return assert.equal(solid.sections.has(2), false, 'no volume without a solid');
    const b = solid.sections.get(2)!.bytes, exact = signedVolumeQ(m).toNumber();
    assert.ok(Math.abs(b.readDoubleLE(0) - exact) <= b.readDoubleLE(8) && b.readDoubleLE(8) < 1e-14, `${b.readDoubleLE(0)} ± ${b.readDoubleLE(8)}, exact ${exact}`);
  });
});

test('the program refuses with the codes of the reference and goes on', { skip }, () => {
  const [far, nan, none, budget, good] = ask([
    { what: 3, sections: sections({ ...box, vertices: box.vertices.map((p) => [p[0] * 1e5, p[1], p[2]]) }) }, { what: 3, sections: sections({ ...box, vertices: box.vertices.map(() => [NaN, 0, 0]) }) },
    { what: 3, sections: sections({ ...box, triangles: [[0, 1, 99]] }) }, { what: 4, steps: 10, sections: sections(box) }, { what: 4, sections: sections(box) },
  ]) as [Answer, Answer, Answer, Answer, Answer];
  assert.deepEqual([far, nan, none, budget].map((a) => [a.what, say(a, 1)]), [[1, 'OUT_OF_BOUNDS'], [1, 'NON_FINITE'], [1, 'MALFORMED_INPUT'], [1, 'WORK_BUDGET']]);
  assert.equal(good.what, 0);
});
