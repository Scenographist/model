// Rooms, doors, solids and drawn routes as native facts (#224), through the real program, against exact polygons and the route judge in TypeScript.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { frame, readFrames, text } from '../../scripts/native-client.ts';
import type { P2 } from '../../src/spatial/geometry/exact.ts';
import { containment, polygonDefect, signedArea } from '../../src/spatial/geometry/polygon.ts';
import { assess, fromSpatialPlan, type Footprint, type RouteScene, type Solid } from '../../src/spatial/routes/index.ts';
import { roomsAt } from '../../src/spatial/routes/graph.ts';
import { planQuestion, readPlanFacts, type NativePlan, type NativePlanFacts } from '../../src/spatial/routes/native.ts';
import { body, door, moved, pair, rect, solid, threeRoomPlan } from '../spatial/routes/support.ts';

const program = ['release', 'debug'].map((p) => fileURLToPath(new URL(`../../native/target/${p}/sceno-native`, import.meta.url))).find(existsSync);
const skip = program ? false : 'native/target has no sceno-native; run "cargo build --locked" in native/';
type Facts = Extract<NativePlanFacts, { status: 'facts' }>;
function call(questions: readonly string[]) {
  const input = Buffer.concat(questions.map((q, i) => frame({ what: 14, id: i + 1, sections: [text(1, q)] })));
  const r = spawnSync(program!, [], { input, maxBuffer: 1 << 28 });
  assert.equal(r.status, 0, r.stderr.toString());
  const answers = readFrames(r.stdout);
  assert.deepEqual(answers.map(a => a.id), questions.map((_, i) => i + 1));
  return answers;
}
async function ask(plans: readonly NativePlan[], f: Footprint | null = null): Promise<Facts[]> {
  const questions = plans.map((p) => planQuestion(p, p.revision, f)), answers = call(questions);
  return answers.map((a, i) => { assert.equal(a.what, 0, String(a.sections.get(2)?.bytes)); const said = readPlanFacts(a.sections, questions[i]!); assert.ok(said.status === 'facts', said.status); return said; });
}
const near = (got: number | null, want: number, why = '', by = 1e-9) => assert.ok(got !== null && Math.abs(got - want) <= by, `${why}: ${got} is not ${want}`);

let seed = 224;
const random = () => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return seed / 0x80000000; };
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(random() * xs.length)]!;
/** On a grid of 0.1 m, so that sides touch often, or anywhere. */
const place = (lo: number, hi: number, whole: boolean) => { const x = lo + random() * (hi - lo); return whole ? Math.round(x * 10) / 10 : x; };
function shape(whole: boolean): P2[] {
  const [x, z, w, d] = [place(-0.5, 7.5, whole), place(-0.5, 3.5, whole), place(0.2, 1.6, whole), place(0.2, 1.6, whole)], r = random();
  const ring: P2[] = r < 0.5 ? rect(x, z, x + w, z + d) : r < 0.75 ? [[x, z], [x + w, z], [x + w, z + d / 2], [x + w / 2, z + d / 2], [x + w / 2, z + d], [x, z + d]] : [[x + w / 2, z], [x + w, z + d / 2], [x + w / 2, z + d], [x, z + d / 2]];
  return random() < 0.5 ? ring : ring.reverse();
}
const scenes = (n: number): RouteScene[] => Array.from({ length: n }, (_, i) => {
  const whole = i % 2 === 0, point = (): P2 => [place(0.1, 7.9, whole), place(0.1, 3.9, whole)];
  const solids: Solid[] = Array.from({ length: 6 }, (_, k) => solid(`s${k}`, shape(whole), { base: pick([0, 0, 0.5, 2.5, null]), top: pick([3, 2.9, null]) })).filter((s) => polygonDefect(s.outline) === null);
  // The left room is an L in one half of the scenes.
  const rooms = random() < 0.5 ? pair().rooms : [{ id: 'L', outline: [[0, 0], [4, 0], [4, 4], [2, 4], [2, 2.5], [0, 2.5]] as P2[] }, pair().rooms[1]!];
  return pair({ rooms, solids, portals: [door(pick([0.8, 1.2]), { provenance: random() < 0.2 ? 'unknown' : 'measured' })], routes: Array.from({ length: 3 }, (_, k) => ({ id: `r${k}`, name: `r${k}`, points: [point(), ...(random() < 0.5 ? [[4, 2] as P2] : []), point()] })) });
});

