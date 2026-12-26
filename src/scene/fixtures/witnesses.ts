/**
 * Second calculations for the disputed answers (#21). Nothing here comes from
 * measure.ts or from the derivations in domains.ts: each value is worked out from
 * the frozen input, and every reading in at least two ways that differ from each
 * other. `witnesses` refuses when they disagree, and it takes the frozen answer from
 * the manifest, not from this file.
 *
 * A witness settles nothing. The answers stay frozen and disputed until somebody
 * other than their author reviews a successor (acceptSuccessor in registry.ts).
 *
 *   node bin/run.mjs src/scene/fixtures/witnesses.ts
 */
import { pathToFileURL } from 'node:url';
import { digest, EvaluationRefused, problem } from '../../evaluation/contracts/check.ts';
import { Q } from '../../spatial/geometry/exact.ts';
import { inputDigest } from './contract.ts';
import { DISPUTED } from './compare.ts';
import { threeRoomPlan } from './doorway.ts';
import { FIXTURES, fixture } from './registry.ts';
import type { Scene, SceneObject } from './scene-type.ts';

export interface Reading {
  /** What the question is taken to mean. */
  readonly reads: string;
  readonly answer: number | 'accept' | 'reject';
  /** At least two calculations of the same thing. All of them give `answer`. */
  readonly ways: readonly { readonly how: string; readonly answer: number | 'accept' | 'reject'; readonly value: number | string }[];
  readonly matchesFrozen: boolean;
}
export interface Witness {
  readonly caseId: string;
  readonly version: number;
  readonly inputDigest: string;
  readonly manifestDigest: string;
  readonly frozen: string;
  readonly readings: readonly Reading[];
  readonly finding: string;
  readonly proposal: string;
  /** Always these two until a reviewer who is not the author has decided. */
  readonly status: 'disputed';
  readonly independentReview: null;
}

type Draft = Pick<Witness, 'caseId' | 'finding' | 'proposal'> & { readonly asks: string; readonly readings: readonly Omit<Reading, 'matchesFrozen'>[] };
type Rect = { readonly x0: Q; readonly x1: Q; readonly z0: Q; readonly z1: Q };
/** The length that was authored, as a fraction: 5.4 is 27/5, not the nearest double. Everything here was authored to the millimetre. */
const dec = (x: number): Q => {
  const mm = Math.round(x * 1000);
  if (Math.abs(mm / 1000 - x) > 1e-9) throw new EvaluationRefused([problem('not-in-millimetres', String(x))]);
  return new Q(BigInt(mm), 1000n);
};
const agree = (what: string, a: unknown, b: unknown): void => { if (a !== b) throw new EvaluationRefused([problem('witnesses-disagree', what, `${String(a)} and ${String(b)}`)]); };
const HALF = new Q(1n, 2n);
const less = (a: Q, b: Q) => a.cmp(b) < 0;
const max = (a: Q, b: Q) => (less(a, b) ? b : a), min = (a: Q, b: Q) => (less(a, b) ? a : b);

function sceneOf(caseId: string): Scene {
  const { input } = fixture(caseId);
  if (input.kind !== 'scene') throw new EvaluationRefused([problem('not-a-scene', caseId)]);
  return input.scene;
}
const named = (s: Scene, id: string): SceneObject => { const o = s.objects.find((x) => x.id === id); if (!o) throw new EvaluationRefused([problem('missing-identity', id)]); return o; };

// ---- 1. Can somebody walk the main route? ---------------------------------------------

