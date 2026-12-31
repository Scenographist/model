/** The handoff rehearsal, without and with pictures. SCENO_BPY_PYTHON names a Python that can import `bpy` 5.3.1. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { digestJson, sha256 } from '../../../src/core/digest.ts';
import { freeze, applyChange } from '../../../src/production/journey/takes.ts';
import { INDUSTRIES } from '../../../src/production/journey/contract.ts';
import { rehearseCues, rehearseHandoff, stillScene, type HandoffInput } from '../../../src/production/journey/rehearse.ts';
import { sceneProblems } from '../../../src/production/render/index.ts';
import { CONTROL, SCENE_A, change, complete, delivery, edit, rehearsal, takeA } from './support.ts';
import { drawing, LOOK, python, VIEW } from './rehearse-support.ts';

const skip = python ? false : 'SCENO_BPY_PYTHON is not set: no offline renderer was run';
const a = takeA(), b = applyChange(a, change(a), []);
const input = (over: Partial<HandoffInput> = {}): HandoffInput => { const { kind: _, evidenceB: __, ...rest } = complete(a, b); return { ...rest, control: CONTROL, look: LOOK, view: VIEW, renderer: null, ...over }; };
const states = (r: Awaited<ReturnType<typeof rehearseHandoff>>) => INDUSTRIES.map((i) => r.profiles[i].technical.state);

test('the cues of a take run on their frames, again, after a restart on each cue, and not once cancelled', () => {
  const r = rehearseCues(b);
  assert.deepEqual([r.ran, r.repeats, r.survivesRestart, r.cancelled], [rehearsal(b).ran, true, true, ['q1', 'q2']]);
  // Cues at one moment keep their written order, and another moment is another record.
  const both = freeze({ ...SCENE_A, cues: [{ id: 'z', frame: 10, fixture: 'spot-1' }, { id: 'b', frame: 10, fixture: 'spot-2' }] }, 'X');
  assert.deepEqual(rehearseCues(both).ran, [{ cue: 'z', frame: 10 }, { cue: 'b', frame: 10 }]);
  assert.notEqual(rehearseCues(both).digest, r.digest);
});

test('the still shows the film camera, what is solid, and only the lights that their cues have switched on', () => {
  const at = (frame: number) => stillScene(b, frame, LOOK);
  assert.deepEqual([0, 47, 48, 60].map((f) => at(f).lights.map((l) => l.id)), [['spot-1'], ['spot-1'], ['spot-1', 'spot-2'], ['spot-1', 'spot-2']]);
  assert.deepEqual(sceneProblems(at(60)), []);
  assert.deepEqual(at(60).objects.map((o) => o.id), ['floor', 'crate', 'wall-0', 'wall-over-door', 'wall-1']);
  // A 24 mm high gate behind a 25 mm lens.
  assert.ok(Math.abs(at(0).camera.verticalFovDeg - 51.2817) < 1e-3);
  assert.deepEqual(at(0).camera.target.map((x) => Math.round(x * 1e9) / 1e9), [2, 1.2, 4]);
  assert.throws(() => at(500), { code: 'NO_CAMERA' });
});

test('without a renderer and without files nothing passes, and the record says what is missing', async () => {
  const r = await rehearseHandoff(input({ deliveries: {} }));
  assert.deepEqual(states(r), ['incomplete', 'incomplete', 'incomplete', 'incomplete']);
  assert.ok(r.profiles.games.technical.missing.includes('no picture was drawn'));
  assert.ok(r.profiles.stage.technical.missing.some((x) => /no observation/.test(x)));
  assert.equal((await rehearseHandoff(input({ deliveries: {} }))).digest, r.digest);
});

test('whatever is handed in, a rehearsal is no professional acceptance', async () => {
  // Every reviewer says yes and every application run is there, all of it made up.
  const r = await rehearseHandoff(input());
  assert.ok(INDUSTRIES.every((i) => r.profiles[i].professional.state === 'blocked' && r.profiles[i].professional.needs.length > 0));
  assert.deepEqual([r.packet.decision, r.evidence], ['hold', 'synthetic']);
  assert.match(r.notice, /no professional acceptance/);
  // Without them each profile says whom it waits for, and that is no technical gap.
  const alone = await rehearseHandoff(input({ reviewers: {}, assets: [] }));
  assert.ok(INDUSTRIES.every((i) => !alone.profiles[i].technical.missing.some((x) => /^(review|rights): /.test(x))));
  assert.deepEqual(INDUSTRIES.map((i) => alone.profiles[i].professional.needs.find((x) => x.startsWith('a decision'))), ['level designer', 'director of photography', 'lighting designer', 'BIM coordinator'].map((x) => `a decision from a named ${x}`));
});

test('a fault in one profile fails that profile, and rights and people stay out of the technical answer', async () => {
  const old = await rehearseHandoff(input({ deliveries: { ...input().deliveries, glb: delivery('glb', b, { file: { ...delivery('glb', b).file!, openings: [], items: delivery('glb', b).file!.items.map((i) => (i.id === 'crate' ? { ...i, id: null } : i)) } }) } }));
  assert.deepEqual(states(old), ['failed', 'incomplete', 'incomplete', 'passed']);
  const dark = applyChange(freeze(edit('door', { size: [0.5, 2.1, 0.2] }), 'A'), change(freeze(edit('door', { size: [0.5, 2.1, 0.2] }), 'A')), []);
  const base = freeze(edit('door', { size: [0.5, 2.1, 0.2] }), 'A');
  const narrow = await rehearseHandoff(input({ a: base, b: dark, current: dark.digest, deliveries: {} }));
  assert.ok(narrow.profiles.games.technical.failed.some((x) => /games\.walk/.test(x)));
  const nobody = await rehearseHandoff(input({ assets: [] }));
  assert.deepEqual(states(nobody), states(await rehearseHandoff(input())));
  assert.ok(nobody.profiles.games.professional.needs.some((x) => /rights/.test(x)));
});

test('a run that failed is a failure and no missing person, whatever an object is called', async () => {
  const all = input().deliveries, mvr = all.mvr!, ifc = all.ifc!;
  const crashed = await rehearseHandoff(input({ deliveries: { ...all, mvr: { ...mvr, application: { ...mvr.application!, problems: ['the importer crashed'] } } } }));
  assert.equal(crashed.profiles.stage.technical.state, 'failed');
  assert.ok(crashed.profiles.stage.technical.failed.some((x) => /^mvr imported: .*crashed/.test(x)), JSON.stringify(crashed.profiles.stage));
  const cut = await rehearseHandoff(input({ deliveries: { ...all, ifc: { ...ifc, file: { ...ifc.file!, problems: ['truncated'] } } } }));
  assert.equal(cut.profiles.architecture.technical.state, 'failed');
  const named = await rehearseHandoff(input({ deliveries: { ...all, ifc: { ...ifc, file: { ...ifc.file!, items: [...ifc.file!.items, { ...ifc.file!.items[0]!, id: 'x imported: y' }] } } } }));
  assert.equal(named.profiles.architecture.technical.state, 'incomplete');
  assert.ok(named.profiles.architecture.technical.missing.some((x) => x.includes('x imported: y')));
});

test('a partial stage package fails the technical report even in rehearsal', async () => {
  const { deliveries } = input(), path = 'rig.mvr', data = Buffer.from('synthetic stage bytes');
  const manifest = { format: 'mvr', take: b.digest, writer: deliveries.mvr!.writer, files: [{ path, bytes: data.length, sha256: sha256(data) }] };
  const pinned = digestJson(manifest);
  const broken = await rehearseHandoff(input({ artifactPins: { mvr: pinned }, deliveries: { ...deliveries, mvr: { ...deliveries.mvr!, artifact: { manifest, entries: [], inputs: {} } } } }));
  assert.equal(broken.profiles.stage.technical.state, 'failed');
  assert.ok(broken.profiles.stage.technical.failed.includes('mvr artifact: reopened package has a different file count'));
  assert.equal(broken.profiles.stage.professional.state, 'blocked');
});

test('stage needs a measured point, and the replay counts where somebody typed other cues', async () => {
  const none = await rehearseHandoff(input({ view: { ...VIEW, points: [] } }));
  assert.equal(none.profiles.stage.technical.state, 'incomplete');
  assert.ok(none.profiles.stage.technical.missing.includes('no point on the floor was measured'));
  const typed = { ...input().evidenceA, rehearsal: { ...rehearsal(a), ran: [{ cue: 'q2', frame: 3 }] } };
  assert.deepEqual((await rehearseHandoff(input({ evidenceA: typed }))).profiles.stage.technical, (await rehearseHandoff(input())).profiles.stage.technical);
});

test('with pictures all four rehearse, the light agrees with the formula, and an old or altered scene is found', { skip, timeout: 180_000 }, async (t) => {
  const r = await rehearseHandoff(input({ renderer: drawing() }));
  assert.deepEqual(states(r), ['passed', 'passed', 'passed', 'passed'], JSON.stringify(r.profiles, null, 1));
  assert.deepEqual([r.pictures!.repeats, r.pictures!.moved.includes('crate'), r.numbers.status], [true, true, 'pass'], JSON.stringify(r.numbers.rows));
  for (const row of r.numbers.rows) t.diagnostic(`${row.id}: ${row.why}`);
  assert.equal((await rehearseHandoff(input({ renderer: drawing() }))).digest, r.digest, 'the whole record repeats');
  // The door is behind the camera too. A lamp that moved is seen in the light. Neither is anything that nobody approved.
  for (const [thing, field, to] of [['door', 'size', [2, 2.1, 0.2]], ['spot-2', 'position', [6, 4.5, 3]]] as const) {
    const next = applyChange(a, change(a, { thing, field, to: [...to] }), []), film = (await rehearseHandoff(input({ b: next, current: next.digest, approved: [`things.${thing}.${field}`], deliveries: {}, renderer: drawing() }))).profiles.film.technical;
    assert.deepEqual([film.failed, film.missing.filter((x) => x.startsWith('the picture'))], [[], thing === 'door' ? ['the picture does not show that door changed'] : []], thing);
  }
  // Light 2 does not reach this point past the crate, so the formula for free light must not agree.
  const shaded = await rehearseHandoff(input({ renderer: drawing(), view: { ...VIEW, points: [[1.6, 1.5]] } }));
  assert.deepEqual([states(shaded)[2], shaded.profiles.stage.technical.failed.length], ['failed', 1]);
  // The crate stands behind the camera and moves there. The picture cannot show it, so it proves nothing about take B.
  const back = freeze(edit('crate', { position: [2, 0.5, 8.5] }), 'A'), moved = applyChange(back, change(back, { to: [2.5, 0.5, 8.5] }), []);
  const hidden = await rehearseHandoff(input({ a: back, b: moved, current: moved.digest, deliveries: {}, renderer: drawing() }));
  assert.ok(hidden.profiles.film.technical.missing.includes('the picture does not show that crate changed'));
  await assert.rejects(rehearseHandoff(input({ renderer: drawing(), view: { ...VIEW, points: [[2.5, 1.5]] } })), { code: 'POINT_NOT_SEEN' });
});
