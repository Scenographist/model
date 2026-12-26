/**
 * What the report reads. Every field is a number, a digest, a short identifier
 * or a fixed word, so a prompt, a log line, an address or an answer has no
 * place to go. Whether a result was accepted is worked out, never stated.
 */
import { closed, digest, ID, isRecord, isUint, matches, oneOf, problem, SHA40, HEX64, type Problem } from '../evaluation/contracts/check.ts';
import { EVIDENCE_CLASSES, OUTCOMES, type EvidenceClass, type Outcome } from '../evaluation/contracts/outcome.ts';
import { TASK_CLASSES, type TaskClass } from '../evaluation/contracts/task.ts';

export const BUNDLE_SCHEMA = 'sceno.model.report-bundle/v1';
/** Largest bundle one report takes. */
const MAX_ITEMS = 50_000;
export const DEVICE_KINDS = ['cpu', 'software-gpu', 'physical-gpu', 'mock'] as const;

/** One task given to one model on one device. It exists before any result does, so a missing receipt shows. */
export interface Assignment {
  id: string;
  evidenceClass: EvidenceClass;
  taskClass: TaskClass;
  purpose: string;
  profile: string;
  commit: string;
  model: { id: string; digest: string; quantization: string };
  runtime: { name: string; version: string };
  device: { kind: (typeof DEVICE_KINDS)[number]; name: string };
  /** The approval this work ran under. */
  approval: string | null;
}
export interface Cost {
  /** Millionths of the currency unit, so that sums are exact. */
  micros: number;
  currency: string;
  priceSource: string;
  pricedAt: string;
}
/** One attempt. null always means "not measured". */
export interface Receipt {
  id: string;
  assignment: string;
  attempt: number;
  commit: string;
  at: string;
  producedBy: string;
  outcome: Outcome;
  review: { by: string; decision: 'accept' | 'reject'; minutes: number | null } | null;
  schemaValid: boolean | null;
  geometry: { tp: number; fp: number; tn: number; fn: number } | null;
  /** For each field sent to a receiving application: how many values survived. */
  receiver: Record<string, { kept: number; of: number }> | null;
  temporalErrorMs: number | null;
  tests: { passed: number; failed: number; skipped: number } | null;
  citations: { supported: number; of: number } | null;
  reruns: { agreed: number; of: number } | null;
  latency: { start: 'cold' | 'warm'; ms: number; /** Stopped at the limit: the real time is longer. */ censored: boolean } | null;
  tokens: { input: number; output: number } | null;
  peakMemoryBytes: number | null;
  energyJoules: number | null;
  cost: Cost | null;
}
export interface Approval {
  id: string;
  approvedBy: string;
  commit: string;
  at: string;
  expiresAt: string | null;
  revokedAt: string | null;
}
/** Delivery progress. It says what was built, not what was shown to work. */
export interface Milestone { id: string; issuesClosed: number; issues: number }
export interface Bundle {
  schema: typeof BUNDLE_SCHEMA;
  assignments: Assignment[];
  receipts: Receipt[];
  approvals: Approval[];
  milestones: Milestone[];
}

/** Names that carry an address, an internal host or a key. A private name still belongs in the private report only. */
const REVEALING = [
  /(^|[^\d])\d{1,3}([.-]\d{1,3}){3}($|[^\d])/, /:.*:/, /:\d+$/, /^localhost$/i, /\.[a-z]{2,}$/i, /[0-9a-f]{32}/i, /[A-Za-z0-9_-]{40}/,
  /^(sk|pk|rk|ghp|gho|ghs|ghu|github_pat|glpat|hf|xox[a-z]|npm|pypi)[-_]/i, /^(AKIA|ASIA|AIza|ya29)/,
];
export const label = (v: unknown): boolean => matches(v, ID) && !REVEALING.some((r) => r.test(v));
const isTime = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{3})?Z$/.test(v) && !Number.isNaN(Date.parse(v));
const amount = (v: unknown): boolean => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const pair = (v: { of: number }, k: string): boolean => isUint(v.of) && isUint((v as Record<string, unknown>)[k]) && (v as unknown as Record<string, number>)[k]! <= v.of;