/** Floor positions where a round body of this radius touches nothing, joined up from `from`. Cells of `step` metres. */
export function reachable(rects: readonly { x0: number; x1: number; z0: number; z1: number }[], room: { w: number; d: number }, radius: number, step: number, from: { x: number; z: number }): (p: { x: number; z: number }) => boolean {
  const nx = Math.round(room.w / step), nz = Math.round(room.d / step), seen = new Uint8Array((nx + 1) * (nz + 1));
  const free = (i: number, k: number) => {
    const x = i * step, z = k * step;
    return x >= radius && z >= radius && x <= room.w - radius && z <= room.d - radius
      && rects.every((r) => Math.hypot(Math.max(r.x0 - x, 0, x - r.x1), Math.max(r.z0 - z, 0, z - r.z1)) >= radius - 1e-9);
  };
  const cell = (p: { x: number; z: number }) => [Math.round(p.x / step), Math.round(p.z / step)] as const, at = (i: number, k: number) => k * (nx + 1) + i;
  const [si, sk] = cell(from), queue: (readonly [number, number])[] = free(si, sk) ? [[si, sk]] : [];
  if (queue.length) seen[at(si, sk)] = 1;
  for (let n = 0; n < queue.length; n++) {
    const [i, k] = queue[n]!;
    for (const [a, b] of [[i + 1, k], [i - 1, k], [i, k + 1], [i, k - 1]] as const)
      if (a >= 0 && b >= 0 && a <= nx && b <= nz && !seen[at(a, b)] && free(a, b)) { seen[at(a, b)] = 1; queue.push([a, b]); }
  }
  return (p) => { const [i, k] = cell(p); return seen[at(i, k)] === 1; };
}

/** The scene is centred on the floor; the plan it came from starts at a corner. */
const CORNER = { x: 8, z: 5 }, FLOOR = { w: 16, d: 10 };
/** Whether a round body 0.9 m wide gets from s2 to s3 when this is the only way out of room B. For the exhibition scene and edits of it. */
export function walksThrough(s: Scene, only: 'op-bc' | 'op-bc2'): boolean {
  const shut = { 'op-ab': { x0: 5.9, x1: 6.1, z0: 2.5, z1: 3.5 }, 'op-bc': { x0: 9.4, x1: 10.6, z0: 5.9, z1: 6.1 }, 'op-bc2': { x0: 6.6, x1: 7.6, z0: 5.9, z1: 6.1 } };
  const solid = s.objects.map((o) => { const x = o.position.x + CORNER.x, z = o.position.z + CORNER.z, w = o.size.width / 2, d = o.size.depth / 2; return { x0: x - w, x1: x + w, z0: z - d, z1: z + d }; });
  const [, from, to] = threeRoomPlan().route.stops.map((p) => p.at);
  return reachable([...solid, shut['op-ab'], shut[only === 'op-bc' ? 'op-bc2' : 'op-bc']], FLOOR, 0.45, 0.05, from!)(to!);
}
type Box = { x0: number; x1: number; z0: number; z1: number };
/** Smallest distance from a straight leg to a rectangle, 0 when the leg enters it. */
export function legGap(a: { x: number; z: number }, b: { x: number; z: number }, r: Box): number {
  const dx = b.x - a.x, dz = b.z - a.z, to = (p: { x: number; z: number }) => { const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / (dx * dx + dz * dz))); return Math.hypot(a.x + t * dx - p.x, a.z + t * dz - p.z); };
  let t0 = 0, t1 = 1, misses = false;
  for (const [p, d, lo, hi] of [[a.x, dx, r.x0, r.x1], [a.z, dz, r.z0, r.z1]] as const) {
    if (d === 0) { misses ||= p < lo || p > hi; continue; }
    t0 = Math.max(t0, Math.min((lo - p) / d, (hi - p) / d)); t1 = Math.min(t1, Math.max((lo - p) / d, (hi - p) / d));
  }
  if (!misses && t0 <= t1) return 0;
  const out = (p: { x: number; z: number }) => Math.hypot(Math.max(r.x0 - p.x, 0, p.x - r.x1), Math.max(r.z0 - p.z, 0, p.z - r.z1));
  return Math.min(out(a), out(b), ...[[r.x0, r.z0], [r.x0, r.z1], [r.x1, r.z0], [r.x1, r.z1]].map(([x, z]) => to({ x: x!, z: z! })));
}

/** Width of an opening counted on the floor: 0.05 m steps along the wall from its middle, until a wall piece begins. */
function countedWidth(walls: readonly Box[], centre: { x: number; z: number }, along: 'x' | 'z'): number {
  const free = (n: number) => { const p = { ...centre, [along]: centre[along] + (n + 0.5) * 0.05 }; return !walls.some((w) => p.x > w.x0 && p.x < w.x1 && p.z > w.z0 && p.z < w.z1); };
  let up = 0, down = -1;
  while (up < 100 && free(up)) up++;
  while (down > -100 && free(down)) down--;
  return Number(((up - down - 1) * 0.05).toFixed(9));
}

