import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runChecks } from '../../../src/production/journey/checks.ts';
import { INDUSTRIES, type Industry, type JourneyScene } from '../../../src/production/journey/contract.ts';
import { assessTake, type Submission } from '../../../src/production/journey/packet.ts';
import { applyReturn, previewReturn, type Returned } from '../../../src/production/journey/returns.ts';
import { sourceFor } from '../../../src/production/journey/sources.ts';
import { applyChange, differences, freeze } from '../../../src/production/journey/takes.ts';
import { ARRIVES, ASSETS, CLEAR, CONTROL, SCENE_A, change, complete, delivery, edit, read, rehearsal, takeA } from './support.ts';

const a = takeA(), b = applyChange(a, change(a), ['things.wall', 'film', 'cues']);
const decisions = (s: Submission) => { const p = assessTake(s); return INDUSTRIES.map((i) => p.reports[i].decision); };
const both = { rehearsal: null, control: CONTROL };
/** The status of one check on a changed scene, always run again. */
const status = (scene: JourneyScene, id: string, control = CONTROL) => { const t = freeze(scene, 'X'), blank = freeze({ ...SCENE_A, things: [], walk: { ...SCENE_A.walk, from: [0, 0] }, film: { ...SCENE_A.film, frames: 1, cuts: [] }, cues: [], site: { ...SCENE_A.site, scale: 2 } }, 'none'); const r = runChecks(blank, t, both, { rehearsal: rehearsal(t), control }).find((c) => c.id === id)!; assert.equal(r.from, 'run-on-B', id); return [r.status, r.detail] as const; };

test('one approved change makes take B; nothing else moves and take A stays as it was', () => {
  assert.deepEqual(differences(a.scene, b.scene), ['things.crate.position']);
  assert.deepEqual([b.scene.revision, a.scene.things[2]!.position, b.scene.things[2]!.position], [2, [2, 0.5, 1.5], [2.5, 0.5, 1.5]]);
  assert.throws(() => { (a.scene.things[2]!.position as unknown as number[])[0] = 9; }, TypeError);
  assert.deepEqual(differences(a.scene, { ...a.scene, things: [...a.scene.things].reverse() }), []);
  const no = (over: object, code: string, guarded: string[] = []) => assert.throws(() => applyChange(a, change(a, over), guarded), { code });
  no({ base: b.digest }, 'STALE_TAKE');
  no({ approvedBy: ' ' }, 'NOT_APPROVED');
  no({ thing: 'ghost' }, 'UNKNOWN_REFERENCE');
  no({ to: [2, 0.5, 1.5] }, 'NOTHING_CHANGED');
  no({ to: [NaN, 0, 0] }, 'MALFORMED_CHANGE');
  no({}, 'PROTECTED_FIELD', ['things.crate']);
  no({}, 'PROTECTED_FIELD', ['things.crate.position']);
  assert.throws(() => applyChange({ ...a, scene: { ...a.scene, id: 'other' } }, change(a), []), { code: 'TAKE_CHANGED' });
});

test('only what the change touches is run again', () => {
  const r = runChecks(a, b, { rehearsal: rehearsal(a), control: CONTROL }, both);
  assert.deepEqual(r.map((c) => [c.id, c.status, c.from]), [
    ['games.collision', 'pass', 'run-on-B'], ['games.walk', 'pass', 'run-on-B'], ['film.framing', 'pass', 'run-on-B'], ['film.cuts', 'pass', 'retained-from-A'], ['stage.bounds', 'pass', 'retained-from-A'],
    ['stage.patch', 'pass', 'retained-from-A'], ['stage.rehearsal', 'pass', 'retained-from-A'], ['architecture.opening', 'pass', 'retained-from-A'], ['architecture.site', 'pass', 'retained-from-A'],
  ]);
  // Moving a light makes A's rehearsal say nothing about B.
  const lit = freeze(edit('spot-1', { position: [4, 4.5, 3] }), 'B');
  const cue = (now: typeof both | { rehearsal: ReturnType<typeof rehearsal>; control: typeof CONTROL }) => runChecks(a, lit, { rehearsal: rehearsal(a), control: CONTROL }, now).find((c) => c.id === 'stage.rehearsal')!.status;
  assert.deepEqual([cue(both), cue({ rehearsal: rehearsal(a), control: CONTROL }), cue({ rehearsal: rehearsal(lit), control: CONTROL })], ['not-run', 'not-run', 'pass']);
});

