/**
 * What is known about a CAD or BIM file after someone read it, and what it is
 * graded on. A matching volume is one line of the grade, never the grade.
 */
import type { P3 } from '../../spatial/geometry/exact.ts';

/** exact-solid: faces are true surfaces. swept: a profile and a path. mesh: triangles, whatever they approximate. */
export type ShapeForm = 'exact-solid' | 'swept' | 'mesh' | 'none';
export interface Shape {
  readonly form: ShapeForm;
  /** Net of openings that are related to the part. Null when it may not be claimed. */
  readonly volumeM3: number | null;
  /** Why the shape does not bound a solid, or null when it does. */
  readonly defect: string | null;
  /** Corner points in world metres, scene or file frame as the record says. */
  readonly corners: readonly P3[];
  readonly faces: { readonly planar: number; readonly curved: number };
}
export interface CadPart {
  /** GlobalId, occurrence id or the like. Empty when the file gives none. */
  readonly id: string;
  readonly name: string;
  /** The class the file states, for example IFCWALL. Null when the format has none. */
  readonly className: string | null;
  readonly shape: Shape;
}
export interface Site { readonly crs: string; readonly east: number; readonly north: number; readonly elevation: number; readonly rotationDeg: number; readonly scale: number }
export interface Healing {
  /** Furthest any vertex or edge was moved by the repair. */
  readonly maxShiftM: number;
  readonly before: { readonly solids: number; readonly faces: number };
  readonly after: { readonly solids: number; readonly faces: number };
}
export interface CadRecord {
  /** What produced this record. `mode` says whether it ran here or was read from a stored run. */
  readonly reader: { readonly name: string; readonly version: string; readonly mode: 'ran-here' | 'stored-record' };
  readonly inputSha256: string | null;
  /** The length unit the file declares. */
  readonly declaredUnit: 'm' | 'mm' | null;
  readonly parts: readonly CadPart[];
  /** Part ids: this host is cut by this opening. */
  readonly voids: readonly { readonly host: string; readonly opening: string }[];
  readonly parents: readonly { readonly child: string; readonly parent: string }[];
  readonly site: Site | null;
  readonly healing: Healing | null;
  /** Anything in the file the reader could not interpret. */
  readonly problems: readonly string[];
}

export interface ExpectedPart {
  readonly id: string;
  readonly name: string;
  readonly className?: string;
  /** exact: a mesh does not satisfy this, however fine it is. */
  readonly solid: 'exact' | 'any-closed';
  readonly volumeM3: number;
  readonly corners?: readonly P3[];
  readonly curvedFaces?: number;
}
export interface Expectation {
  readonly parts: readonly ExpectedPart[];
  readonly voids: CadRecord['voids'];
  readonly parents: CadRecord['parents'];
  readonly site: Site | null;
  readonly tolerance: { readonly lengthM: number; readonly volumeRel: number; readonly angleDeg: number };
  /** The largest repair that still counts as the same shape. */
  readonly healingLimitM: number;
}

export const ASPECTS = ['reading', 'identity', 'names', 'classes', 'solids', 'volume', 'placement', 'openings', 'hierarchy', 'site', 'healing'] as const;
export type Aspect = (typeof ASPECTS)[number];
export interface AspectGrade { readonly status: 'pass' | 'fail' | 'not-checked'; readonly findings: readonly string[] }
export interface CadGrade {
  readonly aspects: Readonly<Record<Aspect, AspectGrade>>;
  /** full: every checked aspect passes. partial: something usable, something lost. none: no part survived as a solid. */
  readonly fidelity: 'full' | 'partial' | 'none';
  /** Said every time, because a grade cannot supply them. */
  readonly notEstablished: readonly ['receiving application accepts the file', 'an engineer approves it', 'fit for fabrication'];
}
