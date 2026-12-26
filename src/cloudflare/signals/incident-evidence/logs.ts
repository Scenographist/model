/**
 * `logs.query`: a page of typed events from one reviewed query. The provider
 * lists groups that only read beside ones that also write. Which of them is
 * enough nobody has checked, so it stays off until a person gives a separate
 * grant for it. Without the grant nothing is sent.
 */
import type { Clock } from '../../../core/clock.ts';
import { digestJson } from '../../../core/digest.ts';
import { isDenseArray, isPlainObject } from '../../../core/json-schema.ts';
import { CursorStore } from '../../mcp/server/cursors.ts';
import type { ErrorCode } from '../../mcp/server/contract.ts';
import { fromLogRow, timeline, type EventKind, type EvidenceEvent, type Handles } from './events.ts';

export const TEMPLATE_IDS = ['worker-errors', 'http-errors', 'd1-errors', 'by-correlation'] as const;
export type TemplateId = (typeof TEMPLATE_IDS)[number];
interface Filter { readonly key: string; readonly operation: 'eq' | 'neq' | 'gte' | 'includes'; readonly type: 'string' | 'number'; readonly value: string | number }
export interface Template { readonly id: TemplateId; readonly kinds: readonly EventKind[]; readonly needsCorrelation: boolean; readonly filters: readonly Filter[]; readonly digest: string }
const template = (id: TemplateId, kinds: readonly EventKind[], filters: readonly Filter[], needsCorrelation = false): Template => ({ id, kinds, needsCorrelation, filters, digest: digestJson({ id, kinds, needsCorrelation, filters }) });
/**
 * Field names are from the types of the official SDK. That the provider filters
 * by them as expected is not verified, so every row is checked again here.
 */
export const TEMPLATES: Readonly<Record<TemplateId, Template>> = {
  'worker-errors': template('worker-errors', ['worker-error'], [{ key: '$workers.outcome', operation: 'neq', type: 'string', value: 'ok' }]),
  'http-errors': template('http-errors', ['http-status'], [{ key: '$metadata.statusCode', operation: 'gte', type: 'number', value: 400 }]),
  'd1-errors': template('d1-errors', ['d1-error'], [{ key: '$metadata.error', operation: 'includes', type: 'string', value: 'D1_' }]),
  'by-correlation': template('by-correlation', ['worker-error', 'http-status', 'd1-error'], [], true),
};
export interface QueryBody { readonly queryId: string; readonly timeframe: { readonly from: number; readonly to: number }; readonly view: 'events'; readonly limit: number; readonly offset?: string; readonly offsetDirection?: 'next'; readonly parameters: { readonly datasets: readonly string[]; readonly filterCombination: 'and'; readonly filters: readonly Filter[] } }

export interface Grant { readonly approvalRef: string; readonly project: string; readonly environment: string; /** The credential can only do this one read. */ readonly isolated: true; readonly expiresAt: number }
export interface TelemetryPort {
  /** The provider's name of a Worker of this project in this environment, or null. */
  service(project: string, environment: string, resourceRef: string): string | null;
  /** Sends one reviewed body. The answer is `result` of the provider and is not trusted. */
  query(body: QueryBody, signal: AbortSignal): Promise<{ readonly ok: true; readonly result: unknown } | { readonly ok: false; readonly code: 'THROTTLED' | 'TIMEOUT' | 'PROVIDER' }>;
}
export interface LogRequest { readonly project: string; readonly environment: string; readonly resourceRef: string; readonly window: { readonly from: number; readonly to: number }; readonly templateId: TemplateId; readonly correlationRef?: string; readonly limit: number; readonly cursor?: string }
export type LogAnswer = { readonly ok: true; readonly events: readonly EvidenceEvent[]; readonly next: string | null; readonly notes: readonly string[]; readonly partial: boolean } | { readonly ok: false; readonly code: ErrorCode; readonly note: string };