/** Problems name the position, never the value: a rejected label must not reach a report through its own error. */
export function validateBundle(v: unknown): Problem[] {
  const e = closed(v, ['schema', 'assignments', 'receipts', 'approvals', 'milestones'], 'bundle');
  if (e.length || !isRecord(v)) return e;
  for (const k of ['assignments', 'receipts', 'approvals', 'milestones'] as const) if (!Array.isArray(v[k])) e.push(problem('not-a-list', `bundle.${k}`));
  if (v.schema !== BUNDLE_SCHEMA) e.push(problem('schema', 'bundle.schema'));
  if (['assignments', 'receipts', 'approvals', 'milestones'].some((k) => Array.isArray(v[k]) && v[k].length > MAX_ITEMS)) e.push(problem('too-large', 'bundle', `at most ${MAX_ITEMS} of each`));
  if (e.length) return e;
  const b = v as unknown as Bundle, shape = (x: unknown, keys: readonly string[], at: string): boolean => { const c = closed(x, keys, at).map((q) => (q.code === 'unknown-field' ? problem(q.code, at) : q)); e.push(...c); return !c.length; };
  const need = (ok: boolean, code: string, at: string): void => { if (!ok) e.push(problem(code, at)); };
  const known = new Map<string, Assignment>();

  b.assignments.forEach((a, i) => {
    const at = `assignments[${i}]`;
    if (!shape(a, ['id', 'evidenceClass', 'taskClass', 'purpose', 'profile', 'commit', 'model', 'runtime', 'device', 'approval'], at)) return;
    if (![shape(a.model, ['id', 'digest', 'quantization'], `${at}.model`), shape(a.runtime, ['name', 'version'], `${at}.runtime`), shape(a.device, ['kind', 'name'], `${at}.device`)].every(Boolean)) return;
    need([a.id, a.purpose, a.profile, a.model.id, a.model.quantization, a.runtime.name, a.runtime.version, a.device.name].every((x) => label(x)) && (a.approval === null || label(a.approval)), 'label', at);
    need(oneOf(a.evidenceClass, EVIDENCE_CLASSES) && oneOf(a.taskClass, TASK_CLASSES) && oneOf(a.device.kind, DEVICE_KINDS) && matches(a.commit, SHA40) && matches(a.model.digest, HEX64), 'assignment', at);
    need(!known.has(a.id), 'duplicate-id', at);
    // A mock cannot measure anything.
    need(!(a.device.kind === 'mock' && a.evidenceClass === 'measured'), 'mock-marked-measured', at);
    known.set(a.id, a);
  });

  const ids = new Map<string, string>(), attempts = new Map<string, string>();
  b.receipts.forEach((r, i) => {
    const at = `receipts[${i}]`, before = e.length;
    if (!shape(r, ['id', 'assignment', 'attempt', 'commit', 'at', 'producedBy', 'outcome', 'review', 'schemaValid', 'geometry', 'receiver', 'temporalErrorMs', 'tests', 'citations', 'reruns', 'latency', 'tokens', 'peakMemoryBytes', 'energyJoules', 'cost'], at)) return;
    const parts: [unknown, readonly string[], string][] = [[r.review, ['by', 'decision', 'minutes'], 'review'], [r.geometry, ['tp', 'fp', 'tn', 'fn'], 'geometry'], [r.tests, ['passed', 'failed', 'skipped'], 'tests'], [r.citations, ['supported', 'of'], 'citations'], [r.reruns, ['agreed', 'of'], 'reruns'], [r.latency, ['start', 'ms', 'censored'], 'latency'], [r.tokens, ['input', 'output'], 'tokens'], [r.cost, ['micros', 'currency', 'priceSource', 'pricedAt'], 'cost']];
    if (!parts.map(([x, keys, k]) => x === null || shape(x, keys, `${at}.${k}`)).every(Boolean)) return;
    const a = known.get(r.assignment);
    need(a !== undefined, 'unassigned', at);
    if (a) need(r.commit === a.commit, 'stale-commit', at);
    need(label(r.id) && label(r.producedBy), 'label', at);
    need(isUint(r.attempt) && r.attempt >= 1 && isTime(r.at) && oneOf(r.outcome, OUTCOMES), 'receipt', at);
    if (r.review) need(label(r.review.by) && oneOf(r.review.decision, ['accept', 'reject'] as const) && (r.review.minutes === null || amount(r.review.minutes)), 'review', at);
    need((r.schemaValid === null || typeof r.schemaValid === 'boolean') && [r.temporalErrorMs, r.energyJoules].every((x) => x === null || amount(x)) && (r.peakMemoryBytes === null || isUint(r.peakMemoryBytes)), 'measure', at);
    for (const c of [r.geometry, r.tests, r.tokens]) if (c) need(Object.values(c).every((n) => isUint(n)), 'count', at);
    if (r.citations) need(pair(r.citations, 'supported'), 'count', at);
    if (r.reruns) need(pair(r.reruns, 'agreed'), 'count', at);
    if (r.receiver !== null) {
      if (!isRecord(r.receiver)) need(false, 'receiver', at);
      else for (const [k, x] of Object.entries(r.receiver)) if (!label(k)) need(false, 'label', `${at}.receiver`); else if (shape(x, ['kept', 'of'], `${at}.receiver`)) need(pair(x, 'kept'), 'count', `${at}.receiver`);
    }
    if (r.latency) need(amount(r.latency.ms) && oneOf(r.latency.start, ['cold', 'warm'] as const) && typeof r.latency.censored === 'boolean', 'latency', at);
    if (r.outcome === 'timeout' && r.latency) need(r.latency.censored, 'timeout-not-censored', at);
    if (r.cost) need(isUint(r.cost.micros) && matches(r.cost.currency, /^[A-Z]{3}$/) && label(r.cost.priceSource) && isTime(r.cost.pricedAt), 'cost', at);
    if (e.length > before) return;
    // The same receipt delivered twice is harmless. Two versions of one receipt are not.
    const d = digest(r), slot = `${r.assignment}#${r.attempt}`;
    need(!ids.has(r.id) || ids.get(r.id) === d, 'receipt-changed', at);
    need(!attempts.has(slot) || attempts.get(slot) === r.id, 'attempt-reported-twice', at);
    ids.set(r.id, d); attempts.set(slot, r.id);
  });

  const seen = new Set<string>();
  b.approvals.forEach((a, i) => {
    const at = `approvals[${i}]`;
    if (!shape(a, ['id', 'approvedBy', 'commit', 'at', 'expiresAt', 'revokedAt'], at)) return;
    need(label(a.id) && label(a.approvedBy), 'label', at);
    need(matches(a.commit, SHA40) && isTime(a.at) && [a.expiresAt, a.revokedAt].every((x) => x === null || isTime(x)), 'approval', at);
    need(!seen.has(a.id), 'duplicate-id', at);
    seen.add(a.id);
  });
  b.milestones.forEach((m, i) => { if (shape(m, ['id', 'issuesClosed', 'issues'], `milestones[${i}]`)) need(label(m.id) && isUint(m.issues) && isUint(m.issuesClosed) && m.issuesClosed <= m.issues, 'milestone', `milestones[${i}]`); });
  return e;
}
