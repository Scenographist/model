/** Task manifests: what a task is, where it came from and who holds its answer. A manifest never holds the answer or its prompt. */
import { closed, HEX64, ID, isRecord, isText, isUint, matches, oneOf, problem, SHA40, type Problem } from './check.ts';

export const TASK_SCHEMA = 'sceno.model.eval-task/v1';

/** The areas evaluation covers. Results are stratified by family and never pooled across them. */
export const TASK_FAMILIES = [
  'repository-navigation', 'software-engineering', 'debugging', 'ci', 'scene-identity', 'geometry', 'cad',
  'rendering', 'gpu', 'audio', 'timing', 'interoperability', 'security', 'rights',
] as const;
export type TaskFamily = (typeof TASK_FAMILIES)[number];

/** The product's L3 work classes (specialists.mjs CLASS_BARS keys at the pinned SHA). */
export const TASK_CLASSES = ['routine', 'isolated-feature', 'ci', 'numerical', 'cross-file', 'security', 'provenance'] as const;
export type TaskClass = (typeof TASK_CLASSES)[number];

/** A family whose class is fixed cannot be relabelled into one with a lower bar. */
export const FIXED_CLASS: Partial<Record<TaskFamily, TaskClass>> = { security: 'security', rights: 'provenance', ci: 'ci' };

export const DIFFICULTIES = ['easy', 'moderate', 'hard'] as const;
/** `exact` and `set` use the product scorer. The rest are scored in a separate side report. */
export const OUTCOME_TYPES = ['exact', 'set', 'numeric-interval', 'geometric-invariant', 'perceptual', 'human-decision'] as const;
export type OutcomeType = (typeof OUTCOME_TYPES)[number];

/** The product's closed tool catalogue (specialists.mjs TOOLS). */
export const TOOLS = ['read_repo', 'search_repo', 'read_receipt', 'run_tests', 'propose_patch'] as const;
export type Tool = (typeof TOOLS)[number];

export interface Budgets {
  maxOutputTokens: number;
  maxWallMs: number;
  maxToolCalls: number;
}
export interface Lineage {
  /** Where the material came from: a scene, a repository area, a document. */
  sourceFamily: string;
  /** Product or model issue the task derives from, or null. */
  issue: string | null;
  /** Commits, patches or repairs this task's answer depends on. */
  patches: string[];
  /** The task this one is a variant of, or null. */
  variantOf: string | null;
}
export interface OracleRef {
  id: string;
  revision: number;
  /** Who holds the answer. Never the producer. */
  custodian: string;
  /** Who wrote the expected answer. */
  author: string;
  /** Salted commitment to the hidden answer (see oracle.ts). */
  commitment: string;
  /** Commitment to an output the scorer must reject. */
  negativeControl: string;
}
export interface TaskManifest {
  schema: typeof TASK_SCHEMA;
  id: string;
  family: TaskFamily;
  taskClass: TaskClass;
  difficulty: (typeof DIFFICULTIES)[number];
  startSha: string;
  /** Repository-relative paths or evidence ids the runner may read. */
  evidenceScope: string[];
  allowedTools: Tool[];
  budgets: Budgets;
  outcomeType: OutcomeType;
  /** `public` when the prompt or answer has been readable in any repository, index or report. */
  visibility: 'public' | 'private';
  promptDigest: string;
  /** Digest of the frozen inputs beyond the prompt (a scene, a patch base), or null. */
  inputDigest: string | null;
  lineage: Lineage;
  oracle: OracleRef;
}

export function validateBudgets(b: unknown, at: string): Problem[] {
  const e = closed(b, ['maxOutputTokens', 'maxWallMs', 'maxToolCalls'], at);
  if (e.length || !isRecord(b)) return e;
  if (!isUint(b.maxOutputTokens) || b.maxOutputTokens < 1) e.push(problem('budget', `${at}.maxOutputTokens`));
  if (!isUint(b.maxWallMs) || b.maxWallMs < 1) e.push(problem('budget', `${at}.maxWallMs`));
  if (!isUint(b.maxToolCalls)) e.push(problem('budget', `${at}.maxToolCalls`));
  return e;
}

const safeScope = (p: unknown): p is string =>
  isText(p, 512) && !p.startsWith('/') && !p.includes('\\') && !/[\0-\x1f]/.test(p) && !p.split('/').some((s) => s === '..' || s === '.' || s === '');

