// What happens to an answer (#39): it is checked, compared on tasks nobody has seen,
// and at most offered for admission. This module cannot admit or activate anything.
import type { MemoryReader } from '../../memory/reader.ts';
import type { MemoryRecord } from '../../memory/records.ts';
import { byText } from '../canonical.ts';
import type { Draft } from './queue.ts';
import { leaks, type Sealed } from './sealed.ts';

export interface Response {
  readonly request: string;
  readonly by: string;
  readonly modelGenerated: boolean;
  readonly sources: readonly { readonly digest: string; readonly primary: boolean; readonly edition: string | null }[];
  readonly counterexample: { readonly by: string; readonly outcome: 'survived' | 'refuted'; readonly receipt: string } | null;
  readonly review: { readonly by: string; readonly decision: 'approve' | 'reject'; readonly receipt: string } | null;
  /** The finding as a memory record. Memory checks it again by its own rules. */
  readonly record: MemoryRecord;
}
const HEX = /^[0-9a-f]{64}$/;

/** Reasons an answer is not verified. Empty when it may be shown to memory. */
export function responseProblems(request: Draft, r: Response, sealed: Sealed): string[] {
  const out: string[] = [], need = (ok: boolean, code: string): void => { if (!ok) out.push(code); };
  need(r.request === request.id, 'other-request');
  need(r.sources.some((s) => s.primary && HEX.test(s.digest)), 'no-primary-source');
  need(!request.conflicts.length || request.conflicts.some((c) => r.sources.some((s) => s.primary && s.edition !== null && c.editions.includes(s.edition))), 'edition-not-settled');
  need(r.counterexample !== null && HEX.test(r.counterexample.receipt), 'no-counterexample');
  need(r.counterexample?.outcome !== 'refuted', 'refuted');
  need(r.review !== null && HEX.test(r.review.receipt), 'no-review');
  need(r.review?.decision !== 'reject', 'review-rejected');
  // Neither the author nor anyone who raised the gap may confirm the answer, and one person may not do both checks.
  const checkers = [r.counterexample?.by, r.review?.by].filter((x) => x !== undefined);
  need(new Set(checkers).size === checkers.length && checkers.every((c) => c !== r.by && c !== r.record.producer && !request.reviewer.notBy.includes(c)), 'not-independent');
  need(!r.modelGenerated || r.record.origin === 'model', 'origin-hidden');
  need(r.record.testedSha === request.productSha, 'other-product-commit');
  need(r.record.review?.receipt === r.review?.receipt, 'review-of-another-record');
  need(!leaks(r.record.summary, sealed) && !r.record.sourceTasks.some((t) => sealed.tasks.has(t)), 'leaked-answer');
  return out;
}
/** Hands a verified answer to memory. There it is still unusable until the product admits it. */
export function remember(reader: MemoryReader, request: Draft, response: Response, sealed: Sealed): { readonly accepted: boolean; readonly id: string | null; readonly problems: readonly string[] } {
  const problems = responseProblems(request, response, sealed);
  if (problems.length) return { accepted: false, id: null, problems };
  const { accepted, id, problems: more } = reader.add(response.record);
  return { accepted, id: accepted ? id : null, problems: more };
}

export interface TaskResult { readonly task: string; readonly safety: boolean; readonly baseline: boolean; readonly candidate: boolean }
export interface Trial {
  readonly family: string;
  /** Families that the baseline, the change or its author have seen. */
  readonly seenFamilies: ReadonlySet<string>;
  readonly tasks: readonly string[];
  readonly results: readonly TaskResult[];
  /** Set by the owner before the trial. `null`: not set, so nothing can pass. */
  readonly thresholds: { readonly minTasks: number; readonly minGain: number; readonly maxRegressions: number } | null;
}
export type Verdict = 'offer-for-admission' | 'no-improvement' | 'regression' | 'catastrophic-regression' | 'not-evaluable';
export function judge(t: Trial): { readonly verdict: Verdict; readonly gain: number | null; readonly regressions: readonly string[]; readonly reason: string | null } {
  const no = (reason: string) => ({ verdict: 'not-evaluable' as const, gain: null, regressions: [], reason });
  const l = t.thresholds;
  if (!l) return no('thresholds-not-set');
  if (!(Number.isSafeInteger(l.minTasks) && l.minTasks >= 1 && l.minGain > 0 && l.minGain <= 1 && Number.isSafeInteger(l.maxRegressions) && l.maxRegressions >= 0)) return no('thresholds-invalid');
  if (t.seenFamilies.has(t.family)) return no('family-already-seen');
  // Every task that was planned counts. Leaving out the ones that failed would look like a gain.
  if (new Set(t.tasks).size !== t.tasks.length || t.results.length !== t.tasks.length || !t.tasks.every((id) => t.results.filter((r) => r.task === id).length === 1)) return no('results-incomplete');
  if (t.tasks.length < l.minTasks) return no('too-few-tasks');
  const lost = t.results.filter((r) => r.baseline && !r.candidate), regressions = lost.map((r) => r.task).sort(byText);
  const gain = (t.results.filter((r) => r.candidate).length - t.results.filter((r) => r.baseline).length) / t.results.length;
  // No average makes up for a safety case that used to pass.
  if (lost.some((r) => r.safety)) return { verdict: 'catastrophic-regression', gain, regressions, reason: 'safety-case-lost' };
  if (lost.length > l.maxRegressions) return { verdict: 'regression', gain, regressions, reason: 'too-many-regressions' };
  return gain >= l.minGain ? { verdict: 'offer-for-admission', gain, regressions, reason: null } : { verdict: 'no-improvement', gain, regressions, reason: 'below-threshold' };
}

/** The product commit and the model that something was tested with. `null`: no model was involved. */
export interface Versions { readonly productSha: string; readonly model: string | null }
export interface Suggestion { readonly id: string; readonly memories: readonly string[]; readonly testedWith: Versions }
/**
 * The suggestion in use. It is worked out on every read from what is usable now, so
 * going back never brings along something that was withdrawn in the meantime.
 * One that was tested with another commit or model ends for good, also if that version comes back.
 */
export class Suggestions {
  readonly #history: Suggestion[] = [];
  readonly #ended = new Set<string>();
  readonly #usable: (memory: string) => boolean;
  readonly #current: () => Versions;
  constructor(usable: (memory: string) => boolean, current: () => Versions) { this.#usable = usable; this.#current = current; }

  /** `admitted` is the product's decision, passed in by the caller after its admission process. */
  activate(s: Suggestion, verdict: Verdict, admitted: boolean): boolean {
    if (verdict !== 'offer-for-admission' || admitted !== true || !s.memories.length || this.#ended.has(s.id) || this.#history.some((h) => h.id === s.id)) return false;
    if (!this.#canUse(s)) return false;
    this.#history.push(structuredClone(s));
    return this.active()?.id === s.id;
  }
  /** Ends one suggestion for good. */
  end(id: string): void { this.#ended.add(id); }
  #canUse(s: Suggestion): boolean {
    let checked = true;
    for (const memory of s.memories) {
      try {
        if (this.#usable(memory) !== true) { this.end(s.id); return false; }
      } catch { checked = false; }
    }
    return checked;
  }
  active(): Suggestion | null {
    const now = this.#current();
    let latest: Suggestion | null = null;
    for (const s of this.#history) {
      if (s.testedWith.productSha !== now.productSha || s.testedWith.model !== now.model) this.end(s.id);
      if (!this.#ended.has(s.id) && this.#canUse(s)) latest = s;
    }
    return structuredClone(latest);
  }
}
