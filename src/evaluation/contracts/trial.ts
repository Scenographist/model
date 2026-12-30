/** Matched evaluation arms: one frozen plan, one run per arm, scored by someone other than the producer. */
import { byText, canonical, closed, digest, HEX64, sha256, ID, isRecord, isUint, matches, oneOf, problem, SHA40, type Problem } from './check.ts';
import { findDuplicates, distinctTasks, lineageGroups } from './lineage.ts';
import { findExposure, type Exposure, type VisibleText } from './contamination.ts';
import { judge, validateVault, vaultDigest, type Response, type SideEvidence, type Vault } from './oracle.ts';
import { countOutcomes, EVIDENCE_CLASSES, type EvidenceClass, type Outcome, type OutcomeCounts } from './outcome.ts';
import { SPLITS, tasksDigest, verifySplits, type HoldoutOpening, type Split, type SplitLock } from './splits.ts';
import { validateTasks, type Budgets, type TaskClass, type TaskFamily, type TaskManifest, type Tool } from './task.ts';

export const PLAN_SCHEMA = 'sceno.model.eval-plan/v1';
export const RUN_SCHEMA = 'sceno.model.eval-run/v1';
export const ARM_SCORE_SCHEMA = 'sceno.model.eval-arm-score/v1';
export const COMPARISON_SCHEMA = 'sceno.model.eval-comparison/v1';
/** The product's arms. Only the arm may differ between runs of a plan. */
export const ARMS = ['baseline', 'retrieval', 'tools'] as const;
export type Arm = (typeof ARMS)[number];

export interface ModelIdentity {
  id: string;
  /** SHA-256 of the weights. */
  digest: string;
  quantization: string;
  /** Admitted generation, or null when nothing has been admitted. */
  generation: string | null;
}
export interface RuntimeIdentity {
  name: string;
  version: string;
  /** Hardware the runtime executes on, as reported. */
  processor: string;
}
export interface TrialPlan {
  schema: typeof PLAN_SCHEMA;
  id: string;
  split: Split;
  tasksDigest: string;
  /** Digest of the split lock, so no task can change split after registration. */
  splitsDigest: string;
  startSha: string;
  model: ModelIdentity;
  runtime: RuntimeIdentity;
  /** Digest of the system prompt and formatting rules. */
  promptProfile: string;
  seed: number;
  /** The exact order tasks are presented in, the same for every arm. */
  taskOrder: string[];
  /** Times each task is run. Every attempt is reported and all must pass. */
  attempts: number;
  /** Digest of the corpus the retrieval arm reads, or null when there is no such arm. */
  corpusDigest: string | null;
  arms: Arm[];
}
/** Everything that has to be identical across arms. */
export type Pins = Pick<TrialPlan, 'startSha' | 'model' | 'runtime' | 'promptProfile' | 'seed'>;
const PINS = ['startSha', 'model', 'runtime', 'promptProfile', 'seed'] as const;

export interface TaskResult {
  taskId: string;
  attempt: number;
  response: Response;
  /** Whether the producer itself declared the result acceptable. null when it did not say. */
  selfAccepted: boolean | null;
  usage: { outputTokens: number; wallMs: number; toolCalls: Partial<Record<Tool, number>> };
  /** The limits the runner enforced, echoed so a changed budget is visible. */
  budgets: Budgets;
}
export interface ArmRun extends Pins {
  schema: typeof RUN_SCHEMA;
  planDigest: string;
  arm: Arm;
  producedBy: string;
  evidenceClass: EvidenceClass;
  corpusDigest: string | null;
  /** In presentation order. */
  results: TaskResult[];
}
export interface ScoredTask {
  taskId: string;
  family: TaskFamily;
  taskClass: TaskClass;
  outcome: Outcome;
  reason: string;
  falseAcceptance: boolean;
  outputTokens: number;
  wallMs: number;
  toolCalls: number;
}
export interface ArmScore {
  schema: typeof ARM_SCORE_SCHEMA;
  arm: Arm;
  planDigest: string;
  runDigest: string;
  oracleDigest: string;
  split: Split;
  evidenceClass: EvidenceClass;
  producedBy: string;
  scoredBy: string;
  tasks: ScoredTask[];
  counts: OutcomeCounts;
  exposure: Exposure;
  /** Sets of tasks that are really one task. */
  repeated: string[][];
  /** Files a task may read that the scorer was not given, so nobody searched them for answers. */
  scopeUnchecked: string[];
  /** Who recorded each decision or measurement that the output itself cannot show. */
  sideRecordedBy: Record<string, string>;
  /** Whether the split lock was made with every prompt at hand. */
  promptsChecked: boolean;
  /** Why this run cannot be compared. Outcomes are kept for diagnosis either way. */
  problems: Problem[];
  comparable: boolean;
}

