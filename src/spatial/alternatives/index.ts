/** Bounded, repeatable search for layouts. It proposes; it never edits a scene. */
import { digestJson } from '../../core/digest.ts';
import { Refusal } from '../../core/refusal.ts';
import type { P2 } from '../geometry/exact.ts';
import { requireSimple } from '../geometry/polygon.ts';
import { checkFootprint, findRouteById, measured, type RouteScene } from '../routes/contract.ts';
import { centre, check, idOf, tidy } from './check.ts';
import type { Alternative, Checked, Effort, Freedom, Limit, Move, Problem, Result } from './contract.ts';
import { conflicts } from './prove.ts';
import { better, loss, rank } from './rank.ts';
export type * from './contract.ts';

const REVIEW = Object.freeze(['a person who knows the room confirms the measured dimensions', 'the owner of each affected output accepts the change', 'accessibility, egress and structural questions go to their own reviewers']);
const NOTICE = 'Advisory. Geometry of supplied dimensions only: not an accessibility, egress, crowd, comfort or safety judgement, and nothing has been applied.';
const bad = (why: string): never => { throw new Refusal('MALFORMED_PROBLEM', why); };

function validate(p: Problem, scene: RouteScene) {
  const solids = new Set(scene.solids.map((s) => s.id)), known = (id: string) => { if (!solids.has(id)) bad(`there is no object ${id}`); }, positive = (x: number, what: string) => { if (!(Number.isFinite(x) && x > 0)) bad(`${what} has to be positive`); };
  const once = (ids: string[], what: string) => { if (new Set(ids).size !== ids.length || ids.some((x) => !x)) bad(`${what} need their own ids`); };
  once(p.freedoms.map((f) => f.object), 'freedoms'); once([...p.limits, ...p.goals].map((x) => x.id), 'limits and goals');
  if (p.freedoms.length > 4) bad('at most four objects may move at once');
  if (!Number.isInteger(p.budget) || p.budget < 1 || p.budget > 2000) bad('the budget has to be a whole number from 1 to 2000');
  if (!Number.isInteger(p.seed) || p.seed < 0 || p.seed > 0xffffffff) bad('the seed has to be a whole number of 32 bits');
  if (!p.goals.length) bad('at least one goal is needed to compare layouts');
  for (const f of p.freedoms) { known(f.object); requireSimple(f.zone, `zone of ${f.object}`); positive(f.maxMoveM, `the reach of ${f.object}`); if (scene.solids.find((s) => s.id === f.object)!.role === 'wall') bad(`${f.object} is a wall`); }
  for (const l of p.limits) {
    if ('footprint' in l) checkFootprint(l.footprint);
    if (l.kind === 'route') findRouteById(scene, l.routeId);
    if (l.kind === 'separation') { l.objects.forEach(known); if (l.objects[0] === l.objects[1]) bad(`${l.id} names one object twice`); positive(l.minM, l.id); }
    if (l.kind === 'zone') { known(l.object); requireSimple(l.zone, l.id); }
    if (l.kind === 'visible') known(l.target.id);
  }
  for (const g of p.goals) {
    if (!(Number.isFinite(g.weight) && g.weight >= 0)) bad(`the weight of ${g.id} has to be zero or more`);
    positive(g.scale, `the scale of ${g.id}`);
    if ('footprint' in g) checkFootprint(g.footprint);
    if ('object' in g) known(g.object);
    if (g.kind === 'viewing-distance') positive(g.preferredM, `the distance of ${g.id}`);
    if (g.kind === 'visible-share') { known(g.target.id); if (!g.eyes.length || !g.target.points.length) bad(`${g.id} needs eyes and points`); }
  }
  if (!p.goals.some((g) => g.weight > 0)) bad('every goal has a weight of zero');
}