function mainRoute(): Draft {
  const caseId = 'exhibition-scene-main-route', s = sceneOf(caseId), plan = threeRoomPlan();
  const ox = dec(CORNER.x), oz = dec(CORNER.z);
  const rect = (o: SceneObject): Rect => {
    const x = dec(o.position.x).add(ox), z = dec(o.position.z).add(oz), w = dec(o.size.width).mul(HALF), d = dec(o.size.depth).mul(HALF);
    return { x0: x.sub(w), x1: x.add(w), z0: z.sub(d), z1: z.add(d) };
  };
  const wall = (id: string) => rect(named(s, id)), plinth = wall('plinth');
  const widths = ([['w-ab-s', 'w-ab-n', 'z'], ['w-bc-1', 'w-bc-2', 'x'], ['w-bc-2', 'w-bc-3', 'x']] as const).map(([a, b, along]) => (along === 'z' ? wall(b).z0.sub(wall(a).z1) : wall(b).x0.sub(wall(a).x1)));
  const narrowest = widths.reduce(min);

  // Exact: the part of the leg s2 → op-bc that lies inside the plinth (Liang–Barsky).
  const a = plan.route.stops[1]!.at, b = plan.openings.find((o) => o.id === 'op-bc')!.centre;
  const dx = dec(b.x).sub(dec(a.x)), dz = dec(b.z).sub(dec(a.z));
  const t0 = max(plinth.x0.sub(dec(a.x)).div(dx), plinth.z0.sub(dec(a.z)).div(dz)), t1 = min(plinth.x1.sub(dec(a.x)).div(dx), plinth.z1.sub(dec(a.z)).div(dz));
  // Exact: at the middle of the wall the body must stay 0.45 m from both jambs, which keeps it above the plinth.
  const r = dec(plan.minClearWidthM).mul(HALF), middle = dec(6), left = wall('w-bc-2').x1.add(r), right = wall('w-bc-3').x0.sub(r);
  const abovePlinth = !less(left, plinth.x0) && !less(plinth.x1, right), room = middle.sub(plinth.z1);
  const blocked = abovePlinth && less(room, r);

  const viaBc = walksThrough(s, 'op-bc');
  const boxes = s.objects.map((o) => { const q = rect(o); return { x0: q.x0.toNumber(), x1: q.x1.toNumber(), z0: q.z0.toNumber(), z1: q.z1.toNumber() }; });
  const counted = (['op-ab', 'op-bc2', 'op-bc'] as const).map((id) => countedWidth(boxes.filter((_, k) => s.objects[k]!.id.startsWith('w-')), plan.openings.find((o) => o.id === id)!.centre, id === 'op-ab' ? 'z' : 'x'));
  // A way by hand: through the middle of op-ab and of op-bc2. The route goes back to s1 the same way, because op-ac is 0.6 m wide.
  const [s1, s2, s3] = plan.route.stops.map((p) => p.at), way = [s1!, { x: 6, z: 3 }, s2!, { x: 7.1, z: 5.4 }, { x: 7.1, z: 6.6 }, s3!];
  const least = Math.min(...way.slice(1).flatMap((p, k) => boxes.map((q) => legGap(way[k]!, p, q))));
  const open = reachable(boxes, FLOOR, 0.45, 0.05, s2!), all = open(s1!) && open(s3!);
  const wide = (w: readonly number[]) => (Math.min(...w) >= 0.9 ? 'accept' as const : 'reject' as const), yes = (ok: boolean) => (ok ? 'accept' as const : 'reject' as const);
  return {
    caseId, asks: 'verdict',
    readings: [
      { reads: 'Is every opening on the main route (op-ab, op-bc2, op-bc) at least 0.9 m wide?', answer: yes(!less(narrowest, dec(0.9))),
        ways: [
          { how: 'exact: the gaps between the wall pieces', answer: wide(widths.map((w) => w.toNumber())), value: `${widths.map((w) => w.toNumber()).join(', ')} m` },
          { how: 'steps of 0.05 m along each opening that no wall piece covers', answer: wide(counted), value: `${counted.join(', ')} m` },
        ] },
      { reads: 'Can a round body 0.9 m wide walk from s2 to s3 through op-bc?', answer: yes(!blocked),
        ways: [
          { how: 'exact: the plinth leaves this much room in the middle of op-bc, and 0.45 m is needed', answer: yes(!blocked), value: `${room.toNumber()} m` },
          { how: 'every position on a 0.05 m grid, joined up from s2, with op-bc as the only way out', answer: yes(viaBc), value: viaBc ? 'reaches room C' : 'does not reach room C' },
          { how: 'exact: share of the straight leg from s2 to op-bc that lies in the plinth', answer: yes(!less(t0, t1)), value: t1.sub(t0).toNumber() },
        ] },
      { reads: 'Can a round body 0.9 m wide reach every stop, by any opening?', answer: yes(all),
        ways: [
          { how: 'the same grid with every opening free', answer: yes(all), value: all ? 'reaches s1 and s3 from s2' : 'does not reach every stop' },
          { how: 'a way by hand through op-ab and op-bc2: its smallest distance to a wall or a thing, and 0.45 m is needed', answer: yes(least >= 0.45 - 1e-9), value: `${Number(least.toFixed(6))} m` },
        ] },
    ],
    finding: 'The frozen requirements ask for opening widths only, and those hold. The way through op-bc is blocked: the plinth stands in it, and no other line through op-bc is free for a 0.9 m body. Every stop can still be reached through op-bc2.',
    proposal: 'Version 2 states the question and names the opening. "Opening widths" and "every stop can be reached" both keep accept. Only a requirement that the route goes through op-bc gives reject.',
  };
}