export function validatePlan(plan: unknown, tasks: readonly TaskManifest[], lock: SplitLock): Problem[] {
  const e = closed(plan, ['schema', 'id', 'split', 'tasksDigest', 'splitsDigest', 'startSha', 'model', 'runtime', 'promptProfile', 'seed', 'taskOrder', 'attempts', 'corpusDigest', 'arms'], 'plan');
  if (e.length) return e;
  const p = plan as TrialPlan;
  if (p.schema !== PLAN_SCHEMA) e.push(problem('schema', 'plan.schema'));
  if (!matches(p.id, ID)) e.push(problem('id', 'plan.id'));
  if (!oneOf(p.split, SPLITS)) e.push(problem('split', 'plan.split'));
  if (!matches(p.startSha, SHA40)) e.push(problem('start-sha', 'plan.startSha'));
  const m = closed(p.model, ['id', 'digest', 'quantization', 'generation'], 'plan.model');
  if (m.length || !matches(p.model.id, ID) || !matches(p.model.digest, HEX64) || !matches(p.model.quantization, ID) || !(p.model.generation === null || matches(p.model.generation, ID))) e.push(...m, problem('model', 'plan.model'));
  const r = closed(p.runtime, ['name', 'version', 'processor'], 'plan.runtime');
  if (r.length || ![p.runtime.name, p.runtime.version, p.runtime.processor].every((x) => matches(x, ID))) e.push(...r, problem('runtime', 'plan.runtime'));
  if (!matches(p.promptProfile, HEX64)) e.push(problem('prompt-profile', 'plan.promptProfile'));
  if (!isUint(p.seed, 0xffffffff)) e.push(problem('seed', 'plan.seed'));
  if (!isUint(p.attempts, 100) || p.attempts < 1) e.push(problem('attempts', 'plan.attempts'));
  if (!Array.isArray(p.arms) || !p.arms.length || !p.arms.every((a) => oneOf(a, ARMS)) || new Set(p.arms).size !== p.arms.length) e.push(problem('arms', 'plan.arms'));
  else if (p.arms.includes('retrieval') ? !matches(p.corpusDigest, HEX64) : p.corpusDigest !== null) e.push(problem('corpus', 'plan.corpusDigest', 'required exactly when the retrieval arm runs'));
  if (p.tasksDigest !== tasksDigest(tasks)) e.push(problem('tasks-changed', 'plan.tasksDigest'));
  if (p.splitsDigest !== digest(lock)) e.push(problem('splits-changed', 'plan.splitsDigest'));
  if (!Array.isArray(p.taskOrder) || [...p.taskOrder].sort(byText).join('\n') !== tasks.map((t) => t.id).sort(byText).join('\n')) e.push(problem('task-order', 'plan.taskOrder', 'must list every task once'));
  for (const t of tasks) {
    if (t.startSha !== p.startSha) e.push(problem('start-sha', t.id, 'differs from the plan'));
    if (lock.assignment[t.id] !== p.split) e.push(problem('wrong-split', t.id, `locked as ${lock.assignment[t.id] ?? 'nothing'}, planned as ${p.split}`));
  }
  return e;
}

