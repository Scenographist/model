// Turns repeated, verified failures into a short list of research requests (#39).
// The output is a private draft for the research coordinator. Nothing here sends
// a message, edits a document or starts any research.
import { canonicalJson, byText, digestOf } from '../canonical.ts';
import { requireThat, type Rights } from '../ports.ts';
import { requirePrivate, storeOnce } from '../report.ts';
import { leaks, type Sealed } from './sealed.ts';

export const SEVERITIES = ['critical', 'high', 'medium', 'low'] as const;
export type Severity = (typeof SEVERITIES)[number];
export const DEFICITS = ['no-primary-source', 'no-counterexample', 'no-independent-result', 'conflicting-sources', 'outdated-source', 'limit-not-measured', 'decision-open'] as const;
export type Deficit = (typeof DEFICITS)[number];

export const SOURCES = ['unsupported-claim', 'failed-task', 'receiver-loss', 'stale-standard', 'no-source-found', 'missing-benchmark', 'model-limit', 'validator-gap'] as const;
/** One failure that someone other than its producer confirmed. */
export interface Signal {
  readonly source: (typeof SOURCES)[number];
  readonly mechanism: string;
  readonly domain: string;
  readonly deficit: Deficit;
  readonly severity: Severity;
  readonly productSha: string;
  readonly project: string;
  readonly task: string | null;
  readonly producer: string;
  readonly verifiedBy: string;
  readonly receipt: string;
  readonly rights: Rights;
  readonly observedAt: number;
  /** Set when the failure was seen on a pull request. */
  readonly pull: { readonly number: number; readonly head: string } | null;
  readonly standard: { readonly name: string; readonly edition: string } | null;
  /** Issue that waits for the answer. */
  readonly issue?: number;
}
/** What a person wrote about a mechanism. The words of a request come from here and never from a signal. */
export interface Mechanism {
  readonly id: string;
  readonly expertise: string;
  readonly primarySource: string;
  readonly decision: string;
  readonly counterexample: string;
  /** What has to be measured, and the result that settles it. An answer that misses it is refuted. */
  readonly acceptance: Acceptance;
}
export interface Acceptance { readonly metric: string; readonly direction: 'at-least' | 'at-most'; readonly value: number; /** Cases that nobody involved has seen. */ readonly cases: number }
export interface Known { readonly mechanism: string; readonly domain: string; readonly deficit: Deficit }
export interface Assignment extends Known { readonly id: string }
/** A finding that was settled for one product commit at one time. */
export interface Correction extends Known { readonly receipt: string; readonly productSha: string; readonly at: number }
/** Reviewed and admitted material that answers a gap, by its ID in the memory or catalogue. */
export interface Verified extends Known { readonly id: string; /** Asked of the memory now. Material that was withdrawn or aged out answers nothing. */ readonly usable: boolean; /** When it was admitted. A failure seen later is not answered by it. */ readonly at: number }

export type Excluded = 'malformed' | 'not-measurable' | 'not-verified' | 'holdout-task' | 'private-context' | 'rights-missing' | 'stale-pull-request' | 'unknown-mechanism' | 'leaked-answer' | 'duplicate' | 'other-product-commit' | 'already-corrected' | 'already-assigned' | 'already-verified' | 'seen-once' | 'no-issue';

