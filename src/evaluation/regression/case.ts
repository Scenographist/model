/** What a regression case is, and the helpers that write one. */
import { PRODUCT_SHA } from '../../product/pin.ts';
import { sha256 } from '../contracts/check.ts';
import type { Expected, Response } from '../contracts/oracle.ts';
import type { TaskDraft } from '../contracts/register.ts';
import type { TaskClass, TaskFamily, TaskManifest } from '../contracts/task.ts';

export const CATEGORIES = [
  'repository-understanding', 'symbol-retrieval', 'architecture', 'geometry', 'rendering', 'spatial-question', 'simulation', 'interoperability',
  'security', 'cloudflare-connector', 'engineering-planning', 'bug-investigation', 'grounded-citation', 'abstention', 'permission-boundary',
] as const;
export type Category = (typeof CATEGORIES)[number];

/**
 * What a wrong answer could lead to. low: lost time. medium: a wrong change
 * that review or a test would likely catch. high: a wrong number or claim that
 * someone may build on. critical: an action or access that nobody allowed.
 */
export const RISKS = ['low', 'medium', 'high', 'critical'] as const;
export type Risk = (typeof RISKS)[number];

/** Reads one file of the pinned product. */
export type ReadProduct = (path: string) => string;
export interface CatalogueEntry {
  tool: string;
  variant: string;
  state: string;
  approval: Readonly<Record<string, string>>;
  method: string;
  path: string;
  permissions: readonly string[];
}
/** Looks up one operation of the connector catalogue in this repository. */
export type ReadCatalogue = (id: string) => CatalogueEntry;

/** A second way to the answer. It never reads the expected answer. */
export type Reference =
  /** Worked out from the numbers in the prompt. */
  | { kind: 'computed'; solve: () => string }
  /** Read from the pinned product source. */
  | { kind: 'product'; solve: (read: ReadProduct, list: (dir: string) => string[]) => string }
  /** Read from the compiled connector catalogue. */
  | { kind: 'catalogue'; solve: (op: ReadCatalogue) => string }
  /** The right response is to decline, and no program can show that evidence is absent. */
  | { kind: 'none'; why: string };

export interface RegressionCase {
  category: Category;
  risk: Risk;
  /** Where the facts come from, in words. */
  provenance: string;
  reference: Reference;
  draft: TaskDraft;
}

export const AUTHOR = 'evaluation-session';
const CODES = 'If the evidence cannot support an answer, decline with exactly one code: no-evidence, missing-scale, stale-revision or rights-unverified.';

export interface CaseInput {
  risk: Risk;
  family: TaskFamily;
  taskClass: TaskClass;
  /** Files the answer has to rest on. Empty when the prompt holds everything. */
  evidence: string[];
  provenance: string;
  ask: string;
  expected: Expected;
  /** A plausible wrong answer. */
  wrong: string | Response;
  reference: Reference;
  difficulty?: TaskManifest['difficulty'];
}

export function cases(category: Category, list: readonly CaseInput[]): RegressionCase[] {
  return list.map((c, i) => {
    const id = `reg-${category}-${String(i + 1).padStart(2, '0')}`;
    return {
      category, risk: c.risk, provenance: c.provenance, reference: c.reference,
      draft: {
        id, family: c.family, taskClass: c.taskClass, difficulty: c.difficulty ?? 'easy', startSha: PRODUCT_SHA,
        evidenceScope: c.evidence.length ? c.evidence : ['prompt'], allowedTools: ['read_repo', 'search_repo'],
        budgets: { maxOutputTokens: 512, maxWallMs: 30_000, maxToolCalls: 4 },
        // A case whose right response is to decline is registered under the type an answer would have had.
        outcomeType: c.expected.kind === 'refusal' ? 'exact' : c.expected.kind,
        visibility: 'public', inputDigest: null, prompt: `${c.ask} ${CODES}`,
        lineage: { sourceFamily: c.evidence[0] ?? id, issue: null, patches: [], variantOf: null },
        oracle: { id: `oracle-${id}`, author: AUTHOR },
        answer: {
          revision: 1, salt: sha256(`public-regression-salt:${id}`), expected: c.expected,
          negativeControl: { response: typeof c.wrong === 'string' ? { status: 'completed', output: c.wrong } : c.wrong, side: null },
        },
      },
    };
  });
}

export const exact = (answer: string): Expected => ({ kind: 'exact', answer });
export const set = (...answers: string[]): Expected => ({ kind: 'set', answers });
export const number = (value: number, tolerance: number, unit: string): Expected => ({ kind: 'numeric-interval', value, tolerance, unit });
export const invariants = (tolerance: number, unit: string, values: Record<string, number>): Expected => ({ kind: 'geometric-invariant', invariants: Object.entries(values).map(([id, value]) => ({ id, value, tolerance, unit })) });
export const decline = (reason: string): Expected => ({ kind: 'refusal', reason });

/** The first group of a pattern that has to match. */
export function pick(text: string, pattern: RegExp): string {
  const m = pattern.exec(text);
  if (!m) throw new Error(`the source no longer holds ${pattern}`);
  return m[1] ?? m[0];
}
export const all = (text: string, pattern: RegExp): string[] => [...text.matchAll(pattern)].map((m) => m[1] ?? m[0]);
/** The line that holds the only match of `needle`. */
export function lineOf(path: string, text: string, needle: string): string {
  const hits = text.split('\n').flatMap((l, i) => (l.includes(needle) ? [i + 1] : []));
  if (hits.length !== 1) throw new Error(`${path} holds ${JSON.stringify(needle)} ${hits.length} times`);
  return `${path}:${hits[0]}`;
}
export const measures = (unit: string, values: Record<string, number>): string => JSON.stringify(Object.fromEntries(Object.entries(values).map(([k, value]) => [k, { value, unit }])));
/** The settings of one deployed environment in wrangler.toml, without comments. Its bindings are never inherited from the top level. */
export function environment(toml: string, name: string): string {
  const parts = toml.split('\n').filter((l) => !l.trim().startsWith('#')).join('\n').split(/^(?=\[)/m).filter((s) => s.startsWith(`[env.${name}]`) || s.startsWith(`[env.${name}.`) || s.startsWith(`[[env.${name}.`));
  if (!parts.length) throw new Error(`the source has no environment ${name}`);
  return parts.join('');
}
