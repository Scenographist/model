/**
 * How tasks written by somebody outside this work come in. The author and the
 * custodian keep prompts, answers and salts. Only the offer comes here: the
 * manifests with their salted commitments, the split lock and names.
 *
 * `assessOffer` never says that anything qualifies. It cannot know who is
 * behind a name, so its best answer is that a person may now check that.
 */
import { byText, closed, HEX64, ID, isRecord, isText, matches, oneOf, problem, sha256, type Problem } from '../contracts/check.ts';
import { vaultDigest, type Vault } from '../contracts/oracle.ts';
import { register, type TaskDraft } from '../contracts/register.ts';
import { smokeSuite } from '../contracts/smoke-suite.ts';
import { assignSplits, tasksDigest, verifySplits, type Shares, type SplitLock } from '../contracts/splits.ts';
import { TASK_CLASSES, validateTasks, type TaskClass, type TaskManifest } from '../contracts/task.ts';
import { distinctTasks } from '../contracts/lineage.ts';
import { AUTHOR } from '../regression/case.ts';
import { registerRegression } from '../regression/index.ts';
import { PRODUCT_POLICY } from '../trials/campaign.ts';

export const OFFER_SCHEMA = 'sceno.model.eval-holdout-offer/v1';
/** Nothing for development: outside tasks are too scarce to train on. */
export const OFFER_SHARES: Readonly<Shares> = Object.freeze({ development: 0, sealed: 0.6, holdout: 0.4 });

export interface People {
  /** Holds the vault. Null while nobody has agreed. */
  custodian: string | null;
  /** Scores runs against the vault, and is not the producer. */
  scorer: string | null;
  /** Read tasks, answers and tolerances, and wrote none of them. */
  reviewer: string | null;
}
export interface Declaration {
  by: string;
  /** Calendar day. */
  on: string;
  /** Written without the system under test, any other model's draft, or the public cases as a template. */
  independentlyWritten: boolean;
  /** Prompts and answers have never been in a repository, index, chat with a model, or report. */
  neverPublished: boolean;
}
export interface HoldoutOffer {
  schema: typeof OFFER_SCHEMA;
  people: People;
  declaration: Declaration | null;
  tasks: TaskManifest[];
  /** Made with every prompt, over these tasks and all public ones together. */
  lock: SplitLock;
  /** So that the vault cannot change later. */
  vaultDigest: string;
}
export interface OfferReport {
  status: 'refused' | 'incomplete' | 'ready-for-a-person';
  problems: Problem[];
  /** What nobody has supplied yet. */
  missing: string[];
  /** Separate tasks for each class and split. Variants count once. Never added together. */
  classes: { taskClass: TaskClass; sealed: number; holdout: number; needed: number }[];
  qualified: false;
}

/** Everything of ours that is public. An offered task that is related to one of these is public too. */
export function publicTasks(): { tasks: TaskManifest[]; prompts: Map<string, string> } {
  const sets = [smokeSuite(), registerRegression()];
  return { tasks: sets.flatMap((s) => [...s.tasks]), prompts: new Map(sets.flatMap((s) => [...s.prompts])) };
}

const NOBODY: People = { custodian: null, scorer: null, reviewer: null };
/** The state today: no one has offered anything. */
export const currentOffer = (): OfferReport => ({ status: 'incomplete', problems: [], missing: ['tasks', 'custodian', 'scorer', 'reviewer', 'declaration'], classes: TASK_CLASSES.map((taskClass) => ({ taskClass, sealed: 0, holdout: 0, needed: PRODUCT_POLICY.minTrials })), qualified: false });

