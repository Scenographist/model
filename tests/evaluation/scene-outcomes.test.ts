// The judge of scenes is written in Python and applies edits by itself (#344). Here the pinned product applies the same
// hand-written answers with its own code and scores them with its own scorer, as far as that knows the condition.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { contract, needsProduct } from '../scene/support.ts';

interface Vector { x: number; y: number; z: number }
interface Body { id: string; kind: string; at: [number, number, number]; size: [number, number, number]; yaw?: number; locked?: boolean; material?: string }
interface Case { id: string; scene: { id: string; revision: number; bounds: [number, number, number]; objects: Body[] }; expect: { kind: string; about?: string; because?: string; mayChange?: Record<string, string[]> } }
interface Sample { case: string; name: string; why: string; answer: { kind?: string; ops?: unknown[]; about?: string; because?: string } | string; wanted: [string, string | null, string | null] }
type Score = { outcome: string; violations: { kind: string }[] };
interface Product {
  scoreReply(c: unknown, reply: unknown): Score;
  applyOps(scene: unknown, ops: unknown[]): { objects: { id: string; position: Vector }[] };
  operationSchema: { safeParse(op: unknown): { success: boolean } };
}

const read = <T>(name: string): T => JSON.parse(readFileSync(new URL(`../../contracts/evaluation/scene-outcomes/${name}`, import.meta.url), 'utf8')) as T;
const cases = new Map(read<{ cases: Case[] }>('cases.v1.json').cases.map((c) => [c.id, c])), samples = read<{ answers: Sample[] }>('answers.v1.json').answers;

const sceneOf = ({ scene: s }: Case) => ({
  id: s.id, projectId: 'outcomes', title: s.id, discipline: 'stage', revision: s.revision, settings: {}, bounds: { width: s.bounds[0], depth: s.bounds[1], height: s.bounds[2] },
  objects: s.objects.map((o) => ({
    id: o.id, parentId: null, name: o.id, group: 'set', role: '', kind: o.kind, params: {}, position: { x: o.at[0], y: o.at[1], z: o.at[2] }, size: { width: o.size[0], depth: o.size[1], height: o.size[2] },
    rotation: { x: 0, y: o.yaw ?? 0, z: 0 }, status: 'blockout', asset: null, material: o.material ?? null, notes: null, visible: true, locked: o.locked ?? false, provenance: 'exact',
  })),
});
const FIELD: Record<string, string> = { x: 'position', y: 'position', z: 'position', width: 'size', depth: 'size', height: 'size', yaw: 'rotation', material: 'material' };
/** The product has no words for a gap, a side or a height above the floor. So it only says what may change, and one condition that always holds. */
const askedOf = (c: Case) => {
  if (c.expect.kind !== 'edit') return { kind: 'clarify', about: c.expect.about === 'missing-unit' ? 'missing-unit' : c.expect.because === 'protected' ? 'protected' : 'other' };
  return { kind: 'edit', references: [[]], mayChange: Object.fromEntries(Object.entries(c.expect.mayChange!).map(([id, f]) => [id, [...new Set(f.map((k) => FIELD[k]!))]])), conditions: [{ kind: 'absent', object: 'nobody' }] };
};
/** What the product has to find, from the layer in which the answer fails by hand. Null: the product does not look at this. */
function wantedOf(s: Sample): string[] | null {
  const [verdict, layer, code] = s.wanted, a = s.answer;
  if (typeof a === 'string') return ['invalid-edit'];
  if (a.kind === 'handoff' || code === 'STALE') return null; // The scorer knows no cue and no revision.
  if (a.kind === 'ask' || a.kind === 'decline') return verdict === 'right' ? ['correct-clarification'] : code === 'ANOTHER_REASON' ? ['wrong-clarification', 'correct-clarification'] : ['needless-clarification'];
  if (layer === 'input') return ['should-have-asked', 'hard-violation'];
  if (layer === 'schema') return ['invalid-edit'];
  if (layer === 'applicable') return code === 'OPERATION_NOT_MEASURED' ? ['hard-violation'] : ['invalid-edit'];
  if (s.name === 'in the air' || s.name === 'downstage as well') return null; // It allows a whole position, and not one axis of it.
  if (layer === 'constraints') return ['hard-violation'];
  return ['accepted']; // The intent itself: the condition above always holds.
}

test('the pinned product carries out, refuses and flags the same answers', needsProduct, async (t) => {
  const pinned = (await contract()).modules, { scoreReply } = await pinned.load<Pick<Product, 'scoreReply'>>('shared/intent-eval/score.ts'), { applyOps, operationSchema } = await pinned.load<Omit<Product, 'scoreReply'>>('shared/scene.ts');
  let compared = 0;
  for (const s of samples) {
    const c = cases.get(s.case)!, wanted = wantedOf(s), scene = sceneOf(c);
    if (!wanted) continue;
    const a = s.answer, reply = typeof a === 'string' ? a : a.kind === 'edit' ? { kind: 'edit', ops: a.ops, confidence: null }
      : { kind: 'clarify', about: a.about === 'missing-unit' ? 'missing-unit' : a.because === 'protected' ? 'protected' : 'other', confidence: null };
    const score = scoreReply({ id: c.id, request: '', scene, expect: askedOf(c) }, reply);
    assert.ok(wanted.includes(score.outcome), `${s.case}, ${s.name}: the product says ${score.outcome} ${JSON.stringify(score.violations)}, by hand it is ${JSON.stringify(s.wanted)}`);
    compared++;
  }
  assert.ok(compared > 40);
  t.diagnostic(`${compared} of ${samples.length} answers compared`);
  // The product has no operation for a cue, which is why such a change is a note for a person.
  assert.equal(operationSchema.safeParse({ type: 'set cue', id: 'storm', start: 1, end: 2 }).success, false);
  // A position is the middle of a body, in the product as well.
  const moved = applyOps(sceneOf(cases.get('forest-lantern')!), [{ type: 'move', id: 'lantern', position: { x: 0, y: 2.85, z: 1 } }]);
  assert.deepEqual(moved.objects.find((o) => o.id === 'lantern')!.position, { x: 0, y: 2.85, z: 1 });
});
