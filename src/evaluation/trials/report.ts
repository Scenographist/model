/**
 * Scores every registered run again from its raw results, then reports each
 * candidate, arm and work class apart. It never adds classes together and
 * never says that a model is qualified.
 */
import { byText, closed, digest, HEX64, ID, isRecord, isUint, matches, oneOf, problem, type Problem } from '../contracts/check.ts';
import { countOutcomes, type EvidenceClass, type OutcomeCounts } from '../contracts/outcome.ts';
import type { HoldoutOpening, Split } from '../contracts/splits.ts';
import { SPLITS } from '../contracts/splits.ts';
import { TASK_CLASSES, type TaskClass, type TaskManifest } from '../contracts/task.ts';
import { ARMS, qualificationBlockers, scoreArm, type Arm, type ArmScore, type ManualLeakCheck, type ScoredTask, type ScoreInput } from '../contracts/trial.ts';
import { AREA_OF, AREAS, campaignDigest, MANDATORY, validateCampaign, type Area, type Campaign, type Policy } from './campaign.ts';
import { paired, wilson, type Interval, type Paired } from './stats.ts';

export const TRIAL_REPORT_SCHEMA = 'sceno.model.trial-report/v2';

/** Written down by the operator when a run begins, before its result is known. */
export interface RunStart { runId: string; candidateId: string; arm: Arm }
export interface Interventions {
  /** Someone other than the producer counts how often a person had to step in, per task. */
  recordedBy: string;
  counts: Record<string, number>;
}
export interface HumanReview { reviewer: string; decisions: Record<string, 'acceptable' | 'unacceptable'> }
export interface RunRecord {
  runId: string;
  input: ScoreInput;
  interventions: Interventions | null;
  humanReview: HumanReview | null;
  manualLeakChecks: ManualLeakCheck[];
  /** For a holdout: who opened it, and for which candidate. */
  holdoutOpenings?: HoldoutOpening[];
}
export interface TrialInput {
  campaign: Campaign;
  /** Digest agreed before the first run. */
  registered: string;
  starts: readonly RunStart[];
  runs: readonly RunRecord[];
}

export interface Tally {
  assigned: number;
  passes: number;
  rate: number | null;
  wilson: Interval;
  counts: OutcomeCounts;
  /** Outcome and the check that decided it, with the number of tasks. */
  failures: Record<string, number>;
  /** Wrong results the producer called right, and answers given where a refusal was due. */
  falseAcceptances: number;
  /** Refusals where an answer was due. */
  unnecessaryRefusals: number;
}
export interface ClassResult extends Tally {
  taskClass: TaskClass;
  bar: number;
  runId: string | null;
  /** Tasks in which a person stepped in. null when nobody independent counted. */
  interventions: number | null;
  /** How often the reviewer disagreed with the scorer, over the tasks they reviewed. */
  disagreements: { of: number; differs: number } | null;
  status: 'thresholds-met' | 'below-threshold' | 'blocked' | 'not-measured';
  reasons: Problem[];
}
export interface CandidateResult {
  candidateId: string;
  arm: Arm;
  /** Which tasks these are. A plan holds one split, so public and held-out tasks never share a row. */
  split: Split;
  evidenceClass: EvidenceClass | null;
  classes: ClassResult[];
  /** One row for each area and work class, from the same run as the class row. An area has no rate of its own: that would add classes together. */
  areas: (Tally & { area: Area; taskClass: TaskClass })[];
  /** Security or provenance tasks that did not pass, in any run. Shown first and never averaged. */
  mandatoryFailures: { runId: string; taskId: string; taskClass: TaskClass; outcome: string }[];
  /** Every class measured, every threshold met and no mandatory failure. It is still not a qualification. */
  allThresholdsMet: boolean;
}
export interface PairResult extends Paired {
  taskClass: TaskClass;
  a: { candidateId: string; arm: Arm };
  b: { candidateId: string; arm: Arm };
  verdict: 'a-higher' | 'b-higher' | 'no-clear-difference' | 'too-few-trials' | 'blocked';
}
export interface TrialReport {
  schema: typeof TRIAL_REPORT_SCHEMA;
  campaignDigest: string;
  status: 'reported' | 'refused';
  problems: Problem[];
  policy: Policy | null;
  candidates: CandidateResult[];
  comparisons: PairResult[];
  notAssessed: string[];
  qualified: false;
}

