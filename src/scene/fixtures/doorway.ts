/**
 * The product's three-room doorway case (evals/spatial/doorway-fixture.ts),
 * its conflict and no-scale variants, and a canonical Scene derived from it.
 *
 * The product calls these "held-out", but both plans and answers are public
 * there. Here they are public smoke cases. The plan is restated below and
 * checked against the planDigest the product publishes, so a transcription
 * slip cannot pass unnoticed.
 */
import { object, size, v3, type PlanPoint, type Scene, type SceneObject, type SpatialPlan } from './scene-type.ts';

/** `planDigest` values published in the product fixture. */
export const PRODUCT_PLAN_DIGESTS = Object.freeze({
  'heldout-416-three-room': '775e96226b1a0123773ccc7a9bfe55eed1f3b00f6aabab9e3bea98e7c70d78ce',
  'heldout-416-no-scale': '3f2fb898ed57a00c9235c05d3739277256b39a5abf211c2849ac18e87c772481',
  'heldout-416-conflict': '6751a651d3ea81cc64614d25a30db0a02f291d73cbd47c1ccc1ba82b8826e554',
});

const rect = (x0: number, z0: number, x1: number, z1: number): PlanPoint[] => [{ x: x0, z: z0 }, { x: x1, z: z0 }, { x: x1, z: z1 }, { x: x0, z: z1 }];

export const threeRoomPlan = (): SpatialPlan => ({
  schema: 'scenographist.spatial-heldout/v0', id: 'heldout-416-three-room', familyId: 'heldout-fam-416-three-room', inputRevision: 7,
  units: 'm', scaleSource: 'authored', toleranceM: 0.001, minClearWidthM: 0.9,
  rooms: [
    { id: 'A', outline: rect(0, 0, 6, 6) }, { id: 'B', outline: rect(6, 0, 12, 6) },
    { id: 'C', outline: rect(0, 6, 12, 10) }, { id: 'D', outline: rect(12, 6, 16, 10) },
  ],
  walls: [
    { id: 'w-ab-s', rooms: ['A', 'B'], outline: rect(5.9, 0, 6.1, 2.5) }, { id: 'w-ab-n', rooms: ['A', 'B'], outline: rect(5.9, 3.5, 6.1, 6) },
    { id: 'w-ac-w', rooms: ['A', 'C'], outline: rect(0, 5.9, 1.6, 6.1) }, { id: 'w-ac-e', rooms: ['A', 'C'], outline: rect(2.2, 5.9, 6, 6.1) },
    { id: 'w-bc-1', rooms: ['B', 'C'], outline: rect(6, 5.9, 6.6, 6.1) }, { id: 'w-bc-2', rooms: ['B', 'C'], outline: rect(7.6, 5.9, 9.4, 6.1) },
    { id: 'w-bc-3', rooms: ['B', 'C'], outline: rect(10.6, 5.9, 12, 6.1) }, { id: 'w-cd', rooms: ['C', 'D'], outline: rect(11.9, 6, 12.1, 10) },
  ],
  openings: [
    { id: 'op-ab', rooms: ['A', 'B'], flank: ['w-ab-s', 'w-ab-n'], centre: { x: 6, z: 3 }, provenance: 'measured' },
    { id: 'op-ac', rooms: ['A', 'C'], flank: ['w-ac-w', 'w-ac-e'], centre: { x: 1.9, z: 6 }, provenance: 'authored' },
    { id: 'op-bc2', rooms: ['B', 'C'], flank: ['w-bc-1', 'w-bc-2'], centre: { x: 7.1, z: 6 }, provenance: 'authored' },
    { id: 'op-bc', rooms: ['B', 'C'], flank: ['w-bc-2', 'w-bc-3'], centre: { x: 10, z: 6 }, provenance: 'authored' },
  ],
  objects: [
    { id: 'plinth', room: 'B', centre: { x: 10, z: 5.4 }, size: [0.8, 0.6], locked: false },
    { id: 'ex-locked', room: 'B', centre: { x: 8, z: 1 }, size: [0.6, 0.6], locked: true },
    { id: 'bench', room: 'C', centre: { x: 3, z: 8.8 }, size: [1.5, 0.5], locked: false },
  ],
  route: {
    id: 'r-main',
    stops: [{ id: 's1', room: 'A', at: { x: 3, z: 3 } }, { id: 's2', room: 'B', at: { x: 9, z: 3 } }, { id: 's3', room: 'C', at: { x: 6, z: 8 } }, { id: 's1-repeat', room: 'A', at: { x: 3, z: 3 } }],
    segments: [{ id: 'seg-1', from: 0, to: 1 }, { id: 'seg-2', from: 1, to: 2 }, { id: 'seg-3', from: 2, to: 3 }],
  },
  constraints: [{ id: 'c-min-width', kind: 'min-clear-width', target: null }, { id: 'c-locked-ex', kind: 'locked', target: 'ex-locked' }],
});
/** The same drawing with no scale. */
export const noScalePlan = (): SpatialPlan => ({ ...threeRoomPlan(), id: 'heldout-416-no-scale', units: null, scaleSource: 'unknown' });
/** A 1.3 m minimum: both ways out of the first room (1.0 m and 0.6 m) are too narrow. */
export const conflictPlan = (): SpatialPlan => ({ ...threeRoomPlan(), id: 'heldout-416-conflict', minClearWidthM: 1.3 });

