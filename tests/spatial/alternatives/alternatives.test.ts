import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { P2, P3 } from '../../../src/spatial/geometry/exact.ts';
import { check } from '../../../src/spatial/alternatives/check.ts';
import { findAlternatives, show, type Checked, type Goal, type Problem, type Result } from '../../../src/spatial/alternatives/index.ts';
import { dominates, rank } from '../../../src/spatial/alternatives/rank.ts';
import type { RouteScene } from '../../../src/spatial/routes/index.ts';
import { FROM, TO, body, door, pair, rect, solid } from '../routes/support.ts';

const WALLS = [solid('wall-n', rect(3.9, 0, 4.1, 1.4), { role: 'wall', locked: true }), solid('wall-s', rect(3.9, 2.6, 4.1, 4), { role: 'wall', locked: true })];
/** Two rooms with a 1.2 m door at z = 2. A 1 × 1 m plinth stands in front of the door in the first room. */
const scene = (over: Partial<RouteScene> = {}): RouteScene => pair({ solids: [...WALLS, solid('plinth', rect(2.5, 1.5, 3.5, 2.5), { top: 1 })], portals: [door(1.2)], ...over });
const PASS = { id: 'visitors', kind: 'passage', from: FROM, to: TO, footprint: body() } as const;
const MOVE: Goal = { id: 'keep', kind: 'movement', weight: 1, scale: 1 };
const problem = (over: Partial<Problem> = {}): Problem => ({
  scene: scene(), revision: 3, freedoms: [{ object: 'plinth', zone: rect(0, 0, 3.9, 4), maxMoveM: 5 }], limits: [{ id: 'clear-door', kind: 'separation', objects: ['plinth', 'wall-n'], minM: 1.2 }, PASS],
  goals: [MOVE, { id: 'walk', kind: 'path-length', from: FROM, to: TO, footprint: body(), weight: 1, scale: 1 }], outputs: { plinth: ['plan.dxf', 'exhibit.step'] }, seed: 1, budget: 14, ...over,
});
/** Everything a result recommends, checked again from the start with another reading of the same rules. */
const audit = (p: Problem, r: Result) => {
  for (const a of r.alternatives) for (const m of a.moves) {
    const o = p.scene.solids.find((s) => s.id === m.object)!, k = p.scene.units === 'mm' ? 1000 : 1, x = o.outline.map((v) => v[0] / k + m.by[0]), z = o.outline.map((v) => v[1] / k + m.by[1]), zone = p.freedoms.find((f) => f.object === m.object)!.zone;
    assert.ok(!o.locked && Math.min(...x) >= Math.min(...zone.map((v) => v[0])) - 1e-9 && Math.max(...x) <= Math.max(...zone.map((v) => v[0])) + 1e-9);
    // 1.2 m from the corner (3.9, 1.4) of the north wall, by hand for boxes.
    const dx = Math.max(0, 3.9 - Math.max(...x)), dz = Math.max(0, Math.min(...z) - 1.4);
    assert.ok(Math.hypot(dx, dz) >= 1.2 - 1e-6, `${a.id} is ${Math.hypot(dx, dz)} m away`);
  }
};

test('only layouts that meet every limit come back, and the same question gives the same answer', () => {
  const p = problem(), r = findAlternatives(p);
  assert.equal(r.status, 'alternatives');
  assert.ok(r.unchanged!.failures.some((f) => f.limit === 'clear-door'));
  assert.ok(!r.alternatives.some((a) => a.id === 'unchanged'));
  audit(p, r);
  assert.deepEqual(findAlternatives(p), r);
  const other = findAlternatives(problem({ seed: 2 }));
  audit(p, other);
  assert.notDeepEqual(other.alternatives.map((a) => a.id), r.alternatives.map((a) => a.id));
  // From 0.4 m away the plinth has to gain 0.8 m, so no answer may claim to move it less.
  assert.ok(r.alternatives.every((a) => a.values['keep']! >= 0.8 - 1e-6));
  assert.deepEqual(r.alternatives[0]!.affected, [{ object: 'plinth', outputs: ['plan.dxf', 'exhibit.step'] }]);
  assert.match(r.notice, /nothing has been applied/);
});

