// Finds the rows in a provider's answer, and keeps numbers and known words only.
import { isPlainObject, type JsonObject } from '../../../core/json-schema.ts';
import type { Reading } from '../../inventory/graph/index.ts';
import { DOCUMENTS, type Family, type Resolution, SOURCES, timeOf } from './documents.ts';
import { ACTIONS, MAX_INTERVAL, OUTCOMES, QUEUE_NOW, READS } from './operations.ts';
import type { Row } from './series.ts';

const at = (v: unknown, ...path: readonly string[]): unknown => path.reduce<unknown>((o, k) => (isPlainObject(o) && Object.hasOwn(o, k) ? o[k] : undefined), v);
const count = (v: unknown): number | null => (Number.isSafeInteger(v) && (v as number) >= 0 ? (v as number) : null);
const amount = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= Number.MAX_SAFE_INTEGER ? v : null);
/** Every number, or null when one is missing. */
const all = <K extends string>(o: Readonly<Record<K, number | null>>): Record<K, number> | null => (Object.values(o).some((v) => v === null) ? null : (o as Record<K, number>));

/** The one account or zone that was asked for. Anything else is not an answer. */
const only = (result: unknown, family: Family): unknown => {
  const found = at(result, 'viewer', SOURCES[family].side);
  return Array.isArray(found) && found.length === 1 ? found[0] : undefined;
};

export interface Limits { readonly enabled: boolean; readonly maxDuration: number; readonly maxPageSize: number; readonly maxFields: number; readonly notOlderThan: number }
interface Where { readonly account: string; readonly zone?: string }
export const readingLimits = (family: Family, place: Where): Reading<Limits> => ({
  operation: READS[family].limits, place, single: true, identity: () => 'limits',
  items: (r) => { const found = at(only(r, family), 'settings', SOURCES[family].dataset); return isPlainObject(found) ? [found] : null; },
  project: (i) => {
    const enabled = at(i, 'enabled');
    // A dataset that is off may say nothing else.
    if (enabled === false) return { enabled, maxDuration: 0, maxPageSize: 0, maxFields: 0, notOlderThan: 0 };
    const n = all({ maxDuration: count(at(i, 'maxDuration')), maxPageSize: count(at(i, 'maxPageSize')), maxFields: count(at(i, 'maxNumberOfFields')), notOlderThan: count(at(i, 'notOlderThan')) });
    return enabled === true && n ? { enabled, ...n } : null;
  },
});

const word = (v: unknown): string | null => (typeof v === 'string' && /^[A-Za-z][A-Za-z_]{0,39}$/.test(v) ? v : null);
const listed = (names: readonly string[], name: string): string => (names.includes(name) ? name : 'other');
const OUTCOME = { success: 'success', clientDisconnected: 'client-disconnected', scriptThrewException: 'script-threw-exception', exceededResources: 'exceeded-resources', internalError: 'internal-error' } as const satisfies Readonly<Record<string, (typeof OUTCOMES)[number]>>;
type Part = Pick<Row, 'key' | 'n' | 'group'>;
const sampled = (i: unknown): Record<'count' | 'interval', number> | null => {
  const n = all({ count: count(at(i, 'count')), interval: amount(at(i, 'avg', 'sampleInterval')) });
  return n && n.interval >= 1 && n.interval <= MAX_INTERVAL ? n : null;
};
/** What each family keeps of a row. Null when the row cannot be placed in a group. */
const PARTS: Readonly<Record<Family, (i: unknown) => Part | null>> = {
  'worker-requests': (i) => {
    const n = all({ requests: count(at(i, 'sum', 'requests')), errors: count(at(i, 'sum', 'errors')) });
    return { key: '', n: n && n.errors <= n.requests ? n : null };
  },
  'worker-cpu': (i) => {
    const n = all({ requests: count(at(i, 'sum', 'requests')), p50: amount(at(i, 'quantiles', 'cpuTimeP50')), p99: amount(at(i, 'quantiles', 'cpuTimeP99')) });
    return { key: '', n: n && n.p50 <= n.p99 ? n : null };
  },
  'worker-outcomes': (i) => {
    const key = word(at(i, 'dimensions', 'status'));
    return key === null ? null : { key, n: all({ count: count(at(i, 'sum', 'requests')) }), group: Object.hasOwn(OUTCOME, key) ? OUTCOME[key as keyof typeof OUTCOME] : 'other' };
  },
  'http-status': (i) => {
    const status = count(at(i, 'dimensions', 'edgeResponseStatus'));
    if (status === null || (status !== 0 && (status < 100 || status > 599))) return null;
    return { key: String(status), n: sampled(i), group: status === 0 ? 'no-response' : `${Math.floor(status / 100)}xx` };
  },
  'security-actions': (i) => {
    const key = word(at(i, 'dimensions', 'action'));
    return key === null ? null : { key, n: sampled(i), group: listed(ACTIONS, key === 'jschallenge' ? 'js-challenge' : key.replaceAll('_', '-')) };
  },
};
const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

export interface RowReading extends Reading<Row & { readonly nth: number }> { /** How many rows the answer had, also those that could not be read. */ readonly received: () => number }
/** Rows are told apart by their place in the answer, so that a repeated one is seen as repeated. */
export function readingRows(family: Family, resolution: Resolution, step: number, place: Where & { readonly path?: Readonly<Record<string, string>> }, script: string | null, window: { readonly from: string; readonly to: string }): RowReading {
  let nth = 0;
  let received = 0;
  return {
    received: () => received,
    operation: READS[family][resolution], place, params: window, identity: (r) => String(r.nth),
    items: (r) => { const rows = at(only(r, family), SOURCES[family].dataset); if (!Array.isArray(rows)) return null; received += rows.length; return rows; },
    project: (i) => {
      const time = at(i, 'dimensions', timeOf(resolution));
      const ms = typeof time === 'string' && TIME.test(time) ? Date.parse(time) : NaN;
      if (!(ms % step === 0) || (script !== null && at(i, 'dimensions', 'scriptName') !== script)) return null;
      const part = PARTS[family](i);
      // Its step is known, so only that one is in doubt.
      return { nth: nth++, at: ms, ...(part ?? { key: '', n: null }) };
    },
  };
}
export const documentOf = (family: Family, resolution: Resolution) => DOCUMENTS[family][resolution];

export interface Look { readonly messages: number | null; readonly bytes: number | null; readonly oldest: number | null }
/** Each field on its own: one that is missing does not hide the others. */
export const readingQueue = (account: string, id: string): Reading<Look> => ({
  operation: QUEUE_NOW, place: { account, path: { queue_id: id } }, single: true, identity: () => 'now', items: (r) => (isPlainObject(r) ? [r] : null),
  project: (i) => {
    const look = { messages: count(at(i, 'backlog_count')), bytes: count(at(i, 'backlog_bytes')), oldest: count(at(i, 'oldest_message_timestamp_ms')) };
    return Object.values(look).every((v) => v === null) ? null : look;
  },
});
export const defined = (o: Readonly<Record<string, number | null | undefined>>): JsonObject => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined)) as JsonObject;
