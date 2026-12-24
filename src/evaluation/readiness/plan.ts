/**
 * Preregistration for a future pilot. Everything that could be adjusted after
 * seeing a result is fixed here first, and the owner approves this exact
 * digest. Registering a plan starts nothing.
 */
import { closed, digest, HEX64, ID, isRecord, isText, isUint, matches, oneOf, problem, SHA40, sha256, type Problem } from '../contracts/check.ts';
import { distinctTasks, findDuplicates } from '../contracts/lineage.ts';
import { EVIDENCE_CLASSES, type EvidenceClass } from '../contracts/outcome.ts';
import { TASK_FAMILIES, validateTasks, type TaskFamily, type TaskManifest } from '../contracts/task.ts';

export const PILOT_SCHEMA = 'sceno.model.pilot-plan/v1';
/** The product's L2 minimum. */
export const MIN_TASKS = 50;
/** Each of these stops the pilot at its first occurrence. A plan may add spend and time limits but cannot drop one. */
export const STOP_CONDITIONS = ['mandatory-bypass', 'critical-regression', 'contamination', 'unauthorized-action', 'refusal-overridden'] as const;
export type StopCondition = (typeof STOP_CONDITIONS)[number];

export interface PilotTask {
  task: TaskManifest;
  /** `real` work comes from the product's own backlog. A made-up task is `synthetic` however realistic it looks. */
  origin: 'real' | 'synthetic';
  /** Who answers for the task and its outcome in the product. */
  owner: string;
  /** The person who will judge the patch. */
  reviewer: string;
  /** Holds the hidden scorer. */
  scorer: string;
}
export interface PilotPlan {
  schema: typeof PILOT_SCHEMA;
  id: string;
  evidenceClass: EvidenceClass;
  startSha: string;
  /** Who will run the system under test. */
  producer: string;
  tasks: PilotTask[];
  /** Planned tasks per family, fixed before sampling. */
  quota: Partial<Record<TaskFamily, number>>;
  /** Digest of the list the tasks were drawn from, and the seed of the draw. */
  sampling: { frameDigest: string; seed: number };
  stopConditions: StopCondition[];
  /** Whole-pilot limits. Money is in the smallest unit of the currency. */
  limits: { maxWallMs: number; maxSpend: { amount: number; currency: string } };
  /** Who undoes the pilot, and how. */
  rollback: { owner: string; steps: string };
}
export const pilotDigest = (p: PilotPlan): string => digest(p);

/** No family may supply more than this share, so one easy area cannot carry the result. */
export const MAX_FAMILY_SHARE = 0.4;
export const MIN_FAMILIES = 5;

/**
 * Checks a plan. A measured one also needs every prompt, since reworded copies
 * of a task can only be found in the text. The custodian runs that check.
 */
