// What changed between two revisions (#224), through the real program and against the whole-graph comparison of #20.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { frame, readFrames } from '../../scripts/native-client.ts';
import { compareGraphs } from '../../src/scene/graph/history.ts';
import { readChanges, sceneChanges, type NativeChange, type NativeChanges } from '../../src/scene/query/changes.ts';
import { askedOf, type SceneAsked } from '../../src/scene/query/native.ts';
import type { ReadAuthority } from '../../src/scene/query/types.ts';
import { openView, type View } from '../../src/scene/query/view.ts';
import { box, needsProduct, type sceneOf } from '../scene/support.ts';
import { exhibition, project, records, S } from '../scene/graph/support.ts';
import { everything, without } from '../scene/query/support.ts';

const program = ['release', 'debug'].map((p) => fileURLToPath(new URL(`../../native/target/${p}/sceno-native`, import.meta.url))).find(existsSync);
const native = program ? needsProduct : { skip: 'native/target has no sceno-native; run "cargo build --locked" in native/' };

type Scene = ReturnType<typeof sceneOf>;
interface Loose { id: string; kind: string; parentId?: string | null; position: { x: number; y: number; z: number }; rotation: { x: number; y: number; z: number }; size: { width: number }; material?: string | null; visible: boolean; locked: boolean; params: { focus: { x: number }; beamAngle: number } }
interface Settings { 'playback-score': { cues: { id: string; order: number; trigger: { at?: number }; changes: unknown[] }[] }; 'authoring-requirements/v1': { id: string; metres: number; objects: string[] }[] }
const thing = (s: Scene, id: string) => s.objects.find((o) => o.id === id) as unknown as Loose, settings = (s: Scene) => s.settings as unknown as Settings;
const viewOf = async (revision: number, edit: (s: Scene) => void = () => {}, authority: ReadAuthority = everything) => openView(await project(records({ live: exhibition(revision, edit) })), 'reader-1', authority);
function call(sections: ReturnType<typeof sceneChanges>) {
  const r = spawnSync(program!, [], { input: frame({ what: 13, id: 1, sections }), maxBuffer: 1 << 28 });
  assert.equal(r.status, 0, r.stderr.toString());
  const [answer] = readFrames(r.stdout);
  assert.ok(answer);
  return answer;
}
async function ask(before: View, after: View, asked?: readonly [SceneAsked, SceneAsked]): Promise<NativeChanges | string> {
  const a = call(sceneChanges(before, after, asked));
  return a!.what === 0 ? readChanges(a!.sections, asked ?? [askedOf(before), askedOf(after)]) : a!.sections.get(1)!.bytes.toString('utf8');
}
const told = async (...a: Parameters<typeof ask>): Promise<NativeChanges> => { const r = await ask(...a); assert.ok(typeof r !== 'string', String(r)); return r; };
const brief = (c: NativeChange) => [c.what, c.id, c.how, c.fields];
const near = (got: number | null, want: number, by = 1e-9) => assert.ok(got !== null && Math.abs(got - want) <= by, `${got} is not ${want}`);

test('every kind of change is named, with metres, degrees and ticks worked out by hand', native, async () => {
  const before = await viewOf(3), after = await viewOf(4, (s) => {
    // 3 and 4 m to the side: 5 m. Then a quarter turn.
    Object.assign(thing(s, 'plinth-a'), { position: { ...thing(s, 'plinth-a').position, x: -2, z: 4 }, rotation: { x: 0, y: 90, z: 0 } });
    thing(s, 'plinth-b').locked = !thing(s, 'plinth-b').locked;
    thing(s, 'lamp-1').params = { ...thing(s, 'lamp-1').params, focus: { ...thing(s, 'lamp-1').params.focus, x: 7 }, beamAngle: 30 };
    s.objects.push(box('case', 2, 6, [1, 1, 1], { parentId: 'plinth-b' }));
    const { 'playback-score': score, 'authoring-requirements/v1': rules } = settings(s);
    score.cues[0]!.trigger.at = 5 * S; rules[0]!.metres = 6;
  }), all = await told(before, after);
  assert.deepEqual([all.from.revision, all.to.revision, all.complete], [3, 4, true]);
  assert.deepEqual(all.changes.map(brief), [
    ['object', 'case', 'added', []], ['object', 'plinth-a', 'changed', ['position', 'rotation']], ['object', 'plinth-b', 'changed', ['locked']],
    ['light', 'lamp-1', 'changed', ['beam', 'focus']], ['cue', 'cue-1', 'changed', ['start']], ['rule', 'rule-1', 'changed', ['metres']],
  ]);
  const [added, moved, held, lamp, cue] = all.changes as [NativeChange, NativeChange, NativeChange, NativeChange, NativeChange];
  near(moved.movedM, 5); near(moved.turnedDeg, 90); near(lamp.movedM, 2);
  assert.equal(cue.ticks, 3 * S);
  assert.deepEqual([added.before, moved.rules, held.children, held.cues, held.rules, held.movedM], [null, ['rule-1'], ['case'], ['cue-1'], ['rule-1'], null]);
  // Its box before: 0.8 m wide around x = -5.
  near(moved.before!.min[0], -5.4); near(moved.before!.max[0], -4.6); near(moved.after!.min[0], -2.4);
  // The other way round. Only the revisions have to go up, so the documents change places.
  const back = await told(await viewOf(3, (s) => { s.objects.push(box('case', 2, 6, [1, 1, 1], { parentId: 'plinth-b' })); }), await viewOf(4));
  assert.deepEqual(back.changes.map(brief), [['object', 'case', 'removed', []]]);
  assert.deepEqual((await told(before, await viewOf(4))).changes, []);
});

