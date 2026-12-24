/**
 * Turns provider log rows into typed events. Only the listed fields are read.
 * Text is sorted into a short list of classes and then dropped, so no message,
 * address, SQL or instruction in a log can reach an agent.
 */
import { canonicalJson, isPlainObject } from '../../../core/json-schema.ts';
import { digestJson } from '../../../core/digest.ts';

export const EVENT_KINDS = ['worker-error', 'http-status', 'd1-error'] as const;
export type EventKind = (typeof EVENT_KINDS)[number];
export const WORKER_CODES = ['exception', 'cpu-limit', 'memory-limit', 'canceled', 'stream-disconnected', 'internal', 'other'] as const;
export const HTTP_CODES = ['http-4xx', 'http-5xx'] as const;
export const D1_CODES = ['schema', 'constraint', 'overloaded', 'timeout', 'limit', 'other'] as const;
export const EVENT_CODES: readonly string[] = [...new Set([...WORKER_CODES, ...HTTP_CODES, ...D1_CODES])];

export interface EvidenceEvent {
  readonly ref: string;
  readonly kind: EventKind;
  readonly code: string;
  /** Time at the source, in milliseconds. */
  readonly at: number;
  /** The Worker that logged it, also for a database error. */
  readonly resourceRef: string;
  /** `text`: read from a message, which anybody who can make the program log can write. */
  readonly basis: 'field' | 'text';
  readonly versionRef: string | null;
  readonly correlationRef: string | null;
}
/** The provider fields that are read. Everything else in a row is ignored. */
export const READ_FIELDS = ['timestamp', '$metadata.id', '$metadata.traceId', '$metadata.requestId', '$metadata.service', '$metadata.statusCode', '$metadata.error', '$metadata.message', '$workers.outcome', '$workers.scriptVersion.id', 'source.message'] as const;
/** What a person might look for in the output and will not find. */
export const NEVER_SHOWN = ['message and error text', 'SQL', 'URL and trigger', 'headers and bodies', 'user, session and account identifiers', 'provider trace, request and version identifiers'] as const;

const OUTCOMES: Readonly<Record<string, (typeof WORKER_CODES)[number] | null>> = { ok: null, exception: 'exception', exceededCpu: 'cpu-limit', exceededMemory: 'memory-limit', canceled: 'canceled', responseStreamDisconnected: 'stream-disconnected', internalError: 'internal' };
/** The order decides when several fit. */
const D1_TEXT: readonly (readonly [RegExp, (typeof D1_CODES)[number]])[] = [[/no such (table|column)|has no column/i, 'schema'], [/constraint/i, 'constraint'], [/overloaded|SQLITE_BUSY|too many requests/i, 'overloaded'], [/time[d ]?\s?out|timeout/i, 'timeout'], [/too (big|large|many)|exceeded|limit/i, 'limit']];
const LONGEST = 2_000;

export function classifyD1(text: string): (typeof D1_CODES)[number] | null {
  const t = text.slice(0, LONGEST);
  return /\bD1_[A-Z_]*ERROR\b|\bSQLITE_[A-Z]+\b/.test(t) ? D1_TEXT.find(([re]) => re.test(t))?.[1] ?? 'other' : null;
}
const field = (v: unknown, path: string): unknown => path.split('.').reduce<unknown>((o, k) => (isPlainObject(o) && Object.hasOwn(o, k) ? o[k] : undefined), v);
const word = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 && v.length <= 200 ? v : null);

export interface Handles {
  /** A handle that only this host can make, and that differs between projects. */
  ref(kind: 'event' | 'version' | 'trace', project: string, raw: string): string;
}
/** `key` belongs to the host. Without it nobody can tell which trace a handle stands for. */
export const handles = (key: string): Handles => ({ ref: (kind, project, raw) => `ref_${digestJson(['incident-evidence', key, kind, project, raw]).slice(0, 32)}` });

