// Decides whether a failure needs research at all (#39). Most do not: a question
// that search answers badly needs better search, and a missing check needs code.
// Asking the coordinator for those would only cost time and find nothing new.
import type { Rights } from '../ports.ts';
import type { Deficit, Severity, Signal } from './queue.ts';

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
  readonly standard: Signal['standard'];
  /** For a miss: whether the answer was in what could be searched. If it was not, no better search will find it. */
  readonly answerWasThere: boolean | null;
}
type To = { readonly source: Signal['source']; readonly deficit: Deficit };
const RESEARCH: Readonly<Partial<Record<FindingKind, To>>> = Object.freeze({
  'no-admitted-source': { source: 'no-source-found', deficit: 'no-primary-source' }, 'conflicting-sources': { source: 'unsupported-claim', deficit: 'conflicting-sources' },
  'missing-standard': { source: 'stale-standard', deficit: 'outdated-source' }, 'missing-benchmark': { source: 'missing-benchmark', deficit: 'no-independent-result' },
  'model-limit': { source: 'model-limit', deficit: 'no-independent-result' }, 'validator-requirement': { source: 'validator-gap', deficit: 'no-counterexample' }, 'unresolved-decision': { source: 'no-source-found', deficit: 'no-primary-source' },
});
export interface Sorted {
  readonly signals: readonly Signal[];
  /** Work for an engineer, by issue. */
  readonly engineering: readonly { readonly issue: number; readonly kind: FindingKind; readonly mechanism: string; readonly receipt: string }[];
  /** Nobody said whether the answer could have been found. Until then it is neither. */
  readonly unclear: readonly { readonly issue: number; readonly receipt: string }[];
}

export function sortFindings(findings: readonly Finding[], productSha: string): Sorted {
  const signals: Signal[] = [], engineering: Sorted['engineering'][number][] = [], unclear: Sorted['unclear'][number][] = [];
  for (const f of findings) {
    const { issue, mechanism, receipt } = f, miss = f.kind === 'retrieval-miss';
    if (miss && f.answerWasThere === null) { unclear.push({ issue, receipt }); continue; }
    const to = miss && f.answerWasThere === false ? RESEARCH['no-admitted-source'] : RESEARCH[f.kind];
    if (!to) { engineering.push({ issue, kind: f.kind, mechanism, receipt }); continue; }
    signals.push({ ...to, mechanism, domain: f.domain, severity: f.severity, productSha, project: f.project, task: f.task, producer: f.producer, verifiedBy: f.verifiedBy, receipt, rights: f.rights, observedAt: f.observedAt, pull: null, standard: f.standard, issue });
  }
  return { signals, engineering, unclear };
}