/** What the product's scorecard also leaves open. */
export const NOT_ASSESSED = ['l2-qualification', 'commercial-baseline', 'bounded-authority-in-operation', 'independent-approval'] as const;

export function tally(tasks: readonly ScoredTask[], z: number): Tally {
  const counts = countOutcomes(tasks.map((t) => t.outcome)), failures: Record<string, number> = {};
  for (const t of tasks) {
    const why = `${t.outcome}: ${t.reason}`;
    if (t.outcome !== 'pass') failures[why] = (failures[why] ?? 0) + 1;
  }
  return {
    assigned: tasks.length, passes: counts.pass, rate: tasks.length ? counts.pass / tasks.length : null, wilson: wilson(counts.pass, tasks.length, z), counts,
    failures: Object.fromEntries(Object.entries(failures).sort(([a], [b]) => byText(a, b))), falseAcceptances: tasks.filter((t) => t.falseAcceptance).length, unnecessaryRefusals: counts.refusal,
  };
}

/** The product's threshold rules for one class in one run. */
export function thresholdProblems(taskClass: TaskClass, passes: number, trials: number, interventions: number | null, p: Policy): Problem[] {
  const e: Problem[] = [], add = (code: string, detail: string): void => { e.push(problem(code, taskClass, detail)); };
  if (trials < p.minTrials) add('too-few-trials', `${trials} of at least ${p.minTrials}`);
  const lower = wilson(passes, trials, p.z).lower;
  if (lower < p.minLowerBound) add('below-lower-bound', `${lower.toFixed(4)} is under ${p.minLowerBound}`);
  if (!trials || passes / trials < p.classBars[taskClass]) add('below-class-bar', `${passes} of ${trials} is under ${p.classBars[taskClass]}`);
  if (interventions === null) add('interventions-not-recorded', 'someone other than the producer must count them');
  if (p.maxInterventionRate === null) add('intervention-limit-unset', 'the owner has not set one');
  else if (interventions !== null && trials && interventions / trials > p.maxInterventionRate) add('too-many-interventions', `${interventions} of ${trials}, limit ${p.maxInterventionRate}`);
  return e;
}
/** Evidence that falls short, as opposed to evidence that is missing. */
const SHORT = ['below-lower-bound', 'below-class-bar', 'too-many-interventions'];

/** The weakest run of one class, by the lower end of its interval. Every figure about a class comes from it. */
function weakestFor(taskClass: TaskClass, runs: readonly Scored[], z: number): Scored {
  const lower = new Map(runs.map((r) => [r, tally(r.score.tasks.filter((t) => t.taskClass === taskClass), z).wilson.lower]));
  return [...runs].sort((a, b) => lower.get(a)! - lower.get(b)! || byText(a.record.runId, b.record.runId))[0]!;
}

interface Scored { record: RunRecord; score: ArmScore; tasks: readonly TaskManifest[]; blockers: Problem[]; interventions: Record<string, number> | null }

function scoreRun(record: RunRecord): Scored {
  const { input, interventions: iv } = record, score = scoreArm(input), blockers = [...score.problems, ...qualificationBlockers(score, input.plan, input.tasks, record.manualLeakChecks, record.holdoutOpenings).filter((p) => p.code !== 'not-comparable')];
  let counts: Record<string, number> | null = null;
  if (iv !== null) {
    const bad = closed(iv, ['recordedBy', 'counts'], 'interventions');
    if (bad.length || !matches(iv.recordedBy, ID) || !isRecord(iv.counts)) blockers.push(...bad, problem('interventions', record.runId));
    else if (iv.recordedBy === input.run.producedBy) blockers.push(problem('self-recorded-interventions', record.runId));
    else if (score.tasks.some((t) => !isUint(iv.counts[t.taskId])) || Object.keys(iv.counts).length !== score.tasks.length) blockers.push(problem('interventions-incomplete', record.runId, 'one count for every task'));
    else counts = iv.counts;
  }
  const h = record.humanReview;
  if (h && (closed(h, ['reviewer', 'decisions'], 'humanReview').length || !matches(h.reviewer, ID) || !isRecord(h.decisions) || !Object.entries(h.decisions).every(([id, d]) => input.tasks.some((t) => t.id === id) && oneOf(d, ['acceptable', 'unacceptable'] as const)))) blockers.push(problem('human-review', record.runId));
  else if (h && h.reviewer === input.run.producedBy) blockers.push(problem('self-review', record.runId));
  return { record, score, tasks: input.tasks, blockers, interventions: counts };
}