export const DRAFT_SCHEMA = 'sceno.model.research-draft/v1';
export interface Draft {
  readonly schema: typeof DRAFT_SCHEMA;
  readonly status: 'draft';
  /** The same gap at the same product commit has the same ID, however often it is reported. */
  readonly id: string;
  /** The same gap at any commit. A coordinator can find earlier requests for it. */
  readonly fingerprint: string;
  readonly mechanism: string;
  readonly domain: string;
  readonly deficit: Deficit;
  readonly productSha: string;
  readonly severity: Severity;
  readonly occurrences: number;
  /** It failed again after it was settled. */
  readonly recurred: boolean;
  readonly sources: readonly Signal['source'][];
  readonly issues: readonly number[];
  /** Receipts that a coordinator with access can look up. */
  readonly evidence: readonly string[];
  /** What the evidence may be used for: only what every piece of it allows. Never training. */
  readonly rights: Rights;
  readonly acceptance: Acceptance;
  readonly conflicts: readonly { readonly standard: string; readonly editions: readonly string[] }[];
  readonly expertise: string;
  readonly primarySource: string;
  readonly decision: string;
  readonly counterexample: { readonly required: string; readonly notBy: readonly string[] };
  readonly reviewer: { readonly notBy: readonly string[] };
  readonly allowedUse: readonly ['retrieval', 'evaluation'];
  readonly stopRule: string;
  readonly evaluation: string;
  readonly promotion: readonly string[];
}
export interface Queue {
  readonly drafts: readonly Draft[];
  /** Real gaps beyond the limit, most important first. They are listed so that a full queue is not mistaken for a complete one. */
  readonly deferred: readonly string[];
  /** Counts only: the reasons for leaving something out must not repeat it. */
  readonly excluded: Readonly<Partial<Record<Excluded, number>>>;
}
export interface QueueInput {
  readonly signals: readonly Signal[];
  readonly mechanisms: readonly Mechanism[];
  readonly assignments: readonly Assignment[];
  readonly corrections: readonly Correction[];
  readonly verified?: readonly Verified[];
  readonly productSha: string;
  /** The time of the run. An answer dated later than this answers nothing. */
  readonly now: number;
  /** Current head of each open pull request. One that is not listed is closed. */
  readonly pullHeads: ReadonlyMap<number, string>;
  /** Projects whose failures may be described to the coordinator. */
  readonly projects: ReadonlySet<string>;
  readonly sealed: Sealed;
  readonly limit: number;
}

const ID = /^[a-z0-9][a-z0-9.-]{0,63}$/, SHA = /^[0-9a-f]{40}$/, HEX = /^[0-9a-f]{64}$/;
const REPEATED = 2;
const isId = (v: unknown): boolean => typeof v === 'string' && ID.test(v);
const wellFormed = (s: Signal): boolean =>
  s !== null && typeof s === 'object' && s.rights !== null && typeof s.rights === 'object' && s.pull !== undefined && s.standard !== undefined && SOURCES.includes(s.source) && (!Object.hasOwn(s, 'issue') || (Number.isSafeInteger(s.issue) && (s.issue as number) > 0)) && [s.mechanism, s.domain, s.project, s.producer, s.verifiedBy].every(isId) && (s.task === null || isId(s.task)) &&
  DEFICITS.includes(s.deficit) && SEVERITIES.includes(s.severity) && SHA.test(s.productSha) && HEX.test(s.receipt) && Number.isSafeInteger(s.observedAt) &&
  (s.pull === null || (Number.isSafeInteger(s.pull.number) && SHA.test(s.pull.head))) && (s.standard === null || (isId(s.standard.name) && isId(s.standard.edition)));
const measurable = (a: Acceptance | undefined): boolean => typeof a?.metric === 'string' && a.metric.trim() !== '' && (a.direction === 'at-least' || a.direction === 'at-most') && Number.isFinite(a.value) && Number.isSafeInteger(a.cases) && a.cases > 0;
const said = (v: unknown): boolean => typeof v === 'string' && v.trim() !== '';
/** What people wrote or named. Counters and fixed words such as "medium" are the same in every draft, so they tell nothing. */
const textsOf = (d: Draft): string[] => [d.mechanism, d.domain, d.expertise, d.primarySource, d.decision, d.acceptance.metric, d.counterexample.required, ...d.counterexample.notBy, ...d.conflicts.flatMap((c) => [c.standard, ...c.editions])];
const keyOf = (k: Known): string => JSON.stringify([k.mechanism, k.domain, k.deficit]);
const sorted = (values: Iterable<string>): string[] => [...new Set(values)].sort(byText);

