// Expected values are hand arithmetic, given beside each check.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { digestJson } from '../../../src/core/digest.ts';
import type { P2 } from '../../../src/spatial/geometry/exact.ts';
import { assess, fromSpatialPlan, type Footprint, type Portal, type RouteScene, type Solid } from '../../../src/spatial/routes/index.ts';
import { sweep } from '../../../src/spatial/routes/sweep.ts';
import { routeClearance, wayClearance } from '../../../src/spatial/routes/clearance.ts';
import { sharedWall } from '../../../src/spatial/routes/graph.ts';
import { pathLength } from '../../../src/spatial/routes/planner.ts';
import { FROM, PLAN_SHA256, TO, body, door, moved, pair, portal, rect, solid, threeRoomPlan } from './support.ts';

const near = (a: number | null | undefined, b: number, tol = 1e-9) => assert.ok(a != null && Math.abs(a - b) <= tol, `${a} against ${b}`);
const travel = (scene: RouteScene, footprint: Footprint = body(), from: P2 = FROM, to: P2 = TO) => {
  const r = assess(scene, { revision: scene.revision, travel: { from, to, footprint } });
  return { r, link: r.claims[0]!, fit: r.claims[1]! };
};

test('a 0.6 m door refuses a 0.9 m body, and a 1.0 m door leaves 0.05 m each side', () => {
  const narrow = travel(pair({ portals: [door(0.6)] }));
  assert.equal(narrow.link.answer, 'yes', 'the rooms are still joined');
  assert.equal(narrow.fit.answer, 'no');
  const w = narrow.fit.witnesses.find((x) => x.kind === 'portal')!;
  assert.deepEqual([w.ids, w.at], [['door'], [4, 2]]);
  near(w.clearanceM, 0.3 - 0.45);
  const wide = travel(pair({ portals: [door(1)] }));
  assert.equal(wide.fit.answer, 'yes');
  near(wide.fit.witnesses[0]!.clearanceM, 0.5 - 0.45);
  near(pathLength(wide.r.path!), 6);
});

test('off centre, the same 1.0 m door is hit', () => {
  // 0.1 m off centre: 0.4 m to the near jamb, 0.05 m short.
  const s = pair({ portals: [door(1)], routes: [{ id: 'r1', name: 'visit', points: [[1, 2.1], [7, 2.1]] }] });
  const fit = assess(s, { revision: 3, travel: { routeId: 'r1', footprint: body() } }).claims[1]!;
  assert.equal(fit.answer, 'no');
  near(fit.witnesses[0]!.clearanceM, 0.4 - 0.45);
  near((fit.witnesses[0]!.at as P2)[0], 4);
});

test('a 1.2 m door can still be blocked, and moving the plinth opens it', () => {
  // The door spans z 1.4 to 2.6. A plinth 0.3 m behind it leaves a 0.3 m slot on every side.
  const plinth = (dx: number) => solid('plinth', rect(4.3 + dx, 1, 5.1 + dx, 3)), at = (dx: number) => travel(pair({ portals: [door(1.2)], solids: [plinth(dx)] })).fit;
  const shut = at(0);
  assert.equal(shut.answer, 'no');
  assert.ok(shut.witnesses.at(-1)!.ids.includes('plinth'), JSON.stringify(shut.witnesses));
  assert.ok(shut.witnesses.at(-1)!.clearanceM! < 0);
  const open = at(1.2);
  assert.equal(open.answer, 'yes');
  assert.ok(open.witnesses[0]!.clearanceM! > 0);
});

test('rooms that share a wall without a portal are not joined', () => {
  const { link, fit } = travel(pair());
  assert.deepEqual([link.answer, fit.answer], ['no', 'no']);
  assert.deepEqual(link.witnesses[0]!.ids, ['L', 'R']);
  // A gap between drawn walls that nobody declared an opening is still not one.
  assert.equal(travel(pair({ solids: [solid('w1', rect(3.9, 0, 4.1, 1), { role: 'wall' }), solid('w2', rect(3.9, 3, 4.1, 4), { role: 'wall' })] })).fit.answer, 'no');
});

