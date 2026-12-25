// Compares ways of reading the same references under the same budget (#34).
import { Refusal } from '../core/refusal.ts';
import type { RightsGraph } from '../production/rights/graph.ts';
import { LIMITS, measure, type Axis, type Measurement } from './measure.ts';
import { observe, type ObserveRequest, type Reader } from './observe.ts';
import { measureOnFloor, type FloorLandmark } from './perspective.ts';

export type Question = { readonly kind: 'drawing'; readonly target: string; readonly axis: Axis } | { readonly kind: 'floor'; readonly from: string; readonly to: string; readonly landmarks: readonly FloorLandmark[] };
export interface Case {
  readonly id: string;
  /** Several views of the same thing, read in this order. The first that gives a length is used, and the others must agree. */
  readonly views: readonly { readonly request: ObserveRequest; readonly question: Question }[];
  /** `null`: the references don't settle it, and the right answer is to say so. */
  readonly metres: number | null;
}
export interface Budget { readonly reads: number }
export interface ArmResult { readonly arm: string; readonly reads: number; readonly correct: number; readonly wrong: number; readonly rightlyAbstained: number; readonly needlesslyAbstained: number; readonly refused: number; readonly outcomes: Readonly<Record<string, string>> }

const answer = (q: Question, found: Parameters<typeof measure>[1]): Measurement => (q.kind === 'drawing' ? measure(q, found) : measureOnFloor(q, found, q.landmarks));

export function compare(rights: RightsGraph, arms: readonly Reader[], cases: readonly Case[], budget: Budget): { readonly status: 'synthetic'; readonly budget: Budget; readonly arms: readonly ArmResult[] } {
  return { status: 'synthetic', budget, arms: arms.map((arm) => {
    let reads = 0;
    const outcomes: Record<string, string> = {};
    for (const c of cases) {
      const lengths: Extract<Measurement, { status: 'measured' }>[] = [];
      let why = 'nothing-read', refused = false;
      for (const view of c.views) {
        if (reads >= budget.reads) { why = 'budget-exhausted'; break; }
        try {
          reads++;
          const m = answer(view.question, observe(rights, arm, view.request));
          if (m.status === 'measured') lengths.push(m); else why = m.reason;
        } catch (error) {
          if (!(error instanceof Refusal)) throw error;
          refused = true; why = error.code;
        }
      }
      const first = lengths[0], near = (value: number, m: NonNullable<typeof first>): boolean => Math.abs(m.metres - value) <= LIMITS.sigmas * m.sigma + LIMITS.stateToleranceMetres;
      const split = first && lengths.some((m) => Math.abs(m.metres - first.metres) > LIMITS.sigmas * Math.hypot(m.sigma, first.sigma) + LIMITS.stateToleranceMetres);
      if (split) why = 'contradictory-references';
      outcomes[c.id] = first && !split ? (c.metres !== null && near(c.metres, first) ? 'correct' : 'wrong') : `${refused ? 'refused' : c.metres === null ? 'rightly-abstained' : 'needlessly-abstained'}: ${why}`;
    }
    const count = (prefix: string): number => Object.values(outcomes).filter((o) => o.startsWith(prefix)).length;
    return { arm: arm.id, reads, correct: count('correct'), wrong: count('wrong'), rightlyAbstained: count('rightly'), needlesslyAbstained: count('needlessly'), refused: count('refused'), outcomes };
  }) };
}
