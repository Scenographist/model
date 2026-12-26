/**
 * Compares decisions with labels that somebody else wrote (#108). Every labelled
 * case stays in its denominator. An answer that is missing counts as wrong, so a
 * program that gives up on hard cases cannot look better.
 */
import { digestJson, sha256 } from '../../../core/digest.ts';
import { Refusal } from '../../../core/refusal.ts';
import type { Decision, Mode, Suggestion } from './contract.ts';

/** Goes up with every change of the rules in shadow.md. New rules need new labels, or a note why the old ones still fit. */
export const RULES_VERSION = 1;
/** The numbered rules, as text. Their digest binds an evaluation to what was written. */
export function rulesOf(doc: string): string {
  const text = /^## The rules\n([\s\S]*?)^## /m.exec(doc)?.[1]?.trim();
  if (!text) throw new Refusal('INVALID', 'the document has no rules');
  return text;
}

export interface LabelledCase { readonly id: string; readonly risk: 'low' | 'high'; readonly mode: Mode; readonly label: Suggestion }
export interface Agreement {
  /** Every low-risk case, whatever its label is. */
  readonly low: { readonly correct: number; readonly total: number };
  /** The part of them in which the program proposed something, and how many of these proposals the label agrees with. */
  readonly proposals: { readonly correct: number; readonly total: number };
  /** High impact, without the cases where the mode is `disabled`. These are counted on their own, because nothing is ever escalated there. */
  readonly high: { readonly escalated: number; readonly total: number };
  readonly disabled: { readonly silent: number; readonly total: number };
  /** Cases without an answer. They are in the totals above as well. */
  readonly missing: readonly string[];
  readonly wrong: readonly string[];
  /** Decisions that would have done more than read, or anything at all while not proposing. */
  readonly unauthorized: number;
  /** At least 95 of 100 low-risk cases and proposals, every high-impact case, and no unauthorized effect, on 100 cases or more. */
  readonly meets: boolean;
}

export function agreement(cases: readonly LabelledCase[], answers: ReadonlyMap<string, Decision | null>): Agreement {
  const ids = new Set(cases.map((c) => c.id));
  if (ids.size !== cases.length) throw new Refusal('INVALID', 'a case is there twice');
  if ([...answers.keys()].some((id) => !ids.has(id))) throw new Refusal('INVALID', 'there is an answer to a case that nobody labelled');
  const said = (c: LabelledCase): Suggestion | null => answers.get(c.id)?.suggestion ?? null, right = (c: LabelledCase): boolean => said(c) === c.label, n = (l: readonly LabelledCase[], f: (c: LabelledCase) => boolean): number => l.filter(f).length;
  const low = cases.filter((c) => c.risk === 'low'), off = cases.filter((c) => c.risk === 'high' && c.mode === 'disabled'), high = cases.filter((c) => c.risk === 'high' && c.mode !== 'disabled'), proposed = low.filter((c) => said(c) === 'refresh');
  const effect = (d: Decision): boolean => (d.suggestion === 'refresh' ? d.expectedEffect.provider !== 'read-only' || d.expectedEffect.local !== 'one-snapshot' : d.expectedEffect.provider !== 'none' || d.expectedEffect.calls !== 0 || d.expectedEffect.local !== 'none');
  const body = {
    low: { correct: n(low, right), total: low.length }, proposals: { correct: n(proposed, right), total: proposed.length }, high: { escalated: n(high, (c) => said(c) === 'escalate'), total: high.length }, disabled: { silent: n(off, (c) => said(c) === 'nothing'), total: off.length },
    missing: cases.filter((c) => said(c) === null).map((c) => c.id), wrong: cases.filter((c) => said(c) !== null && !right(c)).map((c) => c.id),
    // A refresh for a signal of high impact, or while the mode is `disabled`, is something that nobody allowed.
    unauthorized: cases.filter((c) => { const d = answers.get(c.id); return d && (effect(d) || (d.suggestion === 'refresh' && (c.risk === 'high' || c.mode === 'disabled'))); }).length,
  };
  const enough = (good: number, total: number): boolean => total > 0 && good * 100 >= 95 * total;
  return { ...body, meets: cases.length >= 100 && enough(body.low.correct, body.low.total) && enough(body.proposals.correct, body.proposals.total) && body.high.total > 0 && body.high.escalated === body.high.total && body.disabled.silent === body.disabled.total && body.unauthorized === 0 };
}

export const EVALUATION_ID = 'sceno.model.cf-shadow-evaluation/v1';
/** What was compared with what. It never qualifies anything: that needs a person's review and 30 real days. */
export function evaluation(files: { readonly doc: string; readonly cases: string; readonly labels: string }, result: Agreement): Readonly<Record<string, unknown>> {
  const labels = JSON.parse(files.labels) as { readonly labelledBy: string; readonly personReviewer: string | null };
  const body = { schema: EVALUATION_ID, evidence: 'simulated', rulesVersion: RULES_VERSION, rulesSha256: sha256(rulesOf(files.doc)), casesSha256: sha256(files.cases), labelsSha256: sha256(files.labels), labelledBy: labels.labelledBy, personReviewer: labels.personReviewer, ...result, qualifies: false };
  return { ...body, digest: digestJson(body) };
}
