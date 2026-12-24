// Reads what controls.inspect shows. Each reader keeps only words and numbers
// from closed lists. Names, addresses, expressions and identities stop here.
import { isPlainObject } from '../../../core/json-schema.ts';
import type { OperationSpec } from '../../architecture/catalog/index.ts';
import { asArray, asOne, boolAt, type Collected, countAt, type Read, SKIP, stringAt, timeAt } from '../../inventory/graph/index.ts';
import {
  ACCESS_APPS, ACCESS_POLICIES, API_OPERATIONS, APP_TYPES, AUDIENCES, DECISIONS, DNS_RECORDS, DNS_TYPES, GATEWAY_ACTIONS, GATEWAY_FILTERS, GATEWAY_RULES, HTTP_METHODS, RULE_ACTIONS, RULESET, RULESETS,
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

export interface Rule { readonly id: string | null; readonly action: string; readonly enabled: Tri; readonly matches: 'all' | 'some' | 'unknown'; /** The ruleset it names, which an `execute` rule runs. */ readonly runs: string | null }
/** The rules of one ruleset. A rule that cannot be read keeps its place, because the order decides what happens. */
export const readRuleset = async (read: Read, on: On, head: RulesetHead): Promise<Collected<readonly Rule[]>> => read({
  operation: RULESET, place: { ...on, path: { ruleset_id: head.id } }, single: true, items: asOne, identity: () => head.id,
  project: (item) => {
    if (!isPlainObject(item) || item['id'] !== head.id || item['phase'] !== head.phase || !Array.isArray(item['rules'])) return null;
    return item['rules'].map((rule): Rule => {
      const expression = isPlainObject(rule) && typeof rule['expression'] === 'string' ? rule['expression'].trim() : '';
      const action = wordAt(rule, 'action', RULE_ACTIONS) ?? 'unknown';
      return {
        id: stringAt(rule, 'id', ID) ?? null, action, enabled: tri(boolAt(rule, 'enabled')), matches: expression === '' ? 'unknown' : expression === 'true' ? 'all' : 'some',
        runs: isPlainObject(rule) ? stringAt(rule['action_parameters'], 'id', ID) ?? null : null,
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
/** The kinds of condition in a list, each once. Null when the list is not one. */
const audiences = (v: unknown, key: string, needed: boolean): readonly string[] | null => {
  if (!has(v, key)) return needed ? null : [];
  const conditions = (v as Record<string, unknown>)[key];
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
      id, precedence: countAt(item, 'precedence') ?? null, decision, shared: tri(has(item, 'reusable') ? boolAt(item, 'reusable') : false),
      admits: admits ?? [], requires: requires ?? [], excludes: excludes ?? [], readable: decision !== null && admits !== null && requires !== null && excludes !== null,
    };
  },
});

export interface ApiOperation { readonly id: string; readonly verb: string; readonly changedAt?: string }
export const readApiOperations = (read: Read, on: On, held: ReadonlySet<string>): Promise<Collected<ApiOperation>> => assigned(read, API_OPERATIONS, on, held, 'operation_id', (item, id) => {
  const verb = listed(stringAt(item, 'method', WORD), HTTP_METHODS);
  return verb === undefined ? null : { id, verb, ...defined({ changedAt: timeAt(item, 'last_updated') }) } as ApiOperation;
});

export interface GatewayRule { readonly id: string; readonly precedence: number; readonly action: string; readonly enabled: Tri; readonly filters: readonly string[]; readonly conditions: readonly string[]; readonly readable: boolean }
export const readGatewayRules = (read: Read, on: On, held: ReadonlySet<string>): Promise<Collected<GatewayRule>> => assigned(read, GATEWAY_RULES, { account: on.account }, held, 'id', (item, id) => {
  const precedence = countAt(item, 'precedence'), action = wordAt(item, 'action', GATEWAY_ACTIONS);
  if (precedence === undefined || action === undefined || !isPlainObject(item)) return null;
  const filters = item['filters'];
  const fields = [['traffic', 'traffic'], ['identity', 'identity'], ['device_posture', 'device-posture']] as const;
  // Only whether there is a condition. A missing `traffic` is not the same as an empty one.
  const plain = typeof item['traffic'] === 'string' && fields.every(([key]) => !has(item, key) || typeof item[key] === 'string');
  return {
    id, precedence, action, enabled: tri(boolAt(item, 'enabled')), filters: Array.isArray(filters) ? [...new Set(filters.map((f) => ((GATEWAY_FILTERS as readonly unknown[]).includes(f) ? (f as string) : 'other')))].sort() : [],
    conditions: fields.flatMap(([key, name]) => (typeof item[key] === 'string' && item[key].trim() !== '' ? [name] : [])), readable: plain && Array.isArray(filters),
  };
});
