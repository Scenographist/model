// The native layout solver (#230) against the exact TypeScript reference, through the real program.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { type Answer, callNative, type OperationName, text } from '../../src/native/program.ts';
import { sha256 } from '../../src/core/digest.ts';
import { layoutOrder, layoutQuestion, type NativeConfirmed, type NativeProblem, type NativeResult } from '../../src/spatial/alternatives/native.ts';
import { findAlternatives, type Freedom, type Goal, type Limit, type Move, type Problem } from '../../src/spatial/alternatives/index.ts';
import { check } from '../../src/spatial/alternatives/check.ts';
import type { P2, P3 } from '../../src/spatial/geometry/exact.ts';
import { polygonDefect } from '../../src/spatial/geometry/polygon.ts';
import type { RouteScene, Solid } from '../../src/spatial/routes/index.ts';
import { FROM, TO, body, door, pair, rect, solid } from '../spatial/routes/support.ts';

const program = ['release', 'debug'].map((p) => fileURLToPath(new URL(`../../native/target/${p}/sceno-native`, import.meta.url))).find(existsSync);
const skip = program ? false : 'native/target has no sceno-native; run "cargo build --locked" in native/';
const send = (calls: readonly { op: OperationName; sections: readonly string[] }[]): Promise<Answer[]> => callNative(program!, calls.map((c) => ({ op: c.op, sections: c.sections.map((s, i) => text(i + 1, s)) })));
type Found = Extract<NativeResult, { unchanged: unknown }>;
const json = <T>(a: Answer): T => { assert.equal(a.what, 0, `${a.sections.get(1)?.bytes} ${a.sections.get(2)?.bytes}`); return JSON.parse(a.sections.get(1)!.bytes.toString()) as T; };
const solve = async (ps: readonly NativeProblem[]) => (await send(ps.map((p) => ({ op: 'layout.solve', sections: [layoutQuestion({ keep: 5000, ...p })] })))).map((a) => json<Found>(a));

let seed = 230;
const random = () => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return seed / 0x80000000; };
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(random() * xs.length)]!;
/** A corner on a grid of 0.1 m, so that sides touch often, or anywhere. */
const place = (lo: number, hi: number, whole: boolean) => { const x = lo + random() * (hi - lo); return whole ? Math.round(x * 10) / 10 : x; };
const outline = (whole: boolean): P2[] => {
  const [x, z, w, d] = [place(0.2, 6.5, whole), place(0.2, 2.6, whole), place(0.3, 1.2, whole), place(0.3, 1.2, whole)], r = random();
  if (r < 0.5) return rect(x, z, x + w, z + d);
  // An L, a triangle, or a box that is turned.
  if (r < 0.7) return [[x, z], [x + w, z], [x + w, z + d / 2], [x + w / 2, z + d / 2], [x + w / 2, z + d], [x, z + d]];
  if (r < 0.85) return [[x, z], [x + w, z], [x + w / 2, z + d]];
  return [[x + w / 2, z], [x + w, z + d / 2], [x + w / 2, z + d], [x, z + d / 2]];
};
const some = (i: number, n = 5): { scene: RouteScene; ids: string[] } => {
  const whole = i % 2 === 0, solids: Solid[] = Array.from({ length: n }, (_, k) => { const base = pick([0, 0, 0, 0.5, 2.5, null]); return solid(`s${k}`, outline(whole), { base, top: pick([1, 2.9, 3, null]) ?? null, opaque: pick([true, true, true, false, null]), locked: random() < 0.1 }); }).filter((s) => !polygonDefect(s.outline) && !(s.base !== null && s.top !== null && s.base >= s.top));
  return { scene: pair({ solids, portals: [door(1.2)] }), ids: solids.map((s) => s.id) };
};
const eye = (whole = true): P3 => [place(0.1, 7.9, whole), 1.6, place(0.1, 3.9, whole)];
/** Inside the top. On a corner, a side of another box could be 1e-16 m away: decided in the reference, unknown in the native code. */
const inTop = (s: Solid): P3 => [0, 1, 2].map((k) => (k === 1 ? s.top ?? s.base ?? 1 : s.outline.slice(0, 3).reduce((n, p) => n + p[k ? 1 : 0]!, 0) / 3)) as unknown as P3;
const onTop = (s: Solid): P3 => [s.outline[0]![0], s.top ?? s.base ?? 1, s.outline[0]![1]];