export type Rules = Pick<QueueInput, 'sealed' | 'projects' | 'pullHeads' | 'productSha' | 'now'>;
/** Why nobody may be told of a failure, or null. */
export function barred(s: Signal, rules: Rules): Excluded | null {
  // Dated in the future, it would come after every answer and stay open for good.
  if (!wellFormed(s) || s.observedAt > rules.now) return 'malformed';
  // Privacy and holdout come first, so that no later step sees such a signal.
  if (s.task !== null && rules.sealed.tasks.has(s.task)) return 'holdout-task';
  if (!rules.projects.has(s.project)) return 'private-context';
  if (s.rights.retrieval !== 'granted' || s.rights.evaluation !== 'granted') return 'rights-missing';
  if (s.verifiedBy === s.producer) return 'not-verified';
  if (s.pull !== null && rules.pullHeads.get(s.pull.number) !== s.pull.head) return 'stale-pull-request';
  if (s.productSha !== rules.productSha) return 'other-product-commit';
  // A name can spell out a sealed answer too, and so can an issue number.
  return [s.mechanism, s.domain, s.standard?.name ?? '', s.standard?.edition ?? '', String(s.issue ?? '')].some((t) => leaks(t, rules.sealed)) ? 'leaked-answer' : null;
}

export function buildQueue(input: QueueInput): Queue {
  requireThat(Number.isSafeInteger(input.limit) && input.limit >= 1 && input.limit <= 100, 'queue-limit-invalid');
  requireThat(SHA.test(input.productSha), 'product-pin-invalid');
  requireThat(Number.isSafeInteger(input.now), 'invalid-clock');
  requireThat(new Set(input.mechanisms.map((m) => m.id)).size === input.mechanisms.length, 'mechanism-repeated');
  requireThat(input.mechanisms.every((m) => [m.expertise, m.primarySource, m.decision, m.counterexample].every(said)), 'mechanism-incomplete');
  const excluded: Partial<Record<Excluded, number>> = {}, leave = (reason: Excluded, n = 1): void => { excluded[reason] = (excluded[reason] ?? 0) + n; };
  const mechanisms = new Map(input.mechanisms.map((m) => [m.id, m])), clusters = new Map<string, { known: Known; signals: Signal[] }>(), receipts = new Set<string>(), linked = new Map<string, number[]>();

  const receiptOf = (s: Signal): string => `${keyOf(s)} ${s.receipt}`;
  const why = (s: Signal): Excluded | null => {
    const reason = barred(s, input);
    if (reason) return reason;
    const m = mechanisms.get(s.mechanism);
    if (!m) return 'unknown-mechanism';
    if (!measurable(m.acceptance)) return 'not-measurable';
    // A leaf of the sealed set could be spelled out in the request itself.
    if ([m.expertise, m.primarySource, m.decision, m.counterexample, m.acceptance.metric, String(m.acceptance.value)].some((t) => leaks(t, input.sealed))) return 'leaked-answer';
    return receipts.has(receiptOf(s)) ? 'duplicate' : null;
  };
  // One that is broken is left out and must not stop the others.
  const formed = input.signals.filter(wellFormed);
  if (formed.length < input.signals.length) leave('malformed', input.signals.length - formed.length);
  // One receipt counts once for each gap. Receipts are counted once whatever the order of arrival, so the order is fixed first.
  for (const s of formed.map((v) => [canonicalJson(v), v] as const).sort(([a], [b]) => byText(a, b)).map(([, v]) => v)) {
    const reason = why(s), known = { mechanism: s.mechanism, domain: s.domain, deficit: s.deficit }, key = keyOf(known), at = receiptOf(s);
    // One failure can hold up two issues. It counts once, and both wait for the answer.
    if ((!reason || reason === 'duplicate') && s.issue !== undefined) linked.set(at, [...(linked.get(at) ?? []), s.issue]);
    if (reason) { leave(reason); continue; }
    receipts.add(at);
    const cluster = clusters.get(key) ?? { known, signals: [] };
    cluster.signals.push(s);
    clusters.set(key, cluster);
  }

  const assigned = new Set(input.assignments.map(keyOf)), found: Draft[] = [];
  for (const [key, { known, signals }] of clusters) {
    const settled = Math.max(-1, ...input.corrections.filter((c) => keyOf(c) === key && c.productSha === input.productSha && HEX.test(c.receipt) && c.at <= input.now).map((c) => c.at));
    const answered = Math.max(-1, ...(input.verified ?? []).filter((v) => v.usable === true && said(v.id) && Number.isSafeInteger(v.at) && v.at <= input.now && keyOf(v) === key).map((v) => v.at));
    const uncorrected = signals.filter((s) => s.observedAt > settled), open = uncorrected.filter((s) => s.observedAt > answered);
    if (uncorrected.length < signals.length) leave('already-corrected', signals.length - uncorrected.length);
    if (open.length < uncorrected.length) leave('already-verified', uncorrected.length - open.length);
    if (!open.length) continue;
    if (assigned.has(key)) { leave('already-assigned', open.length); continue; }
    // One failed task that is reported by three tools has failed once.
    const occurrences = new Set(open.map((s) => (s.task === null ? s.receipt : `task ${s.task}`))).size;
    const severity = SEVERITIES.find((v) => open.some((s) => s.severity === v)) as Severity;
    if (occurrences < REPEATED && answered < 0 && severity !== 'critical') { leave('seen-once', open.length); continue; }
    // A request that nobody waits for is not made.
    const made = draftOf(known, mechanisms.get(known.mechanism) as Mechanism, open, { severity, occurrences, recurred: settled >= 0 || answered >= 0, productSha: input.productSha }, open.flatMap((s) => linked.get(receiptOf(s)) ?? []));
    if (!made.issues.length) { leave('no-issue', open.length); continue; }
    // Parts that are harmless alone can spell an answer together.
    if (textsOf(made).some((t) => leaks(t, input.sealed))) { leave('leaked-answer', open.length); continue; }
    found.push(made);
  }
  found.sort((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity) || Number(b.recurred) - Number(a.recurred) || b.occurrences - a.occurrences || byText(a.id, b.id));
  return { drafts: found.slice(0, input.limit), deferred: found.slice(input.limit).map((d) => d.id), excluded };
}

