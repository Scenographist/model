// Reads one provider answer. Everything in it is untrusted, and nothing of its
// text leaves this file except through the projection.
import { digestJson } from '../../../core/digest.ts';
import { canonicalJson, isDenseArray, isPlainObject, type JsonObject } from '../../../core/json-schema.ts';
import type { OperationSpec } from '../catalog/runtime.ts';
import type { WireResponse } from './ports.ts';

export type Kind = 'ok' | 'denied' | 'refused' | 'throttled' | 'unavailable' | 'malformed' | 'too-large' | 'redirected';
export interface Answer {
  readonly kind: Kind;
  /** `result` or `data`, when the kind is `ok`. */
  readonly value: unknown;
  /** GraphQL gave data and errors. */
  readonly partial: boolean;
  readonly info: JsonObject;
  /** How long the provider asks to wait, or null. */
  readonly waitMs: number | null;
  /** From a RateLimit header that says nothing is left. */
  readonly restMs: number | null;
  readonly providerRequestId: string | null;
}

/** Seconds or an HTTP date. Anything else counts as not given. */
export function retryAfter(header: string | undefined, now: number): number | null {
  if (header === undefined) return null;
  if (/^\d{1,7}$/.test(header.trim())) return Number(header.trim()) * 1000;
  const at = /^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(header.trim()) ? Date.parse(header) : NaN;
  return Number.isFinite(at) ? Math.max(0, at - now) : null;
}
/** `"default";r=0;t=30`: nothing left for 30 seconds. With several policies the longest wait counts. */
export function exhausted(header: string | undefined): number | null {
  const waits = (header ?? '').split(',').flatMap((p) => { const r = /;\s*r=(\d{1,9})(?:;|$|\s)/.exec(p), t = /;\s*t=(\d{1,7})(?:;|$|\s)/.exec(p); return r && t && Number(r[1]) === 0 ? [Number(t[1]) * 1000] : []; });
  return waits.length ? Math.max(...waits) : null;
}

const STATUS = (s: number): Kind | null => {
  if (s < 200 || s > 599) return 'malformed';
  if (s < 300) return null;
  if (s >= 300 && s < 400) return 'redirected';
  // 404 as well: whether something exists outside the grant is not ours to tell.
  if (s === 401 || s === 403 || s === 404) return 'denied';
  if (s === 429) return 'throttled';
  return s === 408 || s >= 500 ? 'unavailable' : 'refused';
};

/** Only the code counts, never the text. */
const unauthorized = (e: unknown): boolean => isPlainObject(e) && isPlainObject(e['extensions']) && e['extensions']['code'] === 'authz';

export function readAnswer(spec: OperationSpec, response: unknown, now: number): Answer {
  const r = (isPlainObject(response) ? response : {}) as Partial<WireResponse>;
  const headers = (isPlainObject(r.headers) ? r.headers : {}) as Readonly<Record<string, string>>;
  const header = (n: string): string | undefined => (Object.hasOwn(headers, n) && typeof headers[n] === 'string' ? headers[n] : undefined);
  const ray = header('cf-ray');
  const base = { value: null, partial: false, info: {}, waitMs: retryAfter(header('retry-after'), now), restMs: exhausted(header('ratelimit')), providerRequestId: ray && /^[0-9a-f]{16}(-[A-Z]{3})?$/.test(ray) ? ray : null };
  if (!isPlainObject(r.headers) || typeof r.status !== 'number' || !Number.isInteger(r.status) || typeof r.body !== 'string') return { ...base, kind: 'malformed' };
  const status = STATUS(r.status);
  if (status) return { ...base, kind: status };
  if (Buffer.byteLength(r.body) > spec.budget.responseBytes) return { ...base, kind: 'too-large' };
  let body: unknown;
  try { body = JSON.parse(r.body); canonicalJson(body); } catch { return { ...base, kind: 'malformed' }; }
  if (!isPlainObject(body)) return { ...base, kind: 'malformed' };
  if (spec.provider.kind === 'graphql') {
    const errors = body['errors'] ?? [];
    if (!isDenseArray(errors)) return { ...base, kind: 'malformed' };
    if (!isPlainObject(body['data'])) return { ...base, kind: errors.length ? (errors.some(unauthorized) ? 'denied' : 'refused') : 'malformed' };
    return { ...base, kind: 'ok', value: body['data'], partial: errors.length > 0 };
  }
  // Success is said in the body, not by the status.
  if (body['success'] === false) return { ...base, kind: 'refused' };
  if (body['success'] !== true || !('result' in body)) return { ...base, kind: 'malformed' };
  return { ...base, kind: 'ok', value: body['result'], info: isPlainObject(body['result_info']) ? body['result_info'] : {} };
}