test('the same layouts, ids, values and proofs as the reference, for 50 random questions without a search for a way', { skip }, async () => {
  seed = 230;
  const ps = Array.from({ length: 50 }, (_, i): Problem => {
    const { scene, ids } = some(i), moving = ids.filter(() => random() < 0.4).slice(0, 2), at = (id: string) => scene.solids.find((s) => s.id === id)!;
    const zone = (): P2[] => (random() < 0.3 ? [[0, 0], [7, 0], [7, 2], [3, 2], [3, 4], [0, 4]] : rect(place(0, 1, true), 0, place(5, 8, true), 4));
    const freedoms: Freedom[] = moving.map((object) => ({ object, zone: zone(), maxMoveM: place(0.5, 6, true) }));
    const limits: Limit[] = [{ id: 'gap', kind: 'separation', objects: [ids[0]!, ids[1]!], minM: place(0.1, 1.5, true) }, ...(random() < 0.4 ? [{ id: 'spot', kind: 'zone' as const, object: pick(ids), zone: zone() }] : []), ...(random() < 0.4 ? [{ id: 'seen', kind: 'visible' as const, eye: eye(false), target: { id: ids[2]!, points: [inTop(at(ids[2]!))] } }] : [])];
    const goals: Goal[] = [{ id: 'keep', kind: 'movement', weight: 1, scale: 1 }, { id: 'spot-goal', kind: 'placement', object: moving[0] ?? ids[0]!, at: [place(1, 7, true), 2], weight: 2, scale: 1 }, { id: 'far', kind: 'viewing-distance', object: ids[0]!, eye: [0.5, 0.5], preferredM: 3, weight: 0.5, scale: 2 }];
    return { scene, revision: 3, freedoms, limits, goals, outputs: {}, seed: i, budget: 40 };
  });
  const got = await solve(ps), count: Record<string, number> = {};
  ps.forEach((p, i) => {
    const want = findAlternatives(p), g = got[i]!, close = (a: number, b: number) => Math.abs(a - b) < 1e-9;
    count[want.status] = (count[want.status] ?? 0) + 1;
    assert.equal(g.status, want.status, `question ${i}: ${JSON.stringify(g.conflicts)} ${JSON.stringify(want.conflicts)}`);
    assert.deepEqual(g.conflicts.map((c) => [c.limit, [...c.ids].sort()]), want.conflicts.map((c) => [c.limit, c.ids]));
    assert.deepEqual(g.unchanged.failures.map((f) => [f.limit, f.answer]), want.unchanged!.failures.map((f) => [f.limit, f.answer]), `question ${i}`);
    assert.deepEqual(g.failing, want.failing);
    assert.deepEqual(g.alternatives.map((a) => [a.id, a.moves]), want.alternatives.map((a) => [a.id, a.moves]), `question ${i}`);
    g.alternatives.forEach((a, k) => { const w = want.alternatives[k]!; assert.ok(close(a.loss, w.loss) && Object.entries(w.values).every(([n, v]) => close(a.values[n]!, v)) && Object.entries(w.gain).every(([n, v]) => (v === null ? a.gain[n] === null : close(a.gain[n]!, v)))); });
    if (want.effort) for (const k of ['baseline', 'search'] as const) assert.deepEqual([g.effort[k].tried, g.effort[k].feasible], [want.effort[k].tried, want.effort[k].feasible], `question ${i}`);
  });
  assert.ok((count['alternatives'] ?? 0) > 15 && (count['infeasible'] ?? 0) > 3 && (count['exhausted'] ?? 0) > 2, JSON.stringify(count));
});

test('ways, routes and sight never say the opposite of the exact reference', { skip }, async () => {
  seed = 231;
  const ps = Array.from({ length: 160 }, (_, i): Problem => {
    const { scene, ids } = some(i, 2 + (i % 4)), foot = { diameterM: pick([0.4, 0.6, 0.9]), marginM: pick([0, 0, 0.05]), heightM: pick([1.8, 1.8, null]) }, t = scene.solids[0]!;
    const s: RouteScene = { ...scene, portals: random() < 0.1 ? [door(1.2, { provenance: 'unknown' })] : [door(pick([0.5, 0.9, 1.2, 2]))], routes: [{ id: 'r', name: 'r', points: [[0.6, place(0.6, 3.4, true)], [3, 2], [5, 2], [7.4, place(0.6, 3.4, true)]] }] };
    return { scene: s, revision: 3, freedoms: [], outputs: {}, seed: 0, budget: 1, goals: [{ id: 'keep', kind: 'movement', weight: 1, scale: 1 }], limits: [{ id: 'way', kind: 'passage', from: FROM, to: TO, footprint: foot }, { id: 'route', kind: 'route', routeId: 'r', footprint: foot }, ...ids.map((id, k): Limit => ({ id: `see-${k}`, kind: 'visible', eye: eye(), target: { id, points: k ? [onTop(s.solids[k]!)] : [...t.outline.map((p): P3 => [p[0], t.top ?? 1, p[1]])] } }))] };
  });
  const got = await solve(ps), pairs: Record<string, number> = {};
  ps.forEach((p, i) => {
    const want = findAlternatives(p), answer = (fs: readonly { limit: string; answer: string }[], id: string) => fs.find((f) => f.limit === id)?.answer ?? 'yes';
    for (const l of p.limits) {
      const [a, b] = [answer(got[i]!.unchanged.failures, l.id), answer(want.unchanged!.failures, l.id)], k = `${l.kind} ${a}/${b}`;
      pairs[k] = (pairs[k] ?? 0) + 1;
      assert.ok(a === b || a === 'unknown' || b === 'unknown', `question ${i}, ${l.id}: native ${a}, reference ${b}`);
    }
  });
  const n = (k: string) => pairs[k] ?? 0;
  for (const k of ['passage', 'route', 'visible']) assert.ok(n(`${k} yes/yes`) >= 10 && n(`${k} no/no`) > 50, JSON.stringify(pairs));
  // Where the reference decides, the native code nearly always does.
  assert.ok(n('passage unknown/yes') + n('passage unknown/no') + n('visible unknown/yes') + n('visible unknown/no') + n('route unknown/yes') + n('route unknown/no') < 0.03 * Object.values(pairs).reduce((a, b) => a + b), JSON.stringify(pairs));
});

