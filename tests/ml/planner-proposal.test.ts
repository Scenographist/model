// What the Python planner proposes is read by the product's own proposer (#22), which checks everything again.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { digestJson } from '../../src/core/digest.ts';
import { openProposer } from '../../src/scene/proposals/index.ts';
import { accepted, contract, needsProduct, sceneOf } from '../scene/support.ts';

type Raw = ReturnType<typeof sceneOf>;
interface Edit { sceneDigest: string; mayChange: Record<string, string[]>; body: { actions: { op: { position: object } }[] } }
interface Case { scene: Record<string, unknown> & { objects: ({ id: string } & Record<string, unknown>)[] }; proposal: { sha256: string; edit: Edit } & Record<string, unknown> }
const file = JSON.parse(readFileSync(new URL('../../contracts/ml/planner/proposal-case.v1.json', import.meta.url), 'utf8')) as Case;

test('the digest of a proposal covers all of it', () => {
  const { sha256, ...rest } = file.proposal;
  assert.equal(digestJson(rest), sha256);
  assert.notEqual(digestJson({ ...rest, permission: 'other' }), sha256);
});

test('the product drafts the edit that the planner proposes, and no other', needsProduct, async () => {
  const c = await contract(), proposer = await openProposer(c, { mayPropose: () => ({ allowed: true, reference: 'grant-1' }) });
  const { objects, ...rest } = file.scene;
  const scene = sceneOf(objects.map((o) => ({ ...o, provenance: 'exact' })), rest) as Raw;
  const digest = c.digest(accepted(c.readScene(scene))), { edit } = file.proposal;
  const code = (p: ReturnType<typeof proposer.propose>): string => (p.status === 'refused' ? p.refusal.code : p.status);
  // The case names a made-up digest, so the product has to notice that this is another document.
  assert.equal(code(proposer.propose(edit, scene)), 'snapshot-mismatch');
  const real = { ...edit, sceneDigest: digest }, draft = proposer.propose(real, scene);
  assert.ok(draft.status === 'draft', JSON.stringify(draft));
  assert.deepEqual(draft.changes.map((x) => [x.target, x.field, x.after]), [['case', 'position', edit.body.actions[0]!.op.position]]);
  assert.equal(draft.compensation.status, 'verified');
  assert.equal(draft.committed, false);
  assert.equal(code(proposer.propose({ ...real, mayChange: { bar: ['position'] } }, scene)), 'unintended-change');
  assert.equal(code(proposer.propose(real, { ...scene, revision: 4 })), 'stale-revision');
});
