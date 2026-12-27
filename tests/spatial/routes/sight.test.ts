import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { P3 } from '../../../src/spatial/geometry/exact.ts';
import { assess, score, type Judged, type RouteScene, type Solid } from '../../../src/spatial/routes/index.ts';
import { frameSize, framing, type Camera } from '../../../src/spatial/routes/framing.ts';
import { segmentThroughPrism } from '../../../src/spatial/routes/visibility.ts';
import { body, door, moved, pair, rect, solid } from './support.ts';

const EYE: P3 = [1, 1.6, 2];
const label = solid('label', rect(7, 1.5, 7.1, 2.5), { top: 2 });
const see = (solids: Solid[], points: P3[] = [[7, 1.6, 2]], over: Partial<RouteScene> = {}) => assess(pair({ portals: [door(2)], solids: [label, ...solids], ...over }), { revision: 3, sight: { eye: EYE, target: { id: 'label', points } } }).claims[0]!;

test('an opaque wall hides, and says where', () => {
  const w = see([solid('screen', rect(5, 1, 5.2, 3))]);
  assert.equal(w.answer, 'no');
  assert.deepEqual([w.witnesses[0]!.ids, w.witnesses[0]!.at], [['screen'], [5, 1.6, 2]]);
  assert.match(w.witnesses[0]!.detail, /4\.000 m along a 6\.000 m/);
  assert.equal(see([]).answer, 'yes');
  assert.equal(see([solid('screen', rect(5, 1, 5.2, 3), { opaque: false })]).answer, 'yes');
  // Over a 1.2 m rail, and under a header that starts at 2.1 m.
  assert.equal(see([solid('rail', rect(5, 1, 5.2, 3), { top: 1.2 }), solid('header', rect(4, 1, 4.1, 3), { base: 2.1 })]).answer, 'yes');
});

test('a sloping line clears a rail in plan order, not by its ends', () => {
  // From 1.6 m down to 0.4 m over 6 m: at x = 5 it is 1.6 - 0.2·4 = 0.8 m high.
  assert.equal(see([solid('rail', rect(5, 1, 5.2, 3), { top: 0.7 })], [[7, 0.4, 2]]).answer, 'yes');
  assert.equal(see([solid('rail', rect(5, 1, 5.2, 3), { top: 0.9 })], [[7, 0.4, 2]]).answer, 'no');
  // It drops below 0.78 m inside the rail: 0.8 m at the near face, 0.76 m at the far one.
  const w = see([solid('rail', rect(5, 1, 5.2, 3), { top: 0.78 })], [[7, 0.4, 2]]);
  assert.equal(w.answer, 'no');
  assert.ok(Math.abs(w.witnesses[0]!.at![0] - 5.1) < 1e-9);
});

test('a grazing ray is unknown, on a corner, along a face and across a top', () => {
  for (const s of [solid('g', [[4.5, 2], [5, 1], [5.5, 1.5]]), solid('g', rect(5, 1, 6, 2)), solid('g', rect(5, 1, 6, 3), { top: 1.6 })]) {
    const w = see([s]);
    assert.deepEqual([w.answer, w.unknowns.map((u) => u.code)], ['unknown', ['GRAZING_RAY']]);
  }
  // The next double past the face decides it.
  assert.equal(see([solid('g', rect(5, 1, 6, 2 + 2 ** -51))]).answer, 'no');
  assert.equal(segmentThroughPrism([0, 0, 0], [1, 0, 0], rect(2, -1, 3, 1), -1, 1), null);
});

test('unknown height, unknown opacity, a missing target and an undrawn wall abstain', () => {
  const code = (r: ReturnType<typeof see>) => [r.answer, r.unknowns[0]?.code, r.unknowns[0]?.subject];
  assert.deepEqual(code(see([solid('s', rect(5, 1, 5.2, 3), { top: null })])), ['unknown', 'UNKNOWN_HEIGHT', 's']);
  assert.deepEqual(code(see([solid('s', rect(5, 1, 5.2, 3), { opaque: null })])), ['unknown', 'UNKNOWN_OPACITY', 's']);
  assert.deepEqual(code(see([], [[7, 1.6, 2]], { solids: [] })), ['unknown', 'MISSING_TARGET', 'label']);
  assert.deepEqual(code(see([], [])), ['unknown', 'MISSING_TARGET', 'label']);
  assert.deepEqual(code(see([], [[7, 1.6, 2]], { portals: [] })), ['unknown', 'UNKNOWN_HEIGHT', 'boundary:L']);
  assert.deepEqual(code(see([], [[7, 1.6, 2]], { units: null })), ['unknown', 'MISSING_SCALE', 'pair']);
});

