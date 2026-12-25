/** Deterministic, stratified splits over lineage groups, and the checks that keep them separate afterwards. */
import { byText, digest, EvaluationRefused, HEX64, isRecord, matches, oneOf, problem, sha256, type Problem } from './check.ts';
import { findDuplicates, lineageGroups, type Duplicate, type LineageGroup } from './lineage.ts';
import type { TaskManifest } from './task.ts';

export const SPLIT_SCHEMA = 'sceno.model.eval-splits/v1';
/** `sealed` is the hidden evaluation. `holdout` stays unopened until a model or policy change needs a fresh check. */
export const SPLITS = ['public-smoke', 'development', 'sealed', 'holdout'] as const;
export type Split = (typeof SPLITS)[number];
export type PrivateSplit = Exclude<Split, 'public-smoke'>;
const PRIVATE_SPLITS: readonly PrivateSplit[] = ['development', 'sealed', 'holdout'];
export type Shares = Record<PrivateSplit, number>;
export const DEFAULT_SHARES: Readonly<Shares> = Object.freeze({ development: 0.4, sealed: 0.4, holdout: 0.2 });

export interface SplitLock {
  schema: typeof SPLIT_SCHEMA;
  seed: string;
  shares: Shares;
  /** Digest of the manifests the lock was made for. */
  tasksDigest: string;
  assignment: Record<string, Split>;
  /** Pairs of near-equal prompts that the groups were made with. */
  duplicates: Duplicate[];
  /** Whether every prompt was searched for near-equals. Without that, two variants can sit in different splits unseen, and no score qualifies. */
  promptsChecked: boolean;
}

export const tasksDigest = (tasks: readonly TaskManifest[]): string => digest([...tasks].sort((a, b) => byText(a.id, b.id)));

const isPublic = (g: LineageGroup, byId: ReadonlyMap<string, TaskManifest>) => g.taskIds.some((id) => byId.get(id)!.visibility === 'public');

/** The family with most members, ties by name: one group belongs to one stratum. */
function stratum(g: LineageGroup, byId: ReadonlyMap<string, TaskManifest>): string {
  const n = new Map<string, number>();
  for (const id of g.taskIds) { const f = byId.get(id)!.family; n.set(f, (n.get(f) ?? 0) + 1); }
  return [...n].sort((a, b) => b[1] - a[1] || byText(a[0], b[0]))[0]![0];
}

/**
 * Assigns every task. A group with any public member is public as a whole.
 * The others are ordered by a seeded hash inside their family and each goes to
 * the split furthest below its share. Input order has no effect. Groups fixed
 * by an earlier lock keep their split. Give `prompts` whenever the split is to
 * mean anything: manifests hold only their digests, so variants cannot be seen.
 */