test('a narrow turn stops a body that fits both corridors', () => {
  // An L of two 1 m corridors. A disc of 0.9 m turns it; at the inner corner a drawn route cutting across does not.
  const corridor = (points: P2[]) => pair({
    rooms: [{ id: 'L', outline: [[0, 0], [5, 0], [5, 5], [4, 5], [4, 1], [0, 1]] }, { id: 'R', outline: rect(5, 0, 6, 1) }], routes: [{ id: 'r', name: 'r', points }],
  });
  assert.equal(travel(corridor([]), body(), [0.5, 0.5], [4.5, 4.5]).fit.answer, 'yes');
  assert.equal(travel(corridor([]), body({ marginM: 0.06 }), [0.6, 0.5], [4.5, 4.4]).fit.answer, 'no');
  const cut = assess(corridor([[0.5, 0.5], [3.5, 0.5], [4.5, 1.5], [4.5, 4.5]]), { revision: 3, travel: { routeId: 'r', footprint: body() } }).claims[1]!;
  assert.equal(cut.answer, 'no');
  // The leg x - z = 3 passes (4, 1) exactly.
  near(cut.witnesses[0]!.clearanceM, -0.45);
});

test('a diagonal obstacle is measured on the slant', () => {
  // The bar's near edge is x + z = 5. From the path z = 2 that is reached at x = 3.
  const bar = solid('bar', [[2, 3], [3, 2], [4, 3], [3, 4]]), s = pair({ solids: [bar], routes: [{ id: 'r', name: 'r', points: [[1, 1], [1, 3], [1.5, 3]] }] });
  const fit = assess(s, { revision: 3, travel: { routeId: 'r', footprint: body({ diameterM: 0.4 }) } }).claims[1]!;
  // (1.5, 3) to the corner (2, 3) is 0.5 m.
  assert.equal(fit.answer, 'yes');
  near(fit.witnesses.find((w) => w.ids[0] === 'bar')!.clearanceM, 0.5 - 0.2);
  // Leg x + z = 3 runs parallel to the edge x + z = 5, (5 - 3)/√2 away.
  near(sweep([[1.5, 1.5], [2.5, 0.5]], body({ diameterM: 0.4 }), [{ id: 'long', points: [[0, 5], [5, 0], [5, 5]], certain: true }]).bottleneck!.clearanceM, 2 / Math.SQRT2 - 0.2);
});

test('flush contact is neither yes nor no', () => {
  // 0.875 and 0.4375 are exact in binary.
  const { fit } = travel(pair({ portals: [portal('door', [4, 1.5625], [4, 2.4375])] }), body({ diameterM: 0.875 }));
  assert.equal(fit.answer, 'unknown');
  assert.ok(fit.unknowns.every((u) => u.code === 'FLUSH_CONTACT') && fit.unknowns.length > 0, JSON.stringify(fit));
});

test('a body that does not fit where it starts or ends', () => {
  const s = pair({ portals: [door(1.4)], solids: [solid('case', rect(6.5, 1.5, 7.5, 2.5))] });
  const end = travel(s).fit;
  assert.deepEqual([end.answer, end.witnesses[0]!.ids], ['no', ['case']]);
  assert.match(end.witnesses[0]!.detail, /end/);
  assert.match(travel(s, body(), [0.3, 2], [5, 2]).fit.witnesses[0]!.detail, /start/);
  assert.throws(() => travel(s, body(), [20, 20], TO), { code: 'MALFORMED_REQUEST' });
});

test('missing scale, stale revision, unknown height and unmeasured doors abstain', () => {
  for (const s of [pair({ portals: [door(1)], units: null }), pair({ portals: [door(1)], scaleSource: 'unknown' })])
    for (const c of travel(s).r.claims) assert.deepEqual([c.answer, c.unknowns[0]!.code], ['unknown', 'MISSING_SCALE']);
  assert.equal(assess(pair({ portals: [door(1)] }), { revision: 2, travel: { from: FROM, to: TO, footprint: body() } }).claims[1]!.unknowns[0]!.code, 'STALE_REVISION');
  // A banner of unknown height across the whole room.
  const banner = (base: number | null) => travel(pair({ portals: [door(1)], solids: [solid('banner', rect(5, 0, 5.2, 4), { base, top: null })] })).fit;
  assert.deepEqual([banner(null).answer, banner(null).unknowns[0]], ['unknown', { code: 'UNKNOWN_HEIGHT', subject: 'banner', detail: 'the answer depends on whether the body passes under it' }]);
  assert.equal(banner(2).answer, 'yes');
  assert.equal(banner(1.5).answer, 'no');
  assert.equal(travel(pair({ portals: [door(1)], solids: [solid('banner', rect(5, 0, 5.2, 4), { base: 2 })] }), body({ heightM: null })).fit.answer, 'unknown');
  // Blocked whether or not the banner is overhead.
  assert.equal(travel(pair({ portals: [door(0.6)], solids: [solid('banner', rect(5, 0, 5.2, 4), { base: null })] })).fit.answer, 'no');
  for (const width of [0.6, 2]) {
    const f = travel(pair({ portals: [door(width, { provenance: 'unknown' })] })).fit;
    assert.deepEqual([f.answer, f.unknowns[0]!.code, f.unknowns[0]!.subject], ['unknown', 'UNMEASURED_PORTAL', 'door']);
  }
});