/** SplitMix32. */
const stream = (seed: number) => { let s = seed >>> 0; return () => { s = (s + 0x9e3779b9) >>> 0; let z = s; z = Math.imul(z ^ (z >>> 16), 0x21f0aaad); z = Math.imul(z ^ (z >>> 15), 0x735a2d97); return ((z ^ (z >>> 15)) >>> 0) / 4294967296; }; };
interface Range { object: string; from: P2; lo: P2; hi: P2; max: number }
const MAX_CONTACT_BODIES = 64;
const MAX_CONTACT_AXIS = 8;
const MAX_CONTACT_TRIES = 16;
/** Where the centre of an object may go, by the bounds of its zone and of the zones that are asked for. The exact zones are checked later. */
function range(scene: RouteScene, f: Freedom, limits: readonly Limit[]): Range {
  const o = scene.solids.find((s) => s.id === f.object)!.outline, c = centre(o), half = [0, 1].map((k) => Math.max(...o.map((v) => Math.abs(v[k]! - c[k]!)))), z = [0, 1].map((k) => f.zone.map((v) => v[k]!));
  let lo = [0, 1].map((k) => Math.max(Math.min(...z[k]!) + half[k]!, c[k]! - f.maxMoveM)), hi = [0, 1].map((k) => Math.min(Math.max(...z[k]!) - half[k]!, c[k]! + f.maxMoveM));
  for (const l of limits) if (l.kind === 'zone' && l.object === f.object) {
    const a = [0, 1].map((k) => Math.max(lo[k]!, Math.min(...l.zone.map((v) => v[k]!)) - (Math.min(...o.map((v) => v[k]!)) - c[k]!))), b = [0, 1].map((k) => Math.min(hi[k]!, Math.max(...l.zone.map((v) => v[k]!)) - (Math.max(...o.map((v) => v[k]!)) - c[k]!)));
    if (a[0]! <= b[0]! && a[1]! <= b[1]!) [lo, hi] = [a, b];
  }
  return { object: f.object, from: c, lo: lo as unknown as P2, hi: hi as unknown as P2, max: f.maxMoveM };
}
/** The baseline: a 7 × 7 grid for each object, smallest moves first. */
function* grid(ranges: readonly Range[]): Generator<Move[]> {
  const lists = ranges.map((r): Move[] => [{ object: r.object, by: [0, 0] as P2 }, ...Array.from({ length: 49 }, (_, i): Move => ({ object: r.object, by: [0, 1].map((k) => r.lo[k]! + ((r.hi[k]! - r.lo[k]!) * (k ? Math.floor(i / 7) : i % 7)) / 6 - r.from[k]!) as unknown as P2 }))
    .filter((m) => Math.hypot(...m.by) <= r.max + 1e-9 && Math.hypot(...m.by) > 1e-9).sort((a, b) => Math.hypot(...a.by) - Math.hypot(...b.by) || a.by[0] - b.by[0] || a.by[1] - b.by[1])]);
  const pick = function* (k: number, sum: number): Generator<Move[]> { const l = lists[k]!; if (k === lists.length - 1) { if (sum < l.length) yield [l[sum]!]; return; } for (let i = 0; i <= Math.min(sum, l.length - 1); i++) for (const rest of pick(k + 1, sum - i)) yield [l[i]!, ...rest]; };
  if (lists.length) for (let sum = 1; sum <= lists.reduce((s, l) => s + l.length - 1, 0); sum++) yield* pick(0, sum);
}

/** Proposals at the clipped zone boundaries and fixed-body contacts. The checker still decides each layout. */
function contacts(scene: RouteScene, r: Range): Move[] {
  const object = scene.solids.find((solid) => solid.id === r.object)!;
  const along = (axis: 0 | 1): number[] => {
    const near = r.lo[axis] - r.from[axis], far = r.hi[axis] - r.from[axis];
    const outline = object.outline.map((point) => point[axis]), low = Math.min(...outline), high = Math.max(...outline);
    const values = near <= 0 && 0 <= far ? [near, far, 0] : [near, far];
    const edges = new Set(scene.solids.filter((solid) => solid.id !== r.object).flatMap((solid) => {
      const points = solid.outline.map((point) => point[axis]);
      return [Math.min(...points) - high, Math.max(...points) - low];
    }));
    const inside = [...edges].filter((value) => value >= near - 1e-9 && value <= far + 1e-9 && !values.includes(value));
    return [...values, ...inside.sort((a, b) => Math.abs(a) - Math.abs(b) || a - b).slice(0, MAX_CONTACT_AXIS - values.length)];
  };
  const xs = along(0), zs = along(1);
  const points = xs.flatMap((x) => zs.map((z) => ({ by: [x, z] as const, distance: Math.hypot(x, z) })));
  return points.filter((p) => p.distance > 1e-9 && p.distance <= r.max + 1e-9)
    .sort((a, b) => a.distance - b.distance || a.by[0] - b.by[0] || a.by[1] - b.by[1])
    .map((point) => ({ object: r.object, by: point.by }));
}

const identity = (p: Problem) => { try { return digestJson(p); } catch (e) { return bad(e instanceof Error ? e.message : 'the problem is not plain data'); } };

