// Is a line free to see along (#388)? Through the real program, from a product scene to the answer and back.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { frame, readFrames, type Section } from '../../scripts/native-client.ts';
import { askedOf, nativeScene, readAnswers, type SceneAsked } from '../../src/scene/query/native.ts';
import { readSight, sceneSight, type NativeSight, type SightQuestion, type SightStatement } from '../../src/scene/query/sight.ts';
import type { ReadAuthority } from '../../src/scene/query/types.ts';
import { openView, type View } from '../../src/scene/query/view.ts';
import { box, needsProduct } from '../scene/support.ts';
import { exhibition, project, records } from '../scene/graph/support.ts';
import { everything, without } from '../scene/query/support.ts';

const program = ['release', 'debug'].map((p) => fileURLToPath(new URL(`../../native/target/${p}/sceno-native`, import.meta.url))).find(existsSync);
const native = program ? needsProduct : { skip: 'native/target has no sceno-native; run "cargo build --locked" in native/' };

/** A pane 2 m up along a side where nothing else of the exhibition is, and a box behind it. */
const Y = 2, Z = 8, line = { from: [-8, Y, Z], to: [8, Y, Z], ends: [] } as const;
const viewOf = async (revision: number, material: string | null, authority: ReadAuthority = everything): Promise<View> => openView(await project(records({ live: exhibition(revision, (s) => {
  s.objects.push(box('pane', 0, Z, [0.02, 1, 1], { position: { x: 0, y: Y, z: Z }, material }), box('goal', 8, Z, [1, 1, 1], { position: { x: 8, y: Y, z: Z } }));
}) })), 'reader-1', authority);
const materialOf = (v: View) => [...v.entities.values()].find((e) => e.kind === 'material')!.nativeKey;
function call(what: 5 | 15, sections: readonly Section[]) {
  const result = spawnSync(program!, [], { input: frame({ what, id: 1, sections }), maxBuffer: 1 << 28 });
  assert.equal(result.status, 0, result.stderr.toString());
  const [answer] = readFrames(result.stdout);
  assert.ok(answer);
  return answer;
}
const send = async (view: View, q: SightQuestion, asked?: SceneAsked): Promise<NativeSight | string> => {
  const a = call(15, sceneSight(view, q, asked));
  return a.what === 0 ? readSight(a.sections, q, asked ?? askedOf(view)) : a.sections.get(1)!.bytes.toString('utf8');
};
const told = async (...a: Parameters<typeof send>) => { const r = await send(...a); assert.ok(typeof r !== 'string', String(r)); return r; };
const say = (about: 'object' | 'material', id: string, optics: SightStatement['optics'], basis: SightStatement['basis'] = 'authored'): SightStatement => ({ about, id, optics, basis, record: 'a test' });

test('a pane of the product is seen through only with a statement that counts, and stays in the way', native, async () => {
  const view = await viewOf(3, null), ends = ['goal'];
  const ask = async (...statements: SightStatement[]) => { const { lines: [l] } = await told(view, { statements, lines: [{ ...line, ends }] }); return [l!.verdict, l!.met.map((m) => [m.id, m.why, m.occupies, m.statements])]; };
  assert.deepEqual(await ask(), ['unknown', [['pane', 'no-statement', 'solid', []]]]);
  assert.deepEqual(await ask(say('object', 'pane', 'clear')), ['visible', [['pane', null, 'solid', [0]]]]);
  assert.deepEqual(await ask(say('object', 'pane', 'clear', 'picture'), say('object', 'pane', 'clear', 'name')), ['unknown', [['pane', 'weak-statements', 'solid', [0, 1]]]]);
  assert.deepEqual(await ask(say('object', 'pane', 'opaque')), ['occluded', [['pane', null, 'solid', [0]]]]);
  // A gap knows nothing of light: it is there and has its size.
  const a = call(5, nativeScene(view, [{ ask: 'clear-gap', of: 'pane', to: 'goal' }]));
  const [gap] = readAnswers(a.sections);
  assert.ok(gap!.fact.is === 'metres' && Math.abs(gap!.fact.metres - (8 - 0.5 - 0.01)) < 1e-9);
});

test('a statement about a material holds for its objects, and only for the revision that has it', native, async () => {
  const material = materialOf(await viewOf(3, null)), q: SightQuestion = { statements: [say('material', material, 'clear')], lines: [{ ...line, ends: ['goal'] }] };
  const before = await viewOf(3, material), after = await viewOf(4, null);
  assert.equal((await told(before, q)).lines[0]!.verdict, 'visible');
  assert.equal((await told(after, q)).lines[0]!.verdict, 'unknown');
  assert.match(String(await send(after, q, askedOf(before))), /STALE/);
  // An answer about the first revision is not taken for one about the second, nor for one to another question.
  const a = call(15, sceneSight(before, q));
  assert.throws(() => readSight(a.sections, q, askedOf(after)), /another revision/);
  assert.throws(() => readSight(a.sections, { ...q, statements: [] }, askedOf(before)), /another revision or question/);
});

test('who may not see something is not told that a line is free', native, async () => {
  const view = await viewOf(3, null, without('object:pane')), { lines: [l] } = await told(view, { statements: [], lines: [{ ...line, ends: ['goal'] }] });
  assert.deepEqual(l, { verdict: 'unknown', complete: false, met: [] });
  assert.match(String(await send(view, { statements: [say('object', 'pane', 'clear')], lines: [line] })), /NOT_FOUND/);
  const wrong = { statements: [{ ...say('object', 'pane', 'clear'), opacity: 1 }], lines: [line] };
  assert.match(String(await send(await viewOf(3, null), wrong)), /MALFORMED_INPUT/);
});