test('an unmeasured door only matters when a way could use it', () => {
  const s = pair({ rooms: [...pair().rooms, { id: 'store', outline: rect(0, 4, 4, 6) }], portals: [door(0.6), portal('store-door', [1, 4], [2, 4], { rooms: ['L', 'store'], provenance: 'unknown' })] });
  assert.equal(travel(s).fit.answer, 'no');
});

test('a way may leave a room and come back, so a door in between can matter', () => {
  // A wall splits the left room at z = 2. One door is above it and one below.
  const split = solid('split', rect(0, 1.95, 4, 2.05), { role: 'wall' }), go = (top: Partial<Portal>, more: Solid[] = []) => assess(pair({ solids: [split, ...more], portals: [portal('up', [4, 0.4], [4, 1.6], top), portal('down', [4, 2.4], [4, 3.6])] }), { revision: 3, travel: { from: [1, 1], to: [1, 3], footprint: body() } }).claims[1]!;
  assert.equal(go({}).answer, 'yes');
  assert.deepEqual([go({ provenance: 'unknown' }).answer, go({ provenance: 'unknown' }).unknowns.map((u) => [u.code, u.subject])], ['unknown', [['UNMEASURED_PORTAL', 'up']]]);
  // Shelves right across the other room, between the doors: no way with the door open either.
  assert.equal(go({ provenance: 'unknown' }, [solid('shelf', rect(4, 1.95, 8, 2.05))]).answer, 'no');
});

test('an unmeasured door can be narrower or wider than it is drawn', () => {
  const s = (over: Partial<Portal>, z0 = 1, z1 = 3) => pair({ portals: [portal('door', [4, z0], [4, z1], over)], routes: [{ id: 'past', name: 'past', points: [[3.9, 1.8], [3.9, 2.2]] }] });
  const both = (x: RouteScene) => [assess(x, { revision: 3, travel: { from: [3.9, 1.8], to: [3.9, 2.2], footprint: body({ diameterM: 0.6 }) } }).claims[1]!, routeClearance(x, x.routes[0]!.points, body({ diameterM: 0.6 }))].map((c) => [c.answer, c.unknowns.map((u) => u.subject).join()]);
  // The path runs 0.1 m from the wall line, and never through the door.
  assert.deepEqual(both(s({})), [['yes', ''], ['yes', '']]);
  assert.deepEqual(both(s({ provenance: 'unknown' })), [['unknown', 'door'], ['unknown', 'door']], 'it may be narrower');
  assert.deepEqual(both(s({}, 0.2, 0.4)), [['no', ''], ['no', '']]);
  assert.deepEqual(both(s({ provenance: 'unknown' }, 0.2, 0.4)), [['unknown', 'door'], ['unknown', 'door']], 'it may be wider');
  // Far from the door its width does not matter.
  assert.equal(routeClearance(s({ provenance: 'unknown' }), [[1, 1], [1, 3]], body()).answer, 'yes');
});