test('only a wall answers for a wall that is not drawn', () => {
  const codes = (r: ReturnType<typeof see>) => [r.answer, r.unknowns.map((u) => `${u.code} ${u.subject}`)], none = { portals: [] };
  // A bench under the line and a pane in it both stand on the boundary at x = 4.
  for (const over of [{ top: 0.45 }, { opaque: false }]) assert.deepEqual(codes(see([], undefined, { ...none, solids: [label, solid('thing', rect(3.8, 1, 4.2, 3), over)] })), ['unknown', ['UNKNOWN_HEIGHT boundary:L', 'UNKNOWN_HEIGHT boundary:R']]);
  // The target itself, across the boundary.
  const wide = solid('label', rect(3.5, 1.5, 7.1, 2.5), { top: 2 });
  assert.equal(see([], undefined, { ...none, solids: [wide] }).answer, 'unknown');
  // A low wall that is drawn did answer: the line goes over it.
  assert.equal(see([], undefined, { ...none, solids: [label, solid('thing', rect(3.8, 1, 4.2, 3), { role: 'wall', top: 0.45 })] }).answer, 'yes');
  // Another wall that passes close to the middle of the door is not the door.
  const near = pair({ rooms: [{ id: 'L', outline: [[0, 0], [4, 0], [4, 3], [3, 2.4], [0, 2.4]] }, { id: 'R', outline: rect(4, 0, 8, 3) }, { id: 'N', outline: [[4, 3], [3, 2.4], [3, 6], [8, 6], [8, 3]] }], portals: [door(2)], solids: [solid('label', rect(3.6, 3.9, 3.8, 4.1))] });
  assert.deepEqual(codes(assess(near, { revision: 3, sight: { eye: [3.7, 1.6, 2], target: { id: 'label', points: [[3.7, 1.6, 4]] } } }).claims[0]!), ['unknown', ['UNKNOWN_HEIGHT boundary:L', 'UNKNOWN_HEIGHT boundary:N']]);
});

test('sight through a door that nobody measured, or past the end of its wall, is not settled', () => {
  const vague = { portals: [door(2, { provenance: 'unknown' })] }, r = see([], undefined, vague);
  assert.deepEqual([r.answer, r.unknowns.map((u) => [u.code, u.subject])], ['unknown', [['UNMEASURED_PORTAL', 'door']]]);
  const ends = solid('w', rect(3.9, 0, 4.1, 1), { role: 'wall' }), at = (provenance: 'unknown' | 'measured') => assess(pair({ portals: [door(2, { provenance })], solids: [label, ends] }), { revision: 3, sight: { eye: [1, 1.6, 0.1], target: { id: 'label', points: [[7, 1.6, 1.6]] } } }).claims[0]!;
  assert.deepEqual([at('measured').answer, at('unknown').answer, at('unknown').unknowns[0]!.code], ['no', 'unknown', 'UNMEASURED_PORTAL']);
  // One solid with the wall across its end: its short leg may be the door, the outer wall may not.
  const ell = solid('w', [[0, 0], [4.1, 0], [4.1, 0.9], [3.9, 0.9], [3.9, 0.2], [0, 0.2]], { role: 'wall' }), by = (eye: P3, p: P3) => assess(pair({ portals: [door(0.6, { provenance: 'unknown' })], solids: [label, solid('low', rect(2, 0.02, 2.1, 0.06)), ell] }), { revision: 3, sight: { eye, target: { id: p[0] > 4 ? 'label' : 'low', points: [p] } } }).claims[0]!.answer;
  assert.deepEqual([by([1, 1.6, 0.5], [7, 1.6, 1.5]), by([2.05, 1.6, 1], [2.05, 1.6, 0.05])], ['unknown', 'no']);
  // The same wall runs on past both rooms. There it hides, whatever the door is like.
  const far = pair({ solids: [solid('label', rect(7, 9, 7.2, 9.2)), solid('w', rect(3.9, 3, 4.1, 12), { role: 'wall' })], portals: [door(2, { provenance: 'unknown' })] });
  assert.equal(assess(far, { revision: 3, sight: { eye: [1, 1.6, 9.1], target: { id: 'label', points: [[7, 1.6, 9.1]] } } }).claims[0]!.answer, 'no');
  // Something solid in the way hides whatever the door is like.
  assert.equal(see([solid('screen', rect(5, 1, 5.2, 3))], undefined, vague).answer, 'no');
});

