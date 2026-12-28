/**
 * Proofs that no permitted move can help. Each uses one limit and what cannot
 * move, so that the ids it names are the whole argument.
 *
 *   Passages, routes and sightlines: a solid only takes room or sight away. If
 *   the answer is a proven no with every movable object removed, it is no for
 *   every place those objects could go. One that moves only a little leaves its
 *   middle covered at every place it can reach, so that part of it stays.
 *   Separation: an object stays inside its zone, and distance to a convex
 *   obstacle is largest at a corner of the zone. It also grows by no more than
 *   the way moved, less the way out if the two overlap.
 *   Zones: an object that is not inside has to move at least as far as its
 *   outermost sides stand out. If that is more than it may move, or its own
 *   zone never lets it in, no place is right.
 */
import { containment, isConvex, polygonDefect, signedArea } from '../geometry/polygon.ts';
import { routeClearance, wayClearance } from '../routes/clearance.ts';
import { findRouteById, type RouteScene } from '../routes/contract.ts';
import { visibility } from '../routes/visibility.ts';
import { pointDistance, polygonGap, within } from './check.ts';
import type { Conflict, Freedom, Problem } from './contract.ts';

const size = (p: readonly (readonly [number, number])[], k: 0 | 1) => { const v = p.map((x) => x[k]); return Math.max(...v) - Math.min(...v); };
/** It does not fit its zone anywhere, and it does not turn. It can stay where it is, so that is no conflict: it only counts as fixed. */
const stuck = (outline: Freedom['zone'], f: Freedom) => ([0, 1] as const).some((k) => size(outline, k) > size(f.zone, k) + 1e-9);
/** Far more than the rounding of a place to whole nanometres, and than the tolerance of a move. */
const ROUNDING_M = 1e-6;
/**
 * What every copy of a convex outline has in common that is moved by at most `by`: each side goes in by that much.
 * Null if it is not convex, or if a side would be gone. In that case something can still be left in common.
 */