test('an unmeasured door is not proved too narrow, however its walls are drawn', () => {
  const wall = (id: string, z0: number, z1: number, half = 0.1) => solid(id, rect(4 - half, z0, 4 + half, z1), { role: 'wall' });
  const way = (solids: Solid[], turn = 0) => {
    const m = moved(pair({ solids, portals: [door(0.6, { provenance: 'unknown' })] }), turn, turn ? [3, -2] : [0, 0]), r6 = (p: P2): P2 => [Math.round(p[0] * 1e6) / 1e6, Math.round(p[1] * 1e6) / 1e6];
    const s: RouteScene = { ...m.scene, rooms: m.scene.rooms.map((r) => ({ ...r, outline: r.outline.map(r6) })), solids: m.scene.solids.map((x) => ({ ...x, outline: x.outline.map(r6) })), portals: m.scene.portals.map((p) => ({ ...p, jambs: [r6(p.jambs[0]), r6(p.jambs[1])] as const })) };
    const c = assess(s, { revision: 3, travel: { from: m.at(FROM), to: m.at(TO), footprint: body() } }).claims[1]!;
    return [c.answer, c.unknowns.map((u) => `${u.code} ${u.subject}`).join()];
  };
  const open = ['unknown', 'UNMEASURED_PORTAL door'];
  for (const gap of [0, 0.001, 0.05]) assert.deepEqual(way([wall('s', 0, 1.7 - gap), wall('n', 2.3 + gap, 4)]), open, `walls end ${gap} m from the jambs`);
  assert.deepEqual(way(Array.from({ length: 34 }, (_, i) => [0.05 * i, 2.3 + 0.05 * i]).flatMap(([a, b], i) => [wall(`s${i}`, a!, a! + 0.05), wall(`n${i}`, b!, b! + 0.05)])), open, 'in pieces');
  for (let turn = 3; turn <= 87; turn += 4) assert.deepEqual(way([wall('s', 0, 1.7), wall('n', 2.3, 4)], turn), open, `turned by ${turn}°`);
  // Drawn wholly on one side of the line, and as one piece with the walls across its ends.
  assert.deepEqual(way([solid('s', rect(4.1, 0, 4.3, 1.7), { role: 'wall' }), solid('n', rect(4.1, 2.3, 4.3, 4), { role: 'wall' })]), open);
  assert.deepEqual(way([solid('s', [[0, 0], [4.1, 0], [4.1, 1.7], [3.9, 1.7], [3.9, 0.2], [0, 0.2]], { role: 'wall' }), solid('n', [[0, 4], [0, 3.8], [3.9, 3.8], [3.9, 2.3], [4.1, 2.3], [4.1, 4]], { role: 'wall' })]), open);
  // One solid with the outer wall, and only a short leg beside the door. As a measured door of 1.2 m between the same outer walls it is a way.
  for (const leg of [0.3, 0.7, 0.9, 1.1]) {
    const s = solid('s', [[0, 0], [4.1, 0], [4.1, leg + 0.2], [3.9, leg + 0.2], [3.9, 0.2], [0, 0.2]], { role: 'wall' }), n = solid('n', [[0, 4], [0, 3.8], [3.9, 3.8], [3.9, 3.8 - leg], [4.1, 3.8 - leg], [4.1, 4]], { role: 'wall' });
    for (const turn of [0, 33]) assert.deepEqual(way([s, n], turn), open, `legs of ${leg} m, turned by ${turn}°`);
    const v = pair({ solids: [s, n], portals: [door(0.6, { provenance: 'unknown' })] });
    assert.deepEqual([routeClearance(v, [FROM, TO], body()).answer, routeClearance(v, [[2, 2], [2, 0.5]], body()).answer], ['unknown', 'no'], 'the outer wall is no part of the stretch');
  }
  // The same with the outer wall of the other room.
  const right = solid('s', [[8, 0], [8, 0.2], [4.1, 0.2], [4.1, 0.9], [3.9, 0.9], [3.9, 0]], { role: 'wall' }), w = pair({ solids: [right], portals: [door(0.6, { provenance: 'unknown' })] });
  assert.deepEqual([routeClearance(w, [FROM, TO], body()).answer, routeClearance(w, [[6, 2], [6, 0.5]], body()).answer], ['unknown', 'no']);
  // Up to 1 m deep it may be the wall with the door in it. Deeper, it meets that wall and stays.
  const deep = (x: number) => routeClearance(pair({ solids: [solid('block', rect(4 - x, 0, 4, 1), { role: 'wall' })], portals: [door(0.6, { provenance: 'unknown' })] }), [[3.5, 2], [3.5, 0.5]], body()).answer;
  assert.deepEqual([deep(0.95), deep(1.05)], ['unknown', 'no']);
  // A partition right behind the shared wall proves it too.
  assert.equal(way([wall('s', 0, 1.7), wall('n', 2.3, 4), solid('behind', rect(4.2, 0, 4.3, 4), { role: 'wall' })])[0], 'no');
  // A wall that crosses the other room still proves it.
  assert.equal(way([wall('s', 0, 1.7), wall('n', 2.3, 4), solid('across', rect(5, 0, 5.2, 4), { role: 'wall' })])[0], 'no');
  // The path touches a thick wall and not the line where the rooms meet.
  const thick = pair({ solids: [wall('s', 0, 1.7, 0.3), wall('n', 2.3, 4, 0.3)], portals: [door(0.6, { provenance: 'unknown' })] }), c = routeClearance(thick, [[3.68, 0.5], [3.68, 1]], body({ diameterM: 0.1 }));
  assert.deepEqual([c.answer, c.unknowns.map((u) => u.subject)], ['unknown', ['door']]);
});

