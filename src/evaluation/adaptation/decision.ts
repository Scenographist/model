// Should a model ever be adapted (#40)? This reads evidence and answers no-go, with
// every reason. It has no other answer: admission/v1 denies training to everyone, so a
// "go" would need a new, separately reviewed authority, and then new code here.
// It creates no dataset, checkpoint or job, and it has no way to start one.
import { Refusal } from '../../core/refusal.ts';
import { byText, digestOf } from '../../research/canonical.ts';
import { judge, type TaskResult } from '../../research/gaps/answer.ts';

export const CAUSES = ['knowledge-gap', 'retrieval-miss', 'tool-absence', 'invalid-schema', 'reasoning', 'calibration'] as const;
export type Cause = (typeof CAUSES)[number];
export const INTERVENTIONS = ['admitted-knowledge', 'better-retrieval', 'deterministic-tool', 'output-check', 'prompt-or-tool-policy'] as const;
export type Intervention = (typeof INTERVENTIONS)[number];
/** What to try first for each cause. Each is cheaper than adaptation and can be undone. */
export const CHEAPER: Readonly<Record<Cause, readonly Intervention[]>> = Object.freeze({
  'knowledge-gap': ['admitted-knowledge', 'better-retrieval'], 'retrieval-miss': ['better-retrieval'], 'tool-absence': ['deterministic-tool'],
  'invalid-schema': ['output-check', 'prompt-or-tool-policy'], reasoning: ['deterministic-tool', 'prompt-or-tool-policy'], calibration: ['output-check', 'prompt-or-tool-policy'],
});

export interface Evidence {
  readonly receipt: string;
  readonly fixture: boolean;
  readonly producer: string;
  readonly verifiedBy: string | null;
  readonly admitted: boolean;
  readonly evaluationRight: 'granted' | 'denied' | 'unverified';
  readonly withdrawn: boolean;
}
export interface Residual { readonly task: string; readonly cause: Cause; readonly evidence: Evidence }
export interface Attempt {
  readonly intervention: Intervention;
  readonly cause: Cause;
  /** The frozen, blind baseline that the attempt was compared with. */
  readonly baseline: string;
  readonly family: string;
  readonly results: readonly TaskResult[];
  readonly measuredAt: number;
  readonly evidence: Evidence;
}
export interface Source { readonly digest: string; readonly training: 'granted' | 'denied' | 'unverified'; readonly withdrawn: boolean }
export interface License { readonly digest: string; readonly training: 'granted' | 'denied' | 'unverified'; readonly reviewedBy: string | null }
/** A study that someone might propose. Writing one down does not commission it. */
export interface Study {
  readonly sources: readonly Source[];
  readonly trainingFamilies: readonly string[];
  readonly evaluationFamilies: readonly string[];
  /** Terms of the model and of what runs it, each read by a second person. */
  readonly licenses: { readonly model: License | null; readonly runtime: License | null };
  /** Somebody other than the author looked for evaluation cases in the training material. */
  readonly leakageAudit: { readonly author: string; readonly by: string; readonly receipt: string } | null;
  readonly compute: { readonly hours: number; readonly cost: number } | null;
  /** Digest of the state to return to. */
  readonly rollback: string | null;
}
export interface Owner {
  /** Names the exact study it covers. */
  readonly approval: { readonly by: string; readonly receipt: string; readonly study: string } | null;
  readonly thresholds: { readonly minTasks: number; readonly minGain: number; readonly maxRegressions: number; readonly maxCost: number; readonly declaredAt: number } | null;
}
/** What the frozen baseline already uses. Without both, an error may only show that something cheaper is missing. */
export const STRONG_BASELINE = ['retrieval', 'deterministic-tools'] as const;
export interface Input { readonly baseline: string; readonly baselineUses: readonly string[]; readonly seenFamilies: readonly string[]; readonly residuals: readonly Residual[]; readonly attempts: readonly Attempt[]; readonly study: Study | null; readonly owner: Owner }

export type Blocker =
  | 'training-denied-by-admission-v1' | 'no-residual-errors' | 'fixture-evidence' | 'evidence-not-independent' | 'evidence-not-admitted' | 'evaluation-right-unverified' | 'evidence-withdrawn' | 'baseline-changed'
  | 'cheaper-option-untried' | 'cheaper-option-works' | 'benefit-not-measured' | 'safety-degraded' | 'evaluation-family-leaked'
  | 'baseline-too-weak' | 'thresholds-not-predeclared' | 'license-not-reviewed' | 'leakage-not-audited' | 'compute-over-limit'
  | 'no-study' | 'training-right-missing' | 'source-withdrawn' | 'compute-not-bounded' | 'no-rollback' | 'owner-thresholds-missing' | 'owner-approval-missing';
export type Recommendation = 'try-first' | 'offer-for-admission' | 'does-not-help' | 'unsafe' | 'no-verified-evidence';
export interface Row {
  readonly cause: Cause;
  readonly intervention: Intervention;
  readonly residuals: number;
  /** Residual cases this option was tried on. Fewer than `residuals` means the comparison is incomplete. */
  readonly covered: number;
  readonly gain: number | null;
  readonly recommendation: Recommendation;
  /** Receipts behind this row. A row without any recommends nothing. */
  readonly evidence: readonly string[];
}
export interface Decision {
  readonly schema: 'sceno.model.adaptation-decision/v1';
  readonly decision: 'no-go';
  readonly blockers: readonly Blocker[];
  readonly table: readonly Row[];
  /** What was decided on, so that a later reader can tell whether anything changed. */
  readonly input: string;
}

const HEX = /^[0-9a-f]{64}$/;
export const studyDigest = (study: Study): string => digestOf(study);

