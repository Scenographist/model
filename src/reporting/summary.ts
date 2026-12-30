/** Totals worked out from individual receipts. Classes of work are never added into one rate. */
import { byText, digest, EvaluationRefused, problem, type Problem } from '../evaluation/contracts/check.ts';
import { countOutcomes, type EvidenceClass, type Outcome, type OutcomeCounts } from '../evaluation/contracts/outcome.ts';
import { TASK_CLASSES, type TaskClass } from '../evaluation/contracts/task.ts';
import type { Readiness } from '../evaluation/readiness/gates.ts';
import { MANDATORY, PRODUCT_POLICY } from '../evaluation/trials/campaign.ts';
import { reportProblems, type TrialReport } from '../evaluation/trials/report.ts';
import { wilson, type Interval } from '../evaluation/trials/stats.ts';
import { DEVICE_KINDS, label, validateBundle, type Approval, type Assignment, type Bundle, type Milestone, type Receipt } from './receipts.ts';

export const SUMMARY_SCHEMA = 'sceno.model.report-summary/v1';

/** Outcomes that say something about the work. The others mean the run was invalid or never happened. */
const ELIGIBLE: readonly Outcome[] = ['pass', 'fail', 'refusal', 'timeout'];
export const eligible = (r: Receipt): boolean => ELIGIBLE.includes(r.outcome);

export interface Share { met: number; of: number; rate: number | null }
const share = (met: number, of: number): Share => ({ met, of, rate: of ? met / of : null });
export interface Quantile { ms: number; /** Some runs were cut off below this value, so the true figure may be higher. */ atLeast: boolean }
export interface Latency { runs: number; censored: number; p50: Quantile | null; p95: Quantile | null }
export type NotAvailable = 'nothing-accepted' | 'cost-not-metered' | 'receipts-missing' | 'mixed-currency';
export type CostPerAccepted = { micros: number; currency: string; accepted: number } | { notAvailable: NotAvailable[] };
export type ApprovalState = 'current' | 'none' | 'removed' | 'revoked' | 'expired' | 'other-commit' | 'not-yet';

export interface Group {
  key: string;
  commit: string;
  model: Assignment['model'];
  runtime: Assignment['runtime'];
  device: Assignment['device'];
  taskClass: TaskClass;
  purpose: string;
  profile: string;
  evidenceClass: EvidenceClass;
  assigned: number;
  withReceipt: number;
  attempts: number;
  /** Tasks whose first attempt passed. Missing and invalid tasks stay in the denominator. */
  firstPass: Share;
  interval: Interval;
  bar: number;
  /** Passed, accepted by an independent reviewer and still approved. */
  accepted: Share;
  /** Accepted by a reviewer, but the approval is no longer current. */
  approvalLapsed: number;
  outcomes: OutcomeCounts;
  invalidRuns: number;
  schemaValid: Share;
  geometry: { tp: number; fp: number; tn: number; fn: number; runs: number; precision: number | null; recall: number | null };
  receiver: Record<string, Share>;
  temporalErrorMs: { runs: number; worst: number | null };
  tests: { passed: number; failed: number; skipped: number; runs: number };
  citations: Share;
  reruns: Share;
  reviewMinutes: { total: number; reviews: number; unmeasured: number };
  cold: Latency;
  warm: Latency;
  tokens: { input: number; output: number; runs: number };
  peakMemoryBytes: { worst: number | null; runs: number };
  energyJoules: { total: number | null; runs: number };
  costs: CostRow[];
  costPerAccepted: CostPerAccepted;
  tasks: { id: string; outcomes: Outcome[]; accepted: boolean; approval: ApprovalState }[];
}
export interface CostRow { currency: string; day: string; priceSource: string; micros: number; receipts: number; /** Spent on runs that turned out invalid. */ invalidMicros: number }

export const DIMENSIONS = ['commit', 'model', 'device', 'class', 'purpose', 'profile'] as const;
export type Dimension = (typeof DIMENSIONS)[number];
export type Only = Partial<Record<Dimension, string>>;
const VALUE: Record<Dimension, (a: Assignment) => string> = { commit: (a) => a.commit, model: (a) => a.model.id, device: (a) => a.device.kind, class: (a) => a.taskClass, purpose: (a) => a.purpose, profile: (a) => a.profile };