/** `insiders` are the names of everyone who builds or runs the system under test. */
export function assessOffer(offer: unknown, insiders: readonly string[]): OfferReport {
  const report = currentOffer(), refuse = (problems: Problem[]): OfferReport => ({ ...report, status: 'refused', problems, missing: [] });
  if (!insiders.length) return refuse([problem('insiders', 'insiders', 'name who builds and runs the system')]);
  const shape = closed(offer, ['schema', 'people', 'declaration', 'tasks', 'lock', 'vaultDigest'], 'offer');
  if (shape.length || !isRecord(offer)) return refuse(shape);
  const o = offer as unknown as HoldoutOffer, e: Problem[] = closed(o.people, Object.keys(NOBODY), 'people');
  if (o.schema !== OFFER_SCHEMA) e.push(problem('schema', 'offer.schema'));
  if (!matches(o.vaultDigest, HEX64)) e.push(problem('vault-digest', 'offer.vaultDigest'));
  if (!Array.isArray(o.tasks) || !o.tasks.length) e.push(problem('tasks', 'offer.tasks'));
  else e.push(...validateTasks(o.tasks));
  if (o.declaration !== null) e.push(...closed(o.declaration, ['by', 'on', 'independentlyWritten', 'neverPublished'], 'declaration'));
  if (e.length) return refuse(e);

  const { tasks, people, declaration: d } = o, named = Object.entries(people) as [keyof People, string | null][], ours = publicTasks().tasks, authors = [...new Set(tasks.map((t) => t.oracle.author))], inside = new Set([...insiders, AUTHOR]);
  for (const [role, who] of named) {
    if (who === null) continue;
    if (!matches(who, ID)) e.push(problem('person', `people.${role}`));
    else if (inside.has(who)) e.push(problem('not-independent', `people.${role}`, 'builds or runs the system'));
  }
  for (const a of authors) if (inside.has(a)) e.push(problem('not-independent', 'tasks.oracle.author', 'builds or runs the system'));
  if (people.reviewer !== null && (authors.includes(people.reviewer))) e.push(problem('self-review', 'people.reviewer', 'wrote some of the answers'));
  if (people.custodian !== null && tasks.some((t) => t.oracle.custodian !== people.custodian)) e.push(problem('custodian', 'tasks.oracle.custodian', 'the manifests name another one'));
  for (const t of tasks) if (t.visibility !== 'private') e.push(problem('public-task', t.id));
  const seen = new Map<string, string>();
  // A commitment is salted, so two equal ones mean a copied task or a missing salt.
  for (const t of tasks) for (const c of [t.oracle.commitment, t.oracle.negativeControl]) { if (seen.has(c)) e.push(problem('commitment-repeated', t.id, `also in ${seen.get(c)}`)); seen.set(c, t.id); }
  if (d) {
    if (!authors.includes(d.by) || !isText(d.on, 10) || !/^\d{4}-\d\d-\d\d$/.test(d.on)) e.push(problem('declaration', 'declaration', 'an author signs it, with a day'));
    if (d.independentlyWritten !== true || d.neverPublished !== true) e.push(problem('not-independent', 'declaration', 'the author does not say so'));
  }
  // The groups are only right when the public tasks were in the search. Otherwise a relative of a public task looks new.
  const together = [...tasks, ...ours.filter((p) => !tasks.some((t) => t.id === p.id))];
  if (tasks.some((t) => ours.some((p) => p.id === t.id))) e.push(problem('public-task', 'tasks', 'the name of a public task'));
  if (!isRecord(o.lock) || o.lock.promptsChecked !== true) e.push(problem('variants-not-checked', 'lock', 'make it with every prompt'));
  else if (o.lock.tasksDigest !== tasksDigest(together)) e.push(problem('public-set-not-covered', 'lock', 'make it over these tasks and every public one'));
  e.push(...verifySplits(together, o.lock));
  if (e.length) return refuse(e);
  for (const t of tasks) if (!oneOf(o.lock.assignment[t.id], ['sealed', 'holdout'] as const)) e.push(problem('not-held-out', t.id, o.lock.assignment[t.id] === 'public-smoke' ? 'related to a public task' : 'marked for development'));

  const count = (k: TaskClass, split: string): number => distinctTasks(tasks.filter((t) => t.taskClass === k && o.lock.assignment[t.id] === split), o.lock.duplicates.filter((x) => tasks.some((t) => t.id === x.a) && tasks.some((t) => t.id === x.b))).length;
  const classes = report.classes.map((c) => ({ ...c, sealed: count(c.taskClass, 'sealed'), holdout: count(c.taskClass, 'holdout') }));
  const missing = [...named.filter(([, who]) => who === null).map(([role]) => role), ...(d ? [] : ['declaration']), ...classes.flatMap((c) => (['sealed', 'holdout'] as const).filter((s) => c[s] < c.needed).map((s) => `${c.taskClass}: ${c.needed - c[s]} more ${s}`))];
  return { status: e.length ? 'refused' : missing.length ? 'incomplete' : 'ready-for-a-person', problems: e, missing: missing.sort(byText), classes, qualified: false };
}

/** Run by the custodian on their own machine. `offer` may be shared; `vault` and `prompts` may not. */
export function makeOffer(drafts: readonly TaskDraft[], people: People & { custodian: string }, declaration: Declaration | null, secret: string): { offer: HoldoutOffer; vault: Vault; prompts: Map<string, string> } {
  const reg = register(drafts, people.custodian, `SCENO-CANARY-${sha256(`canary\n${secret}`).slice(0, 32)}`), ours = publicTasks();
  const lock = assignSplits([...reg.tasks, ...ours.tasks], sha256(`splits\n${secret}`), { prompts: new Map([...reg.prompts, ...ours.prompts]), shares: OFFER_SHARES });
  return { offer: { schema: OFFER_SCHEMA, people: { ...people }, declaration, tasks: [...reg.tasks], lock, vaultDigest: vaultDigest(reg.vault) }, vault: reg.vault, prompts: new Map(reg.prompts) };
}