test('both methods get the same budget; feasible rate and improvement are measured', () => {
  const r = findAlternatives(problem()), e = r.effort!;
  assert.deepEqual([e.baseline.tried, e.search.tried], [14, 14]);
  for (const x of [e.baseline, e.search]) { assert.equal(x.rate, x.feasible / x.tried); assert.ok(x.feasible > 0); }
  assert.ok(Math.abs(r.improvement! - (e.baseline.bestLoss! - e.search.bestLoss!)) < 1e-15);
  // Neither method has to win. The sign is reported as it comes out.
});

test('nondominated: hand-made candidates, ties by id, weights only reorder', () => {
  const goals: Goal[] = [{ id: 'a', kind: 'movement', weight: 1, scale: 1 }, { id: 'b', kind: 'visible-share', eyes: [], target: { id: 'x', points: [] }, weight: 1, scale: 1 }];
  const c = (id: string, a: number, b: number): Checked => ({ id, moves: [], failures: [], witnesses: [], values: { a, b } });
  // Less movement and more seen are better. q loses to p on both; r and s are the same layout quality.
  const all = [c('s', 2, 1), c('r', 2, 1), c('q', 1.5, 0.4), c('p', 1, 0.5), c('u', 0, 0)];
  assert.deepEqual(rank(goals, all).map((x) => x.id), ['u', 'p', 'r', 's']);
  assert.ok(dominates(goals, all[3]!, all[2]!) && !dominates(goals, all[0]!, all[1]!));
  // Losses: u 0+1, p 1+0.5, r and s 2+0. With seeing worth ten times more: u 10, p 6, r and s 2.
  assert.deepEqual(rank([goals[0]!, { ...goals[1]!, weight: 10 }], [...all].reverse()).map((x) => x.id), ['r', 's', 'p', 'u']);
});

test('three near-tied objectives keep their feasible trade-offs in every input order', () => {
  const goals = ['a', 'b', 'c'].map((id) => ({ ...MOVE, id }));
  const c = (id: string, a: number, b: number, c: number): Checked => ({ id, moves: [], failures: [], witnesses: [], values: { a, b, c } });
  // Each feasible candidate is best on one goal and third on another. Their weighted losses tie.
  const a = c('a', 0, 0.75e-9, 1.5e-9), b = c('b', 1.5e-9, 0, 0.75e-9), c2 = c('c', 0.75e-9, 1.5e-9, 0);
  const forbidden = { ...c('forbidden', 0, 0, 0), failures: check(problem(), scene(), []).failures };
  assert.ok(forbidden.failures.length);
  assert.deepEqual(rank(goals, [a, b, c2]).map((layout) => layout.id), ['a', 'b', 'c']);
  for (const order of [[a, b, c2, forbidden], [forbidden, c2, a, b], [c2, b, a, forbidden]]) {
    assert.deepEqual(rank(goals, order).map((layout) => layout.id), ['a', 'b', 'c']);
  }
});

test('sub-tolerance improvements keep equivalent layouts in stable id order', () => {
  const c = (id: string, value: number): Checked => ({ id, moves: [], failures: [], witnesses: [], values: { [MOVE.id]: value } });
  const short = c('b', 0.1e-9), long = c('a', 0.2e-9);
  assert.deepEqual(rank([MOVE], [short, long]).map((layout) => layout.id), ['a', 'b']);
});

test('changed weights reorder the same candidates in a real problem', () => {
  // Two spots pull in opposite directions; both are feasible.
  const goals = (near: number): Goal[] => [{ id: 'west', kind: 'placement', object: 'plinth', at: [1, 3.4], weight: near, scale: 1 }, { ...MOVE, weight: 1 }];
  const at = (w: number) => findAlternatives(problem({ goals: goals(w) })).alternatives[0]!;
  assert.ok(at(10).values['west']! < at(0.1).values['west']!);
  assert.ok(at(10).values['keep']! > at(0.1).values['keep']!);
});

