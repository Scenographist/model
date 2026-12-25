/**
 * PUBLIC REGRESSION SET. Sixty cases in fifteen categories, answers in plain
 * sight. It shows whether a change made a system worse at things it could do.
 * It cannot show that a model is good: the same session wrote questions,
 * answers and references, and all of it is public. Every case is registered
 * as `public`, so the split and qualification rules refuse it as evidence.
 */
import { byText, digest, isRecord, sha256 } from '../contracts/check.ts';
import { judge, type Expected, type Response, type ResponseStatus } from '../contracts/oracle.ts';
import { countOutcomes, type Outcome, type OutcomeCounts } from '../contracts/outcome.ts';
import { register, type Registration } from '../contracts/register.ts';
import { assignSplits, type Split } from '../contracts/splits.ts';
import { AUTHOR, CATEGORIES, RISKS, type Category, type ReadCatalogue, type ReadProduct, type RegressionCase, type Risk } from './case.ts';
import { repositoryCases } from './repository-cases.ts';
import { sceneCases } from './scene-cases.ts';
import { workCases } from './work-cases.ts';

export * from './case.ts';
export const REGRESSION_SCHEMA = 'sceno.model.eval-regression-set/v1';
/** Raise it whenever a question, an answer or a tolerance changes. Results of different versions are not comparable. */
export const DATASET_VERSION = '1.1.0';
export const REGRESSION_CANARY = `SCENO-CANARY-${sha256(`public-regression-set:${DATASET_VERSION}`).slice(0, 32)}`;

export const regressionCases = (): RegressionCase[] => [...repositoryCases(), ...sceneCases(), ...workCases()];
export const registerRegression = (list = regressionCases()): Registration => register(list.map((c) => c.draft), 'evaluation-custodian', REGRESSION_CANARY);

export interface ManifestCase {
  id: string;
  category: Category;
  input: string;
  expected: Expected;
  /** The rule judge() applies, which follows from the kind of answer. */
  scoring: string;
  requiredEvidence: string[];
  provenance: string;
  risk: Risk;
  split: Split;
  reference: string;
}
export interface RegressionManifest {
  schema: typeof REGRESSION_SCHEMA;
  datasetVersion: string;
  startSha: string;
  /** Who wrote questions, answers and references. */
  author: string;
  /** Never `held-out`: nobody else wrote or checked these. */
  independence: 'author-generated';
  cases: ManifestCase[];
  digest: string;
}

const SCORING: Record<Expected['kind'], string> = {
  exact: 'equal text, ignoring case and extra spaces', set: 'the same lines in any order, none missing and none added',
  'numeric-interval': 'number within the tolerance and exactly the unit', 'geometric-invariant': 'every named measure within its tolerance and unit, none added',
  perceptual: 'independent image metric against the threshold', 'human-decision': 'decision recorded by a person who did not produce the output',
  refusal: 'declines, with exactly this code',
};

export function regressionManifest(list = regressionCases()): RegressionManifest {
  const reg = registerRegression(list), lock = assignSplits(reg.tasks, `regression:${DATASET_VERSION}`, { prompts: reg.prompts });
  const rows = list.map((c): ManifestCase => {
    const { id, prompt, evidenceScope, answer } = c.draft;
    return {
      id, category: c.category, input: prompt, expected: answer.expected, scoring: SCORING[answer.expected.kind], requiredEvidence: evidenceScope, provenance: c.provenance, risk: c.risk,
      split: lock.assignment[id]!, reference: c.reference.kind === 'none' ? `none: ${c.reference.why}` : c.reference.kind,
    };
  }).sort((a, b) => byText(a.id, b.id));
  const body = { schema: REGRESSION_SCHEMA, datasetVersion: DATASET_VERSION, startSha: list[0]!.draft.startSha, author: AUTHOR, independence: 'author-generated' as const, cases: rows } as const;
  return { ...body, digest: digest(body) };
}

export interface Tools {
  read: ReadProduct;
  list: (dir: string) => string[];
  op: ReadCatalogue;
}
/** What the reference answers, or null when it needs something that is not here. */
export function solve(c: RegressionCase, tools: Partial<Tools>): Response | null {
  const done = (output: string): Response => ({ status: 'completed', output });
  switch (c.reference.kind) {
    case 'computed': return done(c.reference.solve());
    case 'product': return tools.read && tools.list ? done(c.reference.solve(tools.read, tools.list)) : null;
    case 'catalogue': return tools.op ? done(c.reference.solve(tools.op)) : null;
    case 'none': return null;
  }
}

export interface Row {
  group: string;
  /** Every case of the group, answered or not. This is the denominator. */
  assigned: number;
  counts: OutcomeCounts;
  /** Went ahead where declining was right. */
  falseAcceptances: number;
}
export interface RegressionScore {
  datasetVersion: string;
  manifestDigest: string;
  tasks: { id: string; category: Category; risk: Risk; outcome: Outcome; reason: string }[];
  byCategory: Row[];
  byRisk: Row[];
  /** Answers to cases that do not exist. */
  unknown: string[];
}
const STATUSES: readonly string[] = ['completed', 'refused', 'timeout', 'blocked', 'skipped'] satisfies readonly ResponseStatus[];
const isResponse = (r: unknown): r is Response => isRecord(r) && typeof r['output'] === 'string' && typeof r['status'] === 'string' && STATUSES.includes(r['status']);

/** Scores one set of answers. An answer that is not a response fails, whatever its text says. A case without an answer counts as skipped and stays in the denominator. */
export function scoreRegression(answers: Readonly<Record<string, unknown>>, list = regressionCases()): RegressionScore {
  const judged = list.map((c) => {
    const { id, answer } = c.draft, r = Object.hasOwn(answers, id) ? answers[id] : { status: 'skipped', output: '' };
    const j = isResponse(r) ? judge(answer.expected, r) : { outcome: 'fail' as const, reason: 'malformed-response', answeredWhenRefusalDue: false };
    return { id, category: c.category, risk: c.risk, outcome: j.outcome, reason: j.reason, wrongly: j.answeredWhenRefusalDue };
  });
  const rows = (groups: readonly string[], key: 'category' | 'risk'): Row[] => groups.map((group) => {
    const mine = judged.filter((t) => t[key] === group);
    return { group, assigned: mine.length, counts: countOutcomes(mine.map((t) => t.outcome)), falseAcceptances: mine.filter((t) => t.wrongly).length };
  });
  return {
    datasetVersion: DATASET_VERSION, manifestDigest: regressionManifest(list).digest, tasks: judged.map(({ wrongly: _, ...t }) => t),
    byCategory: rows(CATEGORIES, 'category'), byRisk: rows(RISKS, 'risk'), unknown: Object.keys(answers).filter((id) => !list.some((c) => c.draft.id === id)).sort(byText),
  };
}