export function assignSplits(tasks: readonly TaskManifest[], seed: string, o: { prompts?: ReadonlyMap<string, string>; duplicates?: readonly Duplicate[]; shares?: Readonly<Shares>; previous?: SplitLock } = {}): SplitLock {
  const shares = { ...(o.shares ?? DEFAULT_SHARES) };
  const total = PRIVATE_SPLITS.reduce((s, k) => s + shares[k], 0);
  if (!seed) throw new EvaluationRefused([problem('seed', 'splits.seed')]);
  if (!PRIVATE_SPLITS.every((k) => shares[k] >= 0) || Math.abs(total - 1) > 1e-9) throw new EvaluationRefused([problem('shares', 'splits.shares', 'must be non-negative and sum to 1')]);
  const byId = new Map(tasks.map((t) => [t.id, t]));
  if (o.prompts) {
    const wrong = tasks.filter((t) => { const p = o.prompts!.get(t.id); return p === undefined || sha256(p) !== t.promptDigest; });
    if (wrong.length) throw new EvaluationRefused([problem('prompt-not-supplied', wrong.map((t) => t.id).join(','), 'every registered prompt is needed to find variants')]);
  }
  // An earlier lock may know pairs that this call was not told about.
  const pairs = new Map([...(o.previous?.duplicates ?? []), ...(o.duplicates ?? []), ...(o.prompts ? findDuplicates(new Map(tasks.map((t) => [t.id, o.prompts!.get(t.id)!]))) : [])].filter((d) => byId.has(d.a) && byId.has(d.b)).map((d) => [`${d.a}\n${d.b}`, d]));
  const duplicates = [...pairs.keys()].sort(byText).map((k) => pairs.get(k)!);
  const groups = lineageGroups(tasks, duplicates);
  const assignment: Record<string, Split> = {};
  const conflicts: Problem[] = [];
  const open = new Map<string, LineageGroup[]>();
  const filled = new Map<string, Shares>();
  const add = (g: LineageGroup, split: Split) => {
    for (const id of g.taskIds) assignment[id] = split;
    if (split === 'public-smoke') return;
    const s = stratum(g, byId), f = filled.get(s) ?? { development: 0, sealed: 0, holdout: 0 };
    f[split] += g.taskIds.length;
    filled.set(s, f);
  };
  for (const g of groups) {
    const before = new Set(g.taskIds.flatMap((id) => { const s = o.previous?.assignment[id]; return s ? [s] : []; }));
    // A new link between two locked splits cannot be repaired by moving a task: the seal is already broken.
    if (before.size > 1) conflicts.push(problem('lineage-crosses-split', g.taskIds.join(','), [...before].sort(byText).join(' and ')));
    else if (before.size === 1) {
      const [s] = before;
      if (isPublic(g, byId) && s !== 'public-smoke') conflicts.push(problem('sealed-case-published', g.taskIds.join(','), `locked as ${s}, now public`));
      else add(g, s!);
    } else if (isPublic(g, byId)) add(g, 'public-smoke');
    else { const s = stratum(g, byId); open.set(s, [...(open.get(s) ?? []), g]); }
  }
  if (conflicts.length) throw new EvaluationRefused(conflicts);
  for (const s of [...open.keys()].sort(byText)) {
    // Largest groups first so a big family cannot overshoot a nearly full split; the seeded hash breaks ties.
    const ordered = open.get(s)!.map((g) => ({ g, h: sha256(`${seed}\n${g.key}`) }))
      .sort((a, b) => b.g.taskIds.length - a.g.taskIds.length || byText(a.h, b.h));
    const f = filled.get(s) ?? { development: 0, sealed: 0, holdout: 0 };
    const goal = ordered.reduce((n, x) => n + x.g.taskIds.length, 0) + PRIVATE_SPLITS.reduce((n, k) => n + f[k], 0);
    for (const { g, h } of ordered) {
      const now = filled.get(s) ?? f;
      const start = Number.parseInt(h.slice(0, 8), 16) % PRIVATE_SPLITS.length;
      const candidates = PRIVATE_SPLITS.map((k, i) => ({ k, deficit: shares[k] * goal - now[k], tie: (i + start) % PRIVATE_SPLITS.length })).filter((c) => shares[c.k] > 0);
      candidates.sort((a, b) => b.deficit - a.deficit || a.tie - b.tie);
      add(g, candidates[0]!.k);
    }
  }
  return { schema: SPLIT_SCHEMA, seed, shares, tasksDigest: tasksDigest(tasks), assignment: Object.fromEntries(Object.entries(assignment).sort((a, b) => byText(a[0], b[0]))), duplicates, promptsChecked: o.prompts !== undefined };
}

/** Re-derives the groups and checks a lock against them. It never repairs a lock. */
export function verifySplits(tasks: readonly TaskManifest[], lock: SplitLock, duplicates: readonly Duplicate[] = []): Problem[] {
  const e: Problem[] = [];
  if (!isRecord(lock) || lock.schema !== SPLIT_SCHEMA || !isRecord(lock.assignment) || !matches(lock.tasksDigest, HEX64) || !Array.isArray(lock.duplicates) || typeof lock.promptsChecked !== 'boolean') return [problem('schema', 'splits')];
  if (lock.tasksDigest !== tasksDigest(tasks)) e.push(problem('tasks-changed', 'splits.tasksDigest', 'the lock was made for different manifests'));
  const ids = new Set(tasks.map((t) => t.id));
  for (const id of ids) if (!Object.hasOwn(lock.assignment, id)) e.push(problem('unassigned-task', id));
  for (const [id, s] of Object.entries(lock.assignment)) {
    if (!ids.has(id)) e.push(problem('unknown-task', id));
    if (!oneOf(s, SPLITS)) e.push(problem('unknown-split', id, String(s)));
  }
  const byId = new Map(tasks.map((t) => [t.id, t]));
  for (const g of lineageGroups(tasks, [...lock.duplicates, ...duplicates].filter((d) => byId.has(d.a) && byId.has(d.b)))) {
    const splits = new Set(g.taskIds.map((id) => lock.assignment[id]).filter((s) => s !== undefined));
    if (splits.size > 1) e.push(problem('lineage-crosses-split', g.taskIds.join(','), g.links.join(', ')));
    if (isPublic(g, byId) && [...splits].some((s) => s !== 'public-smoke')) e.push(problem('public-task-sealed', g.taskIds.join(',')));
  }
  return e;
}

export interface HoldoutOpening {
  taskId: string;
  /** Digest of the model, runtime and policy the holdout was opened for. */
  candidateDigest: string;
  openedBy: string;
}
/** A holdout answers one question about one candidate. Later candidates need fresh cases. */
export function holdoutProblems(lock: SplitLock, openings: readonly HoldoutOpening[], candidateDigest: string, taskIds: readonly string[]): Problem[] {
  return taskIds.flatMap((id) => {
    if (lock.assignment[id] !== 'holdout') return [problem('not-a-holdout', id)];
    const spent = openings.find((o) => o.taskId === id && o.candidateDigest !== candidateDigest);
    return spent ? [problem('holdout-spent', id, `opened by ${spent.openedBy} for another candidate`)] : [];
  });
}
