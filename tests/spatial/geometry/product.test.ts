// The pinned product as candidate. Needs SCENO_PRODUCT_PATH and
// SCENO_PRODUCT_MODULES; without them the tests are skipped with the reason,
// which is not a pass.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { before, describe, test } from 'node:test';
import { CASES, LENGTH } from '../../../src/spatial/geometry/cases.ts';
import type { P2, P3 } from '../../../src/spatial/geometry/exact.ts';
import { casesDigest } from '../../../src/spatial/geometry/evidence.ts';
import { PRODUCT_SHA } from '../../../src/product/pin.ts';
import { productCandidate } from '../../../src/spatial/geometry/product.ts';
import { productFromEnvironment, type ProductSource } from '../../../src/spatial/geometry/product-modules.ts';
import { exactReference } from '../../../src/spatial/geometry/reference.ts';
import { runCases, type Operations } from '../../../src/spatial/geometry/suite.ts';
import { between, rng, starPolygon } from './support.ts';

const checkout = productFromEnvironment();
const skip = 'unavailable' in checkout ? `candidate not run: ${checkout.unavailable}` : false;

describe('pinned product geometry', { skip }, () => {
  let ops: Operations, rows: ReturnType<typeof runCases>;
  const ref = exactReference.operations as Operations;
  before(async () => {
    const candidate = await productCandidate(checkout as ProductSource);
    ops = candidate.operations as Operations;
    rows = runCases(candidate, CASES);
  });
  const close = (a: number, b: number, what: string) => assert.ok(Math.abs(a - b) <= LENGTH.abs + LENGTH.rel * Math.abs(b), `${what}: ${a} against ${b}`);

  test('hand-derived cases: no failure, and what is missing is named', () => {
    assert.deepEqual(rows.filter((r) => r.status === 'fail').map((r) => [r.id, r.expected, r.observed]), []);
    // The product has no solid Boolean and no polygon offset at the pin.
    assert.deepEqual([...new Set(rows.filter((r) => r.status === 'unsupported').map((r) => r.quantity))].sort(), ['mesh.intersectionVolume', 'mesh.unionVolume', 'polygon.offsetArea']);
  });

  test('random concave polygons: area, contact, intersection area and distance', () => {
    const r = rng(11);
    for (let i = 0; i < 150; i++) {
      const p = starPolygon(r, 3 + Math.floor(r() * 9), [0, 0], 2), q = starPolygon(r, 3 + Math.floor(r() * 9), [between(r, -4, 4), between(r, -4, 4)], 2);
      close(ops['polygon.area'](p), ref['polygon.area'](p), `area ${i}`);
      assert.equal(ops['polygon.intersects'](p, q), ref['polygon.intersects'](p, q), `intersects ${i}`);
      close(ops['polygon.intersectionArea'](p, q), ref['polygon.intersectionArea'](p, q), `intersection ${i}`);
      close(ops['polygon.distance'](p, q), ref['polygon.distance'](p, q), `distance ${i}`);
      const at: P2 = [between(r, -2, 2), between(r, -2, 2)];
      assert.equal(ops['polygon.contains'](at, p), ref['polygon.contains'](at, p), `contains ${i}`);
    }
  });

  test('random routes and rotated boxes', () => {
    const r = rng(12), v = (s: number): P3 => [between(r, -s, s), between(r, -s, s), between(r, -s, s)];
    for (let i = 0; i < 300; i++) {
      const path: P2[] = Array.from({ length: 4 }, () => [between(r, -5, 5), between(r, -5, 5)]), obstacles = [starPolygon(r, 5, [2, 2], 1), starPolygon(r, 6, [-2, 1], 1)];
      close(ops['path.clearance'](path, obstacles), ref['path.clearance'](path, obstacles), `clearance ${i}`);
      const box = { centre: v(3), size: [between(r, 0.1, 3), between(r, 0.1, 3), between(r, 0.1, 3)] as P3, rotation: v(360) }, a = v(6), b = v(6);
      close(ops['segment.boxEntry'](a, b, box), ref['segment.boxEntry'](a, b, box), `entry ${i}`);
      const m = ops['box.aabb'](box), n = ref['box.aabb'](box);
      [...m.min, ...m.max].forEach((x, k) => close(x, [...n.min, ...n.max][k]!, `aabb ${i}`));
    }
  });

  test('declared difference: the product treats points within 1 nm of an edge as on it', () => {
    const unit: P2[] = [[0, 0], [1, 0], [1, 1], [0, 1]], p: P2 = [1 + 5e-10, 0.5];
    assert.equal(ops['polygon.contains'](p, unit), true);
    assert.equal(ref['polygon.contains'](p, unit), false);
    assert.equal(ops['polygon.contains']([1 + 2e-9, 0.5], unit), false);
  });
});

test('the committed evidence was produced from the current cases and has no failure', () => {
  const saved = JSON.parse(readFileSync(new URL('../../../docs/spatial/evidence/geometry-product.json', import.meta.url), 'utf8'));
  assert.equal(saved.casesSha256, casesDigest(CASES), 'cases changed: rerun src/spatial/geometry/evidence.ts');
  assert.equal(saved.candidate.version, PRODUCT_SHA);
  assert.equal(saved.rows.length, CASES.length);
  assert.equal(saved.summary.fail, 0);
});
