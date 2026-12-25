/** Loads the independent answers. Only closed JSON is accepted: no code and no address. */
import { readFileSync } from 'node:fs';
import { digestJson } from '../../../core/digest.ts';
import { isPlainObject, type JsonObject } from '../../../core/json-schema.ts';
import { Refusal } from '../../../core/refusal.ts';
import type { Environment, Fault, Tenant } from '../simulator/index.ts';

export interface Target { readonly kind: string; readonly id: string }
export interface Expectation {
  readonly why: string;
  readonly target: Target;
  /** A resource of the same project that this operation must not accept. */
  readonly wrongTarget: Target | null;
  readonly input: JsonObject;
  /** A page size small enough that the answer needs a second page. */
  readonly pageLimit?: number;
  /** Reads: every outbound call. */
  readonly calls?: readonly string[];
  /** Writes: the changing calls. Reads around them are the adapter's own business. */
  readonly writes?: readonly string[];
  readonly altered?: JsonObject | null;
  /** The status of a good answer. `partial` when it cannot be more than that. */
  readonly status?: 'ok' | 'partial';
  /** Null when no independent answer exists yet. */
  readonly data: unknown;
  readonly effects?: readonly string[];
  /** What may be said when the provider gave nothing: known resources, and never that they were read or are absent. */
  readonly fallback?: unknown;
  /** Other calls that it may make once the expected one has failed. */
  readonly afterFailure?: number;
  /** What may be said when the provider answers 404. */
  readonly absent?: unknown;
  /** Why no adapter could notice another project's data in the reply: its rows, or the whole reply, name no owner. */
  readonly unowned?: 'rows' | 'reply';
  /** The time at the provider, when the answer depends on it. */
  readonly at?: string;
  /** What differs in one environment, or in one profile. */
  readonly in?: Readonly<Partial<Record<Environment | `${Tenant}-${Environment}`, JsonObject>>>;
}
export interface Profile { readonly tenant: Tenant; readonly environment: Environment; readonly names: Readonly<Record<string, string>> }
export interface Expectations { readonly schema: string; readonly author: string; readonly reviewer: string | null; readonly profiles: Readonly<Record<string, Profile>>; readonly operations: Readonly<Record<string, Expectation>>; /** Provider calls that only other operations use, with {} for each path part. They must not be tools. */ readonly internal?: Readonly<Record<string, string>> }
export interface ErrorMap { readonly faults: readonly { readonly fault: Fault; readonly read: readonly string[]; readonly write: readonly string[] }[] }

const TOP = ['author', 'internal', 'note', 'operations', 'profiles', 'reviewer', 'schema'], ENTRY = ['absent', 'afterFailure', 'altered', 'at', 'calls', 'data', 'effects', 'fallback', 'in', 'input', 'pageLimit', 'status', 'target', 'unowned', 'why', 'writes', 'wrongTarget'];
const freeze = <T>(v: T): T => { if (v !== null && typeof v === 'object') { Object.freeze(v); Object.values(v).forEach(freeze); } return v; };
function read(path: string): JsonObject {
  if (!/^[A-Za-z0-9_./-]+\.json$/.test(path) || path.includes('..')) throw new Refusal('UNSAFE_FIXTURE', 'a fixture is a .json file inside the repository');
  let value: unknown;
  try { value = JSON.parse(readFileSync(path, 'utf8')); } catch { throw new Refusal('UNSAFE_FIXTURE', `${path} is not readable JSON`); }
  if (!isPlainObject(value)) throw new Refusal('UNSAFE_FIXTURE', `${path} is not an object`);
  if (/[a-z][a-z0-9+.-]*:\/\//i.test(JSON.stringify(value))) throw new Refusal('UNSAFE_FIXTURE', `${path} contains an address`);
  return freeze(value);
}
export function loadExpectations(path: string): Expectations {
  const v = read(path), problems: string[] = [];
  if (v['schema'] !== 'sceno.model.cf-expectations/v1') problems.push('unknown schema');
  problems.push(...Object.keys(v).filter((k) => !TOP.includes(k)).map((k) => `unknown field ${k}`));
  for (const [name, e] of Object.entries((v['operations'] ?? {}) as Record<string, JsonObject>)) {
    problems.push(...Object.keys(e).filter((k) => !ENTRY.includes(k)).map((k) => `${name}: unknown field ${k}`), ...['why', 'target', 'wrongTarget', 'input', 'data'].filter((k) => !(k in e)).map((k) => `${name}: ${k} is missing`));
    if (('calls' in e) === ('writes' in e)) problems.push(`${name}: give calls or writes`);
  }
  if (problems.length) throw new Refusal('MALFORMED_EXPECTATIONS', problems);
  return v as unknown as Expectations;
}
export function loadErrorMap(path: string): ErrorMap {
  const v = read(path);
  if (v['schema'] !== 'sceno.model.cf-error-map/v1') throw new Refusal('MALFORMED_EXPECTATIONS', 'unknown schema');
  return v as unknown as ErrorMap;
}
/** Which query and body fields a call may have, written down apart from the code under test. */
export interface Requests { readonly calls: Readonly<Record<string, { readonly query?: readonly string[]; readonly body?: readonly string[] }>> }
export function loadRequests(path: string): Requests {
  const v = read(path);
  if (v['schema'] !== 'sceno.model.cf-requests/v1') throw new Refusal('MALFORMED_EXPECTATIONS', 'unknown schema');
  return v as unknown as Requests;
}
export const expectationsDigest = (e: Expectations, m: ErrorMap): string => digestJson({ e, m });

/** The answer for one environment. */
export function forProfile(e: Expectation, p: Profile): Expectation { const { in: by, ...rest } = e, more = { ...by?.[p.environment], ...by?.[`${p.tenant}-${p.environment}`] } as JsonObject; return Object.fromEntries(Object.entries({ ...rest, ...more }).filter(([k, v]) => !(k in more && v === null && k !== 'data'))) as unknown as Expectation; }

/** Puts the names of one profile into the text of an expectation. */
export function fill<T>(value: T, profile: Profile): T {
  const names: Record<string, string> = { ...profile.names, environment: profile.environment };
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') return v.replace(/\{([a-z0-9.]+)\}/g, (_, n: string) => { if (names[n] === undefined) throw new Refusal('MALFORMED_EXPECTATIONS', `no name ${n}`); return names[n]; });
    if (Array.isArray(v)) return v.map(walk);
    return v !== null && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)])) : v;
  };
  return walk(value) as T;
}

