/**
 * What a pinhole camera frames. Being framed is not being visible: something
 * may stand in between, and visibility.ts answers that.
 *
 * The camera looks along its local -z with +y up. A point (x, y, -d) is framed
 * when |x| ≤ d·w/2f and |y| ≤ d·h/2f.
 */
import { checkCoordinates } from '../geometry/contract.ts';
import type { P3 } from '../geometry/exact.ts';
import { rotationXYZ, transform, transpose } from '../geometry/frames.ts';
import { CONTACT_M, RouteError, type ClaimResult, type Unknown } from './contract.ts';

export interface Camera {
  readonly id: string;
  readonly position: P3;
  /** Degrees about x, then y, then z. */
  readonly rotation: P3;
  /** The part of the sensor in use, after any crop. */
  readonly gateMm: readonly [number, number];
  readonly focalMm: number;
}
export const frameSize = (c: Camera, distanceM: number): readonly [number, number] => [(c.gateMm[0] / c.focalMm) * distanceM, (c.gateMm[1] / c.focalMm) * distanceM];
export function framing(c: Camera, target: { readonly id: string; readonly points: readonly P3[] }): ClaimResult {
  if (!(c.gateMm.every((x) => Number.isFinite(x) && x > 0) && Number.isFinite(c.focalMm) && c.focalMm > 0)) throw new RouteError('MALFORMED_REQUEST', `${c.id} needs a positive gate and focal length in millimetres`);
  const base = { claim: 'framing' as const, assumptions: ['Pinhole projection: no distortion, breathing or focus.', 'Occlusion is a separate claim.'] };
  if (!target.points.length) return { ...base, answer: 'unknown', witnesses: [], unknowns: [{ code: 'MISSING_TARGET', subject: target.id, detail: 'no target points were given' }] };
  checkCoordinates([c.position, ...target.points]);
  const inverse = transpose(rotationXYZ(c.rotation)), edge: Unknown[] = [], out: P3[] = [];
  let framed = 0;
  for (const p of target.points) {
    const l = transform(inverse, p.map((v, i) => v - c.position[i]!) as unknown as P3), d = -l[2], [w, h] = frameSize(c, d);
    const spare = d <= 0 ? -Infinity : Math.min(w / 2 - Math.abs(l[0]), h / 2 - Math.abs(l[1]));
    if (Math.abs(spare) <= CONTACT_M) edge.push({ code: 'FLUSH_CONTACT', subject: target.id, detail: 'a point lies on the edge of the frame' });
    else if (spare > 0) framed++;
    else out.push(p);
  }
  const n = target.points.length;
  return {
    ...base, answer: framed === n ? 'yes' : out.length === n ? 'no' : framed && out.length ? 'partial' : 'unknown', unknowns: edge.slice(0, 1),
    witnesses: out.map((at) => ({ kind: 'blocker', ids: [c.id, target.id], at, clearanceM: null, detail: 'outside the frame' })),
  };
}
