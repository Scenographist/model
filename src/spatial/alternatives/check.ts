/** Checks one layout against every limit from its geometry alone. It is not told how the layout was made. */
import { digestJson } from '../../core/digest.ts';
import type { P2, P3 } from '../geometry/exact.ts';
import { containment, pointSegmentDistance, type Polygon } from '../geometry/polygon.ts';
import { routeClearance, wayClearance } from '../routes/clearance.ts';
import { findRouteById, type RouteScene, type Solid, type Witness } from '../routes/contract.ts';
import { pathLength } from '../routes/planner.ts';
import { visibility } from '../routes/visibility.ts';
import type { Checked, Failure, Move, Points, Problem } from './contract.ts';

export const centre = (p: Polygon): P2 => { const x = p.map((v) => v[0]), z = p.map((v) => v[1]); return [(Math.min(...x) + Math.max(...x)) / 2, (Math.min(...z) + Math.max(...z)) / 2]; };
/** To whole nanometres: 0.4 + 0.2 is not quite 0.6, and two things that touch would overlap. */
const nano = (x: number) => Math.round(x * 1e9) / 1e9;
export const slide = (p: Polygon, by: P2): P2[] => p.map((v) => [nano(v[0] + by[0]), nano(v[1] + by[1])]);
export const outside = (r: ReturnType<typeof containment>) => r === 'disjoint' || r === 'touching-outside';
export const within = (r: ReturnType<typeof containment>) => r === 'inside' || r === 'touching-inside';
const edges = (p: Polygon) => p.map((a, i) => [a, p[(i + 1) % p.length]!] as const);
export const pointDistance = (v: P2, p: Polygon) => Math.min(...edges(p).map(([a, b]) => pointSegmentDistance(v, a, b)));
export const polygonGap = (a: Polygon, b: Polygon) => (outside(containment(a, b)) ? Math.min(...a.map((v) => pointDistance(v, b)), ...b.map((v) => pointDistance(v, a))) : 0);
/** Clear of each other in height. Not knowing a height is not the same as being clear. */
const apart = (a: Solid, b: Solid) => (a.top !== null && b.base !== null && a.top <= b.base) || (b.top !== null && a.base !== null && b.top <= a.base);

export const idOf = (moves: readonly Move[]) => (moves.length ? `alt-${digestJson(moves).slice(0, 12)}` : 'unchanged');
/** Whole micrometres, in id order, without moves that go nowhere: one layout has one id. */
export const tidy = (moves: readonly Move[]): Move[] => {
  const round = (x: number) => Math.round(x * 1e6) / 1e6 + 0;
  return moves.map((m): Move => ({ object: m.object, by: [round(m.by[0]), round(m.by[1])] })).filter((m) => m.by[0] !== 0 || m.by[1] !== 0).sort((a, b) => (a.object < b.object ? -1 : 1));
};

/** `scene` is in metres. */
export function check(problem: Problem, scene: RouteScene, raw: readonly Move[]): Checked {
  const moves = tidy(raw), by = new Map(moves.map((m) => [m.object, m.by])), failures: Failure[] = [], seen: Witness[] = [], values: Record<string, number> = {};
  const now: RouteScene = { ...scene, solids: scene.solids.map((s) => (by.has(s.id) ? { ...s, outline: slide(s.outline, by.get(s.id)!) } : s)) }, at = new Map(now.solids.map((s) => [s.id, s]));
  const fail = (limit: string, detail: string, witnesses: readonly Witness[] = [], answer: 'no' | 'unknown' = 'no') => failures.push({ limit, answer, witnesses, detail });
  const travel = (t: Points): Points => { const d = by.get(t.id); return d ? { id: t.id, points: t.points.map((p): P3 => [p[0] + d[0], p[1], p[2] + d[1]]) } : t; };

  for (const m of moves) {
    const f = problem.freedoms.find((x) => x.object === m.object), s = at.get(m.object);
    if (!s || !f || s.locked) { fail(`lock:${m.object}`, `${m.object} may not move`); continue; }
    if (Math.hypot(...m.by) > f.maxMoveM + 1e-9) fail(`freedom:${m.object}`, `moved ${Math.hypot(...m.by)} m, ${f.maxMoveM} m allowed`);
    if (!within(containment(s.outline, f.zone))) fail(`freedom:${m.object}`, `${m.object} leaves its zone`);
    for (const o of now.solids) if (o.id !== m.object && !apart(s, o) && !outside(containment(s.outline, o.outline))) fail('no-overlap', `${m.object} overlaps ${o.id}`, [{ kind: 'blocker', ids: [m.object, o.id].sort(), at: centre(s.outline), clearanceM: null, detail: 'overlap in plan' }]);
  }
  for (const l of problem.limits) {
    if (l.kind === 'zone') { if (!within(containment(at.get(l.object)!.outline, l.zone))) fail(l.id, `${l.object} is not inside its zone`); continue; }
    if (l.kind === 'separation') { const g = polygonGap(at.get(l.objects[0])!.outline, at.get(l.objects[1])!.outline); if (g < l.minM - 1e-9) fail(l.id, `${g} m apart, ${l.minM} m needed`, [{ kind: 'bottleneck', ids: [...l.objects], at: null, clearanceM: g - l.minM, detail: 'too close' }]); continue; }
    const r = l.kind === 'passage' ? wayClearance(now, l.from, l.to, l.footprint) : l.kind === 'route' ? routeClearance(now, findRouteById(now, l.routeId).points, l.footprint) : visibility(now, { eye: l.eye, target: travel(l.target) });
    // Part of a target is not the target, and an unknown is not a yes.
    if (r.answer === 'yes') seen.push(...r.witnesses);
    else fail(l.id, r.unknowns.map((u) => `${u.code} ${u.subject}: ${u.detail}`).join('; ') || r.witnesses[0]?.detail || r.answer, r.witnesses, r.answer === 'unknown' ? 'unknown' : 'no');
  }
  for (const g of problem.goals) {
    const mid = (id: string) => centre(at.get(id)!.outline), lost = (why: string) => fail(`goal:${g.id}`, why, [], 'unknown');
    if (g.kind === 'movement') values[g.id] = moves.reduce((s, m) => s + Math.hypot(...m.by), 0);
    else if (g.kind === 'placement') values[g.id] = Math.hypot(mid(g.object)[0] - g.at[0], mid(g.object)[1] - g.at[1]);
    else if (g.kind === 'viewing-distance') values[g.id] = Math.abs(Math.hypot(mid(g.object)[0] - g.eye[0], mid(g.object)[1] - g.eye[1]) - g.preferredM);
    else if (g.kind === 'path-length') { const w = wayClearance(now, g.from, g.to, g.footprint); if (w.path) { values[g.id] = pathLength(w.path); seen.push(...w.witnesses); } else lost(`no path was found to measure (${w.answer})`); }
    else {
      const t = travel(g.target), rays = g.eyes.flatMap((eye) => t.points.map((p) => visibility(now, { eye, target: { id: t.id, points: [p] } })));
      if (rays.some((r) => r.answer === 'unknown')) lost(rays.flatMap((r) => r.unknowns).map((u) => `${u.code} ${u.subject}`).join('; '));
      else { values[g.id] = rays.filter((r) => r.answer === 'yes').length / rays.length; seen.push(...rays.flatMap((r) => r.witnesses)); }
    }
  }
  return { id: idOf(moves), moves, failures, values, witnesses: seen };
}
