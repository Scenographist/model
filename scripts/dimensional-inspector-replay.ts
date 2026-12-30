/** Run one synthetic inspector edit through the pinned Product preview and undo. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { object, size, v3, type Scene, type Vec3 } from '../src/scene/fixtures/index.ts';
import { productFromEnvironment } from '../src/spatial/geometry/product-modules.ts';

type Mm = readonly [number, number, number];
interface PositionReceipt { readonly world_mm: Mm; readonly plan_mm: readonly [number, number]; readonly cue_tick: number }
interface Move { readonly type: 'move'; readonly id: string; readonly position: Vec3 }
interface Receipt {
  readonly schema: string;
  readonly revision: number;
  readonly objects: readonly { readonly id: string; readonly world_mm: Mm; readonly locked: boolean }[];
  readonly preview: {
    readonly before: PositionReceipt;
    readonly after: PositionReceipt;
    readonly operations: readonly Move[];
    readonly inverse: readonly Move[];
  };
}

const file = process.argv[2] ?? new URL('../contracts/experience/dimensions/inspect/replay.v1.json', import.meta.url);
const trace = JSON.parse(readFileSync(file, 'utf8')) as Receipt;
assert.equal(trace.schema, 'scenographist-model.dimension-inspector-replay/v1');
const product = productFromEnvironment();
assert.ok(!('unavailable' in product), 'the pinned Product checkout and modules are required');
const { validateScene } = await product.load('shared/scene.ts');
const { candidateId, normalizeOps } = await product.load('shared/ranker/spec.ts');
const { acceptProposal, checkCandidate, decide, previewPlan, proposalDiff, reviewFlags, targetsOf } = await product.load('shared/ranker/proposal.ts');

const scene: Scene = {
  id: 'inspector-gallery', projectId: 'inspector-fixture', title: 'Inspector gallery', discipline: 'interior',
  bounds: size(10, 4, 10), revision: trace.revision, settings: {},
  objects: trace.objects.map((row) => {
    const [x, y, z] = row.world_mm.map((v) => v / 1000) as [number, number, number];
    return object(row.id, row.id === 'wall' ? 'wall' : 'box', v3(x, Math.max(y, 0.1), z), size(0.2, 0.2, 0.2), {
      locked: row.locked, notes: 'Original ' + row.id + ' fixture',
    });
  }),
};
assert.deepEqual(validateScene!(scene), []);
const { before, after, operations, inverse } = trace.preview;
assert.equal(operations.length, 1);
const move = operations[0]!, wall = scene.objects.find((row) => row.id === move.id);
assert.ok(wall);
assert.equal(after.world_mm[0] - before.world_mm[0], 500);
assert.equal(after.plan_mm[0] - before.plan_mm[0], 10);
assert.equal(after.cue_tick, before.cue_tick);
const ops = normalizeOps!([...operations]), id = await candidateId!(ops), baseRevision = scene.revision;
const candidate = { id, ops, baseRevision, targets: targetsOf!(scene, ops) };
assert.ok(checkCandidate!(scene, candidate).ok);
assert.equal(checkCandidate!({ ...scene, revision: baseRevision + 1 }, candidate).ok, false);
assert.equal(checkCandidate!({ ...scene, objects: scene.objects.filter((row) => row.id !== wall.id) }, candidate).ok, false);
const original = structuredClone(scene);
assert.deepEqual(
  previewPlan!(scene, [{ id, ops, score: 0, hardFailures: 0, source: null }], baseRevision, [])
    .previewable.map((row: { candidate: { id: string } }) => row.candidate.id),
  [id],
);
assert.deepEqual(proposalDiff!(scene, ops), [{ id: wall.id, field: 'position', before: wall.position, after: move.position }]);
assert.deepEqual(decide!(scene, ops, 'cancel'), { scene: original, undo: null });
assert.deepEqual(scene, original);
const flags = reviewFlags!({ constraints: [], measurements: [] }, ops);
assert.equal(acceptProposal!(scene, { ops, flags }, null).accepted, false);
const accepted = acceptProposal!(scene, { ops, flags }, { status: 'completed', by: 'synthetic review fixture', reviewed: flags });
assert.ok(accepted.accepted && accepted.undo);
assert.deepEqual(accepted.scene, { ...original, revision: baseRevision + 1,
  objects: original.objects.map((row) => row.id === wall.id ? { ...row, position: move.position } : row),
});
assert.deepEqual(normalizeOps!(accepted.undo), normalizeOps!([...inverse]));
const restored = decide!(accepted.scene, accepted.undo, 'accept').scene;
assert.deepEqual(restored, { ...original, revision: baseRevision + 2 });
assert.ok(checkCandidate!(restored, { ...candidate, baseRevision: restored.revision, targets: targetsOf!(restored, ops) }).ok);

console.log(JSON.stringify({
  schema: 'scenographist-model.dimension-product-replay/v1', product: product.sha, evidence: 'synthetic Product functions',
  worldShiftMm: 500, planShiftMm: 10, cueTick: before.cue_tick, options: 1, refused: ['stale-revision', 'deleted-target', 'missing-review'],
  discarded: true, exactUndo: true, reopened: true,
}));
