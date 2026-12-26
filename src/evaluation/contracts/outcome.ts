/** The closed outcome vocabulary. Outcomes are never merged: a refusal is not a fail and a skip is not a pass. */
export const OUTCOMES = ['pass', 'fail', 'refusal', 'timeout', 'blocked', 'skipped', 'contaminated'] as const;
export type Outcome = (typeof OUTCOMES)[number];
export type OutcomeCounts = Record<Outcome, number>;

export function countOutcomes(outcomes: Iterable<Outcome>): OutcomeCounts {
  const c: OutcomeCounts = { pass: 0, fail: 0, refusal: 0, timeout: 0, blocked: 0, skipped: 0, contaminated: 0 };
  for (const o of outcomes) c[o] += 1;
  return c;
}

export interface PassRate {
  passed: number;
  /** Every assigned task, so an unanswered or withheld task can never raise the rate. */
  assigned: number;
  /** null when nothing was assigned: an empty set has no rate. */
  rate: number | null;
}
export function passRate(c: OutcomeCounts): PassRate {
  const assigned = OUTCOMES.reduce((n, o) => n + c[o], 0);
  return { passed: c.pass, assigned, rate: assigned ? c.pass / assigned : null };
}

/** Where evidence came from. Only `measured` can ever support a qualification, and only after the other checks. */
export const EVIDENCE_CLASSES = ['synthetic', 'measured'] as const;
export type EvidenceClass = (typeof EVIDENCE_CLASSES)[number];