function draftOf(known: Known, m: Mechanism, signals: readonly Signal[], facts: Pick<Draft, 'severity' | 'occurrences' | 'recurred' | 'productSha'>, issues: readonly number[]): Draft {
  const editions = new Map<string, string[]>();
  for (const { standard } of signals) if (standard) editions.set(standard.name, sorted([...(editions.get(standard.name) ?? []), standard.edition]));
  const conflicts = [...editions].filter(([, e]) => e.length > 1).map(([standard, e]) => ({ standard, editions: e })).sort((a, b) => byText(a.standard, b.standard));
  const involved = sorted(signals.flatMap((s) => [s.producer, s.verifiedBy]));
  return {
    schema: DRAFT_SCHEMA, status: 'draft', id: `gap_${digestOf([keyOf(known), facts.productSha]).slice(0, 32)}`, fingerprint: digestOf(keyOf(known)), ...known, ...facts,
    sources: sorted(signals.map((s) => s.source)) as Signal['source'][], issues: [...new Set(issues)].sort((a, b) => a - b), evidence: sorted(signals.map((s) => s.receipt)), conflicts,
    rights: { retrieval: 'granted', evaluation: 'granted', 'repair-guidance': signals.every((s) => s.rights['repair-guidance'] === 'granted') ? 'granted' : 'denied', training: 'denied' },
    acceptance: { metric: m.acceptance.metric, direction: m.acceptance.direction, value: m.acceptance.value, cases: m.acceptance.cases },
    expertise: m.expertise, primarySource: m.primarySource,
    decision: conflicts.length ? `First settle which edition applies: ${conflicts.map((c) => `${c.standard} ${c.editions.join(' or ')}`).join('; ')}. Then: ${m.decision}` : m.decision,
    counterexample: { required: m.counterexample, notBy: involved }, reviewer: { notBy: involved }, allowedUse: ['retrieval', 'evaluation'],
    stopRule: 'Stop when a primary source settles the decision, when the counterexample refutes it, or when no primary source can be found. In the last case, record the gap as open.',
    evaluation: 'Compare the reviewed change with the previous baseline on a fresh sealed task family that neither has seen.',
    promotion: ['independent counterexample passed', 'independent review approved', 'gain reached the owner\'s threshold on the fresh family', 'no safety case got worse', 'admitted by the product\'s admission process'],
  };
}

/** Writes the drafts once, outside any repository. The coordinator collects them from there. */
export function exportDrafts(path: string, queue: Queue): 'written' | 'unchanged' {
  requirePrivate(path);
  return storeOnce(path, Buffer.from(`${canonicalJson(queue)}\n`));
}
