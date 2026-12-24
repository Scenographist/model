/**
 * The part of the product's canonical Scene (shared/scene.ts at the pinned
 * SHA) that the fixtures use. Right-handed, Y up, metres, degrees. A position
 * is the centre of the object's box; the origin is the footprint centre on the
 * floor. Issue #8 owns the full adapter; this is only a structural type.
 */
export interface Vec3 { x: number; y: number; z: number }
export interface Size { width: number; depth: number; height: number }
export type Discipline = 'stage' | 'film' | 'game' | 'architecture' | 'interior';
export interface SceneObject {
  id: string;
  parentId: string | null;
  name: string;
  group: 'set' | 'props' | 'people' | 'lights' | 'cameras' | 'world';
  role: string;
  kind: string;
  params: Record<string, unknown>;
  position: Vec3;
  size: Size;
  rotation: Vec3;
  status: 'blockout' | 'draft' | 'final';
  asset: string | null;
  material: string | null;
  notes: string | null;
  visible: boolean;
  locked: boolean;
  provenance: 'exact' | 'visual only';
}
export interface Scene {
  id: string;
  projectId: string;
  title: string;
  discipline: Discipline;
  bounds: Size;
  revision: number;
  settings: Record<string, unknown>;
  objects: SceneObject[];
}

export const v3 = (x: number, y: number, z: number): Vec3 => ({ x, y, z });
export const size = (width: number, height: number, depth: number): Size => ({ width, depth, height });

/** An authored object with every field the product requires. */
export function object(id: string, kind: string, position: Vec3, s: Size, over: Partial<SceneObject> = {}): SceneObject {
  return {
    id, parentId: null, name: id, group: 'set', role: '', kind, params: {}, position, size: s, rotation: v3(0, 0, 0),
    status: 'blockout', asset: null, material: null, notes: null, visible: true, locked: false, provenance: 'exact', ...over,
  };
}

/** The product's held-out spatial plan (shared/spatial-eval/contract.ts). */
export interface PlanPoint { x: number; z: number }
export interface SpatialPlan {
  schema: 'scenographist.spatial-heldout/v0';
  id: string;
  familyId: string;
  inputRevision: number;
  units: 'm' | null;
  scaleSource: 'measured' | 'authored' | 'unknown';
  toleranceM: number;
  minClearWidthM: number;
  rooms: { id: string; outline: PlanPoint[] }[];
  walls: { id: string; rooms: [string, string]; outline: PlanPoint[] }[];
  openings: { id: string; rooms: [string, string]; flank: [string, string]; centre: PlanPoint; provenance: 'measured' | 'authored' | 'unknown' }[];
  objects: { id: string; room: string; centre: PlanPoint; size: [number, number]; locked: boolean }[];
  route: { id: string; stops: { id: string; room: string; at: PlanPoint }[]; segments: { id: string; from: number; to: number }[] };
  constraints: { id: string; kind: 'min-clear-width' | 'locked'; target: string | null }[];
}