test('each check fails on its own fault', () => {
  const fails = (scene: JourneyScene, id: string, why: RegExp) => { const [s, d] = status(scene, id); assert.equal(s, 'fail', `${id}: ${d}`); assert.match(d, why); };
  fails(edit('crate', { position: [2, 0.5, 5.5] }), 'games.collision', /crate and wall:0 overlap|wall:0 and crate overlap/);
  fails(edit('crate', { position: [0.4, 0.5, 1.5] }), 'games.collision', /outside the room/);
  // A 0.5 m door and a 0.6 m body.
  fails(edit('door', { size: [0.5, 2.1, 0.2] }), 'games.walk', /0\.500 m between jambs, 0\.600 m needed/);
  // At 3 m a 25 mm lens on a 36 mm gate frames 4.32 m: x from −0.16 to 4.16. The crate would end at 4.5.
  fails(edit('crate', { position: [4, 0.5, 1.5] }), 'film.framing', /not wholly in frame/);
  // A second box between the lens and the crate.
  fails({ ...SCENE_A, things: [...SCENE_A.things, { ...SCENE_A.things[2]!, id: 'flat', position: [2, 1, 3], size: [2, 2, 0.1] }] }, 'film.framing', /not wholly in sight \(.*flat/);
  const film = (cuts: JourneyScene['film']['cuts']) => ({ ...SCENE_A, film: { ...SCENE_A.film, cuts } }), [c1, c2] = SCENE_A.film.cuts;
  fails(film([c1!, { ...c2!, start: 49 }]), 'film.cuts', /starts at 49, not 48/);
  fails(film([c1!, { ...c2!, end: 119 }]), 'film.cuts', /end at 119, not 120/);
  fails(film([{ ...c1!, end: 47.5 }, { ...c2!, start: 47.5 }]), 'film.cuts', /no whole frames/);
  fails(film([c1!, { ...c2!, camera: 'gone' }]), 'film.cuts', /gone, which is not there/);
  fails(edit('spot-1', { position: [3, 5.2, 3] }), 'stage.bounds', /spot-1 hangs outside/);
  const light = SCENE_A.things[4]!.light!;
  fails(edit('spot-1', { light: { ...light, focus: [5, 1, -1] } }), 'stage.bounds', /focused outside/);
  fails(edit('spot-1', { light: { ...light, patch: { ...light.patch, address: 2 } } }), 'stage.patch', /share 1\.4/);
  fails(edit('spot-1', { light: { ...light, patch: { ...light.patch, address: 511 } } }), 'stage.patch', /past its universe/);
  assert.equal(status(edit('spot-1', { light: { ...light, patch: { ...light.patch, footprint: null } } }), 'stage.patch')[0], 'not-run');
  fails({ ...SCENE_A, cues: [SCENE_A.cues[1]!, SCENE_A.cues[0]!] }, 'stage.rehearsal', /out of order/);
  fails({ ...SCENE_A, cues: [SCENE_A.cues[0]!, { ...SCENE_A.cues[1]!, frame: 60 }] }, 'stage.rehearsal', /did not run as written/);
  fails(edit('door', { position: [9.5, 1.05, 6] }), 'architecture.opening', /runs past wall/);
  fails(edit('door', { size: [1.2, 2.1, 0.1] }), 'architecture.opening', /does not go through/);
  fails({ ...SCENE_A, site: { ...SCENE_A.site, rotationDeg: -90 } }, 'architecture.site', /peg is/);
  assert.equal(status(SCENE_A, 'architecture.site', [])[0], 'not-run');
  // A leaning crate has no outline that a plan can use: unknown, not a pass.
  for (const id of ['games.collision', 'games.walk', 'film.framing']) assert.equal(status(edit('crate', { rotation: [20, 0, 0] }), id)[0], 'not-run', id);
});

test('what each format has to carry, against hand values', () => {
  const ifc = sourceFor(b.scene, 'ifc'), wall = ifc.items.find((i) => i.id === 'wall')!;
  assert.ok(Math.abs(wall.volumeM3! - 7.496) < 1e-12);
  assert.deepEqual(ifc.openings, [{ host: 'wall', opening: 'door' }]);
  assert.deepEqual(sourceFor(b.scene, 'mvr').items.map((i) => [i.id, i.position, i.focus]), ARRIVES.mvr.map((i) => [i.id, i.position, i.focus]));
});

test('the best synthetic case: three industries would accept, architecture cannot, and the packet stays on hold', () => {
  const p = assessTake(complete(a, b));
  assert.deepEqual(INDUSTRIES.map((i) => p.reports[i].decision), ['accept', 'accept', 'accept', 'hold']);
  assert.deepEqual(p.reports.architecture.reasons.map((r) => r.split(':')[0]), ['ifc imported', 'ifc semantics', 'ifc roundTrip']);
  assert.equal(p.decision, 'hold');
  assert.ok(p.unresolved.includes('all: the evidence is synthetic, so the packet cannot be accepted'));
  assert.deepEqual([p.change, p.effort], [['things.crate.position'], { toReview: 3, retained: 6, total: 9 }]);
  assert.match(p.notice, /not a venue safety/);
  assert.deepEqual(assessTake(complete(a, b)), p);
});

test('with nothing but correct geometry, all four are on hold and say what is needed next', () => {
  const p = assessTake(complete(a, b, { deliveries: {}, reviewers: {}, assets: [] }));
  assert.deepEqual(INDUSTRIES.map((i) => p.reports[i].decision), ['hold', 'hold', 'hold', 'hold']);
  for (const x of ['games: a run of Godot 4.7.2 on the glb file', 'film: a decision from a named director of photography']) assert.ok(p.nextEvidence.includes(x), x);
  assert.ok(p.unresolved.includes('games: rights: nobody recorded any for crate-model'));
});

/** One fault each, in a case that is otherwise complete, with what each industry has to say. */
const put = (f: 'glb' | 'usd' | 'mvr' | 'ifc', over: object) => ({ deliveries: { ...complete(a, b).deliveries, [f]: delivery(f, b, over) } }), app = (f: 'glb' | 'usd' | 'mvr' | 'ifc', items: any, over = {}) => put(f, { application: read(f, 'application', items, over) });
const file = (f: 'glb' | 'usd' | 'mvr' | 'ifc', items: any, over = {}) => put(f, { file: read(f, 'file', items, over) }), swap = (f: 'glb' | 'usd' | 'mvr' | 'ifc', id: string, over: object) => ARRIVES[f].map((i) => (i.id === id ? { ...i, ...over } : i));
const rights = (r: any, id = 'crate-model') => ({ assets: ASSETS.map((x) => (x.id === id ? { ...x, rights: r } : x)) }), without = (i: Industry) => ({ reviewers: { ...complete(a, b).reviewers, [i]: { role: 'x', name: null, decision: null } } });
const FAULTS: readonly [string, Partial<Submission>, string][] = [
  ['the crate has no recorded rights', rights(null), 'hold hold accept hold'],
  ['the crate is not in the asset list', { assets: ASSETS.slice(1) }, 'hold hold accept hold'],
  ['the crate was revoked', rights({ ...CLEAR!, revoked: true }), 'reject reject accept hold'],
  ['the crate licence ended yesterday', rights({ ...CLEAR!, until: Date.UTC(2026, 11, 23) }), 'reject reject accept hold'],
  ['the crate is cleared for film only', rights({ ...CLEAR!, uses: ['film'] }), 'reject accept accept hold'],
  ['the fixture type is not cleared', rights({ ...CLEAR!, uses: [] }, 'spot-type'), 'accept accept reject hold'],
  ['the GLB lost an id but kept the name', file('glb', swap('glb', 'crate', { id: null })), 'reject accept accept hold'],
  ['two objects came back under one id', app('glb', swap('glb', 'wall', { id: 'crate' })), 'reject accept accept hold'],
  ['the engine added an object', app('glb', [...ARRIVES.glb, { ...ARRIVES.glb[1]!, id: 'crate_001', name: 'crate_001' }]), 'hold accept accept hold'],
  ['the crate file did not travel', file('glb', ARRIVES.glb, { files: [{ path: 'crate.bin', found: false }] }), 'reject accept accept hold'],
  ['the fixture definition did not travel', file('mvr', ARRIVES.mvr, { files: [] }), 'accept accept reject hold'],
  ['the crate stayed where take A had it', file('usd', swap('usd', 'crate', { corners: ARRIVES.usd[1]!.corners!.map((c) => [c[0] - 0.5, c[1], c[2]]) })), 'accept reject accept hold'],
  ['the lens arrived as 24 mm', file('usd', swap('usd', 'cam', { camera: { focalMm: 24, gateWidthMm: 36 } })), 'accept reject accept hold'],
  ['nobody read which way the camera points', app('usd', swap('usd', 'cam', { axes: null })), 'accept reject accept hold'],
  ['a light is 1.94 m away, as in the old MVR import', file('mvr', swap('mvr', 'spot-2', { position: [7, 4.5, 4.94] })), 'accept accept reject hold'],
  ['two lights share an address', app('mvr', swap('mvr', 'spot-2', { patch: { universe: 1, address: 2, mode: 'Basic', footprint: 3 } })), 'accept accept reject hold'],
  ['nobody read which way the lights hang', app('mvr', ARRIVES.mvr.map((i) => ({ ...i, axes: null }))), 'accept accept reject hold'],
  ['nobody measured the wall', app('ifc', ARRIVES.ifc.map((i) => ({ ...i, volumeM3: null }))), 'accept accept accept reject'],
  ['the wall lost its opening', file('ifc', [{ ...ARRIVES.ifc[0]!, className: 'IFCBUILDINGELEMENTPROXY', volumeM3: 8 }], { openings: [] }), 'accept accept accept reject'],
  ['the volume is right and the void relation is missing', file('ifc', ARRIVES.ifc, { openings: [] }), 'accept accept accept reject'],
  ['another engine version was run', app('glb', ARRIVES.glb, { by: { name: 'Godot', version: '4.6.0', build: null, options: '', plugins: {} } }), 'hold accept accept hold'],
  ['the run was made up', app('glb', ARRIVES.glb, { evidence: 'synthetic' }), 'hold accept accept hold'],
  ['the MVR was written from take A', { deliveries: { ...complete(a, b).deliveries, mvr: delivery('mvr', a) } }, 'accept accept hold hold'],
  ['the film reviewer was not available', without('film'), 'accept hold accept hold'],
  ['the stage reviewer said no', { reviewers: { ...complete(a, b).reviewers, stage: { role: 'lighting designer', name: 'stand-in', decision: 'reject' } } }, 'accept accept reject hold'],
];
test('false acceptance: no single fault gets through, and no fault reaches an industry that it does not concern', () => {
  const clean = decisions(complete(a, b));
  let accepted = 0;
  for (const [name, over, want] of FAULTS) {
    const got = decisions(complete(a, b, over));
    assert.deepEqual(got, want.split(' '), name);
    // A fault that changes nothing has been let through.
    if (got.join() === clean.join()) accepted++;
  }
  assert.deepEqual([FAULTS.length, accepted], [25, 0]);
});

test('the reports stand alone: other industries’ evidence does not change them', () => {
  const full = assessTake(complete(a, b)).reports, f = { games: 'glb', film: 'usd', stage: 'mvr', architecture: 'ifc' } as const;
  for (const i of INDUSTRIES) { const c = complete(a, b), only = assessTake({ ...c, deliveries: { [f[i]]: c.deliveries[f[i]]! }, reviewers: { [i]: c.reviewers[i]! } }).reports; assert.equal(only[i].digest, full[i].digest, i); }
});

test('stale or incomplete requests are refused', () => {
  const no = (over: Partial<Submission>, code: string) => assert.throws(() => assessTake(complete(a, b, over)), { code });
  no({ current: a.digest }, 'STALE_TAKE');
  no({ approved: [] }, 'UNEXPECTED_CHANGE');
  const more = freeze(edit('wall', { name: 'Wall' }, b.scene), 'B');
  no({ b: more, current: more.digest }, 'UNEXPECTED_CHANGE');
  no({ purpose: '' }, 'NO_PURPOSE');
  no({ now: NaN }, 'NO_TIME');
  no({ b: { ...b, scene: { ...b.scene, id: 'other' } } }, 'TAKE_CHANGED');
});

const back = (rows: Returned['rows'], over: Partial<Returned> = {}): Returned => ({ sent: a.digest, by: { name: 'Blender', version: '5.3.1' }, rows, ...over });
const everything = (over: Record<string, object> = {}) => a.scene.things.map((t) => ({ id: t.id, fields: { position: t.position, name: t.name, ...over[t.id] } }));
const states = (r: Returned, guarded: string[] = []) => { const p = previewReturn(a, b, r, guarded); return { decision: p.decision, notable: p.findings.filter((f) => f.state !== 'unchanged').map((f) => `${f.path} ${f.state}`) }; };
test('a return is read against the sent take and the current one', () => {
  // The crate moved from A to B. A return that still has A's place keeps B's.
  assert.deepEqual(states(back(everything())), { decision: 'accept', notable: ['things.crate.position keep-current'] });
  assert.deepEqual(states(back(everything({ crate: { position: [2.5 + 4e-7, 0.5, 1.5] } }))), { decision: 'accept', notable: [] });
  assert.deepEqual(states(back(everything({ crate: { position: [3, 0.5, 1.5] } }))), { decision: 'hold', notable: ['things.crate.position conflict'] });
  assert.deepEqual(states(back(everything({ 'spot-1': { position: [3.5, 4.5, 3] } }))).notable, ['things.crate.position keep-current', 'things.spot-1.position ready']);
  assert.deepEqual(states(back(everything({ wall: { position: [5, 2, 6.1] } })), ['things.wall']), { decision: 'reject', notable: ['things.wall.position reject', 'things.crate.position keep-current'] });
  const rows = everything();
  assert.deepEqual(states(back(rows.slice(1))).notable[1], 'things.wall hold');
  assert.equal(states(back([{ ...rows[0]!, id: null }, ...rows.slice(1)] as any)).decision, 'hold');
  assert.equal(states(back([...rows, rows[2]!])).notable.filter((x) => x === 'things.crate hold').length, 2);
  assert.equal(states(back([...rows, { id: 'new', fields: {} }])).decision, 'hold');
  assert.equal(states(back(rows.map((r) => (r.id === 'crate' ? { ...r, deleted: true } : r)))).decision, 'hold');
  assert.equal(states(back(rows.map((r) => (r.id === 'crate' ? { ...r, asset: 'scan-from-web' } : r)))).decision, 'reject');
  assert.equal(states(back(everything({ crate: { script: 'x' } }))).decision, 'reject');
  assert.equal(states(back(everything({ crate: { size: [1, 0, 1] } }))).decision, 'reject');
  assert.equal(states(back(rows, { by: null })).decision, 'hold');
  assert.throws(() => previewReturn(a, b, back(rows, { sent: b.digest })), { code: 'WRONG_TAKE' });
  assert.throws(() => previewReturn(b, a, back(rows, { sent: b.digest })), { code: 'STALE_TAKE' });
});

test('applying a return never overwrites newer work and can be undone', () => {
  const evidence = { rehearsal: null, control: CONTROL }, r = back(everything({ 'spot-1': { position: [3.5, 4.5, 3] }, 'spot-2': { name: 'Spot two' }, crate: { position: [3, 0.5, 1.5] } })), p = previewReturn(a, b, r);
  const ok = { by: 'designer', current: b.digest, returned: p.returned, paths: ['things.spot-1.position'] }, done = applyReturn(a, b, r, ok, evidence);
  assert.deepEqual(differences(b.scene, done.take.scene), ['things.spot-1.position']);
  assert.deepEqual([done.take.scene.revision, done.take.scene.things[2]!.position], [3, [2.5, 0.5, 1.5]]);
  assert.deepEqual(done.undo, [{ path: 'things.spot-1.position', value: [3, 4.5, 3] }]);
  const no = (over: object, code: string, x = r, now = b) => assert.throws(() => applyReturn(a, now, x, { ...ok, ...over }, evidence), { code });
  no({ paths: ['things.crate.position'] }, 'NOT_READY');
  no({ paths: [] }, 'NOT_READY');
  no({ by: '' }, 'NOT_APPROVED');
  no({ returned: 'x' }, 'STALE_APPROVAL');
  // Somebody edits the design between the preview and the approval.
  no({}, 'STALE_APPROVAL', r, freeze({ ...edit('spot-2', { name: 'x' }, b.scene), revision: 3 }, 'C'));
  // A light above the ceiling: nobody else changed it, and it still may not go in.
  const high = back(everything({ 'spot-1': { position: [3, 5.5, 3] } }));
  no({ returned: previewReturn(a, b, high).returned }, 'UNSAFE_APPLICATION', high);
  const silent = { ...r, by: null };
  no({ returned: previewReturn(a, b, silent).returned }, 'NO_RECEIVER', silent);
});