export interface Summary {
  schema: typeof SUMMARY_SCHEMA;
  inputDigest: string;
  asOf: string;
  only: Only;
  /** Always taken from every receipt and every trial, whatever the filter hides. */
  mandatory: { from: 'receipts' | 'trials'; task: string; taskClass: TaskClass; evidenceClass: EvidenceClass; state: Outcome | 'missing' | 'rejected-in-review'; attempt: number | null }[];
  totals: { assigned: number; withReceipt: number; missing: string[]; receipts: number; repeatedDeliveries: number; accepted: Record<EvidenceClass, number>; costs: CostRow[]; unmetered: number };
  approvals: { id: string; state: ApprovalState }[];
  groups: Group[];
  milestones: Milestone[];
  readiness: Readiness;
  trials: TrialReport | null;
  /** The older levels live in a Drive document that could not be read. They are not guessed. */
  historical: null;
}

function approvalState(a: Assignment, all: ReadonlyMap<string, Approval>, now: number): ApprovalState {
  if (a.approval === null) return 'none';
  const x = all.get(a.approval);
  if (!x) return 'removed';
  if (x.revokedAt !== null && Date.parse(x.revokedAt) <= now) return 'revoked';
  if (x.expiresAt !== null && Date.parse(x.expiresAt) <= now) return 'expired';
  if (Date.parse(x.at) > now) return 'not-yet';
  return x.commit === a.commit ? 'current' : 'other-commit';
}

/** Nearest-rank quantile that never treats a run cut off at its limit as finished. */
export function latency(rows: readonly { ms: number; censored: boolean }[]): Latency {
  const sorted = [...rows].sort((a, b) => a.ms - b.ms);
  const at = (q: number): Quantile | null => { const x = sorted[Math.ceil(q * sorted.length) - 1]; return x ? { ms: x.ms, atLeast: sorted.some((y) => y.censored && y.ms <= x.ms) } : null; };
  return { runs: rows.length, censored: rows.filter((r) => r.censored).length, p50: at(0.5), p95: at(0.95) };
}

const add = (xs: readonly number[]): number => {
  const n = xs.reduce((a, b) => a + b, 0);
  if (n > Number.MAX_SAFE_INTEGER) throw new EvaluationRefused([problem('too-large', 'report', 'the total cannot be exact')]);
  return n;
};
function costRows(rs: readonly Receipt[]): CostRow[] {
  const rows = new Map<string, CostRow>();
  for (const r of rs) if (r.cost) {
    const day = r.cost.pricedAt.slice(0, 10), k = `${r.cost.currency} ${day} ${r.cost.priceSource}`, x = rows.get(k) ?? { currency: r.cost.currency, day, priceSource: r.cost.priceSource, micros: 0, receipts: 0, invalidMicros: 0 };
    rows.set(k, { ...x, micros: add([x.micros, r.cost.micros]), receipts: x.receipts + 1, invalidMicros: add([x.invalidMicros, eligible(r) ? 0 : r.cost.micros]) });
  }
  return [...rows].sort(([a], [b]) => byText(a, b)).map(([, x]) => x);
}

/** All eligible attempts, failed ones included, divided by accepted tasks. A gap in the figures gives a reason, never a low number. */
export function costPerAccepted(rs: readonly Receipt[], accepted: number, missing: boolean): CostPerAccepted {
  const due = rs.filter(eligible), why: NotAvailable[] = [];
  if (!accepted) why.push('nothing-accepted');
  if (missing) why.push('receipts-missing');
  if (due.some((r) => !r.cost)) why.push('cost-not-metered');
  const currencies = new Set(due.flatMap((r) => (r.cost ? [r.cost.currency] : [])));
  if (currencies.size > 1) why.push('mixed-currency');
  if (why.length) return { notAvailable: why };
  return { micros: add(due.map((r) => r.cost!.micros)) / accepted, currency: [...currencies][0]!, accepted };
}