test('the three-room plan of the product, by hand', { skip }, async () => {
  const [f] = await ask([fromSpatialPlan(threeRoomPlan())], body()) as [Facts];
  assert.deepEqual(f.rooms.map((r) => [r.id, r.areaM2, r.portals]), [['A', 36, ['op-ab', 'op-ac']], ['B', 36, ['op-ab', 'op-bc2', 'op-bc']], ['C', 48, ['op-ac', 'op-bc2', 'op-bc']], ['D', 16, []]]);
  ([1, 0.6, 1, 1.2] as const).forEach((w, i) => near(f.portals[i]!.widthM, w, f.portals[i]!.id));
  assert.deepEqual(f.solids.filter((s) => s.inside).map((s) => [s.id, s.rooms]), [['plinth', ['B']], ['ex-locked', ['B']], ['bench', ['C']]]);
  const [route] = f.routes;
  assert.deepEqual([route!.rooms, route!.joined], [[['A'], ['B'], ['C'], ['A']], true]);
  near(route!.lengthM, 6 + Math.sqrt(34) + Math.sqrt(34));
  // From B straight to C it runs into the wall between two doors.
  assert.equal(route!.clearance!.answer, 'no');
  assert.ok(route!.clearance!.witnesses.some((w) => w.ids.includes('w-bc-2')));
});

test('areas, rooms and lengths are those of exact polygons, in 150 random plans', { skip }, async () => {
  seed = 224;
  const all = scenes(150), got = await ask(all), seen = { inside: 0, partly: 0, two: 0, none: 0, touching: 0, outside: 0 };
  all.forEach((s, i) => {
    const f = got[i]!;
    f.rooms.forEach((r, k) => near(r.areaM2, Math.abs(signedArea(s.rooms[k]!.outline).toNumber()), r.id));
    f.solids.forEach((o, k) => {
      const at = s.rooms.map((r) => [r.id, containment(s.solids[k]!.outline, r.outline)] as const), shared = at.filter(([, c]) => c === 'inside' || c === 'touching-inside' || c === 'overlapping').map(([id]) => id);
      const inside = at.some(([, c]) => c === 'inside' || c === 'touching-inside');
      assert.deepEqual([o.rooms, o.inside], [shared, inside], `plan ${i}, ${o.id}: ${JSON.stringify(at)}`);
      seen[inside ? 'inside' : shared.length > 1 ? 'two' : shared.length ? 'partly' : 'none']++;
      if (at.some(([, c]) => c === 'touching-outside' || c === 'touching-inside')) seen.touching++;
      for (const n of [0, 1] as const) assert.deepEqual([o.min[n], o.max[n]], [Math.min(...s.solids[k]!.outline.map((p) => p[n])) + 0, Math.max(...s.solids[k]!.outline.map((p) => p[n])) + 0]);
    });
    f.routes.forEach((r, k) => {
      const { points } = s.routes[k]!;
      near(r.lengthM, points.slice(1).reduce((n, p, j) => n + Math.hypot(p[0] - points[j]![0], p[1] - points[j]![1]), 0));
      const rooms = points.map((p) => { try { return roomsAt(s, p); } catch { return []; } });
      assert.deepEqual(r.rooms, rooms);
      assert.equal(r.joined, rooms[0]!.length && rooms.at(-1)!.length ? true : null);
      if (r.joined === null) seen.outside++;
    });
  });
  assert.ok(Object.values(seen).every((n) => n > 15), JSON.stringify(seen));
});

test('a yes or no about a route is never the opposite of what the exact judge says', { skip }, async () => {
  seed = 20;
  const f = body({ diameterM: 0.5 }), all = scenes(150), got = await ask(all, f), seen: Record<string, number> = {};
  all.forEach((s, i) => s.routes.forEach((r, k) => {
    if (got[i]!.routes[k]!.joined === null) return;
    const want = assess(s, { revision: s.revision, travel: { routeId: r.id, footprint: f } }).claims.find((c) => c.claim === 'clearance')!, have = got[i]!.routes[k]!.clearance!;
    const both = `${want.answer}/${have.answer}`;
    seen[both] = (seen[both] ?? 0) + 1;
    assert.ok(both !== 'yes/no' && both !== 'no/yes' && both !== 'unknown/yes' && both !== 'unknown/no', `plan ${i}, ${r.id}: ${both}`);
    if (both === 'yes/yes' && want.witnesses[0]) near(have.witnesses[0]!.clearanceM, want.witnesses[0].clearanceM!, `plan ${i}, ${r.id}`);
    if (have.answer === 'unknown') assert.ok(have.unknowns.length, 'an unknown has a reason');
  }));
  assert.ok((seen['yes/yes'] ?? 0) > 20 && (seen['no/no'] ?? 0) > 100 && (seen['unknown/unknown'] ?? 0) > 10, JSON.stringify(seen));
});