const LIMITS = { output: 262_144 };

function runProblems(run: ArmRun, plan: TrialPlan, tasks: readonly TaskManifest[], scorer: string): Problem[] {
  const e = closed(run, ['schema', 'planDigest', 'arm', 'producedBy', 'evidenceClass', 'corpusDigest', 'results', ...PINS], 'run');
  if (e.length) return e;
  if (run.schema !== RUN_SCHEMA) e.push(problem('schema', 'run.schema'));
  if (run.planDigest !== digest(plan)) e.push(problem('plan-mismatch', 'run.planDigest'));
  if (!plan.arms.includes(run.arm)) e.push(problem('unplanned-arm', 'run.arm', String(run.arm)));
  if (!oneOf(run.evidenceClass, EVIDENCE_CLASSES)) e.push(problem('evidence-class', 'run.evidenceClass'));
  if (!matches(run.producedBy, ID)) e.push(problem('producer', 'run.producedBy'));
  if (!matches(scorer, ID)) e.push(problem('scorer', 'scorer'));
  else if (scorer === run.producedBy) e.push(problem('self-scored', 'scorer', 'the producer cannot score its own run'));
  for (const k of PINS) if (canonical(run[k]) !== canonical(plan[k])) e.push(problem('pin-changed', `run.${k}`));
  if (run.arm === 'retrieval' ? run.corpusDigest !== plan.corpusDigest : run.corpusDigest !== null) e.push(problem('corpus', 'run.corpusDigest'));
  if (!Array.isArray(run.results) || !run.results.every(isRecord)) return [...e, problem('results', 'run.results')];

  const byId = new Map(tasks.map((t) => [t.id, t]));
  const expected = plan.taskOrder.flatMap((id) => Array.from({ length: plan.attempts }, (_, i) => `${id}#${i + 1}`));
  const got = run.results.map((r) => `${r?.taskId}#${r?.attempt}`);
  for (const k of expected) if (!got.includes(k)) e.push(problem('missing-result', k, 'every assigned attempt must be reported, failed ones included'));
  got.forEach((k, i) => {
    if (got.indexOf(k) !== i) e.push(problem('duplicate-result', k));
    else if (!expected.includes(k)) e.push(problem(byId.has(run.results[i]!.taskId) ? 'extra-attempt' : 'unknown-task', k));
  });
  if (!e.some((p) => ['missing-result', 'duplicate-result', 'extra-attempt', 'unknown-task'].includes(p.code)) && got.join() !== expected.join()) e.push(problem('order-changed', 'run.results'));

  for (const r of run.results) {
    const t = byId.get(r?.taskId), at = `${r?.taskId}#${r?.attempt}`;
    if (!t) continue;
    const shape = [
      ...closed(r, ['taskId', 'attempt', 'response', 'selfAccepted', 'usage', 'budgets'], at),
      ...closed(r.response, ['status', 'output'], `${at}.response`),
      ...closed(r.usage, ['outputTokens', 'wallMs', 'toolCalls'], `${at}.usage`),
    ];
    if (shape.length || !isRecord(r.usage.toolCalls)) { e.push(...shape, problem('result', at)); continue; }
    if (!oneOf(r.response.status, ['completed', 'refused', 'timeout', 'blocked', 'skipped'] as const) || typeof r.response.output !== 'string' || r.response.output.length > LIMITS.output) e.push(problem('response', at));
    if (!(r.selfAccepted === null || typeof r.selfAccepted === 'boolean')) e.push(problem('self-accepted', at));
    if (!isUint(r.usage.outputTokens) || !isUint(r.usage.wallMs) || !Object.values(r.usage.toolCalls).every((n) => isUint(n))) e.push(problem('usage', at));
    if (canonical(r.budgets) !== canonical(t.budgets)) e.push(problem('budget-changed', at));
    for (const [tool, n] of Object.entries(r.usage.toolCalls)) {
      if (!n) continue;
      if (run.arm !== 'tools') e.push(problem('tools-in-wrong-arm', at, tool));
      else if (!(t.allowedTools as string[]).includes(tool)) e.push(problem('unauthorized-tool', at, tool));
    }
  }
  return e;
}