const KINDS: Readonly<Record<string, (v: unknown) => boolean>> = {
  any: () => true, ref: (v) => typeof v === 'string' && /^ref_[\w-]{16,64}$/.test(v), refs: (v) => Array.isArray(v) && v.every((x) => KINDS['ref']!(x)), utc: (v) => typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v),
  code: (v) => typeof v === 'string' && /^[a-z][a-z0-9-]{0,47}$/.test(v), codes: (v) => Array.isArray(v) && v.every((x) => KINDS['code']!(x)), digest: (v) => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v), count: (v) => Number.isInteger(v) && (v as number) > 0,
  alias: (v) => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9._ -]{0,62}$/.test(v), revision: (v) => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(v),
};
/**
 * Where a value differs from the expected one. Every key counts, so an extra
 * field is a difference. A key that ends in ?? may always be absent. One that ends in ? may be absent
 * after a failure, but not from a good answer, which is compared with `whole`.
 *   {$: kind}  {$ref: id}  {$oneOf: [...]}  {$set: [...]} in any order  {$has: [...]} and maybe more
 */
export function differences(expected: unknown, actual: unknown, reveal: (handle: string) => string | null, at = '', whole = false): string[] {
  const here = at || '/';
  if (Array.isArray(expected)) return Array.isArray(actual) && actual.length === expected.length ? expected.flatMap((e, i) => differences(e, actual[i], reveal, `${at}/${i}`, whole)) : [`${here}: another number of items`];
  if (expected === null || typeof expected !== 'object') return Object.is(expected, actual) ? [] : [`${here}: another value`];
  const e = expected as JsonObject, only = Object.keys(e)[0] ?? '';
  if (only === '$') return KINDS[e['$'] as string]!(actual) ? [] : [`${here}: not a valid ${String(e['$'])}`];
  if (only === '$oneOf') return (e['$oneOf'] as unknown[]).includes(actual) ? [] : [`${here}: not an allowed value`];
  if (only === '$ref') return typeof actual === 'string' && reveal(actual) === e['$ref'] ? [] : [`${here}: refers to another resource`];
  if (only === '$has') return Array.isArray(actual) && (e['$has'] as unknown[]).every((w) => actual.some((a) => !differences(w, a, reveal, '', whole).length)) ? [] : [`${here}: something is missing`];
  if (only === '$set') {
    const wanted = [...e['$set'] as unknown[]];
    if (!Array.isArray(actual)) return [`${here}: not a list`];
    const extra = actual.filter((a) => { const i = wanted.findIndex((w) => !differences(w, a, reveal, '', whole).length); if (i >= 0) wanted.splice(i, 1); return i < 0; });
    const close = extra.length === 1 && wanted.length === 1 ? differences(wanted[0], extra[0], reveal, `${at}/*`, whole) : [];
    return close.length ? close : [...(extra.length ? [`${here}: ${extra.length} unexpected`] : []), ...(wanted.length ? [`${here}: ${wanted.length} missing`] : [])];
  }
  if (!isPlainObject(actual)) return [`${here}: not an object`];
  const allowed = Object.keys(e).map((k) => k.replace(/\?{1,2}$/, ''));
  return [
    ...Object.keys(actual).filter((k) => !allowed.includes(k)).map((k) => `${at}/${k}: must not be there`),
    ...Object.entries(e).flatMap(([k, v]) => { const name = k.replace(/\?{1,2}$/, ''); return Object.hasOwn(actual, name) ? differences(v, actual[name], reveal, `${at}/${name}`, whole) : k.endsWith('??') || (k.endsWith('?') && !whole) ? [] : [`${at}/${name}: is missing`]; }),
  ];
}
