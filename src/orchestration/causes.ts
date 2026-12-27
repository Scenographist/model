/**
 * Why a run of `work` ended without a patch, whose turn it is, and whether the cause is missing knowledge (#245, #39).
 * It reads only the codes that the workflow itself writes. What a model said about its own failure is not among them.
 */
import { deepFreeze, recordDigest } from '../policy/index.ts';
import type { Finding, FindingKind } from '../research/gaps/needs.ts';
import { Refusal } from '../core/refusal.ts';
import { SPECIALISTS } from './specialists.ts';
import type { Run } from './workflow.ts';

export const FAILURE_SCHEMA = 'sceno.model.run-failure/v1';
/**
 * `routing`: no field fits, or several do. `authority`: only a person may decide, or nobody has shown the skill.
 * `evidence`: the search or the plan had too little. `withdrawn`: something it rested on no longer stands.
 * `repair`: the patch didn't work, or went too far. `limits`: a bound or the stop. `program`: a part of the workflow broke.
 */
export type Cause = 'routing' | 'authority' | 'evidence' | 'withdrawn' | 'repair' | 'limits' | 'program' | 'unknown';
/** Whose turn it is. Nobody starts a run again by themselves. */
export type Turn = 'ask-again-more-exactly' | 'person' | 'engineer';
export interface Failure {
  readonly schema: typeof FAILURE_SCHEMA; readonly run: string; readonly issueId: string; readonly baseSha: string; readonly specialist: string | null;
  readonly cause: Cause; readonly reason: string; readonly turn: Turn;
  /** Missing knowledge that somebody else has to confirm. Null: it is no question for research. */
  readonly gap: FindingKind | null;
  /** Patches that were tried and did not hold, by receipt. */
  readonly tried: readonly { readonly receipt: string; readonly reason: string | null }[];
  readonly digest: string;
}

const RULES: readonly (readonly [RegExp, Cause, Turn, FindingKind | null])[] = [
  // First, because it may stand behind the name of any step.
  [/(?:^|:)(?:evidence-withdrawn|access[-_]withdrawn|evidence-from-another-commit|receipt-not-issued|lineage-retired)$/i, 'withdrawn', 'person', null],
  [/^(?:invalid-request|no-expertise|low-confidence|several-areas|no-paths)$/, 'routing', 'ask-again-more-exactly', null],
  [/^(?:needs-a-person|may-not-write|nobody-qualified)$/, 'authority', 'person', null],
  // Nobody knows yet whether the answer was there, so `sortFindings` puts it under `unclear` until somebody says.
  [/^(?:insufficient-evidence|planner-abstained|plan-without-evidence|no-code-evidence:.*)$/, 'evidence', 'person', 'retrieval-miss'],
  [/^(?:plan-without-a-test|no-patch-offered|patch-outside-the-issue)$/, 'repair', 'engineer', null],
  [/^(?:context|tokens|tool-calls|wall-time|emergency-stop)$/, 'limits', 'person', null],
];

/** The record of a run that gave no patch. A verified run has none. */
export function failureOf(run: Run): Failure {
  const { digest, ...body } = run;
  if (recordDigest(body) !== digest) throw new Refusal('altered-run', 'the record of the run was changed');
  if (run.outcome === 'verified' || run.reason === null) throw new Refusal('nothing-failed', 'this run ended with a patch or without a reason');
  const reason = run.reason, rule = RULES.find(([code]) => code.test(reason));
  const [cause, turn, gap]: [Cause, Turn, FindingKind | null] = rule ? [rule[1], rule[2], rule[3]] : run.outcome === 'not-repaired' ? ['repair', 'engineer', null] : run.outcome === 'failed' ? ['program', 'engineer', null] : ['unknown', 'person', null];
  const out = { schema: FAILURE_SCHEMA, run: digest, issueId: run.issueId, baseSha: run.baseSha, specialist: run.specialist, cause, reason, turn, gap, tried: run.attempts.filter((a) => a.outcome !== 'verified').map(({ receipt, reason: why }) => ({ receipt, reason: why })) } as const;
  return deepFreeze({ ...out, digest: recordDigest(out) });
}

/** What a second party adds. Its name, and the one fact that decides between a better search and new research. */
export type Confirmed = Pick<Finding, 'verifiedBy' | 'answerWasThere' | 'mechanism' | 'severity' | 'issue' | 'task' | 'rights' | 'project' | 'observedAt'>;
/** A failure as a finding for the research queue. It asks for nothing: `sortFindings` and `buildQueue` still decide. */
export function findingOf(failure: Failure, by: string, confirmed: Confirmed): Finding {
  const { digest, ...body } = failure;
  if (recordDigest(body) !== digest) throw new Refusal('altered-failure', 'the record of the failure was changed');
  if (failure.gap === null) throw new Refusal('no-gap', 'this failure is no question for research');
  if (confirmed.verifiedBy === by || !confirmed.verifiedBy.trim()) throw new Refusal('own-confirmation', 'somebody other than the one that failed has to confirm it');
  if (!SPECIALISTS.some((s) => s.id === failure.specialist)) throw new Refusal('no-field', 'the failure belongs to no field');
  return { ...confirmed, kind: failure.gap, domain: failure.specialist!, producer: by, receipt: failure.digest, productSha: failure.baseSha, pull: null, standard: null };
}
