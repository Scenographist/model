// Turns an operation of the catalogue into one fixed request. The caller never
// supplies a method, a path, a query name or a document.
import { sha256 } from '../../../core/digest.ts';
import { isPlainObject, type JsonObject } from '../../../core/json-schema.ts';
import { Refusal } from '../../../core/refusal.ts';
import { operationId, type OperationSpec, type ScopeValue } from '../catalog/runtime.ts';
import type { ResolvedScope, WireJson, WireRequest } from './ports.ts';

const PLAIN = /^[A-Za-z0-9][A-Za-z0-9._~:-]{0,199}$/;
/** A query value is encoded whole, so a slash, as in the prefix of an object, is only text there. */
const PLAIN_QUERY = /^[A-Za-z0-9][A-Za-z0-9._~:/-]{0,199}$/;

export function checkTemplate(templates: Readonly<Record<string, string>>, id: string, digest: string): string {
  const text = Object.hasOwn(templates, id) ? templates[id] : undefined;
  if (typeof text !== 'string' || sha256(text) !== digest) throw new Refusal('TEMPLATE', 'the reviewed document or body is missing or different');
  return text;
}

/** A document that only reads: one named query, and no other operation. */
function checkDocument(text: string): string {
  const bare = text.replace(/#[^\n\r]*/g, ' ').replace(/"""[\s\S]*?"""|"(?:\\.|[^"\\\n])*"/g, '""');
  if (!/^\s*query\s+[A-Za-z_]\w*/.test(bare) || /\b(mutation|subscription)\b/.test(bare) || (bare.match(/\bquery\b/g) ?? []).length !== 1) throw new Refusal('TEMPLATE', 'a document is one named query');
  return text;
}

/**
 * A database query that is sent as a read, and so without a claim and again
 * after a failure. It has to be one statement that starts by reading, and no
 * word of it outside a text may change anything.
 */
function checkQuery(body: unknown): void {
  const sql = isPlainObject(body) && Object.keys(body).every((k) => k === 'sql' || k === 'params') ? body['sql'] : undefined;
  const bare = typeof sql === 'string' ? sql.replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]/g, ' x ') : '';
  if (!/^\s*(select|with)\b/i.test(bare) || /;|--|\/\*|\{\{|['"`[\]]/.test(bare) || /\b(insert|update|delete|replace\s+into|create|drop|alter|attach|detach|vacuum|reindex|analyze|pragma|begin|commit|rollback|savepoint|release|load_extension)\b/i.test(bare)) throw new Refusal('TEMPLATE', 'a query that is sent as a read is one statement that only reads');
}

/** Puts values into the blanks of a body. A blank is a whole string, such as "{{artifact}}", so a value cannot add structure. */
function fill(v: unknown, values: Readonly<Record<string, string>>): WireJson {
  if (typeof v === 'string') {
    const m = /^\{\{([A-Za-z][A-Za-z0-9_.]*)\}\}$/.exec(v);
    if (m) { if (!Object.hasOwn(values, m[1]!)) throw new Refusal('TEMPLATE', 'a blank of the body has no value'); return values[m[1]!]!; }
    if (v.includes('{{')) throw new Refusal('TEMPLATE', 'a blank must be a whole string');
    return v;
  }
  if (Array.isArray(v)) return v.map((x) => fill(x, values));
  if (isPlainObject(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x, values)]));
  return v as WireJson;
}

export interface PageAt { readonly number: number; readonly cursor: string | null; readonly size: number }

export function compileRequest(spec: OperationSpec, scope: ResolvedScope, params: JsonObject, page: PageAt | null, templates: Readonly<Record<string, string>>): WireRequest {
  const id = operationId(spec), p = spec.provider;
  const value = (from: ScopeValue, plain = PLAIN): string => {
    // The input was checked against its closed schema, so these are times and listed words.
    const window = params['window'] as { from: string; to: string } | undefined;
    const v = from === 'request.window.from' ? window?.from : from === 'request.window.to' ? window?.to : from.startsWith('request.enum.') ? params[from.slice('request.enum.'.length)] : Object.hasOwn(scope.values, from) ? scope.values[from] : undefined;
    if (typeof v !== 'string' || !plain.test(v)) throw new Refusal('SCOPE', `${from} is missing or not a plain value`);
    return v;
  };
  const all = (m: Readonly<Record<string, ScopeValue>>): Record<string, string> => Object.fromEntries(Object.entries(m).map(([k, from]) => [k, value(from)]));
  if (p.kind === 'graphql') return { operationId: id, method: 'POST', path: '/graphql', body: { query: checkDocument(checkTemplate(templates, p.documentId, p.documentSha256)), variables: all(p.variables) } };
  if (p.kind !== 'rest') throw new Refusal('UNKNOWN_OPERATION', 'this operation sends nothing itself');
  const path = p.path.replace(/\{([a-z_]+)\}/g, (_, name: string) => {
    const v = value(p.params[name]!);
    if (/^\.+$/.test(v)) throw new Refusal('SCOPE', 'a path part cannot be dots');
    return encodeURIComponent(v);
  });
  const query: Record<string, string | number> = Object.fromEntries(Object.entries(p.query).map(([k, q]) => [k, 'fixed' in q ? q.fixed : value(q.from, PLAIN_QUERY)]));
  if (page && spec.paging && spec.paging.codec !== 'single') {
    if (spec.paging.sizeParam !== null) query[spec.paging.sizeParam] = page.size;
    if (spec.paging.codec === 'page') query['page'] = page.number;
    else if (page.cursor !== null) query[spec.paging.codec === 'cursor' ? 'cursor' : 'page_token'] = page.cursor;
  }
  const template: unknown = p.body ? JSON.parse(checkTemplate(templates, p.body.templateId, p.body.templateSha256)) : null;
  if (spec.effect === 'read' && p.method === 'POST' && p.path.includes('/d1/')) checkQuery(template);
  const body = p.body ? { body: fill(template, all(p.body.values)) } : {};
  return { operationId: id, method: p.method, path, ...(Object.keys(query).length ? { query } : {}), ...body };
}
