/** Replay synthetic layout-study operations against the pinned product's local preview and undo. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { productAt, readCases } from './native-layout-replay.ts';
import type { ProductScene, SceneOp } from '../src/spatial/alternatives/round-trip.ts';

interface InputBlock {
  readonly id: string;
  readonly role: string;
  readonly start: readonly [number, number];
  readonly width: number;
  readonly depth: number;
  readonly height: number;
  readonly locked: boolean;
}
interface StudyOption {
  readonly id: string;
  readonly operations: readonly SceneOp[];
  readonly undo: readonly SceneOp[];
  readonly blockout: readonly { readonly id: string; readonly boundsMm: readonly [number, number, number, number] }[];
}
interface StudyFile {
  readonly schema: string;
  readonly nativeSha256: string;
  readonly rows: readonly {
    readonly input: { scene: string; revision: number; width: number; depth: number; ceiling: number; blocks: readonly InputBlock[] };
    readonly study: { revision: number; options: readonly StudyOption[] };
  }[];
}

const path = process.argv[2];
assert.ok(path, 'pass the JSON emitted by tests.design.layouts.measure');
const recorded = JSON.parse(readFileSync(path, 'utf8')) as StudyFile;
assert.equal(recorded.schema, 'scenographist-model.layout-study/v1');
assert.match(recorded.nativeSha256, /^[0-9a-f]{64}$/);
const product = await productAt(), template = readCases().scene;
let moves = 0, previewed = 0, stale = 0;
for (const { input, study } of recorded.rows) {
  assert.equal(study.revision, input.revision);
  const place = (x: number, z: number, height: number) => ({ x: (x - input.width / 2) / 1000, y: height / 2000, z: (z - input.depth / 2) / 1000 });
  const scene: ProductScene = {
    ...template, id: input.scene, revision: study.revision, bounds: { width: input.width / 1000, depth: input.depth / 1000, height: input.ceiling / 1000 },
    objects: input.blocks.map((block) => ({
      ...template.objects[0]!, id: block.id, parentId: null, kind: 'volume', locked: block.locked, material: null,
      name: block.role, notes: `Original ${block.role}`, rotation: { x: 0, y: 0, z: 0 }, position: place(...block.start, block.height),
      size: { width: block.width / 1000, depth: block.depth / 1000, height: block.height / 1000 },
    })),
  };
  for (const option of study.options) {
    if (!option.operations.length) continue;
    const ops = product.normalizeOps(option.operations), id = await product.candidateId(ops);
    const candidate = { id, ops, baseRevision: scene.revision, targets: product.targetsOf(scene, ops) };
    assert.ok(product.checkCandidate(scene, candidate).ok, option.id);
    assert.equal(product.checkCandidate({ ...scene, revision: scene.revision + 1 }, candidate).ok, false);
    stale++;
    const preview = product.previewPlan(scene, [{ id, ops, score: 0, hardFailures: 0, source: null }], scene.revision, []);
    assert.deepEqual(preview.previewable.map((picked) => picked.candidate.id), [id]);
    assert.ok(product.proposalDiff(scene, ops).every((change) => change.field === 'position'));
    const flags = product.reviewFlags({ constraints: [], measurements: [] }, ops);
    const done = product.acceptProposal(scene, { ops, flags }, { status: 'completed', by: 'synthetic layout fixture', reviewed: flags });
    assert.ok(done.accepted && done.undo, done.reasons.join(', '));
    const byId = (a: SceneOp, b: SceneOp) => a.id.localeCompare(b.id);
    assert.deepEqual(product.normalizeOps(done.undo).sort(byId), product.normalizeOps(option.undo).sort(byId));
    const expected = scene.objects.map((before) => {
      const { boundsMm: [left, near, right, far] } = option.blockout.find((box) => box.id === before.id)!;
      const position = place((left + right) / 2, (near + far) / 2, before.size.height * 1000);
      if (before.locked) assert.deepEqual(position, before.position);
      return { ...before, position };
    });
    assert.equal(product.canonical(done.scene), product.canonical({ ...scene, revision: scene.revision + 1, objects: expected }));
    for (const inverse of [done.undo, option.undo]) {
      const back = product.decide(done.scene, inverse, 'accept');
      assert.equal(product.canonical(back.scene), product.canonical({ ...scene, revision: scene.revision + 2 }));
    }
    moves += ops.length;
    previewed++;
  }
}
assert.ok(previewed >= 4);
console.log(JSON.stringify({ schema: 'scenographist-model.layout-study-product-replay/v1', product: product.commit,
  evidence: 'synthetic scenes through the pinned product', nativeSha256: recorded.nativeSha256, cases: recorded.rows.length, previewed, stale, moves }));
