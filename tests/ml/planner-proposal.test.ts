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

interface Journey { kind: string; scene: Case['scene']; cueTicks: Record<string, number>; edit: (Edit & { baseRevision: number }) | null; cues: { cueId: string; fromTick: number; toTick: number }[] }
const journeys = JSON.parse(readFileSync(new URL('../../contracts/ml/planner/proposal-journeys.v1.json', import.meta.url), 'utf8')) as { synthetic: true; cases: Journey[] };

test('each kind of proposal is drafted, played and taken back by the product, and is refused once anything has changed', needsProduct, async (t) => {
  let allowed = true;
  const c = await contract(), proposer = await openProposer(c, { mayPropose: () => ({ allowed, reference: allowed ? 'grant-1' : null }) });
  const code = (p: ReturnType<typeof proposer.propose>): string => (p.status === 'refused' ? p.refusal.code : p.status);
  const all = journeys.cases.filter((j) => j.edit);
  for (const { kind, scene: { objects, ...rest }, edit } of all) {
    const scene = sceneOf(objects.map((o) => ({ ...o, provenance: 'exact' })), rest) as Raw, before = JSON.stringify(scene);
    const start = accepted(c.readScene(scene)), real = { ...edit!, projectId: scene.projectId, sceneDigest: c.digest(start) };
    const draft = proposer.propose(real, scene);
    if (draft.status !== 'draft') assert.fail(`${kind}: ${JSON.stringify(draft)}`);
    // What was there, what comes, and nothing else than what was asked for.
    const by = new Map(start.objects.map((o) => [o.id, o]));
    const wanted = edit!.body.actions.map(({ op }) => { const { id, position } = op as { id: string; position: object }; return [id, 'position', by.get(id)!.position, position]; });
    assert.deepEqual(draft.changes.map((x) => [x.target, x.field, x.before, x.after]).sort(), wanted.sort(), kind);
    assert.deepEqual([draft.committed, draft.collateral, draft.predicted.revision], [false, [], scene.revision + 1], kind);
    // Nothing happens until somebody plays it.
    assert.equal(JSON.stringify(scene), before, kind);
    const after = accepted(c.dryRun(start, draft.envelope, draft.batch)).scene;
    assert.deepEqual(after.objects.map((o) => o.id), start.objects.map((o) => o.id), kind);
    if (draft.compensation.status !== 'verified') assert.fail(`${kind}: ${draft.compensation.reason}`);
    const back = accepted(c.dryRun(after, c.bind(after), draft.compensation.batch)).scene;
    assert.deepEqual({ ...back, revision: start.revision }, start, `${kind}: taken back`);
    // The same draft a second time, the way back from another scene, and an edit for an older one.
    assert.ok(!c.dryRun(after, draft.envelope, draft.batch).ok && !c.dryRun(start, c.bind(start), draft.compensation.batch).ok, kind);
    assert.equal(code(proposer.propose(real, after)), 'stale-revision', kind);
    allowed = false;
    assert.notEqual(code(proposer.propose(real, scene)), 'draft', `${kind}: without the right`);
    allowed = true;
  }
  t.diagnostic(`${all.length} of ${journeys.cases.length} change the room`);
  assert.ok(all.length >= 15);
});

test('cue times are beside the edit, and each says what to go back to', () => {
  const moved = journeys.cases.filter((j) => j.cues.length);
  assert.ok(moved.length >= 2);
  for (const { kind, cueTicks, cues } of moved) {
    const after: Record<string, number> = { ...cueTicks, ...Object.fromEntries(cues.map((x) => [x.cueId, x.toTick])) };
    assert.ok(cues.every((x) => after[x.cueId] !== cueTicks[x.cueId]), `${kind}: a line that changes nothing`);
    for (const x of cues) after[x.cueId] = x.fromTick;
    assert.deepEqual(after, cueTicks, kind);
  }
});
