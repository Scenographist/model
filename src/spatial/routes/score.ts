/** Errors counted per claim. A wrong "yes" and a wrong "no" are never added together, and an abstention is neither. */
import type { Answer, Claim } from './contract.ts';

export interface Judged { readonly claim: Claim; readonly expected: Answer; readonly answered: Answer }
export interface ClaimScore {
  /** Answered yes when the truth is no, partial or unknown. */
  falsePositive: number;
  /** Answered no when the truth is yes or partial. */
  falseNegative: number;
  truePositive: number;
  trueNegative: number;
  /** Any other disagreement between partial and the rest. */
  otherWrong: number;
  /** Abstained where the truth is known. */
  missed: number;
  /** Abstained where the truth is unknown. */
  rightlyUnknown: number;
}
export function score(rows: readonly Judged[]): Partial<Record<Claim, ClaimScore>> {
  const out: Partial<Record<Claim, ClaimScore>> = {};
  for (const { claim, expected, answered } of rows) {
    const s = (out[claim] ??= { falsePositive: 0, falseNegative: 0, truePositive: 0, trueNegative: 0, otherWrong: 0, missed: 0, rightlyUnknown: 0 });
    if (answered === 'unknown') s[expected === 'unknown' ? 'rightlyUnknown' : 'missed']++;
    else if (answered === 'yes') s[expected === 'yes' ? 'truePositive' : 'falsePositive']++;
    else if (answered === 'no') s[expected === 'no' ? 'trueNegative' : expected === 'unknown' ? 'otherWrong' : 'falseNegative']++;
    else s[expected === 'partial' ? 'truePositive' : 'otherWrong']++;
  }
  return out;
}