test('the same things change as in the whole-graph comparison, for 60 random edits', native, async () => {
  let seed = 224;
  const random = () => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return seed / 0x80000000; }, some = <T>(xs: readonly T[]) => xs[Math.floor(random() * xs.length)]!, step = () => Math.round(random() * 40 - 20) / 8;
  const edits: readonly ((s: Scene) => void)[] = [
    (s) => { thing(s, some(['plinth-a', 'plinth-b', 'wall-1', 'lamp-1'])).position.x += step(); }, (s) => { thing(s, some(['plinth-a', 'wall-1'])).rotation.y += step(); },
    (s) => { thing(s, 'plinth-a').size.width = 1 + random(); }, (s) => { const o = thing(s, some(['plinth-b', 'wall-1'])); o.visible = !o.visible; }, (s) => { const o = thing(s, 'plinth-a'); o.locked = !o.locked; },
    (s) => { thing(s, 'plinth-a').material = null; }, (s) => { thing(s, 'plinth-a').parentId = 'plinth-b'; }, (s) => { s.objects.push(box(`new-${s.objects.length}`, step(), step(), [1, 1, 1])); },
    (s) => { s.objects = s.objects.filter((o) => o.id !== 'door-1'); }, (s) => { settings(s)['playback-score'].cues[0]!.trigger.at = S * (1 + Math.floor(random() * 8)); },
    (s) => { settings(s)['authoring-requirements/v1'][0]!.metres = 1 + random(); }, (s) => { settings(s)['authoring-requirements/v1'] = []; }, (s) => { thing(s, 'lamp-1').params.beamAngle = 10 + Math.round(random() * 30); },
  ];
  // Fields of the graph's records, and what the native scene calls them. A record that is not here is not in the native scene.
  const kinds: Record<string, string> = { object: 'object', geometry: 'object', light: 'light', cue: 'cue', requirement: 'rule', camera: 'camera' };
  const fields: Record<string, string> = { position: 'position', rotation: 'rotation', size: 'size', visible: 'visible', locked: 'locked', beamAngle: 'beam', focus: 'focus', trigger: 'start', order: 'order', required: 'metres' };
  const edge: Record<string, string> = { 'child-of': 'parent', assigned: 'material' }, counts: Record<string, number> = {};
  const parse = (ref: string) => { const [kind, key] = ref.slice(ref.indexOf('#') + 1).split(':') as [string, string]; return { what: kinds[kind], id: decodeURIComponent(key) }; };
  for (let i = 0; i < 60; i++) {
    const chosen = Array.from({ length: 1 + Math.floor(random() * 4) }, () => some(edits)), before = await viewOf(3), after = await viewOf(4, (s) => chosen.forEach((e) => e(s)));
    const delta = compareGraphs(before.graph, after.graph), want = new Map<string, Set<string>>(), put = (at: { what?: string | undefined; id: string }, field: string) => { if (at.what) { const k = `${at.what} ${at.id}`; want.set(k, (want.get(k) ?? new Set()).add(field)); } };
    for (const r of delta.added) if (parse(r).what) put(parse(r), 'added');
    for (const t of delta.tombstones) if (parse(t.ref).what) put(parse(t.ref), 'removed');
    for (const c of delta.changed) for (const f of c.fields) { const name = fields[f.replace('properties.', '')]; if (name) put(parse(c.ref), name); }
    const gone = new Set([...want].filter(([, f]) => f.has('added') || f.has('removed')).map(([k]) => k));
    for (const e of [...delta.edges.added, ...delta.edges.removed]) { const [from, kind] = e.split(' ') as [string, string], at = parse(from); if (edge[kind] && !gone.has(`${at.what} ${at.id}`)) put(at, edge[kind]); }
    const got = await told(before, after), have = new Map(got.changes.map((c) => [`${c.what} ${c.id}`, new Set(c.how === 'changed' ? c.fields : [c.how])]));
    assert.deepEqual(have, want, `edit ${i}`);
    for (const f of [...have.values()].flatMap((x) => [...x])) counts[f] = (counts[f] ?? 0) + 1;
    // The same place in both is no movement, and another place has a length.
    for (const c of got.changes.filter((x) => x.what === 'object' && x.how === 'changed')) assert.equal(c.movedM !== null && c.movedM > 0, c.fields.includes('position'), JSON.stringify(c));
  }
  for (const f of ['added', 'removed', 'position', 'rotation', 'size', 'visible', 'locked', 'material', 'parent', 'beam', 'start', 'metres']) assert.ok((counts[f] ?? 0) >= 2, `${f}: ${JSON.stringify(counts)}`);
});