const proven = (over: Partial<Problem>, limit: string, ids: string[], why: RegExp) => {
  const r = findAlternatives(problem(over)), c = r.conflicts.find((x) => x.limit === limit)!;
  assert.deepEqual([r.status, r.alternatives.length, r.effort], ['infeasible', 0, null]);
  assert.deepEqual(c.ids, ids);
  assert.match(c.proof, why);
  assert.deepEqual(findAlternatives(problem(over)).conflicts, r.conflicts);
};
test('proven conflicts name the parts that cannot move', () => {
  proven({ scene: scene({ solids: [...WALLS, solid('plinth', rect(2.5, 1.5, 3.5, 2.5), { locked: true })] }) }, 'freedom:plinth', ['plinth'], /locked and also listed as movable/);
  proven({ limits: [{ id: 'walls', kind: 'separation', objects: ['wall-n', 'wall-s'], minM: 1.5 }] }, 'walls', ['wall-n', 'wall-s'], /neither can move and they are 1\.2/);
  // A zone 0.4 m from the wall at its near corner reaches at most √(3.9² + 2.6²) = 4.687 m.
  proven({ limits: [{ id: 'far', kind: 'separation', objects: ['plinth', 'wall-n'], minM: 4.7 }] }, 'far', ['plinth', 'wall-n'], /no place in the zone is more than 4\.68/);
  proven({ limits: [{ id: 'nook', kind: 'zone', object: 'plinth', zone: rect(0, 0, 0.9, 4) }] }, 'nook', ['plinth'], /larger than the zone/);
  proven({ limits: [{ id: 'keep-out', kind: 'zone', object: 'wall-n', zone: rect(0, 0, 1, 1) }] }, 'keep-out', ['wall-n'], /cannot move/);
  // 0.89 m door, 0.9 m body.
  proven({ scene: scene({ portals: [door(0.89)] }) }, 'visitors', ['door'], /with every movable object taken away: 0\.890 m between jambs, 0\.900 m needed/);
  proven({ scene: scene({ portals: [] }) }, 'visitors', ['L', 'R'], /no chain of portals/);
  proven({ limits: [{ id: 'sight', kind: 'visible', eye: [1, 1.6, 0.5], target: { id: 'wall-n', points: [[3.9, 1.5, 0.7]] } }, { id: 'hidden', kind: 'visible', eye: [3.8, 1.6, 0.1], target: { id: 'wall-s', points: [[4, 1.5, 2.6]] } }] }, 'hidden', ['wall-n'], /not met with every movable object taken away/);
});

test('an object that does not fit its zone stays where it is, and that is no conflict', () => {
  // A 1 m plinth and a zone 0.9 m wide. Where it stands, 1.4 m from the wall is too much to ask and 0.4 m is not.
  const nook = [{ object: 'plinth', zone: rect(0, 0, 0.9, 4), maxMoveM: 5 }], ask = (minM: number) => findAlternatives(problem({ freedoms: nook, limits: [{ id: 'gap', kind: 'separation', objects: ['plinth', 'wall-n'], minM }], goals: [MOVE] }));
  // From (3.5, 1.5) to (3.9, 1.4): √(0.4² + 0.1²) = 0.412 m.
  const fits = ask(0.4);
  assert.deepEqual([fits.status, fits.unchanged!.failures, fits.alternatives.map((a) => a.moves)], ['alternatives', [], [[]]]);
  const no = ask(0.42);
  assert.deepEqual([no.status, no.conflicts.map((c) => [c.limit, c.ids])], ['infeasible', [['gap', ['plinth', 'wall-n']]]]);
  assert.match(no.conflicts[0]!.proof, /neither can move/);
});