test('a target on the line where rooms meet is seen, also when it is turned and rounded', () => {
  for (let turn = 0; turn < 90; turn += 5) {
    const m = moved(pair({ solids: [solid('label', rect(3.9, 1.5, 4, 2.5))] }), turn, [3, -2]), r6 = (p: readonly number[]) => p.map((v) => Math.round(v * 1e6) / 1e6) as never;
    const s: RouteScene = { ...m.scene, rooms: m.scene.rooms.map((r) => ({ ...r, outline: r.outline.map(r6) })), solids: m.scene.solids.map((x) => ({ ...x, outline: x.outline.map(r6) })) };
    assert.equal(assess(s, { revision: 3, sight: { eye: m.at3(EYE), target: { id: 'label', points: [r6(m.at3([4, 1.6, 2]))] } } }).claims[0]!.answer, 'yes', `${turn}°`);
  }
});

test('a point beside the target is not the target', () => {
  for (const p of [[3.5, 1.6, 2], [7, 2.1, 2], [7, 1.6, 2.6]] as P3[]) assert.deepEqual([see([], [p]).answer, see([], [p]).unknowns[0]!.code], ['unknown', 'MISSING_TARGET']);
});

test('part of a target', () => {
  const half = solid('half', rect(5, 2.01, 5.2, 3)), points: P3[] = [[7, 1.6, 1.6], [7, 1.6, 2.4]];
  const w = see([half], points);
  assert.deepEqual([w.answer, w.witnesses.length], ['partial', 1]);
  // A doubt about one point does not turn into a yes for both.
  assert.equal(see([solid('half', rect(5, 2.01, 5.2, 3), { top: null })], points).answer, 'unknown');
});

test('sight does not depend on where the scene stands', () => {
  for (const [deg, by] of [[90, [5, 5]], [33, [-7.2, 0.4]]] as const) for (const [z1, want] of [[3, 'no'], [1.9, 'yes']] as const) {
    const m = moved(pair({ portals: [door(2)], solids: [label, solid('screen', rect(5, 1, 5.2, z1))] }), deg, by);
    assert.equal(assess(m.scene, { revision: 3, sight: { eye: m.at3(EYE), target: { id: 'label', points: [m.at3([7, 1.6, 2])] } } }).claims[0]!.answer, want);
  }
});

const cam: Camera = { id: 'cam', position: [0, 1.5, 4], rotation: [0, 0, 0], gateMm: [36, 20.25], focalMm: 50 };
const board = (half: number) => ({ id: 'label', points: [[-half, 1.5, 0], [half, 1.5, 0]] as P3[] });
test('framing is arithmetic on the gate, and not occlusion', () => {
  // 36/50 × 4 m = 2.88 m wide and 20.25/50 × 4 m = 1.62 m high.
  assert.deepEqual(frameSize(cam, 4).map((x) => +x.toFixed(12)), [2.88, 1.62]);
  assert.deepEqual([1.2, 1.6].map((h) => framing(cam, board(h)).answer), ['yes', 'no']);
  assert.equal(framing(cam, { id: 'label', points: [[0, 1.5, 0], [2, 1.5, 0]] }).answer, 'partial');
  assert.equal(framing(cam, { id: 'label', points: [[0, 1.5, 9]] }).answer, 'no', 'behind the camera');
  assert.equal(framing(cam, { id: 'label', points: [[0, 1.5 + 0.405 * 4, 0]] }).answer, 'no');
  assert.equal(framing({ ...cam, gateMm: [40, 20], focalMm: 40 }, { id: 'label', points: [[2, 1.5, 0]] }).answer, 'unknown', 'on the edge');
  // Turned 90° about y the camera looks along -x.
  assert.equal(framing({ ...cam, rotation: [0, 90, 0] }, { id: 'label', points: [[-4, 1.5, 4]] }).answer, 'yes');
  assert.throws(() => framing({ ...cam, focalMm: 0 }, board(1)), { code: 'MALFORMED_REQUEST' });
  const s = pair({ portals: [door(2)], solids: [label, solid('screen', rect(5, 1, 5.2, 3))] });
  const [sight, shot] = assess(s, { revision: 3, sight: { eye: EYE, target: { id: 'label', points: [[7, 1.6, 2]] } }, camera: { ...cam, position: EYE, rotation: [0, -90, 0] } }).claims;
  assert.deepEqual([sight!.answer, shot!.answer], ['no', 'yes']);
});

