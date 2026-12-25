/**
 * Drafts of the scene contract's types (src/scene/contract/types.ts, #8), which
 * the fixtures build and mutate before anything reads them. There is no second
 * definition: a field added there is missing here until a fixture sets it.
 */
import type * as contract from '../contract/types.ts';

type Draft<T> = T extends (infer U)[] | readonly (infer U)[] ? Draft<U>[] : T extends object ? { -readonly [K in keyof T]: Draft<T[K]> } : T;
export type Vec3 = Draft<contract.Vec3>;
export type Size = Draft<contract.Size>;
export type SceneObject = Draft<contract.SceneObject>;
export type Scene = Draft<contract.Scene>;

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