export function findAlternatives(problem: Problem): Result {
  const empty = { problem: identity(problem), unchanged: null, alternatives: [], conflicts: [], failing: {}, effort: null, improvement: null, review: REVIEW, notice: NOTICE };
  if (problem.revision !== problem.scene.revision) return { ...empty, status: 'stale' };
  const scene = measured(problem.scene);
  if (!scene) return { ...empty, status: 'cannot-measure' };
  validate(problem, scene);
  const found = conflicts(problem, scene), unchanged = check(problem, scene, []);
  if (found.length) return { ...empty, status: 'infeasible', unchanged, conflicts: found };

  const ranges = problem.freedoms.map((f) => range(scene, f, [])), tried = new Map<string, Checked>([[unchanged.id, unchanged]]), failing: Record<string, number> = {}, ok = (c: Checked) => !c.failures.length;
  const effort = (cs: readonly Checked[]): Effort => { const f = cs.filter(ok); return { tried: cs.length, feasible: f.length, rate: cs.length ? f.length / cs.length : null, bestLoss: f.length ? Math.min(...f.map((c) => loss(problem.goals, c))) : null }; };
  // Each method pays for its own checks, though a layout both propose is computed once.
  const run = (propose: (own: readonly Checked[]) => Move[] | null, allowance = problem.budget) => {
    const own: Checked[] = [], ids = new Set([unchanged.id]);
    for (let misses = 0; own.length < allowance && misses < 200;) {
      const moves = propose(own);
      if (!moves) break;
      const id = idOf(tidy(moves));
      if (ids.has(id)) { misses++; continue; }
      misses = 0;
      const c = tried.get(id) ?? check(problem, scene, moves);
      tried.set(id, c); ids.add(id); own.push(c);
    }
    return own;
  };
  const steps = grid(ranges);
  let gridComplete = false;
  const baseline = run(() => { const n = steps.next(); gridComplete = !!n.done; return n.done ? null : n.value; });
  // Do not move the original grid, or replace a search that already has a feasible baseline.
  const searchRanges = ok(unchanged) || baseline.some(ok) ? ranges : problem.freedoms.map((f) => range(scene, f, problem.limits));
  const next = stream(problem.seed), order = (a: Checked, b: Checked) => a.failures.length - b.failures.length || (ok(a) && ok(b) ? loss(problem.goals, a) - loss(problem.goals, b) : 0) || (a.id < b.id ? -1 : 1);
  const search = run((own) => {
    if (!ranges.length) return null;
    // Half looks anywhere. Half looks near the best so far, closer and closer.
    const best = [unchanged, ...own].sort(order)[0]!, near = own.length % 2 === 1, spread = 0.5 * 0.05 ** (own.length / problem.budget);
    return searchRanges.map((r): Move => {
      const now = best.moves.find((m) => m.object === r.object)?.by ?? [0, 0];
      return { object: r.object, by: [0, 1].map((k) => { const lo = r.lo[k]! - r.from[k]!, hi = r.hi[k]! - r.from[k]!, u = next(); return near ? Math.min(hi, Math.max(lo, now[k]! + (u * 2 - 1) * spread * (hi - lo))) : lo + u * (hi - lo); }) as unknown as P2 };
    });
  });
  // After both searches exhaust a one-object question, try contacts with unused grid checks.
  const remaining = Math.min(problem.budget - baseline.length, MAX_CONTACT_TRIES), [searchRange] = searchRanges;
  if (gridComplete && remaining > 0 && searchRange && searchRanges.length === 1 && scene.solids.length <= MAX_CONTACT_BODIES
    && problem.limits.some((limit) => limit.kind === 'zone' && limit.object === searchRange.object) && ![...tried.values()].some(ok)) {
    const proposals = contacts(scene, searchRange).map((move) => [move]).filter((moves) => !tried.has(idOf(tidy(moves)))).values();
    baseline.push(...run(() => proposals.next().value ?? null, remaining));
  }
  const e = { baseline: effort(baseline), search: effort(search) }, feasible = [...tried.values()].filter(ok);
  if (!feasible.length) {
    for (const c of tried.values()) for (const l of new Set(c.failures.map((f) => f.limit))) failing[l] = (failing[l] ?? 0) + 1;
    return { ...empty, status: 'exhausted', unchanged, failing, effort: e };
  }
  // A move that changes no goal is not worth making.
  const alternatives = rank(problem.goals, feasible.filter((c) => c === unchanged || !ok(unchanged) || problem.goals.some((g) => Math.abs(better(g, unchanged.values[g.id]!, c.values[g.id]!)) > 1e-9))).map((c): Alternative => ({
    id: c.id, moves: c.moves, values: c.values, loss: loss(problem.goals, c),
    gain: Object.fromEntries(problem.goals.map((g) => [g.id, unchanged.values[g.id] === undefined ? null : better(g, unchanged.values[g.id]!, c.values[g.id]!)])),
    witnesses: [...new Set(c.witnesses.flatMap((w) => w.ids))].sort(),
    affected: c.moves.map((m) => ({ object: m.object, outputs: Object.hasOwn(problem.outputs, m.object) ? problem.outputs[m.object]! : ('not stated' as const) })),
  }));
  return { ...empty, status: 'alternatives', unchanged, alternatives, effort: e, improvement: e.baseline.bestLoss !== null && e.search.bestLoss !== null ? e.baseline.bestLoss - e.search.bestLoss : null };
}

const PER_METRE = { m: 1, mm: 1000, ft: 1 / 0.3048 } as const;
/** For display only. Decisions are always made in metres. */
export const show = (metres: number, unit: keyof typeof PER_METRE, digits = unit === 'mm' ? 0 : 3) => `${(metres * PER_METRE[unit]).toFixed(digits)} ${unit}`;