function evidenceBlockers(e: Evidence): Blocker[] {
  const out: Blocker[] = [];
  if (e.fixture !== false) out.push('fixture-evidence');
  if (!HEX.test(e.receipt) || !e.verifiedBy || e.verifiedBy === e.producer) out.push('evidence-not-independent');
  if (e.admitted !== true) out.push('evidence-not-admitted');
  // Only an explicit grant counts. A right to infer, retrieve or evaluate is also never a right to train.
  if (e.evaluationRight !== 'granted') out.push('evaluation-right-unverified');
  if (e.withdrawn !== false) out.push('evidence-withdrawn');
  return out;
}

/** An input that has no canonical form, such as one with an endless compute limit, can't be traced and is refused. */
function identify(input: Input): string {
  try { return digestOf(input); } catch { throw new Refusal('adaptation-input-malformed', 'the input has no canonical form'); }
}

export function decide(input: Input): Decision {
  const id = identify(input);
  const blockers = new Set<Blocker>(['training-denied-by-admission-v1']), { study, owner } = input;
  const usable = (e: Evidence): boolean => { const found = evidenceBlockers(e); for (const b of found) blockers.add(b); return found.length === 0; };
  const residuals = input.residuals.filter((r) => usable(r.evidence));
  if (!residuals.length) blockers.add('no-residual-errors');
  if (!owner.thresholds) blockers.add('owner-thresholds-missing');

  if (!STRONG_BASELINE.every((x) => input.baselineUses.includes(x))) blockers.add('baseline-too-weak');
  // A limit that was set after the results were known is no limit.
  const declared = owner.thresholds?.declaredAt;
  if (declared !== undefined && !input.attempts.every((a) => declared < a.measuredAt)) blockers.add('thresholds-not-predeclared');

  const table: Row[] = [];
  for (const cause of CAUSES) {
    const cases = residuals.filter((r) => r.cause === cause), tasks = new Set(cases.map((r) => r.task));
    if (!tasks.size) continue;
    for (const intervention of CHEAPER[cause]) {
      const tried = input.attempts.filter((a) => a.cause === cause && a.intervention === intervention), sound = tried.filter((a) => {
        if (a.baseline !== input.baseline) blockers.add('baseline-changed');
        return usable(a.evidence) && a.baseline === input.baseline;
      });
      const base = { cause, intervention, residuals: tasks.size }, own = cases.map((r) => r.evidence.receipt);
      const complete = sound.filter((a) => [...tasks].every((t) => a.results.some((r) => r.task === t)));
      const covered = Math.max(0, ...sound.map((a) => a.results.filter((r) => tasks.has(r.task)).length));
      const row = (recommendation: Recommendation, gain: number | null, evidence: readonly string[]): void => { table.push({ ...base, covered, gain, recommendation, evidence: [...new Set(evidence)].sort(byText) }); };
      if (!complete.length) {
        blockers.add('cheaper-option-untried');
        row(tried.length && !sound.length ? 'no-verified-evidence' : 'try-first', null, tried.length && !sound.length ? [] : own);
        continue;
      }
      const verdicts = complete.map((a) => ({ a, v: judge({ family: a.family, seenFamilies: new Set(input.seenFamilies), tasks: a.results.map((r) => r.task), results: a.results, thresholds: owner.thresholds }) }));
      const proof = [...own, ...complete.map((a) => a.evidence.receipt)], found = (verdict: string) => verdicts.find(({ v }) => v.verdict === verdict)?.v;
      if (verdicts.some(({ v }) => v.reason === 'family-already-seen')) blockers.add('evaluation-family-leaked');
      const unsafe = found('catastrophic-regression'), good = found('offer-for-admission'), open = found('not-evaluable');
      if (unsafe) { blockers.add('safety-degraded'); row('unsafe', unsafe.gain, proof); }
      else if (open) { blockers.add('benefit-not-measured'); row('no-verified-evidence', null, []); }
      else if (good) { blockers.add('cheaper-option-works'); row('offer-for-admission', good.gain, proof); }
      else row('does-not-help', Math.max(...verdicts.map(({ v }) => v.gain ?? 0)), proof);
    }
  }

  if (!study) blockers.add('no-study');
  else {
    if (!study.sources.length || study.sources.some((s) => !HEX.test(s.digest) || s.training !== 'granted')) blockers.add('training-right-missing');
    if (study.sources.some((s) => s.withdrawn !== false)) blockers.add('source-withdrawn');
    const held = new Set(study.evaluationFamilies);
    if (!held.size || [...study.trainingFamilies, ...input.seenFamilies].some((f) => held.has(f))) blockers.add('evaluation-family-leaked');
    if (!study.compute || !(study.compute.hours > 0 && study.compute.cost >= 0)) blockers.add('compute-not-bounded');
    else if (owner.thresholds && !(study.compute.cost <= owner.thresholds.maxCost)) blockers.add('compute-over-limit');
    if ([study.licenses.model, study.licenses.runtime].some((l) => !l || !HEX.test(l.digest) || l.training !== 'granted' || !l.reviewedBy)) blockers.add('license-not-reviewed');
    const audit = study.leakageAudit;
    if (!audit || !HEX.test(audit.receipt) || !audit.by || audit.by === audit.author) blockers.add('leakage-not-audited');
    if (!HEX.test(study.rollback ?? '')) blockers.add('no-rollback');
  }
  // An approval covers the study it names. Any change to the study needs a new one.
  if (!study || !owner.approval || !HEX.test(owner.approval.receipt) || owner.approval.study !== studyDigest(study)) blockers.add('owner-approval-missing');
  return { schema: 'sceno.model.adaptation-decision/v1', decision: 'no-go', blockers: [...blockers].sort(byText), table, input: id };
}