test('a budget that runs out is not a proof', () => {
  // Two thin strips and a bay between them. It is met only while the plinth's corner is within 1 mm of one point: possible, and not found in 5 tries.
  const zone: P2[] = [[0, 2.7], [6, 2.7], [6, 2.9], [1.401, 2.9], [1.401, 3.701], [0.4, 3.701], [0.4, 2.9], [0, 2.9]], tight = (x: number) => problem({ budget: x, limits: [{ id: 'spot', kind: 'zone', object: 'plinth', zone }] }), r = findAlternatives(tight(5));
  assert.deepEqual([r.status, r.conflicts, r.alternatives], ['exhausted', [], []]);
  assert.equal(r.failing['spot'], 1 + r.effort!.baseline.tried + r.effort!.search.tried);
  // The layout does exist.
  const p = tight(5);
  assert.deepEqual(check(p, p.scene, [{ object: 'plinth', by: [-2.0995, 1.2005] }]).failures, []);
});

test('a requested zone does not move the original grid', () => {
  const p = problem({ budget: 100, limits: [{ id: 'spot', kind: 'zone', object: 'plinth', zone: rect(1.3, 0, 2.6, 4) }], goals: [MOVE] });
  const r = findAlternatives(p);
  assert.equal(r.status, 'alternatives');
  // The uncut grid has x = 1.95 m and z = 2 m. The 1.05 m move is its nearest permitted point.
  assert.ok(Math.abs(r.effort!.baseline.bestLoss! - 1.05) < 1e-9);
  // Nor does it narrow the search, once the grid has met it.
  assert.ok(r.effort!.search.feasible > 0 && r.effort!.search.feasible < r.effort!.search.tried);
});

test('when the original grid misses, the search concentrates on the requested zone', () => {
  // The bay alone, 1 mm larger than the plinth. One of the first places is in it.
  const p = problem({ budget: 5, limits: [{ id: 'spot', kind: 'zone', object: 'plinth', zone: rect(0.4, 2.7, 1.401, 3.701) }] }), r = findAlternatives(p);
  assert.equal(r.status, 'alternatives');
  for (const a of r.alternatives) assert.deepEqual(check(p, p.scene, a.moves).failures, []);
});

test('a contact at the requested zone recovers a missed layout', () => {
  const floor = rect(0, 0, 11, 9), zone = rect(3.25, 5, 6.75, 8.25);
  const p = problem({
    scene: scene({ rooms: [{ id: 'room', outline: floor }], portals: [], solids: [
      solid('box', rect(8.25, 2, 9.25, 3.25)), solid('column', rect(6.25, 3.5, 8, 6), { locked: true }),
    ] }),
    freedoms: [{ object: 'box', zone: floor, maxMoveM: 4.25 }], limits: [{ id: 'in', kind: 'zone', object: 'box', zone }], goals: [MOVE], budget: 2000,
  });
  const witness = [{ object: 'box', by: [-3, 3] as const }];
  assert.deepEqual(check(p, p.scene, witness).failures, []);
  const result = findAlternatives(p);
  assert.equal(result.status, 'alternatives');
  assert.deepEqual(result.alternatives[0]?.moves, witness);
  assert.equal(result.effort!.baseline.feasible, 0);
  assert.ok(result.effort!.baseline.tried <= p.budget && result.effort!.search.tried <= p.budget);
});

test('missing scale, stale revision and unknown sizes are not filled in', () => {
  assert.equal(findAlternatives(problem({ scene: scene({ units: null }) })).status, 'cannot-measure');
  assert.equal(findAlternatives(problem({ scene: scene({ scaleSource: 'unknown' }) })).status, 'cannot-measure');
  assert.equal(findAlternatives(problem({ revision: 2 })).status, 'stale');
  // The door was never measured: no layout is recommended, and nothing is called impossible.
  const r = findAlternatives(problem({ scene: scene({ portals: [door(1.2, { provenance: 'unknown' })] }), budget: 3 }));
  assert.equal(r.status, 'exhausted');
  assert.ok(r.unchanged!.failures.some((f) => f.answer === 'unknown' && /UNMEASURED_PORTAL door/.test(f.detail)));
});