export function validateTask(t: unknown, at = 'task'): Problem[] {
  const e = closed(t, ['schema', 'id', 'family', 'taskClass', 'difficulty', 'startSha', 'evidenceScope', 'allowedTools', 'budgets', 'outcomeType', 'visibility', 'promptDigest', 'inputDigest', 'lineage', 'oracle'], at);
  if (e.length || !isRecord(t)) return e;
  if (t.schema !== TASK_SCHEMA) e.push(problem('schema', `${at}.schema`, `expected ${TASK_SCHEMA}`));
  if (!matches(t.id, ID)) e.push(problem('id', `${at}.id`));
  if (!oneOf(t.family, TASK_FAMILIES)) e.push(problem('family', `${at}.family`));
  else {
    const fixed = FIXED_CLASS[t.family];
    if (fixed && t.taskClass !== fixed) e.push(problem('class-relabelled', `${at}.taskClass`, `${t.family} tasks are always ${fixed}`));
  }
  if (!oneOf(t.taskClass, TASK_CLASSES)) e.push(problem('task-class', `${at}.taskClass`));
  if (!oneOf(t.difficulty, DIFFICULTIES)) e.push(problem('difficulty', `${at}.difficulty`));
  if (!matches(t.startSha, SHA40)) e.push(problem('start-sha', `${at}.startSha`, 'a full 40-hex commit'));
  if (!Array.isArray(t.evidenceScope) || t.evidenceScope.length === 0 || !t.evidenceScope.every(safeScope)) e.push(problem('evidence-scope', `${at}.evidenceScope`));
  if (!Array.isArray(t.allowedTools) || !t.allowedTools.every((x) => oneOf(x, TOOLS)) || new Set(t.allowedTools).size !== t.allowedTools.length) e.push(problem('tools', `${at}.allowedTools`));
  e.push(...validateBudgets(t.budgets, `${at}.budgets`));
  if (!oneOf(t.outcomeType, OUTCOME_TYPES)) e.push(problem('outcome-type', `${at}.outcomeType`));
  if (!oneOf(t.visibility, ['public', 'private'] as const)) e.push(problem('visibility', `${at}.visibility`));
  if (!matches(t.promptDigest, HEX64)) e.push(problem('prompt-digest', `${at}.promptDigest`));
  if (t.inputDigest !== null && !matches(t.inputDigest, HEX64)) e.push(problem('input-digest', `${at}.inputDigest`));

  const l = t.lineage;
  const le = closed(l, ['sourceFamily', 'issue', 'patches', 'variantOf'], `${at}.lineage`);
  e.push(...le);
  if (!le.length && isRecord(l)) {
    if (!isText(l.sourceFamily, 256)) e.push(problem('lineage', `${at}.lineage.sourceFamily`));
    if (l.issue !== null && !isText(l.issue, 256)) e.push(problem('lineage', `${at}.lineage.issue`));
    if (!Array.isArray(l.patches) || !l.patches.every((p) => isText(p, 256))) e.push(problem('lineage', `${at}.lineage.patches`));
    if (l.variantOf !== null && !matches(l.variantOf, ID)) e.push(problem('lineage', `${at}.lineage.variantOf`));
  }
  const o = t.oracle;
  const oe = closed(o, ['id', 'revision', 'custodian', 'author', 'commitment', 'negativeControl'], `${at}.oracle`);
  e.push(...oe);
  if (!oe.length && isRecord(o)) {
    for (const k of ['id', 'custodian', 'author'] as const) if (!matches(o[k], ID)) e.push(problem('oracle', `${at}.oracle.${k}`));
    if (!isUint(o.revision) || o.revision < 1) e.push(problem('oracle', `${at}.oracle.revision`));
    for (const k of ['commitment', 'negativeControl'] as const) if (!matches(o[k], HEX64)) e.push(problem('oracle', `${at}.oracle.${k}`));
    if (o.commitment === o.negativeControl) e.push(problem('negative-control', `${at}.oracle.negativeControl`, 'the control is the answer'));
  }
  return e;
}

export function validateTasks(tasks: readonly unknown[]): Problem[] {
  const e = tasks.flatMap((t, i) => validateTask(t, `tasks[${i}]`));
  const ids = tasks.map((t) => (isRecord(t) ? t.id : undefined));
  ids.forEach((id, i) => { if (ids.indexOf(id) !== i) e.push(problem('duplicate-id', `tasks[${i}].id`, String(id))); });
  return e;
}