/** Follows a JSON pointer through own fields only. */
export function at(v: unknown, pointer: string): unknown {
  let here: unknown = v;
  for (const part of pointer.split('/').slice(1)) {
    if (isDenseArray(here) && /^(0|[1-9]\d{0,3})$/.test(part)) here = here[Number(part)];
    else if (isPlainObject(here) && Object.hasOwn(here, part)) here = here[part];
    else return undefined;
  }
  return here;
}

/** The items of a list, or the one object. Null when the answer does not have the reviewed shape. */
export function itemsOf(spec: OperationSpec, value: unknown): readonly JsonObject[] | null {
  const { collection } = spec.projection;
  if (collection === null) return isPlainObject(value) ? [value] : null;
  const found = at(value, collection);
  // A list without pages comes whole, so only the size of the answer limits it.
  if (!isDenseArray(found) || found.length > (spec.paging?.codec === 'single' ? 10_000 : 1000) || !found.every(isPlainObject)) return null;
  const { paging } = spec;
  return !paging || found.every((i) => { const id = at(i, paging.stableId); return (typeof id === 'string' && id !== '' && id.length <= 512) || Number.isSafeInteger(id); }) ? (found as readonly JsonObject[]) : null;
}
export const stableId = (spec: OperationSpec, item: JsonObject): string => digestJson(at(item, spec.paging!.stableId));

/** Whether the answer says that there is more, in a way that cannot be followed. */
export function withholds(info: JsonObject, count: number): boolean {
  const over = (k: string, n: number): boolean => typeof info[k] === 'number' && (info[k] as number) > n;
  return info['is_truncated'] === true || over('total_pages', 1) || over('total_count', count);
}

/** Whether the list that just ended is another one than its own total says. Too many is as wrong as too few: one of the two answers is not true. */
export const disagrees = (info: JsonObject, seen: number): boolean => Number.isSafeInteger(info['total_count']) && info['total_count'] !== seen;

/** Where the next page is, or null at the end. `undefined` when the answer does not say so in a usable way. */
export function nextPage(spec: OperationSpec, info: JsonObject, page: number, size: number, count: number): { readonly number: number; readonly cursor: string | null } | null | undefined {
  const codec = spec.paging!.codec;
  if (codec === 'single') return null;
  if (codec === 'page') {
    const whole = (k: string): number | null => (Number.isSafeInteger(info[k]) && (info[k] as number) >= 0 ? (info[k] as number) : null);
    const pages = whole('total_pages'), records = whole('total_count');
    // A short page proves nothing: the provider may give fewer than asked. Without a total, only an empty page is the end.
    // With a number of pages, an empty one before the last is a gap and no end.
    const more = pages !== null ? page < pages : count > 0 && (records !== null ? page * (whole('per_page') || size) < records : true);
    return more ? { number: page + 1, cursor: null } : null;
  }
  const cursors = isPlainObject(info['cursors']) ? info['cursors'] : {};
  const cursor = codec === 'page_token' ? info['next_page_token'] : [info['cursor'], cursors['after']].find((c) => c !== undefined && c !== null && c !== '');
  if (cursor === undefined || cursor === null || cursor === '') return null;
  return typeof cursor === 'string' && cursor.length <= 2048 && !/[\u0000-\u001f\u007f]/.test(cursor) ? { number: page + 1, cursor } : undefined;
}