test('where a short move is proved to be too little, none of many places helps', { skip }, async () => {
  seed = 235;
  const short = (i: number): number => (i % 3 ? place(0.02, 0.5, false) : place(0.5, 1.5, false));
  const ps = Array.from({ length: 250 }, (_, i): Problem => {
    const { scene, ids } = some(i, 4 + (i % 3)), x = (i % 13) / 2, z = (i % 5) / 2, foot = { diameterM: pick([0.6, 0.9]), marginM: 0, heightM: 1.8 };
    const s: RouteScene = { ...scene, solids: scene.solids.map((x, k) => (k < 2 ? { ...x, locked: false } : x)), routes: [{ id: 'r', name: 'r', points: [[0.6, 2], [7.4, 2]] }] };
    const free = ids.slice(0, 1 + (i % 2)).map((object): Freedom => ({ object, zone: rect(0, 0, 8, 4), maxMoveM: short(i) }));
    const one = [{ id: 'l', kind: 'separation', objects: [ids[0]!, ids[1]!], minM: place(0.3, 2, true) }, { id: 'l', kind: 'route', routeId: 'r', footprint: foot }, { id: 'l', kind: 'visible', eye: eye(), target: { id: ids.at(-1)!, points: [onTop(s.solids.at(-1)!)] } }, { id: 'l', kind: 'passage', from: FROM, to: TO, footprint: foot }][i % 4] as Limit;
    return { scene: s, revision: 3, freedoms: free, limits: [i < 200 ? one : { id: 'l', kind: 'zone', object: ids[0]!, zone: i % 2 ? rect(x, z, x + 2, z + 2) : [[x, z], [x + 2.5, z], [x + 1, z + 2]] }], goals: [{ id: 'keep', kind: 'movement', weight: 1, scale: 1 }], outputs: {}, seed: i, budget: 1 };
  });
  assert.ok(ps.every((p) => p.scene.solids.length > 2 && p.freedoms.length > 0));
  const got = await solve(ps), proved: Record<string, number> = {}, both: Record<string, number> = {};
  ps.forEach((p, i) => {
    const kind = p.limits[0]!.kind;
    const here = got[i]!.conflicts.some((c) => c.limit === 'l'), there = findAlternatives(p).conflicts.some((c) => c.limit === 'l');
    if (here && there) both[kind] = (both[kind] ?? 0) + 1;
    if (!here && !there) return;
    proved[kind] = (proved[kind] ?? 0) + 1;
    // Places in all directions and up to the longest move, decided by the exact check and not by the proof.
    for (let k = 0; k < (kind === 'passage' ? 12 : 60); k++) {
      const moves = p.freedoms.map((f): Move => { const o = f as Freedom, turn = random() * 2 * Math.PI, far = o.maxMoveM * (k % 2 ? 1 : random()) * 0.999999; return { object: o.object, by: [far * Math.cos(turn), far * Math.sin(turn)] }; });
      assert.ok(check(p, p.scene, moves).failures.some((f) => f.limit === 'l' && f.answer === 'no'), `question ${i}, ${kind}, ${JSON.stringify(moves)}`);
    }
  });
  for (const k of ['separation', 'route', 'visible', 'passage', 'zone']) assert.ok((both[k] ?? 0) >= 5, JSON.stringify([proved, both]));
});

