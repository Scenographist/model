// Reads what controls.inspect shows. Each reader keeps only words and numbers
// from closed lists. Names, addresses, expressions and identities stop here.
import { isPlainObject } from '../../../core/json-schema.ts';
import type { OperationSpec } from '../../architecture/catalog/index.ts';
import { asArray, asOne, boolAt, type Collected, countAt, type Read, SKIP, stringAt, timeAt } from '../../inventory/graph/index.ts';
import {
  ACCESS_APPS, ACCESS_POLICIES, API_OPERATIONS, APP_TYPES, AUDIENCES, DECISIONS, DNS_RECORDS, DNS_TYPES, GATEWAY_ACTIONS, GATEWAY_FILTERS, GATEWAY_RULES, HTTP_METHODS, PHASES, RULE_ACTIONS, RULESET, RULESETS,
} from './operations.ts';

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const WORD = /^[A-Za-z0-9_-]{1,64}$/;
export type Tri = 'yes' | 'no' | 'unknown';
const tri = (b: boolean | undefined): Tri => (b === undefined ? 'unknown' : b ? 'yes' : 'no');
const has = (v: unknown, key: string): boolean => isPlainObject(v) && Object.hasOwn(v, key) && v[key] !== null && v[key] !== undefined;
/** A word from the list, or undefined when the field is missing, or `other` for a word that is not in the list. */
const wordAt = (v: unknown, key: string, words: readonly string[]): string | undefined => {
  const w = stringAt(v, key, WORD);
  return w === undefined ? undefined : words.includes(w) ? w : 'other';
};
const listed = (word: string | undefined, words: readonly string[]): string | undefined => (word !== undefined && words.includes(word) ? word : undefined);
const byId = (x: { readonly id: string }): string => x.id;
export type On = { readonly account: string; readonly zone?: string };
const defined = <T extends object>(fields: T): { [K in keyof T]: Exclude<T[K], undefined> } => Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined)) as { [K in keyof T]: Exclude<T[K], undefined> };

/** Items of a listing that are assigned. Anything else is skipped before its other fields are looked at. */
const assigned = <T extends { readonly id: string }>(read: Read, operation: OperationSpec, place: On, held: ReadonlySet<string>, idKey: string, project: (item: unknown, id: string) => T | null): Promise<Collected<T>> => read({
  operation, place, items: asArray, identity: byId,
  project: (item) => { const id = stringAt(item, idKey, ID); return id === undefined || !held.has(id) ? SKIP : project(item, id); },
});

export interface DnsRecord { readonly id: string; readonly recordType: string; readonly proxied: boolean; readonly changedAt?: string }
export const readDns = (read: Read, on: On, held: ReadonlySet<string>): Promise<Collected<DnsRecord>> => assigned(read, DNS_RECORDS, on, held, 'id', (item, id) => {
  const recordType = listed(stringAt(item, 'type', WORD), DNS_TYPES), proxied = boolAt(item, 'proxied');
  return recordType === undefined || proxied === undefined ? null : { id, recordType, proxied, ...defined({ changedAt: timeAt(item, 'modified_on') }) } as DnsRecord;
});

/** One zone setting, by its fixed name. An answer about another setting is no answer. */
export const readSetting = (read: Read, operation: OperationSpec, on: On, name: string, values: readonly string[]): Promise<Collected<string>> => read({
  operation, place: on, single: true, items: asOne, identity: (v) => v,
  project: (item) => (stringAt(item, 'id', WORD) === name ? (listed(stringAt(item, 'value', /^[a-z0-9_.]{1,20}$/), values) ?? null) : null),
});

export interface RulesetHead { readonly id: string; readonly kind: string; readonly phase: string }
/** Every ruleset the zone shows. Those that are not assigned are needed to tell "nothing" from "not ours", and are never shown. */
export const readRulesets = (read: Read, on: On): Promise<Collected<RulesetHead>> => read({
  operation: RULESETS, place: on, items: asArray, identity: byId,
  project: (item) => {
    const id = stringAt(item, 'id', ID), kind = stringAt(item, 'kind', WORD), phase = stringAt(item, 'phase', WORD);
    return id === undefined || kind === undefined || phase === undefined ? null : { id, kind, phase };
  },
});