test('who may not see something does not learn whether it was removed, moved or was never there', native, async () => {
  const hidden = without('object:plinth-b'), before = await viewOf(3, undefined, hidden);
  const answers = await Promise.all([() => {}, (s: Scene) => { thing(s, 'plinth-b').position.x = 1; }, (s: Scene) => { thing(s, 'plinth-b').visible = false; }].map(async (edit) => told(before, await viewOf(4, edit, hidden))));
  for (const a of answers) { assert.deepEqual(a.changes, answers[0]!.changes); assert.equal(a.complete, false); assert.equal(JSON.stringify(a).includes('plinth-b'), false); }
  // Seen before, and hidden or deleted now: one answer for both.
  const seen = await viewOf(3), now = await told(seen, await viewOf(4, undefined, hidden)), one = now.changes.find((c) => c.id === 'plinth-b')!;
  assert.deepEqual([one.how, one.after, now.complete], ['unseen', null, false]);
});

test('other revisions, rights and orders are refused', native, async () => {
  const a = await viewOf(3), b = await viewOf(4, (s) => { thing(s, 'plinth-a').position.x = 0; }), [x, y] = [askedOf(a), askedOf(b)];
  assert.equal(await ask(a, b, [{ ...x, revision: 2 }, y]), 'STALE');
  assert.equal(await ask(a, b, [x, { ...y, sceneDigest: x.sceneDigest }]), 'STALE');
  assert.equal(await ask(a, b, [x, { ...y, viewDigest: x.viewDigest }]), 'STALE');
  assert.equal(await ask(a, b, [{ ...x, projectId: 'project-2' }, y]), 'NOT_FOUND');
  // The later one first, and two documents that claim one revision.
  assert.equal(await ask(b, a), 'MALFORMED_INPUT');
  assert.equal(await ask(a, await viewOf(3, (s) => { thing(s, 'plinth-a').position.x = 0; })), 'MALFORMED_INPUT');
  // One half is missing, and a question that has no place here.
  const send = async (sections: ReturnType<typeof sceneChanges>) => call(sections).sections.get(1)!.bytes.toString();
  assert.equal(await send(sceneChanges(a, b).filter((s) => s.tag < 100)), 'MALFORMED_INPUT');
  assert.equal(await send([...sceneChanges(a, b), { tag: 23, kind: 'u32', data: new Uint32Array(0) }]), 'MALFORMED_INPUT');
  // An answer about something else is not read.
  const reply = call(sceneChanges(a, b));
  assert.throws(() => readChanges(reply!.sections, [x, { ...y, revision: 5 }]), /other revisions/);
  const incomplete = { schema: 'sceno.model.scene-changes/v1', complete: true, changes: [] };
  assert.throws(() => readChanges(new Map([[1, { bytes: Buffer.from(JSON.stringify(incomplete)) }]]), [x, y]), /no list of changes/);
});
