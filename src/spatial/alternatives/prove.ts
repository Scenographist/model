/**
 * Proofs that no permitted move can help. Each uses one limit and what cannot
 * move, so that the ids it names are the whole argument.
 *
 *   Passages, routes and sightlines: a solid only takes room or sight away. If
 *   the answer is a proven no with every movable object removed, it is no for
 *   every place those objects could go.
 *   Separation: an object stays inside its zone, and distance to a convex
 *   obstacle is largest at a corner of the zone.
 */
import { containment, isConvex } from '../geometry/polygon.ts';
import { routeClearance, wayClearance } from '../routes/clearance.ts';
import { findRouteById, type RouteScene } from '../routes/contract.ts';
import { visibility } from '../routes/visibility.ts';
import { pointDistance, polygonGap, within } from './check.ts';
import type { Conflict, Freedom, Problem } from './contract.ts';

const size = (p: readonly (readonly [number, number])[], k: 0 | 1) => { const v = p.map((x) => x[k]); return Math.max(...v) - Math.min(...v); };
/** It does not fit its zone anywhere, and it does not turn. It can stay where it is, so that is no conflict: it only counts as fixed. */
const stuck = (outline: Freedom['zone'], f: Freedom) => ([0, 1] as const).some((k) => size(outline, k) > size(f.zone, k) + 1e-9);
export function conflicts(problem: Problem, scene: RouteScene): Conflict[] {
  const out: Conflict[] = [], solids = new Map(scene.solids.map((s) => [s.id, s])), free = new Map(problem.freedoms.filter((f) => !solids.get(f.object)!.locked && !stuck(solids.get(f.object)!.outline, f)).map((f) => [f.object, f]));
  const say = (limit: string, ids: readonly string[], proof: string) => out.push({ limit, ids: [...new Set(ids)].sort(), proof });
  for (const f of problem.freedoms) {
    if (solids.get(f.object)!.locked) say(`freedom:${f.object}`, [f.object], `${f.object} is locked and also listed as movable`);
  }
  const bare: RouteScene = { ...scene, solids: scene.solids.filter((s) => !free.has(s.id)) };
  for (const l of problem.limits) {
    if (l.kind === 'zone') {
      const s = solids.get(l.object)!;
      if (!free.has(l.object) && !within(containment(s.outline, l.zone))) say(l.id, [l.object], `${l.object} cannot move and is not inside the zone`);
      else if ([0, 1].some((k) => size(s.outline, k as 0 | 1) > size(l.zone, k as 0 | 1) + 1e-9)) say(l.id, [l.object], `${l.object} is larger than the zone`);
    } else if (l.kind === 'separation') {
      const [a, b] = l.objects.map((id) => solids.get(id)!) as [typeof scene.solids[number], typeof scene.solids[number]], moving = [a, b].filter((s) => free.has(s.id));
      if (!moving.length) { const g = polygonGap(a.outline, b.outline); if (g < l.minM - 1e-9) say(l.id, l.objects, `neither can move and they are ${g} m apart, ${l.minM} m needed`); }
      else if (moving.length === 1) {
        const m = moving[0]!, other = m === a ? b : a, zone = free.get(m.id)!.zone;
        // The object may also stay where it is, which can be outside its zone.
        const reach = Math.max(polygonGap(a.outline, b.outline), ...zone.map((v) => pointDistance(v, other.outline)));
        if (isConvex(other.outline) && reach < l.minM - 1e-9) say(l.id, l.objects, `no place in the zone is more than ${reach} m away, ${l.minM} m needed`);
      }
    } else if (l.kind !== 'visible' || !free.has(l.target.id)) {
      const r = l.kind === 'passage' ? wayClearance(bare, l.from, l.to, l.footprint) : l.kind === 'route' ? routeClearance(bare, findRouteById(bare, l.routeId).points, l.footprint) : visibility(bare, { eye: l.eye, target: l.target });
      if (r.answer === 'no' || r.answer === 'partial') say(l.id, r.witnesses.flatMap((w) => w.ids), `${r.answer === 'no' ? 'not met' : 'met only in part'} with every movable object taken away: ${r.witnesses[0]?.detail ?? ''}`);
    }
  }
  return out;
}