export type Matches = 'all' | 'some' | 'none' | 'unknown';
export type Overrides = 'none' | 'off' | 'log-only' | 'changed' | 'unknown';
export interface Rule {
  readonly id: string | null; readonly action: string; readonly enabled: Tri; readonly matches: Matches;
  /** The ruleset it names, which an `execute` rule runs. */
  readonly runs: string | null;
  /** What an `execute` rule changes in the ruleset it runs. Null for other rules. */
  readonly overrides: Overrides | null;
  /** What a `skip` rule leaves out. Null when that cannot be read, and for other rules. */
  readonly skips: readonly string[] | null;
}
/** Constants are recognized in brackets too. Whether an expression with fields can ever match is not decided here. */
function matchesOf(rule: unknown): Matches {
  const expression = isPlainObject(rule) && typeof rule['expression'] === 'string' ? rule['expression'].toLowerCase() : '';
  const words = expression.replaceAll(/[()\s]/g, '');
  if (words === '') return 'unknown';
  if (words === 'true') return 'all';
  if (words === 'false') return 'none';
  // Something like "not false" has no field, so it is a constant that was not worked out.
  return expression.replaceAll(/\b(true|false|not|and|or|xor)\b|[()\s!&|^]/g, '') === '' ? 'unknown' : 'some';
}
const parameters = (rule: unknown): Readonly<Record<string, unknown>> => (isPlainObject(rule) && isPlainObject(rule['action_parameters']) ? rule['action_parameters'] : {});
/** An override of one rule wins over one of a category, and that over one of the whole ruleset. */
function overridesOf(rule: unknown): Overrides {
  if (!has(parameters(rule), 'overrides')) return 'none';
  const o = parameters(rule)['overrides'];
  if (!isPlainObject(o)) return 'unknown';
  const parts = ['categories', 'rules'].map((k) => (has(o, k) ? o[k] : []));
  if (!parts.every(Array.isArray) || (has(o, 'enabled') && typeof o['enabled'] !== 'boolean') || (has(o, 'action') && typeof o['action'] !== 'string')) return 'unknown';
  const inner = parts.flat() as unknown[];
  if (!inner.every((x) => isPlainObject(x) && (!has(x, 'enabled') || typeof x['enabled'] === 'boolean') && (!has(x, 'action') || typeof x['action'] === 'string'))) return 'unknown';
  if (o['enabled'] === false && !inner.some((x) => (x as Record<string, unknown>)['enabled'] === true)) return 'off';
  if (o['action'] === 'log' && inner.every((x) => !has(x, 'action') || (x as Record<string, unknown>)['action'] === 'log')) return 'log-only';
  return inner.length || Object.keys(o).some((k) => has(o, k) && k !== 'categories' && k !== 'rules') ? 'changed' : 'none';
}
function skipsOf(rule: unknown): readonly string[] | null {
  const p = parameters(rule), found = new Set<string>();
  for (const key of ['ruleset', 'phase']) if (has(p, key)) { if (p[key] !== 'current') return null; found.add('rest-of-phase'); }
  if (has(p, 'phases')) {
    if (!Array.isArray(p['phases'])) return null;
    for (const phase of p['phases']) found.add((PHASES as readonly unknown[]).includes(phase) ? (phase as string) : 'other');
  }
  if (has(p, 'rulesets') || has(p, 'rules')) found.add('named-rules');
  if (has(p, 'products')) found.add('other');
  return found.size ? [...found].sort() : null;
}
/** The rules of one ruleset. A rule that cannot be read keeps its place, because the order decides what happens. */
export const readRuleset = async (read: Read, on: On, head: RulesetHead): Promise<Collected<readonly Rule[]>> => read({
  operation: RULESET, place: { ...on, path: { ruleset_id: head.id } }, single: true, items: asOne, identity: () => head.id,
  project: (item) => {
    if (!isPlainObject(item) || item['id'] !== head.id || item['phase'] !== head.phase || !Array.isArray(item['rules'])) return null;
    return item['rules'].map((rule): Rule => {
      const action = wordAt(rule, 'action', RULE_ACTIONS) ?? 'unknown';
      return {
        id: stringAt(rule, 'id', ID) ?? null, action, enabled: tri(boolAt(rule, 'enabled')), matches: matchesOf(rule),
        runs: stringAt(parameters(rule), 'id', ID) ?? null, overrides: action === 'execute' ? overridesOf(rule) : null, skips: action === 'skip' ? skipsOf(rule) : null,
      };
    });
  },
});

export interface AccessApp { readonly id: string; readonly appType: string }
export const readAccessApps = (read: Read, on: On, held: ReadonlySet<string>): Promise<Collected<AccessApp>> => assigned(read, ACCESS_APPS, { account: on.account }, held, 'id', (item, id) => {
  const appType = wordAt(item, 'type', APP_TYPES);
  return appType === undefined ? null : { id, appType };
});