export interface Context { readonly project: string; readonly service: string; readonly resourceRef: string; readonly handles: Handles }
/** The events in one row, or null when the row is not what was asked for. */
export function fromLogRow(row: unknown, c: Context): EvidenceEvent[] | null {
  const at = field(row, 'timestamp'), id = word(field(row, '$metadata.id'));
  if (typeof at !== 'number' || !Number.isSafeInteger(at) || at <= 0 || !id || field(row, '$metadata.service') !== c.service) return null;
  const raw = word(field(row, '$workers.scriptVersion.id')), trace = word(field(row, '$metadata.traceId')) ?? word(field(row, '$metadata.requestId'));
  const base = { at, resourceRef: c.resourceRef, versionRef: raw && c.handles.ref('version', c.project, raw), correlationRef: trace && c.handles.ref('trace', c.project, trace) };
  const out: EvidenceEvent[] = [], add = (kind: EventKind, code: string, basis: EvidenceEvent['basis']): void => { out.push({ ref: c.handles.ref('event', c.project, `${kind}:${id}`), kind, code, basis, ...base }); };
  const outcome = field(row, '$workers.outcome'), status = field(row, '$metadata.statusCode');
  if (typeof outcome === 'string') { const code = Object.hasOwn(OUTCOMES, outcome) ? OUTCOMES[outcome]! : 'other'; if (code) add('worker-error', code, 'field'); }
  if (typeof status === 'number' && Number.isInteger(status) && status >= 400 && status <= 599) add('http-status', status >= 500 ? 'http-5xx' : 'http-4xx', 'field');
  for (const p of ['$metadata.error', '$metadata.message', 'source.message']) {
    const t = field(row, p), code = typeof t === 'string' ? classifyD1(t) : null;
    if (code) { add('d1-error', code, 'text'); break; }
  }
  return out;
}

export const MAX_EVENTS = 10_000;
/** A few seconds of difference between clocks is normal. */
export const CLOCK_SLACK_MS = 5_000;
export interface Timeline { readonly events: readonly EvidenceEvent[]; readonly notes: readonly string[] }
/** Sorted, without repeats, inside the window and never more than 10,000. What was left out is said. */
export function timeline(all: readonly EvidenceEvent[], window: { readonly from: number; readonly to: number }, now: number): Timeline {
  const notes = new Set<string>(), held = new Map<string, EvidenceEvent>(), bad = new Set<string>();
  for (const e of all) {
    if (e.at > now + CLOCK_SLACK_MS) { notes.add('events-from-the-future'); continue; }
    if (e.at < window.from || e.at >= window.to) { notes.add('events-outside-window'); continue; }
    const h = held.get(e.ref);
    if (!h) held.set(e.ref, e);
    else if (canonicalJson(h) === canonicalJson(e)) notes.add('repeats-dropped');
    else { bad.add(e.ref); notes.add('conflicting-events'); }
  }
  // Cut only now, so that neither the order of arrival nor a repeat decides what is kept.
  const events = [...held.values()].filter((e) => !bad.has(e.ref)).sort((a, b) => a.at - b.at || (a.ref < b.ref ? -1 : 1));
  if (events.length > MAX_EVENTS) { events.length = MAX_EVENTS; notes.add('events-cut'); }
  return { events, notes: [...notes].sort() };
}

const LONGEST_TRACE_MS = 15 * 60_000;
/**
 * The events of one trace, or `conflict` when they cannot belong together: two
 * versions of the same program, or more time than a request can take.
 */
export function join(events: readonly EvidenceEvent[], correlationRef: string): { readonly state: 'joined' | 'conflict' | 'none'; readonly events: readonly EvidenceEvent[] } {
  const mine = events.filter((e) => e.correlationRef === correlationRef);
  if (!mine.length) return { state: 'none', events: [] };
  const versions = new Map<string, string>();
  for (const e of mine) if (e.versionRef) { const v = versions.get(e.resourceRef); if (v && v !== e.versionRef) return { state: 'conflict', events: [] }; versions.set(e.resourceRef, e.versionRef); }
  const at = mine.map((e) => e.at);
  return Math.max(...at) - Math.min(...at) > LONGEST_TRACE_MS ? { state: 'conflict', events: [] } : { state: 'joined', events: mine };
}