export const MAX_PAGES = 10;
const MAX_TRACES = 2_048;
/** Logs this fresh may not have arrived yet. */
export const LOG_DELAY_MS = 5 * 60_000;
const usable = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 200;
interface TraceSource { readonly key: '$metadata.traceId' | '$metadata.requestId'; readonly raw: string }
export class LogQuery {
  readonly #port: TelemetryPort;
  readonly #grant: Grant | null;
  readonly #clock: Clock;
  readonly #handles: Handles;
  readonly #cursors: CursorStore;
  /** Which provider trace a handle stands for. Only traces that were shown can be asked for. */
  readonly #traces = new Map<string, TraceSource>();
  constructor(d: { port: TelemetryPort; grant: Grant | null; clock: Clock; handles: Handles; newId: () => string }) {
    this.#port = d.port; this.#grant = d.grant; this.#clock = d.clock; this.#handles = d.handles; this.#cursors = new CursorStore(d.clock, () => `cur_${d.newId()}`);
  }
  async query(r: LogRequest, signal: AbortSignal): Promise<LogAnswer> {
    const no = (code: ErrorCode, note: string): LogAnswer => ({ ok: false, code, note }), g = this.#grant, now = this.#clock.now(), t = TEMPLATES[r.templateId];
    if (!g || g.project !== r.project || g.environment !== r.environment || !Number.isSafeInteger(g.expiresAt) || g.expiresAt <= now || g.isolated !== true || !/^ref_/.test(g.approvalRef)) return no('UNAVAILABLE', 'telemetry-not-granted');
    if (t.needsCorrelation !== (r.correlationRef !== undefined)) return no('INVALID', t.needsCorrelation ? 'correlation-needed' : 'correlation-not-used');
    const service = this.#port.service(r.project, r.environment, r.resourceRef);
    if (typeof service !== 'string' || !service) return no('DENIED', 'not-available');
    const trace = r.correlationRef === undefined ? null : this.#traces.get(r.correlationRef);
    if (trace === undefined) return no('STALE', 'correlation-expired');
    const scope = { subject: r.project, epoch: g.approvalRef, query: digestJson([r.environment, r.resourceRef, r.window, r.templateId, r.correlationRef ?? null, r.limit]) };
    const held = r.cursor === undefined ? null : this.#cursors.redeem(scope, r.cursor);
    if (r.cursor !== undefined && held === null) return no('STALE', 'cursor-expired');
    const { offset, page, seen } = held === null ? { offset: undefined, page: 1, seen: 0 } : JSON.parse(held) as { offset: string; page: number; seen: number };
    const extra: Filter[] = [{ key: '$metadata.service', operation: 'eq', type: 'string', value: service }, ...(trace === null ? [] : [{ key: trace.key, operation: 'eq', type: 'string', value: trace.raw } as const])];
    const a = await this.#port.query({ queryId: `sceno-${t.id}`, timeframe: r.window, view: 'events', limit: r.limit, ...(offset === undefined ? {} : { offset, offsetDirection: 'next' }), parameters: { datasets: ['cloudflare-workers'], filterCombination: 'and', filters: [...extra, ...t.filters] } }, signal);
    if (!a.ok) return no(a.code, 'telemetry-failed');
    const box = isPlainObject(a.result) ? a.result['events'] : null, rows = isPlainObject(box) ? box['events'] : null;
    if (!isDenseArray(rows)) return no('PROVIDER', 'answer-not-readable');
    const notes = new Set<string>(), found: EvidenceEvent[] = [];
    // A provider that ignores the limit does not get more room.
    if (rows.length > r.limit) notes.add('rows-cut');
    const use = rows.slice(0, r.limit);
    for (const row of use) {
      const events = fromLogRow(row, { project: r.project, service, resourceRef: r.resourceRef, handles: this.#handles });
      if (!events) { notes.add('rows-dropped'); continue; }
      const meta = (row as { $metadata: { traceId?: unknown; requestId?: unknown } }).$metadata, source: TraceSource = usable(meta.traceId) ? { key: '$metadata.traceId', raw: meta.traceId } : { key: '$metadata.requestId', raw: String(meta.requestId) };
      const fit = events.filter((e) => t.kinds.includes(e.kind) && (r.correlationRef === undefined || e.correlationRef === r.correlationRef));
      for (const e of fit) if (e.correlationRef) this.#remember(e.correlationRef, source);
      if (!fit.length) notes.add('rows-dropped');
      // One row can hold three kinds, so the page still ends at its limit.
      found.push(...fit);
    }
    const line = timeline(found, r.window, now), last = use.at(-1), id = isPlainObject(last) && isPlainObject(last['$metadata']) ? last['$metadata']['id'] : null;
    for (const n of line.notes) notes.add(n);
    let next: string | null = null;
    // The provider may know of more rows than it gave.
    const count = isPlainObject(box) ? box['count'] : null;
    if (rows.length < r.limit && typeof count === 'number' && count > seen + rows.length) notes.add('rows-missing');
    if (r.window.to > now - LOG_DELAY_MS) notes.add('logs-may-be-late');
    if (rows.length >= r.limit) {
      if (page >= MAX_PAGES) notes.add('page-limit');
      else if (typeof id !== 'string' || !id || id.length > 200 || id === offset) notes.add('cannot-continue');
      else next = this.#cursors.issue(scope, JSON.stringify({ offset: id, page: page + 1, seen: seen + use.length }));
    }
    if (line.events.length > r.limit) notes.add('rows-cut');
    return { ok: true, events: line.events.slice(0, r.limit), next, notes: [...notes].sort(), partial: ['rows-dropped', 'rows-missing', 'logs-may-be-late', 'rows-cut', 'page-limit', 'cannot-continue', 'conflicting-events', 'events-from-the-future'].some((n) => notes.has(n)) };
  }
  #remember(ref: string, source: TraceSource): void { this.#traces.delete(ref); this.#traces.set(ref, source); if (this.#traces.size > MAX_TRACES) this.#traces.delete(this.#traces.keys().next().value!); }
}
