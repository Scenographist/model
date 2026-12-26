// From an authorized project to a report: list, inspect, measure, capture,
// assess. Every step goes through the tools, so the policy, the budgets and the
// audit are theirs. This file sends nothing itself and can change nothing.
//
// A step that gives no answer stays in the report with its reason. The outcome
// can only be "no-deviation-seen" when nothing at all was missing.
import { type Json, validate } from '../../../core/json-schema.ts';
import { digestJson } from '../../../core/digest.ts';
import { isoTime } from '../../../core/clock.ts';
import { Refusal } from '../../../core/refusal.ts';
import type { Catalog, Result, Status } from '../../architecture/catalog/index.ts';
import { type AssignedScope, currentScope, EDGE_KINDS, type EdgeKind, type EdgeState, type GraphNode, type GraphSession } from '../../inventory/graph/index.ts';
import type { CaptureInput, ExceptionsUse, Finding, PostureTools, RuleSummary } from '../findings/index.ts';
import { CONFIGURATION, discovery, NAMED_ONLY, type Stage, type Step, TELEMETRY } from './plan.ts';
import { REPORT, REPORT_SCHEMA } from './schema.ts';

/** Pages of one list. */
const MAX_PAGES = 20;
/** Steps in one run, so that a large project cannot use up the provider's allowance. */
const MAX_STEPS = 500;
/** Time for all steps together. Each call has its own deadline as well, and the one that is under way may use it. */
const MAX_MS = 5 * 60_000;

export interface Reading {
  readonly stage: Stage; readonly tool: string; readonly variant: string; /** Kind of the target. */ readonly on: string; readonly targetRef: string; readonly alias: string;
  readonly status: Status | 'not-offered' | 'not-asked'; /** Why it is not whole. */ readonly reasons: readonly string[];
  /** What the view itself points out. No rule judges these words. `public-address` can be an approved one. */ readonly reported?: readonly string[];
  readonly items?: number; readonly observedAt?: string; readonly auditId?: string;
}
/** `measured` can be zero. `no-rows` means that the provider had nothing and did not say zero. `not-read` means that it was not answered. */
export interface Measurement { readonly series: string; readonly targetRef: string; readonly alias: string; readonly state: 'measured' | 'no-rows' | 'unknown' | 'not-read'; readonly value?: number; readonly unit?: string; readonly complete: boolean }
/** Worst answer of all its steps. `none-assigned` means that there was nothing to ask about. */
export interface Capability { readonly tool: string; readonly variant: string; /** Kind of the resource that is asked about. */ readonly on: string; readonly state: 'answered' | 'partly' | 'not-answered' | 'disabled' | 'not-offered' | 'not-asked' | 'none-assigned'; readonly reasons: readonly string[] }
export interface Relation { readonly kind: EdgeKind; readonly fromRef: string; readonly from: string; readonly toRef: string; readonly to: string; readonly label?: string; readonly state: EdgeState }
export interface Report {
  readonly schema: typeof REPORT_SCHEMA; readonly ref: string; readonly project: string; readonly projectRef: string; readonly environment: AssignedScope['environment'];
  readonly startedAt: string; readonly finishedAt: string; readonly graphDigest: string;
  readonly outcome: 'deviations-found' | 'no-deviation-seen' | 'not-enough-evidence';
  /** Why a report without a deviation does not say so, or what else is open. */
  readonly open: readonly string[];
  readonly readings: readonly Reading[]; readonly capabilities: readonly Capability[];
  readonly resources: readonly { readonly ref: string; readonly alias: string; readonly kind: string; readonly state: string; readonly reasons: readonly string[] }[];
  readonly relationships: { readonly counts: Readonly<Record<string, Readonly<Record<string, number>>>>; /** Neither confirmed nor ruled out, or contradicted. */ readonly unresolved: readonly Relation[] };
  readonly measurements: readonly Measurement[];
  readonly assessment: { readonly status: Status; readonly reasons: readonly string[]; readonly baselineRef: string; readonly assessmentRef?: string; readonly rules: readonly RuleSummary[]; readonly findings: readonly Finding[]; /** What became of the document with the exceptions. */ readonly exceptions?: ExceptionsUse };
  readonly limits: readonly string[];
}

export interface PipelineOptions {
  readonly session: GraphSession;
  readonly catalog: Catalog;
  /** The guarded way to the tools. The host puts the policy, the ledger and any approval behind it. */
  readonly call: (tool: string, input: object) => Promise<Result>;
  readonly posture: Pick<PostureTools, 'capture'>;
  readonly newRequestId: () => string;
  /** Lower limits than the built-in ones. */
  readonly limits?: { readonly pages?: number; readonly steps?: number; readonly ms?: number };
}
export interface RunInput {
  readonly baselineRef: string;
  readonly exceptionsRef?: string;
  /** Window of the measurements, or null for none. */
  readonly window?: { readonly from: string; readonly to: string } | null;
  readonly identity?: CaptureInput['identity'];
  readonly dependencies?: CaptureInput['dependencies'];
}

