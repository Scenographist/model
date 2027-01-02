/** Apply one synthetic scenic blockout through the pinned Product proposer and undo it. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PRODUCT_SHA } from '../src/product/pin.ts';
import { openProposer } from '../src/scene/proposals/index.ts';
import { accepted, contract } from '../tests/scene/support.ts';

const path = process.argv[2];
assert.ok(path, 'pass the JSON emitted by tests.design.templates.test_folded_lantern');
const input = JSON.parse(readFileSync(path, 'utf8')) as {
  scene: unknown;
  preview: { sceneEditRequest: unknown; proof: { route: string } };
};
const product = await contract();
const original = accepted(product.readScene(input.scene));
const baseline = structuredClone(original);
const proposer = await openProposer(product, { mayPropose: () => ({ allowed: true, reference: 'synthetic scenic fixture' }) });
const draft = proposer.propose(input.preview.sceneEditRequest, original);
assert.ok(draft.status === 'draft', JSON.stringify(draft));
assert.equal(proposer.revalidate(draft, original).status, 'ready-for-review');
assert.deepEqual(original, baseline);

const fitted = accepted(product.dryRun(original, draft.envelope, draft.batch)).scene;
assert.deepEqual(fitted.objects.slice(0, original.objects.length), original.objects);
assert.deepEqual(fitted.settings, original.settings);
const newParts = fitted.objects.slice(original.objects.length);
assert.deepEqual(newParts.map(({ role, size }) => [role, size]), [
  ['lantern-left-fin', { width: 0.32, height: 2.2, depth: 0.36 }],
  ['lantern-right-fin', { width: 0.32, height: 2.2, depth: 0.36 }],
  ['lantern-plinth', { width: 1.1, height: 0.9, depth: 0.52 }],
]);
assert.deepEqual(newParts.map(({ position }) => position), [
  { x: -2.1, y: 1.1, z: 2.6 }, { x: 2.1, y: 1.1, z: 2.6 }, { x: 0, y: 0.45, z: 3.2 },
]);
assert.equal(input.preview.proof.route, 'bypass');
const stale = proposer.propose(input.preview.sceneEditRequest, fitted);
assert.ok(stale.status === 'refused' && stale.refusal.code === 'stale-revision');
assert.ok(draft.compensation.status === 'verified');
const restored = accepted(product.dryRun(fitted, product.bind(fitted), draft.compensation.batch)).scene;
assert.deepEqual({ ...restored, revision: original.revision }, original);
console.log(JSON.stringify({ product: PRODUCT_SHA, route: input.preview.proof.route, added: newParts.map(({ id }) => id), exactUndo: true }));