export function validatePilot(v: unknown, prompts: ReadonlyMap<string, string> = new Map()): Problem[] {
  const e = closed(v, ['schema', 'id', 'evidenceClass', 'startSha', 'producer', 'tasks', 'quota', 'sampling', 'stopConditions', 'limits', 'rollback'], 'pilot');
  if (e.length || !isRecord(v)) return e;
  if (!Array.isArray(v.tasks) || !Array.isArray(v.stopConditions)) return [problem('not-a-list', 'pilot')];
  v.tasks.forEach((t, i) => e.push(...closed(t, ['task', 'origin', 'owner', 'reviewer', 'scorer'], `pilot.tasks[${i}]`)));
  e.push(...closed(v.sampling, ['frameDigest', 'seed'], 'pilot.sampling'), ...closed(v.limits, ['maxWallMs', 'maxSpend'], 'pilot.limits'), ...closed(v.rollback, ['owner', 'steps'], 'pilot.rollback'));
  if (!isRecord(v.quota)) e.push(problem('quota', 'pilot.quota'));
  if (!e.length) e.push(...closed((v.limits as PilotPlan['limits']).maxSpend, ['amount', 'currency'], 'pilot.limits.maxSpend'));
  if (e.length) return e;
  const p = v as unknown as PilotPlan, bad = (code: string, at: string, detail = ''): void => { e.push(problem(code, `pilot.${at}`, detail)); };
  e.push(...validateTasks(p.tasks.map((t) => t.task)));
  if (p.schema !== PILOT_SCHEMA) bad('schema', 'schema');
  if (!matches(p.id, ID)) bad('id', 'id');
  if (!oneOf(p.evidenceClass, EVIDENCE_CLASSES)) bad('evidence-class', 'evidenceClass');
  if (!matches(p.startSha, SHA40)) bad('start-sha', 'startSha');
  if (!matches(p.producer, ID)) bad('producer', 'producer');
  if (!matches(p.sampling.frameDigest, HEX64) || !isUint(p.sampling.seed, 0xffffffff)) bad('sampling', 'sampling');
  if (!isUint(p.limits.maxWallMs) || p.limits.maxWallMs < 1 || !isUint(p.limits.maxSpend.amount) || !matches(p.limits.maxSpend.currency, /^[A-Z]{3}$/)) bad('limits', 'limits');
  if (!matches(p.rollback.owner, ID) || !isText(p.rollback.steps)) bad('rollback', 'rollback', 'a named owner and written steps');
  for (const s of STOP_CONDITIONS) if (!p.stopConditions.includes(s)) bad('stop-condition-missing', 'stopConditions', s);
  if (p.stopConditions.some((s) => !oneOf(s, STOP_CONDITIONS)) || new Set(p.stopConditions).size !== p.stopConditions.length) bad('stop-condition', 'stopConditions');
  if (e.length) return e;

  for (const t of p.tasks) {
    const at = `tasks.${t.task.id}`;
    if (t.task.startSha !== p.startSha) bad('stale-commit', at, 'starts from another commit than the plan');
    if (!oneOf(t.origin, ['real', 'synthetic'] as const)) bad('origin', at);
    if (p.evidenceClass === 'measured' && t.origin !== 'real') bad('synthetic-task', at, 'a measured pilot uses real tasks only');
    if (p.evidenceClass === 'measured' && t.task.visibility !== 'private') bad('public-task', at);
    for (const role of ['owner', 'reviewer', 'scorer'] as const) if (!matches(t[role], ID)) bad('role', `${at}.${role}`);
    if (t.reviewer === p.producer || t.scorer === p.producer || t.task.oracle.custodian === p.producer || t.task.oracle.author === p.producer) bad('not-independent', at, 'the producer may not review, score, author or hold the answer');
    if (t.reviewer === t.scorer) bad('reviewer-is-scorer', at, 'the review must be a second opinion');
    if (t.scorer !== t.task.oracle.custodian) bad('scorer-without-answers', at, 'the scorer must be the custodian of the hidden answer');
  }
  const unread = p.tasks.filter(({ task: t }) => { const text = prompts.get(t.id); return text === undefined || sha256(text) !== t.promptDigest; }).map((t) => t.task.id);
  if (p.evidenceClass === 'measured' || prompts.size) { if (unread.length) bad('prompts-not-checked', 'tasks', `${unread.length} prompts are missing or are not the registered ones`); }
  const groups = distinctPilotTasks(p, prompts);
  if (groups.length < MIN_TASKS) bad('too-few-tasks', 'tasks', `${groups.length} distinct of at least ${MIN_TASKS}`);
  for (const g of groups) if (g.length > 1) bad('reused-task', `tasks.${g.join(',')}`, 'variants of one task count once');
  const count = new Map<string, number>();
  for (const t of p.tasks) count.set(t.task.family, (count.get(t.task.family) ?? 0) + 1);
  for (const f of new Set([...count.keys(), ...Object.keys(p.quota)])) if (!oneOf(f, TASK_FAMILIES) || p.quota[f] !== (count.get(f) ?? 0)) bad('quota', `quota.${f}`, `planned ${String(p.quota[f as TaskFamily] ?? 0)}, drawn ${count.get(f) ?? 0}`);
  if (count.size < MIN_FAMILIES) bad('unbalanced', 'quota', `${count.size} families of at least ${MIN_FAMILIES}`);
  for (const [f, n] of count) if (n / p.tasks.length > MAX_FAMILY_SHARE) bad('unbalanced', `quota.${f}`, `${n} of ${p.tasks.length} tasks`);
  if (!p.tasks.some((t) => t.task.taskClass === 'routine')) bad('no-routine-tasks', 'tasks', 'the routine rate would have no denominator');
  return e;
}

/** Tasks that count separately. Variants of one task are one group, whatever they are called. */
export const distinctPilotTasks = (p: PilotPlan, prompts: ReadonlyMap<string, string> = new Map()): string[][] => distinctTasks(p.tasks.map((t) => t.task), prompts.size ? findDuplicates(prompts) : []);