export interface AccessPolicy { readonly id: string; readonly precedence: number | null; readonly decision: string | null; readonly shared: Tri; readonly admits: readonly string[]; readonly requires: readonly string[]; readonly excludes: readonly string[]; readonly readable: boolean }
/** The kinds of condition in a list, each once. Null when the list is not one, also when it is `null`. The provider need not send an empty `require` or `exclude`, so a missing one is empty. */
const audiences = (v: unknown, key: string, needed: boolean): readonly string[] | null => {
  if (!isPlainObject(v)) return null;
  if (v[key] === undefined) return needed ? null : [];
  const conditions = v[key];
  if (!Array.isArray(conditions) || (needed && !conditions.length)) return null;
  const kinds = new Set<string>();
  for (const c of conditions) {
    const keys = isPlainObject(c) ? Object.keys(c) : [];
    if (keys.length !== 1) return null;
    kinds.add((AUDIENCES as readonly string[]).includes(keys[0]!) ? keys[0]! : 'other');
  }
  return [...kinds].sort();
};
export const readAccessPolicies = (read: Read, on: On, app: string): Promise<Collected<AccessPolicy>> => read({
  operation: ACCESS_POLICIES, place: { account: on.account, path: { app_id: app } }, items: asArray, identity: byId,
  project: (item) => {
    const id = stringAt(item, 'id', ID);
    if (id === undefined) return null;
    const [admits, requires, excludes] = [audiences(item, 'include', true), audiences(item, 'require', false), audiences(item, 'exclude', false)];
    const decision = listed(stringAt(item, 'decision', WORD), DECISIONS) ?? null;
    return {
      id, precedence: countAt(item, 'precedence') ?? null, decision, shared: tri(boolAt(item, 'reusable')),
      admits: admits ?? [], requires: requires ?? [], excludes: excludes ?? [], readable: decision !== null && admits !== null && requires !== null && excludes !== null,
    };
  },
});

export interface ApiOperation { readonly id: string; readonly verb: string; readonly changedAt?: string }
export const readApiOperations = (read: Read, on: On, held: ReadonlySet<string>): Promise<Collected<ApiOperation>> => assigned(read, API_OPERATIONS, on, held, 'operation_id', (item, id) => {
  const verb = listed(stringAt(item, 'method', WORD), HTTP_METHODS);
  return verb === undefined ? null : { id, verb, ...defined({ changedAt: timeAt(item, 'last_updated') }) } as ApiOperation;
});

export interface GatewayRule { /** When it stops, in milliseconds. Null when it has no end. */ readonly endsAt: number | null; /** Deleted, or expired by the provider's own word. */ readonly over: boolean; readonly scheduled: boolean; readonly id: string; readonly precedence: number; readonly action: string; readonly enabled: Tri; readonly filters: readonly string[]; readonly conditions: readonly string[]; readonly readable: boolean }
export const readGatewayRules = (read: Read, on: On, held: ReadonlySet<string>): Promise<Collected<GatewayRule>> => assigned(read, GATEWAY_RULES, { account: on.account }, held, 'id', (item, id) => {
  const precedence = countAt(item, 'precedence'), action = wordAt(item, 'action', GATEWAY_ACTIONS);
  if (precedence === undefined || action === undefined || !isPlainObject(item)) return null;
  const filters = item['filters'];
  const fields = [['traffic', 'traffic'], ['identity', 'identity'], ['device_posture', 'device-posture']] as const;
  const expiration = has(item, 'expiration') ? item['expiration'] : null, until = timeAt(expiration, 'expires_at');
  const ends = expiration === null || (isPlainObject(expiration) && until !== undefined && (!has(expiration, 'expired') || typeof expiration['expired'] === 'boolean'));
  // Only whether there is a condition. A missing `traffic` is not the same as an empty one.
  const plain = typeof item['traffic'] === 'string' && fields.every(([key]) => !has(item, key) || typeof item[key] === 'string');
  return {
    endsAt: until === undefined ? null : Date.parse(until), over: has(item, 'deleted_at') || (isPlainObject(expiration) && expiration['expired'] === true), scheduled: has(item, 'schedule'),
    id, precedence, action, enabled: tri(boolAt(item, 'enabled')), filters: Array.isArray(filters) ? [...new Set(filters.map((f) => ((GATEWAY_FILTERS as readonly unknown[]).includes(f) ? (f as string) : 'other')))].sort() : [],
    conditions: fields.flatMap(([key, name]) => (typeof item[key] === 'string' && item[key].trim() !== '' ? [name] : [])), readable: plain && ends && Array.isArray(filters),
  };
});