test('only the unmeasured door that can change the answer is named', () => {
  const s = pair({ rooms: [...pair().rooms, { id: 'store', outline: rect(0, 4, 4, 6) }], portals: [door(0.6, { provenance: 'unknown' }), portal('store-door', [1, 4], [2, 4], { rooms: ['L', 'store'], provenance: 'unknown' })] });
  assert.deepEqual(travel(s).fit.unknowns.map((u) => u.subject), ['door']);
});

test('the wall two rooms share, also where an outline has a corner in the middle of it', () => {
  const s = pair({ rooms: [{ id: 'L', outline: [[0, 0], [4, 0], [4, 1.5], [4, 4], [0, 4]] }, { id: 'R', outline: rect(4, 1, 8, 6) }] });
  assert.deepEqual(sharedWall(s, portal('door', [4, 2], [4, 3])).map((p) => p.map((x) => +x.toFixed(9))), [[4, 1], [4, 4]]);
  // Turned and rounded, the corner is no longer exactly on the line.
  const m = moved(s, 33, [0, 0]), r5 = (p: P2): P2 => [Math.round(p[0] * 1e5) / 1e5, Math.round(p[1] * 1e5) / 1e5], [a, b] = sharedWall({ ...m.scene, rooms: m.scene.rooms.map((r) => ({ ...r, outline: r.outline.map(r5) })) }, portal('door', m.at([4, 2]), m.at([4, 3])));
  assert.deepEqual([a, b], [r5(m.at([4, 1])), r5(m.at([4, 4]))]);
});

test('a search that runs out of cells says so', () => {
  // The slot between two plinths is 0.6 m, across a 4 m room.
  const s = pair({ portals: [door(2)], solids: [solid('p1', rect(5, 0, 5.5, 1.7)), solid('p2', rect(5, 2.3, 5.5, 4))] }), at = (cells?: number) => wayClearance(s, FROM, TO, body({ diameterM: 0.7 }), cells);
  assert.deepEqual([at(40).answer, at(40).unknowns.map((u) => u.code)], ['unknown', ['SEARCH_EXHAUSTED']]);
  const no = at();
  assert.equal(no.answer, 'no');
  assert.deepEqual([...no.witnesses[0]!.ids].sort(), ['p1', 'p2']);
  // The reported room is an upper bound, never below the true 0.3 - 0.35.
  assert.ok(no.witnesses[0]!.clearanceM! >= -0.05 && no.witnesses[0]!.clearanceM! < 0);
  // A door 1 cm too narrow needs no search.
  assert.equal(wayClearance(pair({ portals: [door(0.6)] }), FROM, TO, body({ diameterM: 0.61 }), 1).answer, 'no');
});

test('two routes may share a name, so a name never picks one', () => {
  const r = (id: string, z: number) => ({ id, name: 'visit', points: [[1, z], [7, z]] as P2[] }), s = pair({ portals: [door(1)], routes: [r('r1', 2), r('r2', 2.1)] });
  const ask = (routeId: string) => assess(s, { revision: 3, travel: { routeId, footprint: body() } }).claims[1]!.answer;
  assert.deepEqual([ask('r1'), ask('r2')], ['yes', 'no']);
  assert.throws(() => ask('visit'), { code: 'AMBIGUOUS_NAME' });
  assert.throws(() => ask('r3'), { code: 'UNKNOWN_REFERENCE' });
});