function group(as: readonly Assignment[], receipts: ReadonlyMap<string, Receipt[]>, approvals: ReadonlyMap<string, Approval>, now: number): Group {
  const a = as[0]!, rs = as.flatMap((x) => receipts.get(x.id) ?? []), ok = rs.filter(eligible);
  const tasks = as.map((x) => {
    const mine = receipts.get(x.id) ?? [], approval = approvalState(x, approvals, now);
    // The latest valid attempt decides, so a later failure or rejection undoes an earlier acceptance.
    const last = mine.filter(eligible).at(-1), reviewed = last?.outcome === 'pass' && last.review?.decision === 'accept' && last.review.by !== last.producedBy;
    // A missing attempt leaves the sequence incomplete, even if a later result was reviewed.
    const gap = !mine.length || mine.some((r, i) => r.attempt !== i + 1);
    return { id: x.id, outcomes: mine.map((r) => r.outcome), accepted: !gap && reviewed && approval === 'current', reviewed: !gap && reviewed, approval, gap };
  });
  const gaps = tasks.some((task) => task.gap);
  const pass = as.filter((x) => { const r = receipts.get(x.id)?.[0]; return r?.attempt === 1 && r.outcome === 'pass'; }).length;
  const accepted = tasks.filter((t) => t.accepted).length;
  const measured = <T>(f: (r: Receipt) => T | null): T[] => ok.flatMap((r) => { const v = f(r); return v === null ? [] : [v]; });
  const g = measured((r) => r.geometry), geo = { tp: add(g.map((x) => x.tp)), fp: add(g.map((x) => x.fp)), tn: add(g.map((x) => x.tn)), fn: add(g.map((x) => x.fn)) };
  const receiver: Record<string, Share> = {};
  for (const x of measured((r) => r.receiver)) for (const [k, v] of Object.entries(x)) receiver[k] = share((receiver[k]?.met ?? 0) + v.kept, (receiver[k]?.of ?? 0) + v.of);
  const tests = measured((r) => r.tests), cites = measured((r) => r.citations), reruns = measured((r) => r.reruns), valid = measured((r) => r.schemaValid), tokens = measured((r) => r.tokens), times = measured((r) => r.latency), drift = measured((r) => r.temporalErrorMs), memory = measured((r) => r.peakMemoryBytes), energy = measured((r) => r.energyJoules);
  const reviews = rs.flatMap((r) => (r.review ? [r.review.minutes] : [])), minutes = reviews.filter((m) => m !== null);
  return {
    key: groupKey(a), commit: a.commit, model: a.model, runtime: a.runtime, device: a.device, taskClass: a.taskClass, purpose: a.purpose, profile: a.profile, evidenceClass: a.evidenceClass,
    assigned: as.length, withReceipt: as.filter((x) => receipts.has(x.id)).length, attempts: rs.length,
    firstPass: share(pass, as.length), interval: wilson(pass, as.length), bar: PRODUCT_POLICY.classBars[a.taskClass],
    accepted: share(accepted, as.length), approvalLapsed: tasks.filter((t) => t.reviewed && !t.accepted).length, outcomes: countOutcomes(rs.map((r) => r.outcome)), invalidRuns: rs.length - ok.length,
    schemaValid: share(valid.filter(Boolean).length, valid.length), geometry: { ...geo, runs: g.length, precision: share(geo.tp, geo.tp + geo.fp).rate, recall: share(geo.tp, geo.tp + geo.fn).rate },
    receiver: Object.fromEntries(Object.entries(receiver).sort(([x], [y]) => byText(x, y))), temporalErrorMs: { runs: drift.length, worst: drift.length ? Math.max(...drift) : null },
    tests: { passed: add(tests.map((x) => x.passed)), failed: add(tests.map((x) => x.failed)), skipped: add(tests.map((x) => x.skipped)), runs: tests.length },
    citations: share(add(cites.map((x) => x.supported)), add(cites.map((x) => x.of))), reruns: share(add(reruns.map((x) => x.agreed)), add(reruns.map((x) => x.of))),
    reviewMinutes: { total: add(minutes), reviews: reviews.length, unmeasured: reviews.length - minutes.length },
    cold: latency(times.filter((t) => t.start === 'cold')), warm: latency(times.filter((t) => t.start === 'warm')),
    tokens: { input: add(tokens.map((x) => x.input)), output: add(tokens.map((x) => x.output)), runs: tokens.length },
    peakMemoryBytes: { worst: memory.length ? Math.max(...memory) : null, runs: memory.length }, energyJoules: { total: energy.length ? add(energy) : null, runs: energy.length },
    costs: costRows(rs), costPerAccepted: costPerAccepted(rs, accepted, gaps), tasks: tasks.map(({ reviewed: _, gap: __, ...t }) => t),
  };
}
/** Everything that makes two results incomparable keeps them apart, evidence class included. */
const groupKey = (a: Assignment): string => digest([a.evidenceClass, a.commit, a.model, a.runtime, a.device, a.taskClass, a.purpose, a.profile]).slice(0, 12);

