/**
 * What a route or sightline question takes and what its answer carries.
 *
 * Three claims are kept apart: rooms are connected, a body fits along a path,
 * and a target can be seen. None of them is an accessibility, safety or
 * comfort judgement, and every report says so.
 *
 * Plan points are [x, z] in the scene's horizontal plane; heights are y.
 */
import { digestJson } from '../../core/digest.ts';
import { Refusal } from '../../core/refusal.ts';
import { checkCoordinates } from '../geometry/contract.ts';
import type { P2, P3 } from '../geometry/exact.ts';
import { pointSegmentDistance, requireSimple, type Polygon } from '../geometry/polygon.ts';

export const SCENE_SCHEMA = 'sceno.model.route-scene/v1';
export const REPORT_SCHEMA = 'sceno.model.spatial-witness/v1';

export type Provenance = 'measured' | 'authored' | 'unknown';
export interface Solid {
  readonly id: string;
  readonly role: 'wall' | 'object';
  readonly outline: Polygon;
  /** Heights above the floor. null means not known, which is not the same as 0. */
  readonly base: number | null;
  readonly top: number | null;
  /** false for glass and gauze; null when not known. */
  readonly opaque: boolean | null;
  readonly locked: boolean;
}
export interface Portal {
  readonly id: string;
  readonly rooms: readonly [string, string];
  /** The two sides of the clear opening, on the boundary both rooms share. */
  readonly jambs: readonly [P2, P2];
  readonly provenance: Provenance;
}
export interface RouteScene {
  readonly schema: typeof SCENE_SCHEMA;
  readonly id: string;
  readonly revision: number;
  /** null: drawn without a scale, so nothing in it can be measured. */
  readonly units: 'm' | 'mm' | null;
  readonly scaleSource: Provenance;
  readonly rooms: readonly { readonly id: string; readonly outline: Polygon }[];
  readonly solids: readonly Solid[];
  readonly portals: readonly Portal[];
  readonly routes: readonly { readonly id: string; readonly name: string; readonly points: readonly P2[] }[];
}

/** The moving body: an upright cylinder. A cart that must turn is not covered. */
export interface Footprint {
  readonly diameterM: number;
  /** Extra clearance required on every side. */
  readonly marginM: number;
  /** null: unknown, so nothing is assumed to pass overhead. */
  readonly heightM: number | null;
}

export type Answer = 'yes' | 'no' | 'partial' | 'unknown';
export type Claim = 'connectivity' | 'clearance' | 'visibility' | 'framing';
export type UnknownCode =
  | 'MISSING_SCALE' | 'STALE_REVISION' | 'UNMEASURED_PORTAL' | 'UNKNOWN_HEIGHT' | 'UNKNOWN_OPACITY' | 'MISSING_TARGET'
  | 'FLUSH_CONTACT' | 'GRAZING_RAY' | 'SEARCH_EXHAUSTED';
export interface Unknown { readonly code: UnknownCode; readonly subject: string; readonly detail: string }

/** Where the answer comes from: something a person can go and look at. */
export interface Witness {
  readonly kind: 'bottleneck' | 'blocker' | 'portal' | 'occluder' | 'missing-link';
  readonly ids: readonly string[];
  /** Plan point, or a point in space for an occluder. */
  readonly at: P2 | P3 | null;
  /** Free distance beyond the body at that point; negative is an overlap. */
  readonly clearanceM: number | null;
  readonly detail: string;
}
export interface ClaimResult {
  readonly claim: Claim;
  readonly answer: Answer;
  readonly witnesses: readonly Witness[];
  readonly unknowns: readonly Unknown[];
  readonly assumptions: readonly string[];
}
/** The judgements this module never makes, stated in every report. */
export const NOT_ASSESSED = Object.freeze({
  accessibility: 'not assessed', egress: 'not assessed', crowdBehaviour: 'not assessed', visitorExperience: 'not assessed',
} as const);

export type RouteErrorCode = 'MALFORMED_SCENE' | 'DUPLICATE_ID' | 'UNKNOWN_REFERENCE' | 'AMBIGUOUS_NAME' | 'MALFORMED_REQUEST';
export class RouteError extends Refusal {
  declare readonly code: RouteErrorCode;
  constructor(code: RouteErrorCode, message: string) {
    super(code, message);
    this.name = 'RouteError';
  }
}