export const LIMITS = Object.freeze([
  'A finding shows that a setting differs from the baseline. It does not show that anyone can use the gap.', 'Resources that are not assigned to this project are not looked for and not counted.',
  'Nothing was probed. No address, page, object or row was requested.', 'A proposal is not a plan and not an approval. It names no value.',
]);
const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const uniq = (list: readonly string[]): string[] => [...new Set(list)].sort(byText);
const answered = (r: Result): boolean => r.data !== undefined && (r.status === 'ok' || r.status === 'partial');
const reasonsOf = (r: Result): string[] => uniq([...r.warnings, ...(r.error && r.error.code !== 'PARTIAL' ? [r.error.code.toLowerCase()] : [])]);

export function createPipeline({ session, catalog, call, posture, newRequestId, limits = {} }: PipelineOptions): { run(input: RunInput): Promise<Report> } {
  const { clock } = session.options, maxPages = Math.min(limits.pages ?? MAX_PAGES, MAX_PAGES), maxSteps = Math.min(limits.steps ?? MAX_STEPS, MAX_STEPS), maxMs = Math.min(limits.ms ?? MAX_MS, MAX_MS);
  const offered = new Map(catalog.operations.map((o) => [`${o.tool}/${o.variant}`, o]));
  const unavailable = new Map(catalog.unavailable.map((u) => [u.operation, u.reason]));

  const scopeNow = (): AssignedScope => {
    const scope = currentScope(session.options);
    if (!scope) throw new Refusal('DENIED', 'the session has no scope');
    return scope;
  };

  async function run({ baselineRef, exceptionsRef, window = null, identity, dependencies }: RunInput): Promise<Report> {
    const startedAt = isoTime(clock), end = clock.now() + maxMs, projectRef = session.projectRef(), scope = scopeNow();
    const authority = digestJson(scope as unknown as Json);
    /** One report has one authority. If that ends on the way, there is no report. */
    const check = (): AssignedScope => {
      const now = scopeNow();
      if (digestJson(now as unknown as Json) !== authority) throw new Refusal('DENIED', 'the authority changed during the run');
      return now;
    };
    const readings: Reading[] = [], measurements: Measurement[] = [];
    const taken: { controls: string[]; workers: Result[]; exposure: Result[]; buckets: Result[] } = { controls: [], workers: [], exposure: [], buckets: [] };

    async function step(s: Step, node: { readonly ref: string; readonly alias: string }): Promise<void> {
      const about = { stage: s.stage, tool: s.tool, variant: s.variant, on: s.on, targetRef: node.ref, alias: node.alias } as const;
      const operation = `${s.tool}/${s.variant}`, spec = offered.get(operation), why = unavailable.get(operation);
      const skip = (status: 'not-offered' | 'not-asked', reason: string): void => {
        readings.push({ ...about, status, reasons: [reason] });
        if (s.stage === 'telemetry') measurements.push({ series: s.variant, targetRef: node.ref, alias: node.alias, state: 'not-read', complete: false });
      };
      if (!spec || why) return skip('not-offered', why ?? 'not-in-catalogue');
      if (spec.effect !== 'read') throw new Error(`${operation} is not a read`);
      if (readings.length >= maxSteps) return skip('not-asked', 'step-limit');
      if (clock.now() >= end) return skip('not-asked', 'time-limit');
      const input = {
        v: 1, target: node.ref, [s.by]: s.variant, ...(spec.windowHours === null ? {} : { window, resolution: 'hour' }),
      };
      const first = await call(s.tool, { ...input, requestId: newRequestId() });
      check();
      let last = first, count = itemsOf(first), pages = 1;
      const reasons = [...reasonsOf(first)], reported = [...reportedBy(first)];
      // A list goes on. A snapshot of the controls is whole from its first page.
      while (count !== null && answered(last) && last.next !== undefined && s.tool !== 'controls.inspect') {
        if (pages >= maxPages || clock.now() >= end) { reasons.push('more-not-read'); break; }
        last = await call(s.tool, { ...input, page: { cursor: last.next }, requestId: newRequestId() });
        check();
        pages += 1;
        if (!answered(last)) reasons.push('more-not-read');
        reasons.push(...reasonsOf(last));
        reported.push(...reportedBy(last));
        count += itemsOf(last) ?? 0;
      }
      const status = first.status === 'ok' && reasons.length ? 'partial' : first.status;
      readings.push({ ...about, status, reasons: uniq(reasons), ...(reported.length ? { reported: uniq(reported) } : {}), ...(count === null ? {} : { items: count }), ...(answered(first) ? { observedAt: first.observedAt } : {}), auditId: first.auditId });
      if (s.stage === 'telemetry') measurements.push(measured(s.variant, node, first));
      if (!answered(first)) return;
      if (s.tool === 'controls.inspect') taken.controls.push((first.data as { snapshotRef: string }).snapshotRef);
      else if (s.variant === 'settings') taken.workers.push(first);
      else if (s.variant === 'exposure') taken.exposure.push(first);
      else if (s.variant === 'publicAccess') taken.buckets.push(first);
    }

    const project = { ref: projectRef, alias: scope.project };
    for (const s of discovery(catalog)) await step(s, project);
    const assigned = [...session.graph(check()).nodes.values()].filter((n) => n.state !== 'unassigned').sort((a, b) => byText(`${a.kind} ${a.alias}`, `${b.kind} ${b.alias}`));
    const each = async (steps: readonly Step[]): Promise<void> => { for (const s of steps) for (const n of assigned) if (n.kind === s.on) await step(s, { ref: session.refOf(n.key), alias: n.alias }); };
    await each(CONFIGURATION);
    if (window) await each(TELEMETRY);

    const snapshotRef = posture.capture({ ...taken, ...(identity ? { identity } : {}), ...(dependencies ? { dependencies } : {}) });
    const judged = await call('posture.assess', { v: 1, requestId: newRequestId(), target: projectRef, snapshotRef, baselineRef, ...(exceptionsRef === undefined ? {} : { exceptionsRef }) });
    const graph = session.graph(check());
    const said = answered(judged) ? judged.data as { assessmentRef: string; summary: readonly RuleSummary[]; findings: readonly Finding[]; exceptions: ExceptionsUse } : null;
    const rules = said?.summary ?? [];

    const steps: readonly Step[] = [...discovery(catalog), ...CONFIGURATION, ...TELEMETRY];
    const capabilities: Capability[] = [
      ...steps.map(({ stage, tool, variant, on }): Capability => {
        const mine = readings.filter((r) => r.stage === stage && r.tool === tool && r.variant === variant && r.on === on), why = unavailable.get(`${tool}/${variant}`);
        const reasons = uniq(mine.flatMap((r) => r.reasons));
        if (why) return { tool, variant, on, state: why === 'disabled' ? 'disabled' : 'not-offered', reasons: [why] };
        if (!offered.has(`${tool}/${variant}`)) return { tool, variant, on, state: 'not-offered', reasons: ['not-in-catalogue'] };
        if (stage === 'telemetry' && !window) return { tool, variant, on, state: 'not-asked', reasons: ['no-window'] };
        if (!mine.length) return { tool, variant, on, state: 'none-assigned', reasons: [] };
        return { tool, variant, on, state: mine.every((r) => r.status === 'ok') ? 'answered' : mine.some((r) => r.status === 'ok' || r.status === 'partial') ? 'partly' : 'not-answered', reasons };
      }),
      ...NAMED_ONLY.map((tool): Capability => {
        const why = unavailable.get(`${tool}/default`), there = catalog.operations.some((o) => o.tool === tool);
        return { tool, variant: 'default', on: 'project', state: !there ? 'not-offered' : why === 'disabled' ? 'disabled' : why ? 'not-offered' : 'not-asked', reasons: [!there ? 'not-in-catalogue' : why ?? 'needs-its-own-request'] };
      }),
    ];

    const relations = relationships(graph.nodes, graph.edges), deviations = rules.reduce((n, r) => n + r.deviations, 0);
    const open = uniq([
      ...(said ? [] : ['not-assessed']), ...(said ? judged.warnings : []),
      // A rule that had nothing to compare did not pass.
      ...rules.filter((r) => !r.passed && !r.deviations && !r.missing && !r.accepted).map((r) => `rule-without-evidence-${r.ruleId}`),
      ...(readings.some((r) => r.stage !== 'telemetry' && r.status !== 'ok') ? ['readings-not-whole'] : []), ...(readings.some((r) => r.reported?.some((c) => !DESCRIBES.has(c))) ? ['reported-by-a-reading'] : []), ...(rules.some((r) => r.accepted) ? ['accepted-deviations'] : []),
      ...(relations.unresolved.length ? ['relations-unresolved'] : []),
    ]);
    const body = {
      schema: REPORT_SCHEMA, project: scope.project, projectRef, environment: scope.environment, startedAt, finishedAt: isoTime(clock), graphDigest: graph.digest,
      outcome: deviations ? 'deviations-found' : open.length ? 'not-enough-evidence' : 'no-deviation-seen', open, readings, capabilities,
      resources: [...graph.nodes.values()].filter((n) => n.kind !== 'project').map((n) => ({ ref: session.refOf(n.key), alias: n.alias, kind: n.kind, state: n.state, reasons: session.present(n, new Map()).reasons })).sort((a, b) => byText(`${a.kind} ${a.alias} ${a.ref}`, `${b.kind} ${b.alias} ${b.ref}`)),
      relationships: relations, measurements,
      assessment: { status: judged.status, reasons: reasonsOf(judged), baselineRef, ...(said ? { assessmentRef: said.assessmentRef, exceptions: said.exceptions } : {}), rules, findings: said?.findings ?? [] }, limits: LIMITS,
    } as const;
    const report = { ...body, ref: session.refOf(`report ${digestJson(body as unknown as Json)}`) };
    const { errors } = validate(REPORT, report);
    if (errors.length) throw new Refusal('INVALID', 'the report does not fit its schema');
    return report;
  }

  function relationships(nodes: ReadonlyMap<string, GraphNode>, edges: ReturnType<GraphSession['graph']>['edges']): Report['relationships'] {
    const real = edges.filter((e) => e.kind !== 'owns');
    const counts = Object.fromEntries(EDGE_KINDS.filter((k) => k !== 'owns').map((kind) => {
      const n: Record<string, number> = {};
      for (const e of real) if (e.kind === kind) n[e.state] = (n[e.state] ?? 0) + 1;
      return [kind, n];
    }));
    const alias = (key: string): string => nodes.get(key)?.alias ?? '-';
    const unresolved = real.filter((e) => ['unknown', 'drifted', 'absent'].includes(e.state)).map((e): Relation => ({ kind: e.kind, fromRef: session.refOf(e.from), from: alias(e.from), toRef: session.refOf(e.to), to: alias(e.to), ...(e.label === null ? {} : { label: e.label }), state: e.state }));
    return { counts, unresolved: unresolved.sort((a, b) => byText(JSON.stringify(a), JSON.stringify(b))) };
  }
  return { run };
}