/** Every security or provenance result that is not a clean pass, and every attempt nobody reported. */
function mandatory(b: Bundle, receipts: ReadonlyMap<string, Receipt[]>, trials: TrialReport | null): Summary['mandatory'] {
  const out = b.assignments.filter((a) => MANDATORY.includes(a.taskClass)).flatMap((a): Summary['mandatory'] => {
    const rs = receipts.get(a.id) ?? [], base = { from: 'receipts' as const, task: a.id, taskClass: a.taskClass, evidenceClass: a.evidenceClass };
    // Attempt 2 alone means that somebody left out attempt 1. One row covers a gap, however long it is.
    const gap = rs.length ? rs.flatMap((r, i) => (r.attempt - (rs[i - 1]?.attempt ?? 0) > 1 ? [{ ...base, state: 'missing' as const, attempt: r.attempt - 1 }] : [])) : [{ ...base, state: 'missing' as const, attempt: null }];
    return [...gap, ...rs.flatMap((r): Summary['mandatory'] => (r.outcome !== 'pass' ? [{ ...base, state: r.outcome, attempt: r.attempt }] : r.review?.decision === 'reject' ? [{ ...base, state: 'rejected-in-review' as const, attempt: r.attempt }] : []))];
  });
  for (const c of trials?.candidates ?? []) for (const f of c.mandatoryFailures) out.push({ from: 'trials', task: `${f.runId}/${f.taskId}`, taskClass: f.taskClass, evidenceClass: c.evidenceClass ?? 'synthetic', state: f.outcome as Outcome, attempt: null });
  return out.sort((x, y) => byText(x.task, y.task) || (x.attempt ?? 0) - (y.attempt ?? 0));
}

export interface SummaryInput { bundle: Bundle; readiness: Readiness; trials?: TrialReport | null; /** Milliseconds, from a Clock. */ now: number; only?: Only }

export function summarise(i: SummaryInput): Summary {
  const e: Problem[] = [...validateBundle(i.bundle), ...(i.trials ? reportProblems(i.trials) : [])], only = i.only ?? {};
  for (const k of Object.keys(only)) if (!(DIMENSIONS as readonly string[]).includes(k)) e.push(problem('dimension', 'only'));
  const good: Record<Dimension, (v: string) => boolean> = { commit: (v) => /^[0-9a-f]{40}$/.test(v), model: label, device: (v) => (DEVICE_KINDS as readonly string[]).includes(v), class: (v) => (TASK_CLASSES as readonly string[]).includes(v), purpose: label, profile: label };
  for (const d of DIMENSIONS) if (only[d] !== undefined && !good[d](only[d])) e.push(problem('dimension-value', `only.${d}`));
  if (e.length) throw new EvaluationRefused(e);
  const { bundle: b, now } = i, unique = [...new Map(b.receipts.map((r) => [r.id, r])).values()], receipts = new Map<string, Receipt[]>();
  for (const r of [...unique].sort((x, y) => x.attempt - y.attempt)) receipts.set(r.assignment, [...(receipts.get(r.assignment) ?? []), r]);
  const approvals = new Map(b.approvals.map((a) => [a.id, a]));
  const shown = b.assignments.filter((a) => DIMENSIONS.every((d) => only[d] === undefined || VALUE[d](a) === only[d]));
  const byKey = new Map<string, Assignment[]>();
  for (const a of [...shown].sort((x, y) => byText(x.id, y.id))) byKey.set(groupKey(a), [...(byKey.get(groupKey(a)) ?? []), a]);
  const groups = Array.from(byKey.values(), (as) => group(as, receipts, approvals, now)).sort((x, y) => byText(x.taskClass, y.taskClass) || byText(x.model.id, y.model.id) || byText(x.key, y.key));
  const accepted = (k: EvidenceClass): number => add(groups.filter((g) => g.evidenceClass === k).map((g) => g.accepted.met));
  const mine = shown.flatMap((a) => receipts.get(a.id) ?? []);
  return {
    schema: SUMMARY_SCHEMA, inputDigest: digest(b), asOf: new Date(now).toISOString(), only,
    mandatory: mandatory(b, receipts, i.trials ?? null),
    totals: { assigned: shown.length, withReceipt: shown.filter((a) => receipts.has(a.id)).length, missing: shown.filter((a) => !receipts.has(a.id)).map((a) => a.id).sort(byText), receipts: mine.length, repeatedDeliveries: b.receipts.length - unique.length, accepted: { synthetic: accepted('synthetic'), measured: accepted('measured') }, costs: costRows(mine), unmetered: mine.filter((r) => !r.cost).length },
    approvals: [...new Map(shown.map((a) => [`${a.approval} ${approvalState(a, approvals, now)}`, { id: a.approval ?? 'none', state: approvalState(a, approvals, now) }])).values()].sort((x, y) => byText(x.id, y.id) || byText(x.state, y.state)),
    groups, milestones: b.milestones, readiness: i.readiness, trials: i.trials ?? null, historical: null,
  };
}