export interface DerivedScene {
  scene: Scene;
  idMap: { source: string; id: string }[];
  losses: { at: string; reason: string }[];
}
export class MissingScale extends Error {
  constructor(plan: string) { super(`${plan} has no scale; a Scene is in metres, so none can be derived`); this.name = 'MissingScale'; }
}

/** Heights the plan does not have. Authored here and recorded as such. */
const HEIGHT = { wall: 3, plinth: 1, 'ex-locked': 1, bench: 0.45 } as const;
/** Plan corner (0, 0) to scene footprint centre: half of 16 x 10 m. */
const ORIGIN = { x: 8, z: 5 } as const;

/** Places the plan's walls and objects in a canonical Scene and lists everything that did not survive. */
export function sceneFromPlan(plan: SpatialPlan): DerivedScene {
  if (plan.units === null) throw new MissingScale(plan.id);
  const losses: DerivedScene['losses'] = [
    { at: 'rooms', reason: 'Scene has no room record; rooms A to D are not carried' },
    { at: 'openings', reason: 'each opening is the gap between two wall pieces; its own id has no Scene object' },
    { at: 'route', reason: 'stops and segments are not carried' },
    { at: 'constraints.c-min-width', reason: 'carried as a fixture requirement, not Scene data' },
    { at: 'heights', reason: 'the plan is flat; wall 3 m, plinth 1 m, ex-locked 1 m and bench 0.45 m are authored here' },
    { at: 'provenance', reason: 'op-ab is measured and the others authored; Scene keeps no per-gap provenance' },
  ];
  const box = (o: PlanPoint[]) => { const x = o.map((p) => p.x), z = o.map((p) => p.z); return { x0: Math.min(...x), x1: Math.max(...x), z0: Math.min(...z), z1: Math.max(...z) }; };
  // Two pieces overlap a neighbour by half a wall at a corner. The product refuses overlapping siblings, so the
  // overlap is cut from the end away from any opening. No clear width changes.
  const trim: Record<string, Partial<ReturnType<typeof box>>> = { 'w-ab-n': { z1: 5.9 }, 'w-cd': { z0: 6.1 } };
  const objects: SceneObject[] = [
    ...plan.walls.map((w) => {
      const b = { ...box(w.outline), ...trim[w.id] };
      if (trim[w.id]) losses.push({ at: w.id, reason: '0.1 m cut from the end that overlapped a neighbouring wall' });
      return object(w.id, 'wall', v3((b.x0 + b.x1) / 2 - ORIGIN.x, HEIGHT.wall / 2, (b.z0 + b.z1) / 2 - ORIGIN.z), size(b.x1 - b.x0, HEIGHT.wall, b.z1 - b.z0));
    }),
    ...plan.objects.map((o) => {
      const h = HEIGHT[o.id as keyof typeof HEIGHT] ?? 1;
      return object(o.id, 'box', v3(o.centre.x - ORIGIN.x, h / 2, o.centre.z - ORIGIN.z), size(o.size[0], h, o.size[1]), { group: 'props', locked: o.locked });
    }),
  ];
  return {
    scene: { id: 'fixture-exhibition', projectId: 'fixture-project', title: 'Three-room exhibition', discipline: 'interior', bounds: size(16, 3, 10), revision: plan.inputRevision, settings: {}, objects },
    idMap: objects.map((o) => ({ source: `${plan.id}#${o.id}`, id: o.id })),
    losses,
  };
}