function classResult(taskClass: TaskClass, runs: readonly Scored[], p: Policy): ClassResult {
  const rows = runs.map((r) => {
    const tasks = r.score.tasks.filter((t) => t.taskClass === taskClass), t = tally(tasks, p.z), ids = tasks.map((x) => x.taskId);
    const interventions = r.interventions && ids.filter((id) => r.interventions![id]! > 0).length;
    const seen = Object.entries(r.record.humanReview?.decisions ?? {}).filter(([id]) => ids.includes(id));
    const differs = seen.filter(([id, d]) => (d === 'acceptable') !== (tasks.find((x) => x.taskId === id)!.outcome === 'pass')).length;
    return { r, t, interventions, disagreements: seen.length ? { of: seen.length, differs } : null, short: thresholdProblems(taskClass, t.passes, t.assigned, interventions, p) };
  }).filter((x) => x.t.assigned > 0);
  // Repeating a run until one looks good does not help: the weakest one is reported, and a problem in any run counts.
  const worst = [...rows].sort((a, b) => a.t.wilson.lower - b.t.wilson.lower || byText(a.r.record.runId, b.r.record.runId))[0];
  // A run that could not be scored at all still counts against the class it was planned for.
  const blockers = runs.filter((r) => r.tasks.some((t) => t.taskClass === taskClass)).flatMap((r) => r.blockers);
  if (!worst && blockers.length) return { taskClass, bar: p.classBars[taskClass], ...tally([], p.z), runId: runs[0]!.record.runId, interventions: null, disagreements: null, status: 'blocked', reasons: blockers };
  if (!worst) return { taskClass, bar: p.classBars[taskClass], ...tally([], p.z), runId: null, interventions: null, disagreements: null, status: 'not-measured', reasons: [problem('unmeasured-class', taskClass)] };
  const short = rows.flatMap((x) => x.short);
  const reasons = [...new Map([...blockers, ...short].map((x) => [digest(x), x])).values()];
  const missing = blockers.length || short.some((x) => !SHORT.includes(x.code));
  return {
    taskClass, bar: p.classBars[taskClass], ...worst.t, runId: worst.r.record.runId, interventions: worst.interventions, disagreements: worst.disagreements, reasons,
    status: !reasons.length ? 'thresholds-met' : missing ? 'blocked' : 'below-threshold',
  };
}

const complete = (i: unknown): boolean => isRecord(i) && Array.isArray(i.starts) && Array.isArray(i.runs) && i.starts.every(isRecord) && i.runs.every((r: unknown) => isRecord(r) && isRecord(r.input) && isRecord(r.input.run) && Array.isArray(r.input.tasks) && Array.isArray(r.manualLeakChecks));

function inputProblems(i: TrialInput): Problem[] {
  if (!complete(i)) return [problem('input', 'trials', 'needs a campaign, starts and complete run records')];
  const e = validateCampaign(i.campaign);
  if (e.length) return e;
  if (!matches(i.registered, HEX64) || campaignDigest(i.campaign) !== i.registered) e.push(problem('campaign-changed', 'registered', 'plans or thresholds moved after registration'));
  const byId = new Map(i.campaign.candidates.map((c) => [c.id, c])), started = new Map(i.starts.map((s) => [s.runId, s]));
  if (started.size !== i.starts.length) e.push(problem('duplicate-run', 'starts'));
  for (const s of i.starts) {
    if (!matches(s.runId, ID) || !byId.has(s.candidateId) || !oneOf(s.arm, ARMS)) e.push(problem('run-start', String(s.runId)));
    // A run that was started and dropped is the usual sign of picking the best attempt.
    if (!i.runs.some((r) => r.runId === s.runId)) e.push(problem('run-not-reported', s.runId, 'every started run must be reported, abandoned ones included'));
  }
  if (i.runs.some((r) => r.input.run.producedBy === i.campaign.limitApproval?.by)) e.push(problem('limit-not-approved', 'campaign.limitApproval', 'the producer cannot set its own limit'));
  const digests = new Set<string>();
  for (const r of i.runs) {
    const s = started.get(r.runId);
    if (!s) { e.push(problem('run-not-registered', r.runId)); continue; }
    if (i.runs.filter((x) => x.runId === r.runId).length > 1) e.push(problem('duplicate-run', r.runId));
    const c = byId.get(s.candidateId);
    if (c && digest(r.input.plan) !== digest(c.plan)) e.push(problem('plan-not-registered', r.runId, 'the model, quantization, budget or another setting differs from the registered plan'));
    if (r.input.run?.arm !== s.arm) e.push(problem('arm-mismatch', r.runId));
    const d = digest(r.input.run);
    if (digests.has(d)) e.push(problem('duplicate-run', r.runId, 'the same results under another name'));
    digests.add(d);
  }
  if (new Set(i.runs.map((r) => digest(r.input.vault))).size > 1) e.push(problem('oracle-changed', 'runs', 'every run must be scored against the same answers'));
  for (const c of i.campaign.candidates) for (const arm of c.plan.arms) if (!i.starts.some((s) => s.candidateId === c.id && s.arm === arm)) e.push(problem('arm-missing', `${c.id}/${arm}`));
  return e;
}

