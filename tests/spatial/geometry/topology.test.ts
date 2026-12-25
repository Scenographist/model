// Independent mesh fixtures for the product's oracle (#61). The expected counts were made by hand.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { before, describe, test } from 'node:test';
import { PRODUCT_SHA } from '../../../src/product/pin.ts';
import { solidDefect, topology, volumeQ, type Mesh } from '../../../src/spatial/geometry/mesh.ts';
import { productFromEnvironment, type ProductSource } from '../../../src/spatial/geometry/product-modules.ts';
import { TOPOLOGY_CASES } from '../../../src/spatial/geometry/topology-cases.ts';
import { ORACLE_PATH, casesDigest, compareTopology, evidenceOf, plain, wrongVerdicts, type MeshOracle } from '../../../src/spatial/geometry/topology-evidence.ts';
import { rng } from './support.ts';

const TRIANGLE: Mesh['vertices'] = [[0, 0, 0], [1, 0, 0], [0, 1, 0]];
const ORDERS = [[0, 1, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0], [1, 0, 2], [0, 2, 1]] as const;
/** Random faces on few vertices: repeated faces, repeated indices and crowded edges are common. */
function* soups(count: number): Generator<Mesh> {
  const r = rng(61), int = (n: number) => Math.floor(r() * n);
  for (let k = 0; k < count; k++) {
    const vertices = Array.from({ length: 3 + int(4) }, () => [int(3), int(3), int(3)] as const);
    yield { vertices, triangles: Array.from({ length: 1 + int(8) }, () => [int(vertices.length), int(vertices.length), int(vertices.length)] as const) };
  }
}

test('each case adds up: χ = V − E + F, and genus only with a watertight verdict', () => {
  assert.equal(new Set(TOPOLOGY_CASES.map((c) => c.id)).size, TOPOLOGY_CASES.length);
  for (const { id, expected: e } of TOPOLOGY_CASES) {
    assert.equal(e.vertices - e.edges + e.faces, e.eulerCharacteristic, id);
    assert.equal(e.genus !== null, e.watertight, id);
    if (e.genus !== null) assert.equal(2 * e.components - 2 * e.genus, e.eulerCharacteristic, id);
    if (e.watertight) assert.equal(2 * e.edges, 3 * e.faces, `${id}: two faces on every edge`);
  }
});

test('the exact reference agrees with every hand count', () => {
  assert.deepEqual(compareTopology(topology), []);
});

test('two copies of a face, in any order of their corners, enclose nothing', () => {
  for (const a of ORDERS) for (const b of ORDERS) {
    const t = topology({ vertices: TRIANGLE, triangles: [a, b] });
    assert.deepEqual([t.duplicateFaces, t.watertight, t.genus], [1, false, null], `${a} then ${b}`);
  }
});

const saved = JSON.parse(readFileSync(new URL('../../../docs/spatial/evidence/mesh-topology.json', import.meta.url), 'utf8'));
test('a square folded flat with two different diagonals counts as closed, and is still no solid', () => {
  // Two faces lie on the other two without repeating them. Every edge has two faces: V 4, E 6, F 4, χ 2.
  const m: Mesh = { vertices: [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]], triangles: [[0, 1, 2], [0, 2, 3], [0, 3, 1], [1, 3, 2]] }, t = topology(m);
  assert.deepEqual([t.watertight, t.genus, t.duplicateFaces], [true, 0, 0]);
  assert.match(solidDefect(m)!, /./); assert.throws(() => volumeQ(m), { code: 'MALFORMED_INPUT' });
});

test('the committed evidence belongs to these cases, and names the pin', () => {
  assert.equal(saved.casesSha256, casesDigest(), 'cases changed: rerun src/spatial/geometry/topology-evidence.ts');
  assert.equal(saved.runs.filter((r: { pinned: boolean; commit: string }) => r.pinned && r.commit === PRODUCT_SHA).length, 1);
});

