/** One question in, one report out: separate claims, each with its own witnesses and unknowns. */
import { checkCoordinates } from '../geometry/contract.ts';
import type { P2 } from '../geometry/exact.ts';
import { routeClearance, wayClearance } from './clearance.ts';
import { NOT_ASSESSED, REPORT_SCHEMA, RouteError, checkFootprint, digest, findRouteById, measured, type Claim, type ClaimResult, type Footprint, type RouteScene, type UnknownCode } from './contract.ts';
import { framing, type Camera } from './framing.ts';
import { connectivity } from './graph.ts';
import { visibility, type Sight } from './visibility.ts';

export interface Question {
  /** The revision the asker is looking at. */
  readonly revision: number;
  /** Any way between two points, or one drawn route by id. Points use the scene's own unit. */
  readonly travel?: ({ readonly from: P2; readonly to: P2 } | { readonly routeId: string }) & { readonly footprint: Footprint };
  /** Metres. Use null for the y coordinate when the observer height is unknown. */
  readonly sight?: Pick<Sight, 'target'> & { readonly eye: readonly [x: number, y: number | null, z: number] };
  readonly camera?: Camera;
}
export interface SpatialReport {
  readonly schema: typeof REPORT_SCHEMA;
  readonly sceneId: string;
  readonly sceneRevision: number;
  readonly sceneSha256: string;
  readonly questionSha256: string;
  readonly claims: readonly ClaimResult[];
  /** The path swept for a positive clearance answer, in metres. */
  readonly path: readonly P2[] | null;
  readonly notAssessed: typeof NOT_ASSESSED;
}

export function assess(scene: RouteScene, q: Question): SpatialReport {
  if (!q.travel && !q.sight) throw new RouteError('MALFORMED_REQUEST', 'nothing was asked');
  if (q.camera && !q.sight) throw new RouteError('MALFORMED_REQUEST', 'a camera needs a target');
  const wanted: Claim[] = [...(q.travel ? ['connectivity', 'clearance'] as const : []), ...(q.sight ? ['visibility'] as const : []), ...(q.camera ? ['framing'] as const : [])];
  const m = measured(scene);
  const abstain = (code: UnknownCode, subject: string, detail: string) => wanted.map((claim): ClaimResult => ({ claim, answer: 'unknown', witnesses: [], unknowns: [{ code, subject, detail }], assumptions: [] }));
  let claims: ClaimResult[], path: readonly P2[] | null = null;
  if (q.revision !== scene.revision) claims = abstain('STALE_REVISION', scene.id, `asked about revision ${q.revision}, the scene is at ${scene.revision}`);
  else if (!m) claims = abstain('MISSING_SCALE', scene.id, 'the drawing has no scale, so no distance can be read off it');
  else {
    claims = [];
    if (q.travel) {
      const t = q.travel, f = checkFootprint(t.footprint);
      if ('routeId' in t) {
        const { points } = findRouteById(m, t.routeId);
        if (points.length < 2) throw new RouteError('MALFORMED_SCENE', `${t.routeId} has fewer than two points`);
        claims.push(connectivity(m, points[0]!, points.at(-1)!), routeClearance(m, points, f));
      } else {
        const k = scene.units === 'mm' ? 1000 : 1, at = (p: P2): P2 => [p[0] / k, p[1] / k];
        const { path: found, ...way } = wayClearance(m, at(t.from), at(t.to), f);
        claims.push(connectivity(m, at(t.from), at(t.to)), way);
        path = found;
      }
    }
    if (q.sight) {
      const { eye: [x, y, z], target } = q.sight;
      if (y === null) {
        checkCoordinates([[x, z], ...target.points]);
        claims.push({
          claim: 'visibility', answer: 'unknown', witnesses: [], assumptions: [],
          unknowns: [{ code: 'UNKNOWN_HEIGHT', subject: 'observer', detail: 'the observer height was not supplied' }],
        });
      } else {
        claims.push(visibility(m, { eye: [x, y, z], target }));
      }
    }
    if (q.camera && q.sight) claims.push(framing(q.camera, q.sight.target));
  }
  return { schema: REPORT_SCHEMA, sceneId: scene.id, sceneRevision: scene.revision, sceneSha256: digest(scene), questionSha256: digest(q), claims, path, notAssessed: NOT_ASSESSED };
}
