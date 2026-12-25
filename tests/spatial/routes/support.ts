import type { P2, P3 } from '../../../src/spatial/geometry/exact.ts';
import { SCENE_SCHEMA, type Footprint, type Portal, type RouteScene, type Solid } from '../../../src/spatial/routes/index.ts';
import type { SpatialPlan } from '../../../src/spatial/routes/index.ts';

export const rect = (x0: number, z0: number, x1: number, z1: number): P2[] => [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
export const solid = (id: string, outline: readonly P2[], over: Partial<Solid> = {}): Solid => ({ id, role: 'object', outline, base: 0, top: 3, opaque: true, locked: false, ...over });
export const portal = (id: string, a: P2, b: P2, over: Partial<Portal> = {}): Portal => ({ id, rooms: ['L', 'R'], jambs: [a, b], provenance: 'measured', ...over });
/** Two 4 m square rooms side by side, sharing the line x = 4. */
export const pair = (over: Partial<RouteScene> = {}): RouteScene => ({
  schema: SCENE_SCHEMA, id: 'pair', revision: 3, units: 'm', scaleSource: 'measured',
  rooms: [{ id: 'L', outline: rect(0, 0, 4, 4) }, { id: 'R', outline: rect(4, 0, 8, 4) }],
  solids: [], portals: [], routes: [], ...over,
});
/** A door of this width centred on z = 2. */
export const door = (width: number, over: Partial<Portal> = {}) => portal('door', [4, 2 - width / 2], [4, 2 + width / 2], over);
export const body = (over: Partial<Footprint> = {}): Footprint => ({ diameterM: 0.9, marginM: 0, heightM: 1.8, ...over });
export const FROM: P2 = [1, 2], TO: P2 = [7, 2];

/** Turn about the vertical through the origin, then move. */
export function moved(s: RouteScene, deg: number, by: P2): { scene: RouteScene; at: (p: P2) => P2; at3: (p: P3) => P3 } {
  const c = Math.cos((deg * Math.PI) / 180), n = Math.sin((deg * Math.PI) / 180);
  const at = (p: P2): P2 => [c * p[0] - n * p[1] + by[0], n * p[0] + c * p[1] + by[1]], ring = (r: readonly P2[]) => r.map(at);
  return {
    at, at3: ([x, y, z]) => { const [u, w] = at([x, z]); return [u, y, w]; },
    scene: {
      ...s, rooms: s.rooms.map((r) => ({ ...r, outline: ring(r.outline) })), solids: s.solids.map((o) => ({ ...o, outline: ring(o.outline) })),
      portals: s.portals.map((p) => ({ ...p, jambs: [at(p.jambs[0]), at(p.jambs[1])] as const })), routes: s.routes.map((r) => ({ ...r, points: ring(r.points) })),
    },
  };
}

const ring = (x0: number, z0: number, x1: number, z1: number) => rect(x0, z0, x1, z1).map(([x, z]) => ({ x, z }));
/** The product's public three-room case, restated. Its digest is checked against the one the product publishes. */
export const PLAN_SHA256 = '775e96226b1a0123773ccc7a9bfe55eed1f3b00f6aabab9e3bea98e7c70d78ce';
export const threeRoomPlan = () => ({
  schema: 'scenographist.spatial-heldout/v0', id: 'heldout-416-three-room', familyId: 'heldout-fam-416-three-room', inputRevision: 7,
  units: 'm', scaleSource: 'authored', toleranceM: 0.001, minClearWidthM: 0.9,
  rooms: [{ id: 'A', outline: ring(0, 0, 6, 6) }, { id: 'B', outline: ring(6, 0, 12, 6) }, { id: 'C', outline: ring(0, 6, 12, 10) }, { id: 'D', outline: ring(12, 6, 16, 10) }],
  walls: [
    { id: 'w-ab-s', rooms: ['A', 'B'], outline: ring(5.9, 0, 6.1, 2.5) }, { id: 'w-ab-n', rooms: ['A', 'B'], outline: ring(5.9, 3.5, 6.1, 6) },
    { id: 'w-ac-w', rooms: ['A', 'C'], outline: ring(0, 5.9, 1.6, 6.1) }, { id: 'w-ac-e', rooms: ['A', 'C'], outline: ring(2.2, 5.9, 6, 6.1) },
    { id: 'w-bc-1', rooms: ['B', 'C'], outline: ring(6, 5.9, 6.6, 6.1) }, { id: 'w-bc-2', rooms: ['B', 'C'], outline: ring(7.6, 5.9, 9.4, 6.1) },
    { id: 'w-bc-3', rooms: ['B', 'C'], outline: ring(10.6, 5.9, 12, 6.1) }, { id: 'w-cd', rooms: ['C', 'D'], outline: ring(11.9, 6, 12.1, 10) },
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
}) as unknown as SpatialPlan & { objects: { id: string; centre: { x: number; z: number }; size: [number, number]; locked: boolean }[] };
