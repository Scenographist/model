/** Reads the product's spatial plan (scenographist.spatial-heldout/v0) as a route scene. Nothing is added that the plan does not say. */
import type { P2 } from '../geometry/exact.ts';
import { pointSegmentDistance } from '../geometry/polygon.ts';
import { RouteError, SCENE_SCHEMA, type Provenance, type RouteScene } from './contract.ts';

interface Pt { readonly x: number; readonly z: number }
export interface SpatialPlan {
  readonly schema: string;
  readonly id: string;
  readonly inputRevision: number;
  readonly units: 'm' | null;
  readonly scaleSource: Provenance;
  readonly rooms: readonly { readonly id: string; readonly outline: readonly Pt[] }[];
  readonly walls: readonly { readonly id: string; readonly outline: readonly Pt[] }[];
  readonly openings: readonly { readonly id: string; readonly rooms: readonly [string, string]; readonly flank: readonly [string, string]; readonly centre: Pt; readonly provenance: Provenance }[];
  readonly objects: readonly { readonly id: string; readonly centre: Pt; readonly size: readonly [number, number]; readonly locked: boolean }[];
  readonly route: { readonly id: string; readonly stops: readonly { readonly id: string; readonly at: Pt }[] };
}
const pt = (p: Pt): P2 => [p.x, p.z];
function nearest(p: P2, ring: readonly P2[]): P2 {
  let best: P2 = ring[0]!, d = Infinity;
  ring.forEach((a, i) => {
    const b = ring[(i + 1) % ring.length]!, l2 = (b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2, t = Math.min(1, Math.max(0, ((p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1])) / l2));
    const e = pointSegmentDistance(p, a, b);
    if (e < d) { d = e; best = [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]; }
  });
  return best;
}
/**
 * The plan is flat. Walls and objects stand on the floor, which is what a floor
 * plan draws, and their tops are unknown, so sight past them is unknown too.
 * Jambs are the points of the two flanking walls nearest the opening's centre.
 */
export function fromSpatialPlan(p: SpatialPlan): RouteScene {
  if (p.schema !== 'scenographist.spatial-heldout/v0') throw new RouteError('MALFORMED_SCENE', `schema ${p.schema}`);
  const wall = (id: string) => {
    const w = p.walls.find((x) => x.id === id);
    if (!w) throw new RouteError('UNKNOWN_REFERENCE', `no wall ${id}`);
    return w.outline.map(pt);
  };
  const solid = { base: 0, top: null, opaque: true } as const;
  return {
    schema: SCENE_SCHEMA, id: p.id, revision: p.inputRevision, units: p.units, scaleSource: p.scaleSource,
    rooms: p.rooms.map((r) => ({ id: r.id, outline: r.outline.map(pt) })),
    solids: [
      ...p.walls.map((w) => ({ ...solid, id: w.id, role: 'wall' as const, outline: w.outline.map(pt), locked: true })),
      ...p.objects.map((o) => {
        const { x, z } = o.centre, w = o.size[0] / 2, d = o.size[1] / 2;
        return { ...solid, id: o.id, role: 'object' as const, outline: [[x - w, z - d], [x + w, z - d], [x + w, z + d], [x - w, z + d]] as P2[], locked: o.locked };
      }),
    ],
    portals: p.openings.map((o) => ({ id: o.id, rooms: o.rooms, jambs: [nearest(pt(o.centre), wall(o.flank[0])), nearest(pt(o.centre), wall(o.flank[1]))] as const, provenance: o.provenance })),
    routes: [{ id: p.route.id, name: p.route.id, points: p.route.stops.map((s) => pt(s.at)) }],
  };
}