export function core(p: Freedom['zone'], by: number): Freedom['zone'] | null {
  if (!isConvex(p)) return null;
  const n = p.length, turn = signedArea(p).toNumber() > 0 ? 1 : -1;
  const inward = p.map((a, i) => { const b = p[(i + 1) % n]!, l = Math.hypot(b[0] - a[0], b[1] - a[1]); return [(turn * (a[1] - b[1])) / l, (turn * (b[0] - a[0])) / l] as const; });
  const out = p.map((v, i) => { const a = inward[(i + n - 1) % n]!, b = inward[i]!, t = by / (1 + a[0] * b[0] + a[1] * b[1]); return [v[0] + t * (a[0] + b[0]), v[1] + t * (a[1] + b[1])] as const; });
  const kept = out.every((q, i) => { const j = (i + 1) % n; return (out[j]![0] - q[0]) * (p[j]![0] - p[i]![0]) + (out[j]![1] - q[1]) * (p[j]![1] - p[i]![1]) > 0; });
  return kept && polygonDefect(out) === null ? out : null;
}
/** The least way by which one of two convex outlines has to move until they no longer overlap: square to a side of one of them. 0 if they do not overlap, or if one is not convex. */
export function depth(a: Freedom['zone'], b: Freedom['zone']): number {
  if (!isConvex(a) || !isConvex(b) || polygonGap(a, b) > 0) return 0;
  const across = (p: Freedom['zone'], q: Freedom['zone']) => {
    const turn = signedArea(p).toNumber() > 0 ? 1 : -1;
    return Math.min(...p.map((u, i) => { const v = p[(i + 1) % p.length]!, l = Math.hypot(v[0] - u[0], v[1] - u[1]), n = [(turn * (v[1] - u[1])) / l, (turn * (u[0] - v[0])) / l] as const; return Math.max(...q.map((w) => (u[0] - w[0]) * n[0] + (u[1] - w[1]) * n[1])); }));
  };
  return Math.max(0, Math.min(across(a, b), across(b, a)));
}
/** The least way until an outline can be inside of all these zones, or a little less; Infinity if there is none. A zone counts as the box around it, and if it is convex also by each side. */
export function leastWay(o: Freedom['zone'], zones: readonly Freedom['zone'][]): number {
  const way = ([0, 1] as const).map((k) => {
    const at = o.map((v) => v[k]), from = Math.max(...zones.map((z) => Math.min(...z.map((v) => v[k])) - Math.min(...at))), to = Math.min(...zones.map((z) => Math.max(...z.map((v) => v[k])) - Math.max(...at)));
    return from > to + ROUNDING_M ? Infinity : Math.max(0, from, -to);
  });
  const sides = zones.filter(isConvex).flatMap((z) => { const turn = signedArea(z).toNumber() > 0 ? 1 : -1; return z.map((a, i) => { const b = z[(i + 1) % z.length]!, l = Math.hypot(b[0] - a[0], b[1] - a[1]); return Math.max(...o.map((p) => (turn * ((p[0] - a[0]) * (b[1] - a[1]) - (p[1] - a[1]) * (b[0] - a[0]))) / l)); }); });
  return Math.max(Math.hypot(...way), ...sides);
}
export function conflicts(problem: Problem, scene: RouteScene): Conflict[] {
  const out: Conflict[] = [], solids = new Map(scene.solids.map((s) => [s.id, s])), free = new Map(problem.freedoms.filter((f) => !solids.get(f.object)!.locked && !stuck(solids.get(f.object)!.outline, f)).map((f) => [f.object, f]));
  const say = (limit: string, ids: readonly string[], proof: string) => out.push({ limit, ids: [...new Set(ids)].sort(), proof });
  for (const f of problem.freedoms) {
    if (solids.get(f.object)!.locked) say(`freedom:${f.object}`, [f.object], `${f.object} is locked and also listed as movable`);
  }
  const far = (id: string) => free.get(id)?.maxMoveM ?? 0;
  // The first part of the way is spent on getting out of each other.
  const farthest = (a: RouteScene['solids'][number], b: RouteScene['solids'][number]) => polygonGap(a.outline, b.outline) + Math.max(0, far(a.id) + far(b.id) - depth(a.outline, b.outline));
  const bare: RouteScene = { ...scene, solids: scene.solids.flatMap((s) => { if (!free.has(s.id)) return [s]; const outline = core(s.outline, far(s.id) + ROUNDING_M); return outline ? [{ ...s, outline }] : []; }) };
  const stays = bare.solids.some((s) => free.has(s.id));
  for (const l of problem.limits) {
    if (l.kind === 'zone') {
      const s = solids.get(l.object)!;
      if (!free.has(l.object) && !within(containment(s.outline, l.zone))) say(l.id, [l.object], `${l.object} cannot move and is not inside the zone`);
      else if ([0, 1].some((k) => size(s.outline, k as 0 | 1) > size(l.zone, k as 0 | 1) + 1e-9)) say(l.id, [l.object], `${l.object} is larger than the zone`);
      else if (free.has(l.object) && !within(containment(s.outline, l.zone))) {
        // It cannot stay where it is, and wherever it goes it has to be in its own zone too.
        const way = leastWay(s.outline, [l.zone, free.get(l.object)!.zone]);
        if (way > far(l.object) + ROUNDING_M) say(l.id, [l.object], way === Infinity ? `no place of ${l.object} is in this zone and in the one that it may move in` : `${l.object} may move ${far(l.object)} m and has to move ${way} m to be inside the zone`);
      }
    } else if (l.kind === 'separation') {
      const [a, b] = l.objects.map((id) => solids.get(id)!) as [typeof scene.solids[number], typeof scene.solids[number]], moving = [a, b].filter((s) => free.has(s.id));
      if (!moving.length) { const g = polygonGap(a.outline, b.outline); if (g < l.minM - 1e-9) say(l.id, l.objects, `neither can move and they are ${g} m apart, ${l.minM} m needed`); }
      else if (farthest(a, b) < l.minM - 1e-9) say(l.id, l.objects, `with the moves that are allowed they get ${farthest(a, b)} m apart at most, ${l.minM} m needed`);
      else if (moving.length === 1) {
        const m = moving[0]!, other = m === a ? b : a, zone = free.get(m.id)!.zone;
        // The object may also stay where it is, which can be outside its zone.
        const reach = Math.max(polygonGap(a.outline, b.outline), ...zone.map((v) => pointDistance(v, other.outline)));
        if (isConvex(other.outline) && reach < l.minM - 1e-9) say(l.id, l.objects, `no place in the zone is more than ${reach} m away, ${l.minM} m needed`);
      }
    } else if (l.kind !== 'visible' || !free.has(l.target.id)) {
      const r = l.kind === 'passage' ? wayClearance(bare, l.from, l.to, l.footprint) : l.kind === 'route' ? routeClearance(bare, findRouteById(bare, l.routeId).points, l.footprint) : visibility(bare, { eye: l.eye, target: l.target });
      if (r.answer === 'no' || r.answer === 'partial') say(l.id, r.witnesses.flatMap((w) => w.ids), `${r.answer === 'no' ? 'not met' : 'met only in part'} with every movable object taken away${stays ? ', but for what each covers wherever it may go' : ''}: ${r.witnesses[0]?.detail ?? ''}`);
    }
  }
  return out;
}