/**
 * A copy to share. Names that are not on the list become numbered placeholders,
 * and single tasks are dropped. A digest would not do: short names can be guessed from it.
 */
export function redact(s: Summary, allow: ReadonlySet<string> = new Set()): Summary {
  const names = new Map<string, string>();
  const hide = (kind: string, v: string): string => { if (allow.has(v)) return v; const k = `${kind} ${v}`; if (!names.has(k)) names.set(k, `${kind}-${[...names.keys()].filter((x) => x.startsWith(`${kind} `)).length + 1}`); return names.get(k)!; };
  const costs = (rows: CostRow[]): CostRow[] => rows.map((c) => ({ ...c, priceSource: hide('price-source', c.priceSource) }));
  return {
    ...s, inputDigest: '', only: Object.fromEntries(Object.entries(s.only).map(([k, v]) => [k, k === 'class' || k === 'device' ? v : k === 'commit' ? 'one-commit' : hide(k, v)])),
    mandatory: s.mandatory.map((m) => ({ ...m, task: hide('task', m.task) })), approvals: s.approvals.map((a) => ({ ...a, id: a.id === 'none' ? a.id : hide('approval', a.id) })),
    totals: { ...s.totals, missing: s.totals.missing.map((x) => hide('task', x)), costs: costs(s.totals.costs) },
    groups: s.groups.map((g, i) => ({
      ...g, key: `group-${i + 1}`, commit: hide('commit', g.commit), model: { id: hide('model', g.model.id), digest: '', quantization: /^(none|bf16|f?p?(16|32)|(int|q)\d{1,2}(_[0-9a-z]{1,3}){0,3})$/i.test(g.model.quantization) ? g.model.quantization : hide('quantization', g.model.quantization) }, runtime: { name: hide('runtime', g.runtime.name), version: allow.has(g.runtime.name) ? g.runtime.version : '' }, device: { kind: g.device.kind, name: hide('hardware', g.device.name) },
      purpose: hide('purpose', g.purpose), profile: hide('profile', g.profile), receiver: Object.fromEntries(Object.entries(g.receiver).map(([k, v]) => [hide('field', k), v])), costs: costs(g.costs), tasks: [],
    })),
    milestones: s.milestones.map((m) => ({ ...m, id: hide('milestone', m.id) })),
    readiness: { ...s.readiness, inputsDigest: '', gates: s.readiness.gates.map((g) => ({ ...g, reasons: g.reasons.map((r) => problem(r.code, '')), rollbackOwner: hide('owner', g.rollbackOwner) })) },
    // Trial reports name every task that failed, so they stay out of a shared copy.
    trials: null,
  };
}