/** A door of 1.2 m, and a plinth of 1 m that stands before it. */
const doorway = (over: Partial<NativeProblem> = {}): NativeProblem => ({
  scene: pair({ solids: [solid('wall-n', rect(3.9, 0, 4.1, 1.4), { role: 'wall', locked: true }), solid('wall-s', rect(3.9, 2.6, 4.1, 4), { role: 'wall', locked: true }), solid('plinth', rect(2.5, 1.5, 3.5, 2.5), { top: 1 })], portals: [door(1.2)] }),
  revision: 3, freedoms: [{ object: 'plinth', zone: rect(0, 0, 3.9, 4), maxMoveM: 5 }], limits: [{ id: 'visitors', kind: 'passage', from: FROM, to: TO, footprint: body() }],
  goals: [{ id: 'keep', kind: 'movement', weight: 1, scale: 1 }, { id: 'walk', kind: 'path-length', from: FROM, to: TO, footprint: body(), weight: 1, scale: 1 }], outputs: {}, seed: 1, budget: 40, ...over,
});

test('every layout that is given passes the reference, also for a way through a door', { skip }, async () => {
  const p = doorway() as Problem, [r] = await solve([p]);
  assert.equal(r!.status, 'alternatives');
  assert.ok(r!.unchanged.failures.some((f) => f.limit === 'visitors' && f.why === 'NO_WAY' && f.witnesses.at(-1)!.ids.includes('plinth')));
  assert.ok(r!.alternatives.length > 2);
  for (const a of r!.alternatives) { assert.deepEqual(check(p, p.scene, a.moves as Move[]).failures, []); assert.ok(a.values['walk']! >= 6, 'no way is shorter than the straight line'); }
});

test('stale, without a scale, misspelt and about nothing', { skip }, async () => {
  const p = doorway(), text = layoutQuestion(p), status = (await send([{ op: 'layout.solve', sections: [layoutQuestion({ ...p, revision: 2 })] }, { op: 'layout.solve', sections: [layoutQuestion({ ...p, scene: { ...p.scene, units: null } })] }])).map((a) => json<NativeResult>(a).status);
  assert.deepEqual(status, ['stale', 'cannot-measure']);
  const code = async (s: string) => { const a = (await send([{ op: 'layout.solve', sections: [s] }]))[0]!; assert.equal(a.what, 1, s.slice(0, 80)); return a.sections.get(1)!.bytes.toString(); };
  // A limit that was misspelt must not become a limit that is missing.
  for (const s of [text.replace('"maxMoveM"', '"maxMoveMm"'), text.replace('"limits"', '"limit"'), text.replace('"passage"', '"pasage"'), text.replace('"object":"plinth"', '"object":"ghost"'), text.replace('"budget":40', '"budget":-1'), text.replace('"seed":1', '"seed":1.5'), text.replace('"scale":1', '"scale":0'), '{}', '[', `${'['.repeat(5000)}`]) assert.equal(await code(s), 'MALFORMED_INPUT', s.slice(-90));
  // A second list at the end would take all limits away.
  for (const key of ['"limits"', '"lim\\u0069ts"']) assert.equal(await code(`${text.slice(0, -1)},${key}:[]}`), 'MALFORMED_INPUT');
  assert.equal(await code(text.replace('route-scene/v1', 'route-scene/v9')), 'UNSUPPORTED_VERSION');
});

test('a number that JSON would change is refused before it is sent', () => {
  const p = doorway(), cue = (startTick: number): NativeProblem => ({ ...p, scene: { ...p.scene, cues: [{ id: 'c', startTick, ticks: 1, tracks: [] }] } });
  assert.match(layoutQuestion(cue(5)), /"startTick":5/);
  for (const t of [NaN, 2 ** 53, 1.5]) assert.throws(() => layoutQuestion(cue(t)), { code: 'native-question' });
  assert.throws(() => layoutQuestion({ ...p, budget: Infinity }), { code: 'native-question' });
});

test('a ranking can only order what is permitted', { skip }, async () => {
  const text = layoutQuestion(doorway()), r = json<Found>((await send([{ op: 'layout.solve', sections: [text] }]))[0]!), back = [...r.alternatives].reverse();
  assert.equal(r.problem, sha256(text));
  const [ok, invented, other] = await send([{ op: 'layout.confirm', sections: [text, layoutOrder(r, back)] }, { op: 'layout.confirm', sections: [text, layoutOrder(r, [{ id: 'alt-000000000000', moves: back[0]!.moves }])] }, { op: 'layout.confirm', sections: [`${text} `, layoutOrder(r, back)] }]);
  assert.deepEqual(json<NativeConfirmed>(ok!).order.map((o) => o.id), back.map((a) => a.id));
  assert.deepEqual([invented, other].map((a) => a!.sections.get(1)!.bytes.toString()), ['NOT_FOUND', 'STALE']);
});

const python = spawnSync('python3', ['--version']).status === 0;
test('a planner in Python finds the same optimum by hand, and orders the layouts', { skip: skip || (python ? false : 'there is no python3') }, () => {
  const r = spawnSync('python3', [fileURLToPath(new URL('../../scripts/native_planner.py', import.meta.url)), program!], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /10201 places, 7310 permitted, best 2\.240000[^]*an order of 3 was confirmed/);
});