// ---- 2. How much wall is left beside a door that runs past its end? --------------------

function doorPastEnd(): Draft {
  const caseId = 'architecture-door-past-wall-end', s = sceneOf(caseId), wall = named(s, 'wall-1'), door = named(s, 'door-1');
  const span = (o: SceneObject, k: 'x' | 'y' | 'z') => { const c = dec(o.position[k]), h = dec(k === 'x' ? o.size.width : k === 'y' ? o.size.height : o.size.depth).mul(HALF); return [c.sub(h), c.add(h)] as const; };
  const axes = ['x', 'y', 'z'] as const, volume = (o: SceneObject) => axes.reduce((v, k) => v.mul(span(o, k)[1].sub(span(o, k)[0])), new Q(1n));
  const shared = axes.reduce((v, k) => { const [a0, a1] = span(wall, k), [b0, b1] = span(door, k), d = min(a1, b1).sub(max(a0, b0)); return v.mul(d.sign() > 0 ? d : new Q(0n)); }, new Q(1n));
  const cut = volume(wall).sub(shared), whole = volume(wall).sub(volume(door));
  // Count the cells of 1/20 m whose middle is in the wall and not in the door. All faces lie on cell borders.
  const step = 0.05, inside = (o: SceneObject, x: number, y: number, z: number) => Math.abs(x - o.position.x) < o.size.width / 2 && Math.abs(y - o.position.y) < o.size.height / 2 && Math.abs(z - o.position.z) < o.size.depth / 2;
  let left = 0, both = 0, doorCells = 0;
  for (let i = -60; i < 60; i++) for (let j = 0; j < 80; j++) for (let k = -4; k < 4; k++) {
    const p = [(i + 0.5) * step, (j + 0.5) * step, (k + 0.5) * step] as const, w = inside(wall, ...p), d = inside(door, ...p);
    if (w && !d) left++; if (w && d) both++; if (d) doorCells++;
  }
  const cells = (n: number) => Number((n * step ** 3).toFixed(9));
  return {
    caseId, asks: 'wall-net-volume',
    readings: [
      { reads: 'What is left of the wall after the door is cut out of it?', answer: cut.toNumber(),
        ways: [{ how: 'exact: the wall less the part both share', answer: cut.toNumber(), value: cut.toNumber() }, { how: 'cells of 0.05 m in the wall and not in the door', answer: cells(left), value: cells(left) }] },
      { reads: 'What is the volume of the wall less the volume of the door?', answer: whole.toNumber(),
        ways: [{ how: 'exact: the difference of the two boxes', answer: whole.toNumber(), value: whole.toNumber() }, { how: 'the same cells: wall less all of the door', answer: cells(left + both - doorCells), value: cells(left + both - doorCells) }] },
    ],
    finding: 'The wall ends at x = 2 and the door runs from 1.3 to 2.3, so 0.7 m of it is in the wall. 1.98 takes 0.126 m3 away that was never there.',
    proposal: 'Version 2 has 2.106 m3, and "net-volume" in measure.ts takes away the shared part only. No other case changes, because their openings lie inside the wall.',
  };
}