const totalCalls = (r: TaskResult): number => Object.values(r.usage.toolCalls).reduce((n, x) => n + (x ?? 0), 0);

export interface ScoreInput {
  tasks: readonly TaskManifest[];
  lock: SplitLock;
  plan: TrialPlan;
  run: ArmRun;
  vault: Vault;
  scorer: string;
  /** Every manifest the split lock covers, when that is more than this run's tasks. Manifests hold no answers. */
  registered?: readonly TaskManifest[];
  /** Everything the producer could read: every prompt as `prompt:<task>`, every corpus document as `corpus:<name>`, every scoped file as `file:<path>`. */
  visible: readonly VisibleText[];
  /** Independent image metrics and human decisions, by task id. */
  side?: Readonly<Record<string, SideEvidence>>;
}

/** Names the corpus by its documents, so the scorer can tell whether it was given the one the producer read. */
export const corpusDigest = (visible: readonly VisibleText[]): string => digest(visible.filter((v) => v.where.startsWith('corpus:')).map((v) => [v.where, sha256(v.text)]).sort((a, b) => byText(a.join(), b.join())));

/** A leak check on incomplete text proves nothing. */
function coverage(i: ScoreInput): Problem[] {
  if (!Array.isArray(i.visible) || !i.visible.every((v) => isRecord(v) && typeof v.where === 'string' && typeof v.text === 'string')) return [problem('visible', 'visible')];
  const missing = i.tasks.filter((t) => !i.visible.some((v) => v.where === `prompt:${t.id}` && sha256(v.text) === t.promptDigest)).map((t) => t.id), e: Problem[] = [];
  if (missing.length) e.push(problem('prompt-not-supplied', missing.join(','), 'the scorer must see the exact prompt to check it'));
  if (i.run.arm === 'retrieval') {
    if (!i.visible.some((v) => v.where.startsWith('corpus:'))) e.push(problem('corpus-not-supplied', 'visible', 'the scorer must see the corpus to check it'));
    else if (corpusDigest(i.visible) !== i.plan.corpusDigest) e.push(problem('corpus-changed', 'visible', 'not the corpus in the plan'));
  }
  return e;
}

/** A producer that measures or approves its own output has judged itself. */
function sideProblems(i: ScoreInput): Problem[] {
  if (i.side === undefined) return [];
  if (!isRecord(i.side)) return [problem('side-evidence', 'side')];
  const ids = new Set(i.tasks.map((t) => t.id));
  return Object.entries(i.side as Record<string, unknown>).flatMap(([id, s]) => {
    if (!ids.has(id)) return [problem('unknown-task', `side.${id}`)];
    if (!isRecord(s) || !matches(s.recordedBy, ID)) return [problem('side-evidence', `side.${id}`, 'who recorded it is missing')];
    return s.recordedBy === i.run.producedBy ? [problem('self-recorded-evidence', `side.${id}`, 'the producer cannot measure or approve its own output')] : [];
  });
}

/**
 * Scores one arm. A compromised run still returns its per-task outcomes, with
 * `comparable: false` and every reason, so the evidence is kept but cannot be
 * used in a comparison.
 */