test('another unit, a move and a turn change no fact but the coordinates', { skip }, async () => {
  seed = 7;
  const all = scenes(40), f = body({ diameterM: 0.5 }), scale = (s: RouteScene, units: 'cm' | 'mm' | 'in' | 'ft', k: number): NativePlan => {
    const ring = (r: readonly P2[]): P2[] => r.map((p) => [p[0] * k, p[1] * k]), up = (x: number | null) => (x === null ? null : x * k);
    return { ...s, units, rooms: s.rooms.map((r) => ({ ...r, outline: ring(r.outline) })), solids: s.solids.map((o) => ({ ...o, outline: ring(o.outline), base: up(o.base), top: up(o.top) })), portals: s.portals.map((p) => ({ ...p, jambs: ring(p.jambs) as unknown as readonly [P2, P2] })), routes: s.routes.map((r) => ({ ...r, points: ring(r.points) })) };
  };
  const plain = await ask(all, f), others = { cm: await ask(all.map((s) => scale(s, 'cm', 100)), f), mm: await ask(all.map((s) => scale(s, 'mm', 1000)), f), in: await ask(all.map((s) => scale(s, 'in', 1 / 0.0254)), f), ft: await ask(all.map((s) => scale(s, 'ft', 1 / 0.3048)), f), turned: await ask(all.map((s) => moved(s, 90, [100, -50]).scene), f) };
  let sure = 0;
  for (const [name, got] of Object.entries(others)) got.forEach((g, i) => {
    const p = plain[i]!, why = `${name}, plan ${i}`;
    g.rooms.forEach((r, k) => near(r.areaM2, p.rooms[k]!.areaM2, why, 1e-7));
    g.portals.forEach((d, k) => { if (d.widthM === null) assert.equal(p.portals[k]!.widthM, null); else near(d.widthM, p.portals[k]!.widthM!, why, 1e-7); });
    g.routes.forEach((r, k) => {
      const q = p.routes[k]!;
      near(r.lengthM, q.lengthM, why, 1e-7);
      // Rounding can turn an exact touch into neither, so only a sure answer has to stay away from its opposite.
      const both = [q.clearance!.answer, r.clearance!.answer];
      assert.ok(!(both.includes('yes') && both.includes('no')), `${why}, ${r.id}: ${both}`);
      if (both[0] === both[1] && both[0] !== 'unknown') sure++;
    });
  });
  assert.ok(sure > 300, String(sure));
});

test('an older revision, no scale, an invented field and another question give no facts', { skip }, async () => {
  const s = pair({ routes: [{ id: 'r', name: 'r', points: [[1, 1], [2, 2]] }] });
  const send = async (q: string) => call([q])[0]!;
  const status = async (q: string) => { const a = await send(q), said = readPlanFacts(a.sections, q); assert.ok(!('rooms' in said)); return said.status; };
  assert.equal(await status(planQuestion(s, 2)), 'stale');
  assert.equal(await status(planQuestion({ ...s, units: null }, 3)), 'cannot-measure');
  assert.equal(await status(planQuestion({ ...s, scaleSource: 'unknown' }, 3)), 'cannot-measure');
  for (const q of [JSON.stringify({ scene: { ...s, note: 'x' }, revision: 3, body: null }), JSON.stringify({ scene: s, revision: 3 }), planQuestion(pair({ rooms: [{ id: 'L', outline: [[0, 0], [1, 1], [1, 0], [0, 1]] }] }), 3), planQuestion(s, 3, body({ diameterM: -1 }))]) assert.equal((await send(q)).sections.get(1)!.bytes.toString(), 'MALFORMED_INPUT');
  const q = planQuestion(s, 3), a = await send(q);
  assert.throws(() => readPlanFacts(a.sections, planQuestion(s, 2)), /another question/);
  assert.throws(() => readPlanFacts(new Map(), q), /no facts/);
  const incomplete = { ...readPlanFacts(a.sections, q), routes: undefined };
  assert.throws(() => readPlanFacts(new Map([[1, { bytes: Buffer.from(JSON.stringify(incomplete)) }]]), q), /no facts/);
  assert.throws(() => planQuestion(pair({ rooms: [{ id: 'L', outline: [[NaN, 0]] }] }), 3), /NaN/);
});