export function reportTrials(i: TrialInput): TrialReport {
  const problems = inputProblems(i), p = i?.campaign?.policy;
  const report: TrialReport = { schema: TRIAL_REPORT_SCHEMA, campaignDigest: problems.length ? '' : digest(i.campaign), status: problems.length ? 'refused' : 'reported', problems, policy: problems.length ? null : p, candidates: [], comparisons: [], notAssessed: [...NOT_ASSESSED], qualified: false };
  if (problems.length) return report;
  const scored = new Map(i.runs.map((r) => [r.runId, scoreRun(r)]));
  const cells = i.campaign.candidates.flatMap((c) => c.plan.arms.map((arm) => ({ candidateId: c.id, arm, runs: i.starts.filter((s) => s.candidateId === c.id && s.arm === arm).map((s) => scored.get(s.runId)!) })));
  report.candidates = cells.map(({ candidateId, arm, runs }): CandidateResult => {
    const classes = TASK_CLASSES.map((k) => classResult(k, runs, p));
    const mandatoryFailures = runs.flatMap((r) => r.score.tasks.filter((t) => MANDATORY.includes(t.taskClass) && t.outcome !== 'pass').map((t) => ({ runId: r.record.runId, taskId: t.taskId, taskClass: t.taskClass, outcome: t.outcome })));
    return {
      candidateId, arm, split: runs[0]!.record.input.plan.split, evidenceClass: runs.every((r) => r.score.evidenceClass === 'measured') ? 'measured' : 'synthetic', classes, mandatoryFailures,
      areas: AREAS.flatMap((area) => TASK_CLASSES.flatMap((taskClass) => { const t = weakestFor(taskClass, runs.filter((r) => r.score.tasks.some((y) => y.taskClass === taskClass)), p.z)?.score.tasks.filter((x) => AREA_OF[x.family] === area && x.taskClass === taskClass) ?? []; return t.length ? [{ area, taskClass, ...tally(t, p.z) }] : []; })),
      allThresholdsMet: !mandatoryFailures.length && classes.every((x) => x.status === 'thresholds-met'),
    };
  });
  // Arms of one candidate, then candidates within one arm. Always the same tasks, always one class.
  const pairs = cells.flatMap((a, x) => cells.slice(x + 1).filter((b) => (a.candidateId === b.candidateId) !== (a.arm === b.arm)).map((b) => [a, b] as const));
  report.comparisons = pairs.flatMap(([a, b]) => TASK_CLASSES.flatMap((taskClass): PairResult[] => {
    const [ra, rb] = [weakestFor(taskClass, a.runs, p.z), weakestFor(taskClass, b.runs, p.z)] as const;
    const cell = [0, 0, 0, 0] as [number, number, number, number];
    for (const t of ra.score.tasks.filter((x) => x.taskClass === taskClass)) { const u = t.outcome === 'pass', v = rb.score.tasks.find((x) => x.taskId === t.taskId)?.outcome === 'pass'; cell[u && v ? 0 : u ? 1 : v ? 2 : 3] += 1; }
    const s = paired(...cell, p.z);
    if (!s.n) return [];
    // Variants of one task would inflate n, so they block the comparison too.
    const limit = p.maxInterventionRate;
    const withinInterventionLimit = (r: Scored): boolean => {
      if (limit === null || r.interventions === null) return false;
      const tasks = r.score.tasks.filter((t) => t.taskClass === taskClass);
      const intervened = tasks.filter((t) => r.interventions![t.taskId]! > 0).length;
      return tasks.length > 0 && intervened / tasks.length <= limit;
    };
    const usable = [ra, rb].every((r) => r.score.comparable && !r.score.repeated.length && !r.blockers.length && withinInterventionLimit(r))
      && ra.score.evidenceClass === rb.score.evidenceClass && ra.score.oracleDigest === rb.score.oracleDigest;
    const near = Math.abs(wilson(s.both + s.onlyA, s.n, p.z).lower - wilson(s.both + s.onlyB, s.n, p.z).lower) < p.tieMargin, clear = s.interval!.lower > 0 || s.interval!.upper < 0;
    return [{ ...s, taskClass, a: { candidateId: a.candidateId, arm: a.arm }, b: { candidateId: b.candidateId, arm: b.arm }, verdict: !usable ? 'blocked' : s.n < p.minTrials ? 'too-few-trials' : near || !clear ? 'no-clear-difference' : s.difference! > 0 ? 'a-higher' : 'b-higher' }];
  }));
  return report;
}