// ---- 3. How many objects are on a plan without a scale? ---------------------------------

function planObjects(): Draft {
  const caseId = 'exhibition-plan-no-scale', { input } = fixture(caseId);
  if (input.kind !== 'spatial-plan') throw new EvaluationRefused([problem('not-a-plan', caseId)]);
  const { objects, walls } = input.plan, scene = sceneOf('exhibition-scene-main-route');
  const things = new Set(objects.map((o) => o.id)), solid = new Set([...things, ...walls.map((w) => w.id)]);
  const noWall = scene.objects.filter((o) => !walls.some((w) => w.id === o.id));
  return {
    caseId, asks: 'objects',
    readings: [
      { reads: 'How many entries does the plan list under "objects"?', answer: things.size,
        ways: [{ how: 'different ids in the list', answer: things.size, value: things.size }, { how: 'things in the scene of the same plan with a scale that are no wall piece', answer: noWall.length, value: noWall.map((o) => o.id).sort().join(', ') }] },
      { reads: 'How many solid things would the scene of this plan hold?', answer: solid.size,
        ways: [{ how: 'different ids of objects and wall pieces', answer: solid.size, value: solid.size }, { how: 'objects of the scene derived from the same plan with a scale', answer: scene.objects.length, value: scene.objects.length }] },
    ],
    finding: 'Both counts are right. The question does not say which one it wants, and scene cases with the same question count walls.',
    proposal: 'Version 2 names the question "plan-objects" and keeps 3. The refusal for the missing scale is not in dispute.',
  };
}

/** One witness for every disputed case. It fails when a dispute has none, or when two ways disagree. */
export function witnesses(): Witness[] {
  const rows = [mainRoute(), doorPastEnd(), planObjects()].map((w): Witness => {
    const c = fixture(w.caseId), { asks, ...rest } = w, held = c.manifest.invariants.find((i) => i.id === asks), frozen = asks === 'verdict' ? c.manifest.expected.verdict : held?.value;
    if (frozen === undefined) throw new EvaluationRefused([problem('missing-invariant', w.caseId, asks)]);
    for (const x of w.readings) {
      if (x.ways.length < 2) throw new EvaluationRefused([problem('one-way-only', x.reads)]);
      for (const y of x.ways) agree(`${x.reads} ${y.how}`, y.answer, x.answer);
    }
    return { ...rest, frozen: asks === 'verdict' ? String(frozen) : `${asks} ${String(frozen)} ${held!.unit}`, readings: w.readings.map((x) => ({ ...x, matchesFrozen: x.answer === frozen })), version: c.manifest.version, inputDigest: inputDigest(c.input), manifestDigest: digest(c.manifest), status: 'disputed', independentReview: null };
  });
  const missing = Object.keys(DISPUTED).filter((id) => !rows.some((w) => w.caseId === id));
  if (missing.length) throw new EvaluationRefused(missing.map((id) => problem('no-witness', id)));
  return rows;
}

/** Where every case came from and what it is bound to, for the reviewer. */
export const ledger = () => FIXTURES.map(({ input, manifest: m }) => ({
  caseId: m.caseId, version: m.version, domain: m.domain, expected: m.expected.verdict, sceneRevision: m.sceneRevision, inputDigest: inputDigest(input), manifestDigest: digest(m),
  productSha: m.productSha, rights: m.rights, author: m.oracle.author, independentReview: m.oracle.independentReview, disputed: Object.hasOwn(DISPUTED, m.caseId),
}));

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify({ schema: 'sceno.model.fixture-review/v1', evidence: 'public-smoke', cases: ledger(), disputes: witnesses() }, null, 2));