/** Contact band: distances closer than this to a limit are contact, not a decision. */
export const CONTACT_M = 1e-9;
/** How far a jamb may sit from the room boundary it opens. */
const ON_BOUNDARY_M = 1e-6;

/**
 * Check a scene and convert it to metres. A scene without a scale comes back
 * as null: its numbers are drawing units, and no distance may be read off them.
 */
export function measured(scene: RouteScene): RouteScene | null {
  if (scene.schema !== SCENE_SCHEMA) throw new RouteError('MALFORMED_SCENE', `schema ${String(scene.schema)}`);
  if (!Number.isInteger(scene.revision) || scene.revision < 0) throw new RouteError('MALFORMED_SCENE', 'revision must be a whole number');
  const ids = new Set<string>();
  for (const { id } of [...scene.rooms, ...scene.solids, ...scene.portals, ...scene.routes]) {
    if (!id || ids.has(id)) throw new RouteError('DUPLICATE_ID', `"${id}"`);
    ids.add(id);
  }
  const rooms = new Map(scene.rooms.map((r) => [r.id, r]));
  for (const p of scene.portals) {
    if (p.rooms[0] === p.rooms[1]) throw new RouteError('MALFORMED_SCENE', `${p.id} joins a room to itself`);
    for (const r of p.rooms) if (!rooms.has(r)) throw new RouteError('UNKNOWN_REFERENCE', `${p.id} opens onto ${r}`);
  }
  for (const s of scene.solids) {
    for (const h of [s.base, s.top]) if (h !== null && !Number.isFinite(h)) throw new RouteError('MALFORMED_SCENE', `${s.id} has a height that is not a number`);
    if (s.base !== null && s.top !== null && s.base >= s.top) throw new RouteError('MALFORMED_SCENE', `${s.id} has no height`);
  }
  if (scene.units === null || scene.scaleSource === 'unknown') return null;
  if (scene.units !== 'm' && scene.units !== 'mm') throw new RouteError('MALFORMED_SCENE', `unit ${String(scene.units)}`);
  const k = scene.units === 'mm' ? 1000 : 1, len = (x: number) => x / k, pt = (p: P2): P2 => [len(p[0]), len(p[1])];
  const out: RouteScene = {
    ...scene, units: 'm',
    rooms: scene.rooms.map((r) => ({ ...r, outline: r.outline.map(pt) })),
    solids: scene.solids.map((s) => ({ ...s, outline: s.outline.map(pt), base: s.base === null ? null : len(s.base), top: s.top === null ? null : len(s.top) })),
    portals: scene.portals.map((p) => ({ ...p, jambs: [pt(p.jambs[0]), pt(p.jambs[1])] as const })),
    routes: scene.routes.map((r) => ({ ...r, points: r.points.map(pt) })),
  };
  for (const s of [...out.rooms, ...out.solids]) {
    checkCoordinates(s.outline);
    requireSimple(s.outline, s.id);
  }
  for (const p of out.portals)
    for (const r of p.rooms) {
      const o = out.rooms.find((x) => x.id === r)!.outline;
      // Both jambs on one edge: an opening does not go round a corner.
      if (!o.some((a, i) => p.jambs.every((j) => pointSegmentDistance(j, a, o[(i + 1) % o.length]!) <= ON_BOUNDARY_M)))
        throw new RouteError('MALFORMED_SCENE', `${p.id} is not on one edge of ${r}`);
    }
  return out;
}

export function checkFootprint(f: Footprint): Footprint {
  if (!(Number.isFinite(f.diameterM) && f.diameterM > 0 && Number.isFinite(f.marginM) && f.marginM >= 0 && (f.heightM === null || (Number.isFinite(f.heightM) && f.heightM > 0))))
    throw new RouteError('MALFORMED_REQUEST', 'a footprint needs a positive diameter, a margin of zero or more, and a positive or unknown height');
  return f;
}

/** Look a route up by id. Two routes may share a name, so a name is only accepted when it is unique. */
export function findRouteById(scene: RouteScene, id: string) {
  const byId = scene.routes.find((r) => r.id === id);
  if (byId) return byId;
  const named = scene.routes.filter((r) => r.name === id);
  if (named.length > 1) throw new RouteError('AMBIGUOUS_NAME', `"${id}" names ${named.map((r) => r.id).join(', ')}`);
  throw new RouteError('UNKNOWN_REFERENCE', `no route has the id "${id}"`);
}

export const digest = digestJson;
