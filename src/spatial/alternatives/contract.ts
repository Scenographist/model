/**
 * Layout alternatives: which permitted moves keep every hard limit, and how
 * they trade off against each other.
 *
 * Hard limits decide whether a candidate exists at all. Goals only order the
 * ones that do. Nothing turns a hard limit into a goal, and a limit that
 * cannot be measured counts as not met.
 *
 * All lengths here are metres, whatever unit the scene is drawn in.
 */
import type { P2, P3 } from '../geometry/exact.ts';
import type { Polygon } from '../geometry/polygon.ts';
import type { Footprint, RouteScene, Witness } from '../routes/index.ts';

/** An object that may slide within a zone, up to a distance. It does not turn or change size. */
export interface Freedom { readonly object: string; readonly zone: Polygon; readonly maxMoveM: number }
export interface Points { readonly id: string; readonly points: readonly P3[] }
export type Limit =
  | { readonly id: string; readonly kind: 'passage'; readonly from: P2; readonly to: P2; readonly footprint: Footprint }
  | { readonly id: string; readonly kind: 'route'; readonly routeId: string; readonly footprint: Footprint }
  /** Points on a movable target travel with it. */
  | { readonly id: string; readonly kind: 'visible'; readonly eye: P3; readonly target: Points }
  | { readonly id: string; readonly kind: 'separation'; readonly objects: readonly [string, string]; readonly minM: number }
  | { readonly id: string; readonly kind: 'zone'; readonly object: string; readonly zone: Polygon };
/** One `scale` of a goal, in the goal's own unit, is worth its weight. */
interface Weighted { readonly id: string; readonly weight: number; readonly scale: number }
export type Goal = Weighted & (
  | { readonly kind: 'path-length'; readonly from: P2; readonly to: P2; readonly footprint: Footprint }
  | { readonly kind: 'visible-share'; readonly eyes: readonly P3[]; readonly target: Points }
  | { readonly kind: 'viewing-distance'; readonly object: string; readonly eye: P2; readonly preferredM: number }
  | { readonly kind: 'placement'; readonly object: string; readonly at: P2 }
  | { readonly kind: 'movement' });
export const GOAL_UNIT: Readonly<Record<Goal['kind'], 'm' | 'share'>> = { 'path-length': 'm', 'visible-share': 'share', 'viewing-distance': 'm', placement: 'm', movement: 'm' };

export interface Problem {
  readonly scene: RouteScene;
  /** The revision the asker is looking at. */
  readonly revision: number;
  readonly freedoms: readonly Freedom[];
  readonly limits: readonly Limit[];
  readonly goals: readonly Goal[];
  /** Files and drawings that depend on an object. */
  readonly outputs: Readonly<Record<string, readonly string[]>>;
  readonly seed: number;
  /** Candidates that each method may try. Both get the same number. */
  readonly budget: number;
}
export interface Move { readonly object: string; readonly by: P2 }
export interface Failure { readonly limit: string; readonly answer: 'no' | 'unknown'; readonly witnesses: readonly Witness[]; readonly detail: string }
export interface Checked { readonly id: string; readonly moves: readonly Move[]; readonly failures: readonly Failure[]; readonly values: Readonly<Record<string, number>>; readonly witnesses: readonly Witness[] }
export interface Alternative {
  readonly id: string;
  readonly moves: readonly Move[];
  readonly values: Readonly<Record<string, number>>;
  /** Weighted loss: lower is better. It orders alternatives and has no meaning of its own. */
  readonly loss: number;
  /** Against leaving everything where it is; null when that cannot be measured. Positive is better. */
  readonly gain: Readonly<Record<string, number | null>>;
  /** Ids of what limits or bounds this layout. */
  readonly witnesses: readonly string[];
  readonly affected: readonly { readonly object: string; readonly outputs: readonly string[] | 'not stated' }[];
}
export interface Conflict { readonly limit: string; readonly ids: readonly string[]; readonly proof: string }
export interface Effort { readonly tried: number; readonly feasible: number; readonly rate: number | null; readonly bestLoss: number | null }
export interface Result {
  /**
   * infeasible: proved, no permitted move can meet the limits.
   * exhausted: the budget ran out. A layout may still exist.
   */
  readonly status: 'alternatives' | 'infeasible' | 'exhausted' | 'cannot-measure' | 'stale';
  readonly problem: string;
  readonly unchanged: Checked | null;
  readonly alternatives: readonly Alternative[];
  readonly conflicts: readonly Conflict[];
  /** For an exhausted search: how often each limit failed. */
  readonly failing: Readonly<Record<string, number>>;
  readonly effort: Readonly<Record<'baseline' | 'search', Effort>> | null;
  /** How much lower the search's best loss is than the baseline's; null unless both found a layout. */
  readonly improvement: number | null;
  readonly review: readonly string[];
  readonly notice: string;
}
