/**
 * The candidate interface and the case runner.
 *
 * A candidate is any implementation under test: the pinned product, or a
 * library being evaluated. It implements the operations it has and leaves out
 * the rest, which are then reported 'unsupported' instead of being guessed.
 * Expected values come with the cases, never from a candidate.
 */
import { GeometryError, judge, type Case, type Observation, type Outcome, type Source, type Value } from './contract.ts';
import type { P2, P3 } from './exact.ts';
import type { Mesh } from './mesh.ts';
import type { Polygon } from './polygon.ts';

/** An oriented box: full size along local x, y, z and scene rotation in degrees (X, then Y, then Z). */
export interface PlacedBox { readonly centre: P3; readonly size: P3; readonly rotation: P3 }

export interface Operations {
  'polygon.area': (p: Polygon) => number;
  'polygon.valid': (p: Polygon) => boolean;
  /** Boundary counts as contained. */
  'polygon.contains': (point: P2, p: Polygon) => boolean;
  /** Touching counts as intersecting. */
  'polygon.intersects': (a: Polygon, b: Polygon) => boolean;
  'polygon.intersectionArea': (a: Polygon, b: Polygon) => number;
  'polygon.distance': (a: Polygon, b: Polygon) => number;
  'segment.relation': (a: P2, b: P2, c: P2, d: P2) => 'disjoint' | 'touch' | 'overlap' | 'crossing';
  /** Smallest distance from a polyline to any obstacle; 0 when it meets one. */
  'path.clearance': (path: readonly P2[], obstacles: readonly Polygon[]) => number;
  'rotation.apply': (deg: P3, v: P3) => P3;
  'box.aabb': (b: PlacedBox) => { min: P3; max: P3 };
  'aabb.overlapVolume': (a: { min: P3; max: P3 }, b: { min: P3; max: P3 }) => number;
  /** Fraction of the segment at which it enters the box, or −1 when it misses. */
  'segment.boxEntry': (from: P3, to: P3, b: PlacedBox) => number;
  'mesh.volume': (m: Mesh) => number;
  'mesh.watertight': (m: Mesh) => boolean;
  'mesh.genus': (m: Mesh) => number;
  'mesh.unionVolume': (a: Mesh, b: Mesh) => number;
  'mesh.intersectionVolume': (a: Mesh, b: Mesh) => number;
  'cylinder.volume': (radius: number, height: number) => number;
  /** Round-join offset area. */
  'polygon.offsetArea': (p: Polygon, r: number) => number;
  /** Scene metres, Y up → exchange millimetres, Z up. */
  'frame.sceneToZUpMillimetres': (p: P3) => P3;
}
export type OperationName = keyof Operations;

export interface Candidate {
  readonly source: Source;
  readonly operations: Partial<Operations>;
}

/** One case: the input, and how to reduce the answer to a comparable value. */
export interface GeometryCase<N extends OperationName = OperationName> extends Case {
  readonly operation: N;
  readonly input: Readonly<Parameters<Operations[N]>>;
  readonly kind: 'normal' | 'boundary' | 'counterexample';
  /** Picks one number out of a vector answer. Omitted when the answer is already a value. */
  readonly component?: (answer: ReturnType<Operations[N]>) => Value;
}
export const defineCase = <N extends OperationName>(c: GeometryCase<N>): GeometryCase => c as unknown as GeometryCase;

export function runCases(candidate: Candidate, cases: readonly GeometryCase[]): Outcome[] {
  const ids = new Set<string>();
  return cases.map((c) => {
    if (ids.has(c.id)) throw new GeometryError('MALFORMED_INPUT', `duplicate case ${c.id}`);
    ids.add(c.id);
    const op = candidate.operations[c.operation] as ((...a: unknown[]) => unknown) | undefined;
    let seen: Observation;
    if (!op) seen = { unsupported: `${candidate.source.implementation} has no ${c.operation}` };
    else
      try {
        const answer = op(...c.input);
        seen = { value: (c.component ? c.component(answer as never) : answer) as Value, unit: c.unit };
      } catch (e) {
        // A refusal is a result to record, not a pass and not a crash.
        seen = { unsupported: `refused: ${e instanceof Error ? e.message : String(e)}` };
      }
    const { input: _i, component: _c, ...rest } = c;
    return { ...judge(c, candidate.source, seen), ...pick(rest) };
  });
}
const pick = (c: { operation: OperationName; kind: string }) => ({ operation: c.operation, kind: c.kind });

export interface Summary { pass: number; fail: number; unsupported: number; inconclusive: number }
export const summarize = (rows: readonly Outcome[]): Summary =>
  rows.reduce((s, r) => ({ ...s, [r.status]: s[r.status] + 1 }), { pass: 0, fail: 0, unsupported: 0, inconclusive: 0 });