test('answers and distances survive turning, moving and a change of unit', () => {
  const s = pair({ portals: [door(1)], solids: [solid('plinth', rect(5, 1, 5.6, 1.8))] }), first = travel(s).fit;
  for (const [deg, by] of [[90, [3, -2]], [37, [11.3, 4.7]], [180.5, [-40, 0.01]]] as const) {
    const m = moved(s, deg, by), again = travel(m.scene, body(), m.at(FROM), m.at(TO)).fit;
    assert.equal(again.answer, first.answer);
    near(again.witnesses[0]!.clearanceM, first.witnesses[0]!.clearanceM!);
    const n = moved(pair({ portals: [door(0.6)] }), deg, by);
    assert.equal(travel(n.scene, body(), n.at(FROM), n.at(TO)).fit.answer, 'no');
  }
  const k = (p: P2): P2 => [p[0] * 1000, p[1] * 1000], mm: RouteScene = {
    ...s, units: 'mm', rooms: s.rooms.map((r) => ({ ...r, outline: r.outline.map(k) })), solids: s.solids.map((o) => ({ ...o, outline: o.outline.map(k), top: 3000 })),
    portals: s.portals.map((p) => ({ ...p, jambs: [k(p.jambs[0]), k(p.jambs[1])] as const })),
  };
  near(travel(mm, body(), k(FROM), k(TO)).fit.witnesses[0]!.clearanceM, first.witnesses[0]!.clearanceM!);
});

test('the public three-room plan', () => {
  const plan = threeRoomPlan(), s = fromSpatialPlan(plan);
  assert.equal(digestJson(plan), PLAN_SHA256, 'the restated plan is the product\'s');
  const s1: P2 = [3, 3], s2: P2 = [9, 3], s3: P2 = [6, 8];
  const go = (scene: RouteScene, a: P2, b: P2, f = body()) => wayClearance(scene, a, b, f);
  // op-ab is 1.0 m; then the plinth shuts op-bc and op-bc2 is 1.0 m.
  for (const [a, b] of [[s1, s2], [s2, s3], [s3, s1]] as const) {
    const w = go(s, a, b);
    assert.equal(w.answer, 'yes');
    near(w.witnesses[0]!.clearanceM, 0.05);
  }
  near(pathLength(go(s, s1, s2).path!), 6);
  // At 1.05 m only op-bc (1.2 m) is wide enough, and it is behind the plinth and reached through a 1.0 m door.
  const big = body({ diameterM: 1.05 });
  assert.equal(go(s, s2, s3, big).answer, 'no');
  plan.objects[0]!.centre.z = 3.9;
  const cleared = go(fromSpatialPlan(plan), s2, s3, big);
  assert.equal(cleared.answer, 'yes', JSON.stringify(cleared));
  assert.equal(go(fromSpatialPlan(plan), s1, s2, big).answer, 'no');
  // C and D share a wall and nothing else.
  assert.equal(assess(s, { revision: 7, travel: { from: s3, to: [14, 8], footprint: body() } }).claims[0]!.answer, 'no');
  // The direct line between stops goes through walls.
  assert.equal(assess(s, { revision: 7, travel: { routeId: 'r-main', footprint: body() } }).claims[1]!.answer, 'no');
  assert.equal(assess({ ...s, units: null }, { revision: 7, travel: { from: s1, to: s2, footprint: body() } }).claims[1]!.answer, 'unknown');
});

test('two doors side by side are one opening, and a floor is no obstacle', () => {
  const halves = (a: number, b: number) => pair({ portals: [portal('d1', [4, 1], [4, a]), portal('d2', [4, b], [4, 3])] }), go = (s: RouteScene, diameterM: number) => wayClearance(s, FROM, TO, body({ diameterM })).answer;
  // One opening of 2 m, whether they touch or overlap. With 0.1 m between them each is 0.95 m wide.
  assert.deepEqual([go(halves(2, 2), 1.2), go(halves(2.1, 1.9), 1.2), go(halves(2, 2), 2.1), go(halves(1.95, 2.05), 1.2), go(halves(1.95, 2.05), 0.9)], ['yes', 'yes', 'no', 'no', 'yes']);
  const floor = (top: number) => go(pair({ portals: [door(1.2)], solids: [solid('floor', rect(0, 0, 8, 4), { base: -0.1, top })] }), 0.9);
  assert.deepEqual([floor(0), floor(0.01)], ['yes', 'no']);
});