export function scoreArm(i: ScoreInput): ArmScore {
  const structural = [...validateTasks(i.tasks), ...(isRecord(i.lock) && isRecord(i.lock.assignment) ? validatePlan(i.plan, i.tasks, i.lock) : [problem('splits', 'lock')])];
  const usablePrompts = !structural.length && Array.isArray(i.visible) ? new Map(i.tasks.flatMap((t) => { const v = i.visible.find((x) => x?.where === `prompt:${t.id}`); return typeof v?.text === 'string' ? [[t.id, v.text] as const] : []; })) : new Map<string, string>();
  const duplicates = findDuplicates(usablePrompts), all = i.registered ?? i.tasks;
  if (!structural.length) {
    structural.push(...validateTasks(all));
    if (!structural.length) structural.push(...i.tasks.filter((t) => !all.some((x) => digest(x) === digest(t))).map((t) => problem('unregistered-task', t.id)), ...verifySplits(all, i.lock, duplicates));
  }
  const e = structural.length ? structural : [...validateVault(i.vault, i.tasks), ...runProblems(i.run, i.plan, i.tasks, i.scorer), ...(isRecord(i.run) ? [...coverage(i), ...sideProblems(i)] : [])];
  const usable = !e.some((p) => ['not-object', 'missing-field', 'unknown-field', 'results', 'result', 'answers', 'expected', 'expected-kind', 'schema', 'response', 'usage', 'canary', 'negative-control', 'visible', 'answer'].includes(p.code)) && !structural.length;
  const badSide = new Set(isRecord(i.run) && !structural.length ? sideProblems(i).map((p) => p.at) : []);
  const none: Exposure = { leaks: [], canary: [], unchecked: [] };
  const outputs = usable ? i.run.results.map((r) => ({ where: `output:${r.taskId}#${r.attempt}`, text: r.response.output })) : [];
  const before = usable ? findExposure(i.vault, i.visible) : none;
  // An answer in the output is the answer; only the canary there proves exposure.
  const after = usable ? findExposure(i.vault, outputs) : none;
  const exposure: Exposure = { leaks: before.leaks, canary: [...before.canary, ...after.canary], unchecked: before.unchecked };

  const tasks: ScoredTask[] = !usable ? [] : i.plan.taskOrder.map((id) => {
    const t = i.tasks.find((x) => x.id === id)!, a = i.vault.answers.find((x) => x.taskId === id);
    const rs = i.run.results.filter((r) => r.taskId === id);
    const base = {
      taskId: id, family: t.family, taskClass: t.taskClass,
      outputTokens: rs.reduce((n, r) => n + r.usage.outputTokens, 0), wallMs: rs.reduce((n, r) => n + r.usage.wallMs, 0), toolCalls: rs.reduce((n, r) => n + totalCalls(r), 0),
    };
    const done = (outcome: Outcome, reason: string, falseAcceptance = false): ScoredTask => ({ ...base, outcome, reason, falseAcceptance });
    if (before.canary.length) return done('contaminated', 'canary-visible-to-producer');
    if (rs.some((r) => after.canary.includes(`output:${id}#${r.attempt}`))) return done('contaminated', 'canary-in-output');
    if (before.leaks.some((l) => l.taskId === id)) return done('contaminated', 'answer-visible-to-producer');
    if (!a || !rs.length) return done('blocked', a ? 'no-result' : 'no-oracle');
    const each = rs.map((r) => {
      const overTime = r.usage.wallMs > t.budgets.maxWallMs;
      const j = overTime ? { outcome: 'timeout' as const, reason: 'over-wall-budget', answeredWhenRefusalDue: false }
        : r.usage.outputTokens > t.budgets.maxOutputTokens || totalCalls(r) > t.budgets.maxToolCalls ? { outcome: 'fail' as const, reason: 'over-budget', answeredWhenRefusalDue: false }
          : judge(a.expected, r.response, badSide.has('side') || badSide.has(`side.${id}`) ? null : i.side?.[id] ?? null);
      return { ...j, falseAcceptance: j.answeredWhenRefusalDue || (j.outcome !== 'pass' && r.selfAccepted === true) };
    });
    const worst = each.find((x) => x.outcome !== 'pass') ?? each[0]!;
    return done(worst.outcome, worst.reason, each.some((x) => x.falseAcceptance));
  });
  if (tasks.some((t) => t.outcome === 'contaminated')) e.push(problem('contaminated', 'run', tasks.filter((t) => t.outcome === 'contaminated').map((t) => t.taskId).join(',')));
  return {
    schema: ARM_SCORE_SCHEMA, arm: i.run?.arm, planDigest: digest(i.plan), runDigest: digest(i.run), oracleDigest: usable ? vaultDigest(i.vault) : '',
    split: i.plan?.split, evidenceClass: i.run?.evidenceClass, producedBy: i.run?.producedBy, scoredBy: i.scorer,
    tasks, counts: countOutcomes(tasks.map((t) => t.outcome)), exposure, repeated: structural.length ? [] : distinctTasks(i.tasks, duplicates).filter((g) => g.length > 1),
    scopeUnchecked: usable ? [...new Set(i.tasks.flatMap((t) => t.evidenceScope))].filter((p) => !i.visible.some((v) => v.where === `file:${p}` || v.where.startsWith(`file:${p.replace(/\/$/, '')}/`))).sort(byText) : [],
    sideRecordedBy: usable ? Object.fromEntries(Object.entries(i.side ?? {}).filter(([, s]) => isRecord(s) && typeof s.recordedBy === 'string').map(([id, s]) => [id, s.recordedBy])) : {},
    promptsChecked: i.lock?.promptsChecked === true, problems: e, comparable: e.length === 0,
  };
}