test('every report refuses the judgements it cannot make', () => {
  const r = assess(pair({ portals: [door(1)] }), { revision: 3, travel: { from: [1, 2], to: [7, 2], footprint: body() } });
  assert.deepEqual(new Set(Object.values(r.notAssessed)), new Set(['not assessed']));
  assert.match(r.sceneSha256, /^[0-9a-f]{64}$/);
  assert.throws(() => assess(pair(), { revision: 3 }), { code: 'MALFORMED_REQUEST' });
});

test('the mandatory suite: no false yes, counted per claim', () => {
  const rows: Judged[] = [];
  const ask = (scene: RouteScene, expected: { connectivity?: Judged['expected']; clearance?: Judged['expected']; visibility?: Judged['expected'] }) => {
    const r = assess(scene, { revision: 3, travel: { from: [1, 2], to: [6, 2], footprint: body() }, sight: { eye: EYE, target: { id: 'label', points: [[7, 1.6, 2]] } } });
    for (const c of r.claims) rows.push({ claim: c.claim, expected: expected[c.claim as 'clearance'] ?? 'unknown', answered: c.answer });
  };
  const s = (width: number | null, solids: Solid[] = []) => pair({ portals: width === null ? [] : [door(width)], solids: [label, ...solids] });
  ask(s(1), { connectivity: 'yes', clearance: 'yes', visibility: 'yes' });
  ask(s(0.6), { connectivity: 'yes', clearance: 'no', visibility: 'yes' });
  ask(s(1.2, [solid('plinth', rect(4.3, 1, 5.1, 3), { top: 1 })]), { connectivity: 'yes', clearance: 'no', visibility: 'yes' });
  ask(s(1.2, [solid('screen', rect(4.3, 1, 5.1, 3))]), { connectivity: 'yes', clearance: 'no', visibility: 'no' });
  ask(s(1, [solid('glass', rect(5, 0, 5.1, 4), { opaque: false })]), { connectivity: 'yes', clearance: 'no', visibility: 'yes' });
  ask(s(null, [solid('wall', rect(3.9, 0, 4.1, 4), { role: 'wall' })]), { connectivity: 'no', clearance: 'no', visibility: 'no' });
  const none = { falsePositive: 0, falseNegative: 0, otherWrong: 0, missed: 0, rightlyUnknown: 0 };
  assert.deepEqual(score(rows), {
    connectivity: { ...none, truePositive: 5, trueNegative: 1 }, clearance: { ...none, truePositive: 1, trueNegative: 5 }, visibility: { ...none, truePositive: 4, trueNegative: 2 },
  });
});

test('the counter tells a wrong yes from a wrong no and from silence', () => {
  const row = (expected: Judged['expected'], answered: Judged['answered']): Judged => ({ claim: 'clearance', expected, answered });
  assert.deepEqual(score([row('no', 'yes'), row('unknown', 'yes'), row('yes', 'no'), row('yes', 'unknown'), row('unknown', 'unknown'), row('partial', 'partial'), row('no', 'partial')]).clearance,
    { falsePositive: 2, falseNegative: 1, truePositive: 1, trueNegative: 0, otherWrong: 1, missed: 1, rightlyUnknown: 1 });
});

test('a line that leaves a room through its corner crosses an edge where no wall is drawn', () => {
  const corner: P3 = [5.74, 1.6, 3.74], room = { id: 'L', outline: [[0, 0], [4.6, 0], [5.74, 3.74], [0, 4]] as const };
  for (let i = 1; i < 200; i++) {
    const eye: P3 = [0.9, 1.6, 0.5 + 0.015 * i], to = corner.map((x, k) => x + 0.7 * (x - eye[k]!)) as unknown as P3, far = solid('far', rect(to[0] - 0.1, to[2] - 0.1, to[0] + 0.1, to[2] + 0.1));
    assert.equal(assess(pair({ rooms: [room], solids: [far] }), { revision: 3, sight: { eye, target: { id: 'far', points: [to] } } }).claims[0]!.answer, 'unknown', String(i));
  }
});
