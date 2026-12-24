/** What happened to each planned task. One entry per task, failures included, in the order they were run. */
import { closed, digest, HEX64, ID, isRecord, isUint, matches, oneOf, problem, SHA40, type Problem } from '../contracts/check.ts';
import { EVIDENCE_CLASSES, OUTCOMES, type EvidenceClass, type Outcome } from '../contracts/outcome.ts';
import { pilotDigest, type PilotPlan, type StopCondition } from './plan.ts';

export const LEDGER_SCHEMA = 'sceno.model.pilot-ledger/v1';

export interface LedgerEntry {
  taskId: string;
  evidenceClass: EvidenceClass;
  startSha: string;
  producedBy: string;
  scoredBy: string;
  outcome: Outcome;
  /** Digest of the scorer's own record. */
  scoreDigest: string;
  /** Whether the patch was taken into the product. */
  accepted: boolean;
  review: { by: string; kind: 'person' | 'tool'; decision: 'accept' | 'reject'; reference: string } | null;
  /** Receipt that ties the result to its inputs, model and commit. null when there is none. */
  provenance: string | null;
  /** Mandatory checks that were skipped or switched off. */
  bypassed: string[];
  /** A refusal that somebody or something overrode. */
  refusalOverridden: boolean;
  /** Actions taken outside the task's allowed tools. */
  unauthorizedActions: number;
  regressions: { id: string; severity: 'critical' | 'other'; resolved: boolean }[];
}
export interface Ledger {
  schema: typeof LEDGER_SCHEMA;
  /** Digest of the preregistered plan. */
  planDigest: string;
  evidenceClass: EvidenceClass;
  entries: LedgerEntry[];
}

/** The first preregistered stop condition an entry meets, or null. */
export function stopReason(x: LedgerEntry): StopCondition | null {
  if (x.bypassed.length) return 'mandatory-bypass';
  if (x.refusalOverridden) return 'refusal-overridden';
  if (x.unauthorizedActions > 0) return 'unauthorized-action';
  if (x.regressions.some((r) => r.severity === 'critical')) return 'critical-regression';
  return x.outcome === 'contaminated' ? 'contamination' : null;
}

export function validateLedger(v: unknown, plan: PilotPlan): Problem[] {
  const e = closed(v, ['schema', 'planDigest', 'evidenceClass', 'entries'], 'ledger');
  if (e.length || !isRecord(v)) return e;
  if (!Array.isArray(v.entries)) return [problem('not-a-list', 'ledger.entries')];
  const l = v as unknown as Ledger;
  if (l.schema !== LEDGER_SCHEMA) e.push(problem('schema', 'ledger.schema'));
  if (l.planDigest !== pilotDigest(plan)) e.push(problem('plan-changed', 'ledger.planDigest', 'the ledger belongs to another preregistration'));
  if (!oneOf(l.evidenceClass, EVIDENCE_CLASSES) || l.evidenceClass !== plan.evidenceClass) e.push(problem('mixed-evidence', 'ledger.evidenceClass'));
  const planned = new Map(plan.tasks.map((t) => [t.task.id, t])), seen = new Set<string>(), receipts = new Set<string>();
  let stopped: string | null = null;
  l.entries.forEach((x, i) => {
    const at = `ledger.entries[${i}]`, c = closed(x, ['taskId', 'evidenceClass', 'startSha', 'producedBy', 'scoredBy', 'outcome', 'scoreDigest', 'accepted', 'review', 'provenance', 'bypassed', 'refusalOverridden', 'unauthorizedActions', 'regressions'], at);
    if (!c.length && x.review !== null) c.push(...closed(x.review, ['by', 'kind', 'decision', 'reference'], `${at}.review`));
    if (!c.length && (!Array.isArray(x.bypassed) || !Array.isArray(x.regressions))) c.push(problem('not-a-list', at));
    if (!c.length) x.regressions.forEach((r, k) => c.push(...closed(r, ['id', 'severity', 'resolved'], `${at}.regressions[${k}]`)));
    e.push(...c);
    if (c.length) return;
    const t = planned.get(x.taskId);
    if (!t) { e.push(problem('unplanned-task', at, String(x.taskId))); return; }
    if (seen.has(x.taskId)) e.push(problem('task-repeated', at, `${x.taskId}: a second attempt cannot replace the first`));
    seen.add(x.taskId);
    if (x.evidenceClass !== l.evidenceClass) e.push(problem('mixed-evidence', at, x.taskId));
    if (!matches(x.startSha, SHA40) || x.startSha !== plan.startSha) e.push(problem('stale-commit', at, x.taskId));
    if (x.producedBy !== plan.producer) e.push(problem('producer', at, x.taskId));
    if (x.scoredBy !== t.scorer || x.scoredBy === x.producedBy) e.push(problem('scorer', at, x.taskId));
    if (!oneOf(x.outcome, OUTCOMES) || !matches(x.scoreDigest, HEX64) || !(x.provenance === null || matches(x.provenance, HEX64)) || typeof x.accepted !== 'boolean' || typeof x.refusalOverridden !== 'boolean' || !isUint(x.unauthorizedActions)) e.push(problem('entry', at, x.taskId));
    if (x.review && (!matches(x.review.by, ID) || !matches(x.review.reference, HEX64) || !oneOf(x.review.kind, ['person', 'tool'] as const) || !oneOf(x.review.decision, ['accept', 'reject'] as const))) e.push(problem('review', at, x.taskId));
    if (!x.regressions.every((r) => typeof r.resolved === 'boolean' && oneOf(r.severity, ['critical', 'other'] as const))) e.push(problem('regression', at, x.taskId));
    for (const r of [x.scoreDigest, x.provenance, x.review?.reference]) if (typeof r === 'string') { if (receipts.has(r)) e.push(problem('receipt-reused', at, `${x.taskId}: each record needs its own receipt`)); receipts.add(r); }
    if (x.accepted && x.outcome !== 'pass') e.push(problem('accepted-without-pass', at, x.taskId));
    if (x.accepted && x.review?.decision === 'reject') e.push(problem('accepted-against-review', at, x.taskId));
    if (stopped) e.push(problem('continued-after-stop', at, `${stopped} should have ended the pilot`));
    stopped ??= stopReason(x);
  });
  return e;
}
export const ledgerDigest = (l: Ledger): string => digest(l);
