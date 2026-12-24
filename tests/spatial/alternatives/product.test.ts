// The pinned product proposes layouts for its public three-room case; the checker here judges them without its help.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { productFromEnvironment, type ProductSource } from '../../../src/spatial/geometry/product-modules.ts';
import { check } from '../../../src/spatial/alternatives/check.ts';
import { findAlternatives, type Problem } from '../../../src/spatial/alternatives/index.ts';
import { fromSpatialPlan } from '../../../src/spatial/routes/index.ts';
import { rect, threeRoomPlan } from '../routes/support.ts';

const found = productFromEnvironment(), skip = 'unavailable' in found ? `candidate not run: ${found.unavailable}` : false, product = found as ProductSource;
const problem = (diameterM: number): Problem => {
  const p = threeRoomPlan(), scene = fromSpatialPlan(p), stop = (i: number) => { const s = (p as any).route.stops[i].at; return [s.x, s.z] as const; }, footprint = { diameterM, marginM: 0, heightM: null };
  return {
    scene, revision: 7, seed: 1, budget: 6, outputs: {}, goals: [{ id: 'move', kind: 'movement', weight: 1, scale: 1 }],
    limits: [0, 1, 2].map((i) => ({ id: `seg-${i + 1}`, kind: 'passage', from: stop(i), to: stop(i + 1), footprint })),
    freedoms: [{ object: 'plinth', zone: rect(6, 0, 12, 6), maxMoveM: 9 }, { object: 'bench', zone: rect(0, 6, 12, 10), maxMoveM: 12 }],
  };
};
describe('pinned product alternatives', { skip }, () => {
  test('every layout it proposes passes the independent limits', async () => {
    const { generateAlternatives } = await product.load('shared/spatial-eval/generate.ts'), plan = threeRoomPlan(), r = generateAlternatives!(plan, { seed: 1, expectedRevision: 7 });
    assert.equal(r.refusal, null);
    assert.ok(r.candidates.length >= 2);
    for (const c of r.candidates) {
      const q = problem(0.9), moves = c.ops.map((o: any) => { const from = plan.objects.find((x) => x.id === o.id)!.centre; return { object: o.id, by: [o.to.x - from.x, o.to.z - from.z] as const }; });
      assert.deepEqual(check(q, q.scene, moves).failures, [], c.id);
    }
  });
  test('at 1.3 m both refuse; ours proves it with openings of its own finding', async () => {
    const { generateAlternatives } = await product.load('shared/spatial-eval/generate.ts'), r = generateAlternatives!({ ...threeRoomPlan(), minClearWidthM: 1.3 }, { seed: 1, expectedRevision: 7 }), mine = findAlternatives(problem(1.3));
    assert.deepEqual([r.refusal.reason, r.refusal.cites], ['incompatible-constraints', ['op-ab', 'op-ac']]);
    assert.equal(mine.status, 'infeasible');
    // Room A has two ways out, 1.0 m and 0.6 m wide.
    for (const id of ['op-ab', 'op-ac']) assert.ok(mine.conflicts.find((c) => c.limit === 'seg-1')!.ids.includes(id), id);
  });
  test('without a scale both decline to measure', async () => {
    const { generateAlternatives } = await product.load('shared/spatial-eval/generate.ts'), plan = { ...threeRoomPlan(), units: null } as any, q = problem(0.9);
    assert.equal(generateAlternatives!(plan, { seed: 1, expectedRevision: 7 }).refusal.reason, 'missing-scale');
    assert.equal(findAlternatives({ ...q, scene: fromSpatialPlan(plan) }).status, 'cannot-measure');
  });
});