const checkout = productFromEnvironment();
const skip = 'unavailable' in checkout ? `candidate not run: ${checkout.unavailable}` : false;
describe('the pinned product oracle', { skip }, () => {
  let oracle: MeshOracle, fixed: boolean;
  before(async () => {
    oracle = await (checkout as ProductSource).load(ORACLE_PATH) as unknown as MeshOracle;
    fixed = Number(oracle.ORACLE.version.split('.')[0]) >= 2;
  });

  test('has the wrong verdicts of #61 until the pin has oracle 2.0.0, and no others', () => {
    const wrong = wrongVerdicts(compareTopology((m) => oracle.meshTopology(plain(m)))).map((d) => `${d.id} ${d.field}`).sort();
    // When the pin moves past the product fix this list must be empty. Do not extend it.
    assert.deepEqual(wrong, fixed ? [] : [
      'degenerate/flat-side-of-a-closed-tetrahedron genus', 'degenerate/one-index genus', 'degenerate/repeated-index genus',
      'duplicate/cube-beside-sheet genus', 'duplicate/cube-beside-sheet watertight',
      'duplicate/reversed genus', 'duplicate/reversed watertight',
    ]);
  });

  test('gives the committed evidence again', () => {
    assert.deepEqual(saved.runs.find((r: { pinned: boolean }) => r.pinned), JSON.parse(JSON.stringify(evidenceOf(oracle, PRODUCT_SHA))));
  });

  test('agrees on 3,000 random face soups, apart from that defect', () => {
    let repeated = 0, proper = 0;
    for (const m of soups(3000)) {
      const ours = topology(m), theirs = oracle.meshTopology(plain(m)), what = JSON.stringify(m.triangles);
      for (const f of ['vertices', 'edges', 'faces', 'components', 'boundaryEdges', 'nonManifoldEdges', 'inconsistentEdges', 'degenerateFaces', 'eulerCharacteristic'] as const) assert.equal(theirs[f], ours[f], `${f} of ${what}`);
      // A face that names a vertex twice has no corner there, so what fan it belongs to is only a convention.
      if (m.triangles.every((t) => new Set(t).size === 3)) { assert.equal(theirs['nonManifoldVertices'], ours.nonManifoldVertices, what); proper++; }
      if (ours.duplicateFaces) repeated++;
      if (fixed) assert.equal(theirs['duplicateFaces'], ours.duplicateFaces, what);
      if (fixed || !(ours.duplicateFaces || ours.degenerateFaces)) assert.deepEqual([theirs['watertight'], theirs['genus']], [ours.watertight, ours.genus], what);
    }
    assert.ok(repeated > 300, `${repeated} soups had a repeated face`);
    assert.ok(proper > 200, `${proper} soups had only proper faces`);
  });

  test('agrees on closed meshes with up to two faces removed, turned or repeated', () => {
    const r = rng(62), closed = TOPOLOGY_CASES.filter((c) => c.expected.watertight), seen = { true: 0, false: 0 };
    for (let k = 0; k < 400; k++) {
      const { mesh } = closed[k % closed.length]!, faces = [...mesh.triangles];
      for (let edits = Math.floor(r() * 3); edits > 0; edits--) {
        const at = Math.floor(r() * faces.length), [a, b, c] = faces[at]!, how = Math.floor(r() * 3);
        if (how === 0) faces.splice(at, 1); else if (how === 1) faces[at] = [c, b, a]; else faces.push([b, c, a]);
      }
      const m = { vertices: mesh.vertices, triangles: faces }, ours = topology(m), theirs = oracle.meshTopology(plain(m)), what = JSON.stringify(faces);
      seen[`${ours.watertight}`]++;
      for (const f of ['components', 'boundaryEdges', 'nonManifoldEdges', 'nonManifoldVertices', 'inconsistentEdges', 'eulerCharacteristic'] as const) assert.equal(theirs[f], ours[f], `${f} of ${what}`);
      if (fixed || !ours.duplicateFaces) assert.deepEqual([theirs['watertight'], theirs['genus']], [ours.watertight, ours.genus], what);
    }
    assert.ok(seen.true > 100 && seen.false > 100, JSON.stringify(seen));
  });

  test('does not change its input', () => {
    const m = plain({ vertices: TRIANGLE, triangles: [[2, 1, 0], [0, 1, 2]] }), was = structuredClone(m);
    oracle.meshTopology(m);
    assert.deepEqual(m, was);
  });
});