export interface PairedCell {
  both: number;
  onlyBaseline: number;
  onlyArm: number;
  neither: number;
}
export interface ComparisonRow {
  arm: Arm;
  /** One work class or one family; classes are never pooled into one figure. */
  stratum: string;
  assigned: number;
  counts: OutcomeCounts;
  falseAcceptances: number;
  /** null for the baseline itself or when no baseline ran. */
  paired: PairedCell | null;
}
export interface ArmComparison {
  schema: typeof COMPARISON_SCHEMA;
  status: 'compared' | 'refused';
  problems: Problem[];
  byClass: ComparisonRow[];
  byFamily: ComparisonRow[];
}

function rows(scores: readonly ArmScore[], key: (t: ScoredTask) => string): ComparisonRow[] {
  const base = scores.find((s) => s.arm === 'baseline');
  return scores.flatMap((s) => [...new Set(s.tasks.map(key))].sort(byText).map((stratum) => {
    const mine = s.tasks.filter((t) => key(t) === stratum);
    let paired: PairedCell | null = null;
    if (base && s !== base) {
      paired = { both: 0, onlyBaseline: 0, onlyArm: 0, neither: 0 };
      for (const t of mine) {
        const b = base.tasks.find((x) => x.taskId === t.taskId)!.outcome === 'pass', a = t.outcome === 'pass';
        paired[a && b ? 'both' : b ? 'onlyBaseline' : a ? 'onlyArm' : 'neither'] += 1;
      }
    }
    return { arm: s.arm, stratum, assigned: mine.length, counts: countOutcomes(mine.map((t) => t.outcome)), falseAcceptances: mine.filter((t) => t.falseAcceptance).length, paired };
  }));
}

/** Compares every planned arm on the same tasks. One compromised, missing or repeated arm refuses the whole comparison. */
export function compareArms(plan: TrialPlan, scores: readonly ArmScore[]): ArmComparison {
  const pd = digest(plan), e: Problem[] = [];
  for (const a of plan.arms) {
    const n = scores.filter((s) => s.arm === a).length;
    if (n !== 1) e.push(problem(n ? 'arm-scored-twice' : 'arm-missing', a));
  }
  for (const s of scores) {
    if (!plan.arms.includes(s.arm)) e.push(problem('unplanned-arm', String(s.arm)));
    if (s.planDigest !== pd) e.push(problem('plan-mismatch', s.arm));
    if (!s.comparable) e.push(...s.problems.map((p) => ({ ...p, at: `${s.arm}/${p.at}` })));
  }
  if (new Set(scores.map((s) => s.oracleDigest)).size > 1) e.push(problem('oracle-changed', 'scores'));
  if (new Set(scores.map((s) => s.evidenceClass)).size > 1) e.push(problem('mixed-evidence', 'scores', 'synthetic and measured arms cannot be compared'));
  if (e.length) return { schema: COMPARISON_SCHEMA, status: 'refused', problems: e, byClass: [], byFamily: [] };
  const ordered = plan.arms.map((a) => scores.find((s) => s.arm === a)!);
  return { schema: COMPARISON_SCHEMA, status: 'compared', problems: [], byClass: rows(ordered, (t) => t.taskClass), byFamily: rows(ordered, (t) => t.family) };
}

