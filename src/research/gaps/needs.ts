// Decides whether a failure needs research at all (#39). Most do not: a question
// that search answers badly needs better search, and a missing check needs code.
// Asking the coordinator for those would only cost time and find nothing new.
import type { Rights } from '../ports.ts';
import { barred, type Deficit, type Excluded, type Rules, type Severity, type Signal } from './queue.ts';

export const FINDINGS = ['retrieval-miss', 'no-admitted-source', 'conflicting-sources', 'missing-standard', 'missing-benchmark', 'model-limit', 'validator-requirement', 'unresolved-decision', 'missing-tool'] as const;
export type FindingKind = (typeof FINDINGS)[number];
/** Where a finding came from and what would settle it. The producer never confirms it. */
export interface Finding {
  readonly kind: FindingKind;
  readonly mechanism: string;
  readonly domain: string;
  readonly severity: Severity;
  readonly issue: number;
  readonly task: string | null;
  readonly producer: string;
  readonly verifiedBy: string;
  readonly receipt: string;
  readonly rights: Rights;
  readonly project: string;
  readonly observedAt: number;
  /** What it was seen on. */
  readonly productSha: string;
  readonly pull: Signal['pull'];
  readonly standard: Signal['standard'];
  /** For a miss: whether the answer was in what could be searched. If it was not, no better search will find it. */
  readonly answerWasThere: boolean | null;
}
type To = { readonly source: Signal['source']; readonly deficit: Deficit };
const RESEARCH: Readonly<Partial<Record<FindingKind, To>>> = Object.freeze({
  'no-admitted-source': { source: 'no-source-found', deficit: 'no-primary-source' }, 'conflicting-sources': { source: 'unsupported-claim', deficit: 'conflicting-sources' },
  'missing-standard': { source: 'stale-standard', deficit: 'outdated-source' }, 'missing-benchmark': { source: 'missing-benchmark', deficit: 'no-independent-result' },
  'model-limit': { source: 'model-limit', deficit: 'limit-not-measured' }, 'validator-requirement': { source: 'validator-gap', deficit: 'no-counterexample' }, 'unresolved-decision': { source: 'no-source-found', deficit: 'decision-open' },
});
export interface Sorted {
  readonly signals: readonly Signal[];
  /** Work for an engineer, by issue. */
  readonly engineering: readonly { readonly issue: number; readonly kind: FindingKind; readonly mechanism: string; readonly receipt: string }[];
  /** Nobody said whether the answer could have been found. Until then it is neither. */
  readonly unclear: readonly { readonly issue: number; readonly receipt: string }[];
  /** Counts only. An engineer hears no more of a sealed or private failure than the coordinator does. */
  readonly excluded: Readonly<Partial<Record<Excluded, number>>>;
}

export function sortFindings(findings: readonly Finding[], rules: Rules): Sorted {
  const signals: Signal[] = [], engineering: Sorted['engineering'][number][] = [], unclear: Sorted['unclear'][number][] = [], excluded: Partial<Record<Excluded, number>> = {}, told = new Set<string>();
  for (const { kind, answerWasThere, ...facts } of findings) {
    const { issue, mechanism, receipt } = facts, miss = kind === 'retrieval-miss';
    const to = miss && answerWasThere === false ? RESEARCH['no-admitted-source'] : RESEARCH[kind];
    const signal: Signal = { ...facts, ...(to ?? { source: 'failed-task', deficit: 'no-primary-source' }) };
    const again = `${kind} ${issue} ${receipt}`, reason = FINDINGS.includes(kind) && issue !== undefined ? barred(signal, rules) ?? (told.has(again) ? 'duplicate' : null) : 'malformed';
    told.add(again);
    if (reason) excluded[reason] = (excluded[reason] ?? 0) + 1;
    else if (miss && typeof answerWasThere !== 'boolean') unclear.push({ issue, receipt });
    else if (to) signals.push(signal);
    else engineering.push({ issue, kind, mechanism, receipt });
  }
  return { signals, engineering, unclear, excluded };
}