const PUBLIC = 'public-address';
/** Words that describe and find no fault. A dead-letter queue has neither reader nor writer of its own. Any other word keeps the report open, also one that is new. */
const DESCRIBES: ReadonlySet<string> = new Set([PUBLIC, 'no-consumer', 'no-producer']);
function reportedBy(r: Result): string[] {
  if (!answered(r)) return [];
  const d = r.data as { findings?: readonly { readonly code: string }[]; workersDev?: { readonly live?: string }; previewUrls?: { readonly live?: string }; developmentUrl?: string; domains?: readonly { readonly enabled: string }[] };
  const open = d.workersDev?.live === 'on' || d.previewUrls?.live === 'on' || d.developmentUrl === 'on' || d.domains?.some((x) => x.enabled === 'yes');
  return [...(Array.isArray(d.findings) ? d.findings.map((f) => f.code) : []), ...(open ? [PUBLIC] : [])];
}

function itemsOf(r: Result): number | null {
  const items = (r.data as { items?: unknown } | undefined)?.items;
  return Array.isArray(items) ? items.length : null;
}

interface Metric { readonly unit: string; readonly completeness: string; readonly states: Readonly<Record<string, number>>; readonly total?: { readonly value?: number; readonly groups?: unknown }; readonly items: readonly { readonly at: string; readonly state: string; readonly value?: number }[] }
function measured(series: string, { ref: targetRef, alias }: { readonly ref: string; readonly alias: string }, r: Result): Measurement {
  const base = { series, targetRef, alias };
  if (!answered(r)) return { ...base, state: 'not-read', complete: false };
  const d = r.data as Metric, points = Object.values(d.states).reduce((a, b) => a + b, 0), complete = r.status === 'ok' && d.completeness === 'complete';
  // A backlog is a look at one moment, so the newest one counts and is not added up. The answer lists it first.
  const at = d.total ? null : [...d.items].sort((a, b) => byText(b.at, a.at))[0];
  const value = d.total ? d.total.value : at?.state === 'measured' ? at.value : undefined;
  const seen = (d.states['measured'] ?? 0) > 0;
  const state = seen && value !== undefined ? 'measured' : points > 0 && d.states['no-rows'] === points ? 'no-rows' : 'unknown';
  return { ...base, state, ...(state === 'measured' ? { value: value! } : {}), unit: d.unit, complete };
}