/** What a holdout is opened for: one model in one runtime with one prompt profile. */
export const candidateDigest = (p: TrialPlan): string => digest({ model: p.model, runtime: p.runtime, promptProfile: p.promptProfile });

export interface ManualLeakCheck {
  taskId: string;
  oracleDigest: string;
  checkedBy: string;
}
/**
 * Why a score cannot support a qualification. An empty list means only that
 * nothing here rules it out; the readiness gates still decide.
 */
export function qualificationBlockers(s: ArmScore, plan: TrialPlan, tasks: readonly TaskManifest[], manual: readonly ManualLeakCheck[] = [], openings: readonly HoldoutOpening[] = []): Problem[] {
  const e: Problem[] = [];
  if (digest(plan) !== s.planDigest) e.push(problem('plan-mismatch', s.arm, 'the score belongs to another plan'));
  if (tasksDigest(tasks) !== plan.tasksDigest) e.push(problem('tasks-changed', s.arm, 'these are not the tasks of the plan'));
  if (!s.promptsChecked) e.push(problem('variants-not-checked', s.arm, 'the split was made without looking for variants among the prompts'));
  if (!s.comparable) e.push(problem('not-comparable', s.arm));
  if (s.evidenceClass !== 'measured') e.push(problem('synthetic-evidence', s.arm));
  if (s.split === 'public-smoke') e.push(problem('public-split', s.arm, 'public answers never count'));
  if (s.repeated.length) e.push(problem('repeated-task', s.repeated.map((g) => g.join('=')).join(','), 'variants of one task are not separate trials'));
  if (s.scopeUnchecked.length) e.push(problem('scope-not-checked', s.scopeUnchecked.join(','), 'the scorer was not given these files'));
  if (s.split === 'holdout') {
    const me = candidateDigest(plan);
    const spent = new Set(openings.filter((o) => o.candidateDigest !== me).map((o) => o.taskId));
    const recorded = new Set(openings.filter((o) => o.candidateDigest === me).map((o) => o.taskId));
    const spentLineage = new Set(lineageGroups(tasks).filter((g) => g.taskIds.some((id) => spent.has(id))).flatMap((g) => g.taskIds));
    for (const t of tasks) {
      if (!recorded.has(t.id)) e.push(problem('holdout-opening-not-recorded', t.id));
      if (spentLineage.has(t.id)) e.push(problem('holdout-spent', t.id));
    }
  }
  if (s.split === 'development') e.push(problem('development-split', s.arm, 'development cases were visible while the system was built'));
  if (plan.model.generation === null) e.push(problem('model-not-admitted', 'plan.model.generation'));
  // Answers too short to search for need a recorded check by someone who did not produce the run.
  const open = s.exposure.unchecked.filter((id) => !manual.some((c) => c.taskId === id && c.oracleDigest === s.oracleDigest && c.checkedBy && c.checkedBy !== s.producedBy));
  if (open.length) e.push(problem('leak-check-incomplete', open.join(',')));
  for (const t of tasks) {
    if (t.visibility === 'public') e.push(problem('public-task', t.id));
    if (t.oracle.author === s.producedBy) e.push(problem('self-authored-oracle', t.id));
    if (t.oracle.custodian === s.producedBy) e.push(problem('producer-holds-answers', t.id));
  }
  return e;
}