/** Whether a report may be shown: this shape, one row per area and class, and rows that add up to their class and to nothing else. */
export function reportProblems(r: TrialReport): Problem[] {
  if (!isRecord(r) || r.schema !== TRIAL_REPORT_SCHEMA || !Array.isArray(r.candidates) || !Array.isArray(r.problems) || !Array.isArray(r.comparisons)) return [problem('trial-report-schema', 'trials', `needs ${TRIAL_REPORT_SCHEMA}`)];
  const e: Problem[] = [];
  if (r.status === 'refused' && r.candidates.length) e.push(problem('trial-report-refused', 'trials', 'a refused report holds no results'));
  if (r.status === 'reported' && !(isRecord(r.policy) && typeof r.policy.z === 'number')) return [...e, problem('trial-report-schema', 'trials.policy')];
  r.candidates.forEach((c, i) => {
    const at = `trials.candidates.${i}`;
    if (!isRecord(c) || !Array.isArray(c.classes) || !Array.isArray(c.areas) || !oneOf(c.split, SPLITS) || ![...c.classes, ...c.areas].every((x) => isRecord(x) && oneOf(x.taskClass, TASK_CLASSES) && isUint(x.assigned) && isUint(x.passes) && x.passes <= x.assigned && isRecord(x.wilson))) { e.push(problem('trial-report-schema', at)); return; }
    if (['rate', 'passes', 'assigned'].some((k) => k in c)) e.push(problem('classes-pooled', at));
    const twice = (xs: readonly string[]): boolean => new Set(xs).size !== xs.length;
    if (twice(c.classes.map((x) => x.taskClass)) || twice(c.areas.map((x) => `${x.area} ${x.taskClass}`)) || c.classes.length !== TASK_CLASSES.length) e.push(problem('trial-report-rows', at, 'one row for each class, and for each area and class'));
    for (const x of [...c.classes, ...c.areas]) if (digest(x.wilson) !== digest(wilson(x.passes, x.assigned, r.policy!.z)) || x.rate !== (x.assigned ? x.passes / x.assigned : null)) e.push(problem('trial-report-rates', `${at}.${x.taskClass}`));
    for (const x of c.classes) {
      const mine = c.areas.filter((a) => a.taskClass === x.taskClass), sum = (k: 'passes' | 'assigned'): number => mine.reduce((n, a) => n + a[k], 0);
      if (x.runId !== null && (sum('passes') !== x.passes || sum('assigned') !== x.assigned) && x.assigned) e.push(problem('areas-do-not-add-up', `${at}.${x.taskClass}`));
    }
  });
  return e;
}

/** What is known today: nothing has been measured, and why. */
export const currentTrials = () => ({
  schema: TRIAL_REPORT_SCHEMA, status: 'blocked' as const, qualified: false as const,
  candidates: (['small-local', 'strong-reasoning', 'vision'] as const).map((kind) => ({ kind, status: 'not-measured' as const, needs: ['an admitted model generation', 'an admitted runtime', 'sealed tasks held by a custodian', 'an owner-set intervention limit'] })),
});
