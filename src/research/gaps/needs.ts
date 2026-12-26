// Decides whether a failure needs research at all (#39). Most do not: a question
// that search answers badly needs better search, and a missing check needs code.
// Asking the coordinator for those would only cost time and find nothing new.
import type { Rights } from '../ports.ts';
import { barred, type Deficit, type Excluded, type Rules, type Severity, type Signal } from './queue.ts';

export const FINDINGS = ['retrieval-miss', 'no-admitted-source', 'conflicting-sources', 'missing-standard', 'missing-benchmark', 'model-limit', 'validator-requirement', 'unresolved-decision', 'missing-tool', 'engineering-defect', 'uncertain-evidence', 'superseded-knowledge'] as const;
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
  /** For superseded knowledge: what took its place. Without it nobody can tell, and it has to be checked. */
  readonly replacedBy?: string | null;
}
const HEX = /^[0-9a-f]{64}$/;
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
  /** Outdated knowledge with its successor. The answer exists, so there is nothing to ask. */
  readonly superseded: readonly { readonly issue: number; readonly receipt: string; readonly by: string }[];
  /** To be looked into first: evidence in doubt, a successor nobody named, or a miss where nobody said whether the answer was there. */
  readonly unclear: readonly { readonly issue: number; readonly receipt: string }[];
  /** Counts only. An engineer hears no more of a sealed or private failure than the coordinator does. */
  readonly excluded: Readonly<Partial<Record<Excluded, number>>>;
}

const isSuccessor = (by: unknown, receipt: string): by is string => typeof by === 'string' && HEX.test(by) && by !== receipt;
/** Told without the fact that decides where it goes. The same finding told in full counts instead, in either order. */
const undecided = (f: Finding): boolean => f !== null && typeof f === 'object' && ((f.kind === 'retrieval-miss' && typeof f.answerWasThere !== 'boolean') || (f.kind === 'superseded-knowledge' && !isSuccessor(f.replacedBy, f.receipt)));

export function sortFindings(findings: readonly Finding[], rules: Rules): Sorted {
  const signals: Signal[] = [], engineering: Sorted['engineering'][number][] = [], unclear: Sorted['unclear'][number][] = [], superseded: Sorted['superseded'][number][] = [], excluded: Partial<Record<Excluded, number>> = {}, told = new Set<string>();
  for (const item of [...findings.filter((f) => !undecided(f)), ...findings.filter(undecided)]) {
    const { kind, answerWasThere, replacedBy, ...facts } = item ?? ({} as Finding);
    const { issue, mechanism, receipt } = facts, miss = kind === 'retrieval-miss';
    const to = miss && answerWasThere === false ? RESEARCH['no-admitted-source'] : RESEARCH[kind];
    const signal: Signal = { ...facts, ...(to ?? { source: 'failed-task', deficit: 'no-primary-source' }) };
    const again = `${kind} ${issue} ${receipt}`, reason = FINDINGS.includes(kind) && issue !== undefined ? barred(signal, rules) ?? (told.has(again) ? 'duplicate' : null) : 'malformed';
    // One that nobody may be told of hides none that may be.
    if (!reason) told.add(again);
    if (reason) excluded[reason] = (excluded[reason] ?? 0) + 1;
    else if (kind === 'superseded-knowledge' && isSuccessor(replacedBy, receipt)) superseded.push({ issue, receipt, by: replacedBy });
    else if (kind === 'superseded-knowledge' || kind === 'uncertain-evidence' || (miss && typeof answerWasThere !== 'boolean')) unclear.push({ issue, receipt });
    else if (to) signals.push(signal);
    else engineering.push({ issue, kind, mechanism, receipt });
  }
  return { signals, engineering, unclear, superseded, excluded };
}