test('a scene drawn in millimetres gives the same layouts, and display units decide nothing', () => {
  const s = scene(), big = (p: readonly P2[]): P2[] => p.map(([x, z]) => [Math.round(x * 1000), Math.round(z * 1000)]), k = (h: number | null) => (h === null ? null : h * 1000);
  const mm: RouteScene = { ...s, units: 'mm', rooms: s.rooms.map((r) => ({ ...r, outline: big(r.outline) })), solids: s.solids.map((o) => ({ ...o, outline: big(o.outline), base: k(o.base), top: k(o.top) })), portals: s.portals.map((p) => ({ ...p, jambs: big(p.jambs) as unknown as [P2, P2] })) };
  const a = findAlternatives(problem()), b = findAlternatives(problem({ scene: mm }));
  assert.deepEqual(b.alternatives, a.alternatives);
  assert.deepEqual([show(1.2, 'm'), show(1.2, 'mm'), show(0.3048, 'ft')], ['1.200 m', '1200 mm', '1.000 ft']);
});

test('sightlines: a target carries its points along, and the share is counted by eye and point', () => {
  // The plinth is seen from the far room only through the door: at x = 4 the line has to pass between z = 1.4 and z = 2.6.
  const top: P3[] = [[3, 0.9, 2]], goal: Goal = { id: 'seen', kind: 'visible-share', eyes: [[7, 1.6, 2], [7, 1.6, 0.2]], target: { id: 'plinth', points: top }, weight: 1, scale: 1 };
  const p = problem({ limits: [], goals: [goal] }), at = (by: P2) => check(p, p.scene, [{ object: 'plinth', by }]).values['seen'];
  // From z = 0.2 the line to (3, 2) crosses x = 4.1 at z = 1.505, clear of the wall. From (1, 0.6) it does not, from either eye.
  assert.equal(at([0, 0]), 1);
  assert.equal(at([-2, -1.4]), 0);
  // At (1, 3.4) the lines cross x = 4 at 2.7 and at 1.8: one of two.
  assert.equal(at([-2, 1.4]), 0.5);
  assert.deepEqual(findAlternatives(p).alternatives.map((a) => a.id), ['unchanged']);
});

test('the checker refuses what a proposer should never have sent', () => {
  const p = problem({ limits: [] }), f = (object: string, by: P2) => check(p, p.scene, [{ object, by }]).failures.map((x) => x.limit);
  assert.ok(f('wall-n', [0.1, 0]).includes('lock:wall-n'));
  assert.ok(f('ghost', [1, 0]).includes('lock:ghost'));
  assert.deepEqual(f('plinth', [-9, 0]), ['freedom:plinth', 'freedom:plinth']);
  assert.ok(f('plinth', [0.6, -1]).includes('no-overlap'));
  // Touching is not overlapping.
  assert.ok(!f('plinth', [0.4, -1.4]).includes('no-overlap'));
  // 0.4 + 0.2 is not quite 0.6 as a number, and still they only touch.
  const near = problem({ limits: [], scene: scene({ solids: [solid('plinth', rect(0.1, 0, 0.4, 1)), solid('box', rect(0.6, 0, 1, 1))] }) });
  assert.deepEqual([0.2, 0.200001].map((x) => check(near, near.scene, [{ object: 'plinth', by: [x, 0] }]).failures.length), [0, 1]);
});

test('malformed questions are refused', () => {
  for (const over of [{ budget: 0 }, { budget: 1.5 }, { seed: -1 }, { goals: [] }, { goals: [{ ...MOVE, weight: 0 }] }, { goals: [{ ...MOVE, weight: NaN }] }, { goals: [{ ...MOVE, scale: 0 }] }, { goals: [MOVE, MOVE] }, { freedoms: [{ object: 'nobody', zone: rect(0, 0, 1, 1), maxMoveM: 1 }] }, { freedoms: [{ object: 'wall-n', zone: rect(0, 0, 9, 9), maxMoveM: 1 }] }, { limits: [{ id: 'x', kind: 'separation', objects: ['plinth', 'plinth'], minM: 1 }] }] as Partial<Problem>[])
    assert.throws(() => findAlternatives(problem(over)), { code: 'MALFORMED_PROBLEM' }, JSON.stringify(over));
});
