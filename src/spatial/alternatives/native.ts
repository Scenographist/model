/**
 * The question and the answer of `layout.solve` and `layout.confirm` in `sceno-native` (#230).
 * The question is a `Problem` as it is, with cues, a finer grid and more tries where they are wanted.
 * Nothing in this repository calls the program yet: `findAlternatives` stays the way to ask.
 */
import { Refusal } from '../../core/refusal.ts';
import type { Answer as Verdict, UnknownCode, Witness } from '../routes/index.ts';
import type { P2 } from '../geometry/exact.ts';
import type { Freedom, Goal, Limit, Problem } from './contract.ts';

/** Times are ticks of the score. `null`: it waits for a person. */
export interface NativeCue { readonly id: string; readonly startTick: number | null; readonly ticks: number; readonly tracks: readonly string[] }
export type NativeFreedom = Freedom | { readonly cue: string; readonly earliestTick: number; readonly latestTick: number };
export type NativeLimit = Limit
  | { readonly id: string; readonly kind: 'window'; readonly cue: string; readonly fromTick: number; readonly toTick: number }
  | { readonly id: string; readonly kind: 'after'; readonly first: string; readonly then: string; readonly gapTicks: number }
  | { readonly id: string; readonly kind: 'no-clash'; readonly cues: readonly string[] };
export type NativeGoal = Goal | { readonly id: string; readonly kind: 'retiming'; readonly weight: number; readonly scale: number };
export interface NativeProblem extends Omit<Problem, 'scene' | 'freedoms' | 'limits' | 'goals'> {
  /** A solid with `measured: false` is only drawn: nothing near it can be decided. */
  readonly scene: Omit<Problem['scene'], 'solids'> & { readonly solids: readonly (Problem['scene']['solids'][number] & { readonly measured?: boolean })[]; readonly cues?: readonly NativeCue[] };
  readonly freedoms: readonly NativeFreedom[];
  readonly limits: readonly NativeLimit[];
  readonly goals: readonly NativeGoal[];
  /** Places along each side of the baseline's grid, 7 if left out, at most 1001. The budget may be up to 1,000,000. */
  readonly grid?: number;
  /** How many alternatives to give, 100 if left out. */
  readonly keep?: number;
}

export type NativeMove = { readonly object: string; readonly by: P2 } | { readonly cue: string; readonly ticks: number };
export type NativeWitness = Omit<Witness, 'kind' | 'detail'> & { readonly kind: Witness['kind'] | 'clash' };
export interface NativeFailure {
  readonly limit: string;
  readonly answer: Exclude<Verdict, 'yes' | 'partial'>;
  readonly why: 'MAY_NOT_MOVE' | 'TOO_FAR' | 'LEAVES_ZONE' | 'OVERLAPS' | 'TOO_CLOSE' | 'NO_ROOM' | 'NO_WAY' | 'HIDDEN' | 'HIDDEN_IN_PART' | 'TRACKS_CLASH' | 'OUTSIDE_WINDOW' | 'TOO_EARLY' | 'UNKNOWN';
  readonly gotAndNeed: readonly [number, number] | null;
  readonly witnesses: readonly NativeWitness[];
  readonly unknowns: readonly { readonly code: UnknownCode | 'UNMEASURED_SIZE' | 'WAITING_CUE'; readonly subject: string | null }[];
}
export interface NativeChecked { readonly id: string; readonly moves: readonly NativeMove[]; readonly failures: readonly NativeFailure[]; readonly values: Readonly<Record<string, number>>; readonly witnesses: readonly NativeWitness[] }
export interface NativeAlternative { readonly id: string; readonly moves: readonly NativeMove[]; readonly values: Readonly<Record<string, number>>; readonly loss: number; readonly gain: Readonly<Record<string, number | null>>; readonly witnesses: readonly string[] }
/** `complete`: every place of the grid was tried, so `bestLoss` is the best on it. */
export interface NativeEffort { readonly tried: number; readonly feasible: number; readonly rate: number | null; readonly bestLoss: number | null; readonly complete: boolean }
interface Head { readonly contract: 'sceno.native.layouts/v1'; /** SHA-256 of the bytes of the question. */ readonly problem: string; readonly notice: string }
export type NativeResult = Head & (
  | { readonly status: 'stale' | 'cannot-measure' }
  | {
    readonly status: 'alternatives' | 'infeasible' | 'exhausted';
    readonly unchanged: NativeChecked;
    readonly alternatives: readonly NativeAlternative[];
    readonly leftOut: number;
    readonly conflicts: readonly { readonly limit: string; readonly why: NativeFailure['why']; readonly ids: readonly string[]; readonly bestAndNeed: readonly [number, number] | null; readonly witnesses: readonly NativeWitness[] }[];
    /**
     * For `exhausted`, which is never a proof that there is no layout. unmeasured: one layout surely breaks nothing, but something
     * in it is not known. grid-tried: every place of the grid surely breaks a limit. budget: the tries ran out before that.
     */
    readonly open: 'unmeasured' | 'grid-tried' | 'budget' | null;
    readonly failing: Readonly<Record<string, number>>;
    /** `edges` are places where something just fits. They are tried only if the other two found nothing, and an older program does not have the field. */
    readonly effort: Readonly<Record<'baseline' | 'search', NativeEffort>> & { readonly edges?: NativeEffort | null };
  });
export type NativeConfirmed = Head & { readonly order: readonly NativeChecked[] };

/** `JSON.stringify` writes NaN as `null`, which here means "not known", and a tick above 2^53 is not the one that was meant. */
const text = (x: unknown): string => JSON.stringify(x, (key, v: unknown) => {
  if (typeof v !== 'number' || (/tick/i.test(key) ? Number.isSafeInteger(v) : Number.isFinite(v))) return v;
  throw new Refusal('native-question', `${key} is ${v}`);
});
/** The exact text to send. Its digest names the question, so keep it for `layout.confirm`. */
export const layoutQuestion = (p: NativeProblem): string => text(p);
/** The second text of `layout.confirm`: layouts of the answer in the order that a planner or a model prefers. */
export const layoutOrder = (result: NativeResult, order: readonly Pick<NativeAlternative, 'id' | 'moves'>[]): string => text({ problem: result.problem, order: order.map(({ id, moves }) => ({ id, moves })) });
