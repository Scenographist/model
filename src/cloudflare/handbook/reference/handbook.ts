// The handbook and its index, from the catalogue alone. The same catalogue
// always gives the same bytes.
import { digestJson } from '../../../core/digest.ts';
import { canonicalJson, isPlainObject, type JsonObject, type Schema } from '../../../core/json-schema.ts';
import { Refusal } from '../../../core/refusal.ts';
import { ALIAS, type Catalog, checkResult, CODE, CURSOR, DIGEST, ENVIRONMENTS, isCatalog, looksReal, operationDigest, operationId, type OperationSpec, REF, REQUEST_ID, resolveCall, REVISION, type UnavailableReason, UTC } from '../../architecture/catalog/index.ts';
import type { Families } from './families.ts';
import { block, code, literal, table, text } from './markdown.ts';

export const INDEX_SCHEMA = 'sceno.model.cloudflare.handbook-index/v1';
export type Availability = 'offline' | Exclude<UnavailableReason, 'removed'>;
export interface IndexedOperation extends Omit<OperationSpec, 'v'> { readonly operation: string; readonly digest: string; readonly family: string | null; readonly availability: Availability; readonly throttling: { readonly rateClass: string; readonly calls: number; readonly retries: number } }
export interface HandbookIndex {
  readonly schema: typeof INDEX_SCHEMA;
  /** `seeds` for the stand-ins of the catalogue, `all` for every fragment in the checkout. */
  readonly covers: 'seeds' | 'all';
  readonly evidence: 'synthetic';
  readonly catalogDigest: string;
  readonly familiesDigest: string;
  readonly operations: readonly IndexedOperation[];
  /** Tools that an issue describes and no fragment defines yet. */
  readonly planned: readonly { readonly tool: string; readonly family: string; readonly issue: number }[];
  /** Operations that a review record names and no fragment defines any more. */
  readonly removed: readonly string[];
  readonly aliases: Families['aliases'];
  readonly unsupported: Families['unsupported'];
}

const REASONS: Readonly<Record<Availability, string>> = {
  offline: 'can be called against fakes', disabled: 'switched off by its owner', 'needs-review': 'changed since its last review', 'depends-on-unavailable': 'uses an operation that is not available',
};

export function handbookIndex(catalog: Catalog, families: Families, covers: 'seeds' | 'all'): HandbookIndex {
  if (!isCatalog(catalog) || catalog.reviewedDigest === null) throw new Refusal('INVALID_CATALOG', 'the handbook needs a catalogue that was compiled with its review records');
  const off = new Map(catalog.unavailable.map((u) => [u.operation, u.reason]));
  const familyOf = (tool: string): string | null => families.families.find((f) => f.tools.some((t) => t.tool === tool))?.name ?? null;
  const operations = [...catalog.operations].sort((a, b) => (operationId(a) < operationId(b) ? -1 : 1)).map((o): IndexedOperation => {
    const { v: _v, ...rest } = o;
    const operation = operationId(o);
    const availability = (off.get(operation) ?? 'offline') as Availability;
    if (availability === 'offline' && o.exposure === 'tool') checkExamples(catalog, o);
    return { ...rest, operation, digest: operationDigest(o), family: familyOf(o.tool), availability, throttling: { rateClass: o.budget.rateClass, calls: o.budget.calls, retries: o.retries.max } };
  });
  const removed = catalog.unavailable.filter((u) => u.reason === 'removed').map((u) => u.operation).sort();
  const have = new Set([...operations.map((o) => o.tool), ...removed.map((r) => r.split('/')[0]!)]);
  const planned = families.families.flatMap((f) => f.tools.filter((t) => !have.has(t.tool)).map((t) => ({ tool: t.tool, family: f.name, issue: t.issue }))).sort((a, b) => (a.tool < b.tool ? -1 : 1));
  const index: HandbookIndex = { schema: INDEX_SCHEMA, covers, evidence: 'synthetic', catalogDigest: catalog.digest, familiesDigest: digestJson(families), operations, planned, removed, aliases: families.aliases, unsupported: families.unsupported };
  if (looksReal(index)) throw new Refusal('UNSAFE_TEXT', 'something looks like a real identifier, a token or a private path');
  return index;
}

/** Runs both examples through the same checks as a real call. */
export function checkExamples(catalog: Catalog, o: OperationSpec): void {
  for (const want of ['success', 'refusal'] as const) if (o.examples.filter((e) => e.name === want).length !== 1) throw new Refusal('INVALID_EXAMPLE', `${operationId(o)} needs one ${want} example`);
  for (const e of o.examples) {
    const call = resolveCall(catalog, o.tool, e.request);
    if (call.operation !== operationId(o)) throw new Refusal('INVALID_EXAMPLE', `an example of ${operationId(o)} calls another operation`);
    checkResult(call, e.result);
  }
}

const LEGEND: readonly (readonly [string, string])[] = [
  ['Offline', 'Works with made-up data. There is no live operation'],
  ['Risk `L`, `R`, `S`', 'Local, read, sensitive read'], ['Risk `D`, `H`, `X`', 'Development write, needs a person, destructive'],
  ['`local-digest`', 'The same input gives the same answer. Nothing is sent'], ['`safe-read`', 'May be repeated'], ['`single-use-ledger`', 'Runs once for one approval, and is never repeated blindly'],
  ['Candidate permission', 'A name that is thought to be right. Nobody has confirmed it with the provider'],
];
const words = (list: readonly string[]): string => (list.length ? list.map(code).join(', ') : 'none');
/** Shapes that many operations share, under the names that the page explains. */
const FORMATS: readonly (readonly [string, Schema, string])[] = [
  ['reference', REF, '`ref_` and 16 to 64 letters, digits, `_` or `-`. Made by the broker. It is not a provider identifier'],
  ['cursor', CURSOR, '`cur_` and the same characters. Comes from `next` of the answer before'],
  ['request id', REQUEST_ID, 'A UUID in lower case, made by the caller'],
  ['UTC time', UTC, 'For example `2026-01-01T00:00:00.000Z`, always with milliseconds'],
  ['digest', DIGEST, 'SHA-256, 64 characters of lower-case hexadecimal'],
  ['alias', ALIAS, 'A short name of letters, digits, spaces, `.`, `_` or `-`, at most 63 characters'],
  ['short word', CODE, 'Lower-case letters, digits and `-`, at most 48 characters'],
  ['revision', REVISION, 'Letters, digits, `.`, `_`, `:` or `-`, at most 64 characters'],
];
function typeOf(s: Schema): string {
  if (!isPlainObject(s)) return 'anything';
  const { description: _description, ...shape } = s;
  const known = FORMATS.find(([, f]) => digestJson(f) === digestJson(shape));
  if (known) return known[0];
  if ('const' in s) return literal(s['const']);
  if (Array.isArray(s['enum'])) return s['enum'].map(literal).join(', ');
  const either = (s['anyOf'] ?? s['oneOf']) as readonly Schema[] | undefined;
  if (either) return either.map(typeOf).join(', or ');
  const range = (low: string, high: string): string => (low in s && high in s ? `, ${s[low]} to ${s[high]}` : high in s ? `, at most ${s[high]}` : low in s ? `, at least ${s[low]}` : '');
  switch (s['type']) {
    case 'string': return text(`text${range('minLength', 'maxLength')} characters`);
    case 'integer': return text(`whole number${range('minimum', 'maximum')}`);
    case 'number': return text(`number${range('minimum', 'maximum')}`);
    case 'boolean': return 'true or false';
    case 'array': return `list of ${'minItems' in s ? `${String(s['minItems'])} to` : 'at most'} ${String(s['maxItems'] ?? 'any number')}: ${typeOf((s['items'] ?? {}) as Schema)}`;
    case 'object': {
      const properties = (s['properties'] ?? {}) as Readonly<Record<string, Schema>>, needed = (s['required'] ?? []) as readonly string[];
      return `object (${Object.keys(properties).sort().map((k) => `${code(k)}${needed.includes(k) ? '' : ' optional'}: ${typeOf(properties[k]!)}`).join('; ') || 'empty'})`;
    }
    case 'null': return 'null';
    default: return 'see the index';
  }
}
function fieldsOf(s: Schema): string {
  const properties = (s['properties'] ?? {}) as Readonly<Record<string, Schema>>, needed = (s['required'] ?? []) as readonly string[];
  return table(['Field', 'Required', 'Value'], Object.keys(properties).sort().map((k) => [code(k), needed.includes(k) ? 'yes' : 'no', `${typeOf(properties[k]!)}${typeof properties[k]!['description'] === 'string' ? `. ${text(properties[k]!['description'])}` : ''}`]));
}
function providerOf(o: IndexedOperation): string {
  const p = o.provider;
  switch (p.kind) {
    case 'rest': return `${code(`${p.method} ${p.path}`)}${p.body ? `, with the reviewed body ${code(p.body.templateId)}` : ''}`;
    case 'graphql': return `the reviewed GraphQL document ${code(p.documentId)}`;
    case 'journal': return 'the job records of the broker. Nothing is sent';
    case 'local': return o.uses.length ? `these operations: ${words(o.uses)}` : 'nothing. It is worked out locally';
  }
}
/** Where each part of the provider request comes from. None of it is an input of the caller, except a checked value named `request.…`. */
function filledFrom(o: IndexedOperation): string {
  const p = o.provider;
  const list = (at: string, all: Readonly<Record<string, unknown>>): string[] => Object.keys(all).sort().map((k) => {
    const v = all[k] as string | { readonly fixed?: string; readonly from?: string };
    return `${at} ${code(k)}: ${typeof v === 'string' ? code(v) : v.from !== undefined ? code(v.from) : `always ${literal(v.fixed)}`}`;
  });
  if (p.kind === 'rest') return [...list('path', p.params), ...list('query', p.query), ...list('body', p.body?.values ?? {})].join(', ');
  return p.kind === 'graphql' ? list('variable', p.variables).join(', ') : '';
}
function answerOf(o: IndexedOperation): string {
  const { collection, fields, supplied, beside } = o.projection;
  const from = o.provider.kind === 'rest' || o.provider.kind === 'graphql' ? 'the provider' : 'its source';
  return [
    collection === null ? 'one object' : `a list, from ${code(collection || '/')}`, ...(fields.length ? [`from ${from}: ${fields.map((f) => `${code(f.to)} (${code(f.from || '/')}, ${f.transform})`).join(', ')}`] : []),
    ...(supplied.length ? [`added by the broker: ${words(supplied)}`] : []), ...(beside.length ? [`next to the list: ${words(beside)}`] : []),
  ].join('. ');
}
const PAGING = { page: 'by page number', cursor: 'by provider cursor', page_token: 'by page token', single: 'everything in one answer, shown in pages' } as const;

function section(o: IndexedOperation): string {
  const on = o.availability === 'offline';
  const grants = o.permissions.candidates.map((c) => `${text(c.group)} on the ${c.scope}`).join(', ');
  const facts: [string, string][] = [
    ['Status', on ? (o.exposure === 'tool' ? 'Offline: works with made-up data only' : 'Internal: other operations use it') : `**Not available**: ${REASONS[o.availability]}`],
    ...(o.feature.reason === null ? [] : [['Reason', text(o.feature.reason)] as [string, string]]),
    ['Asks', providerOf(o)], ...(filledFrom(o) ? [['Filled in from', filledFrom(o)] as [string, string]] : []), ['Answers with', answerOf(o)], ['Credential', o.permissions.auth === 'none' ? 'none' : code(o.permissions.auth)], ['Candidate permissions', grants || 'none'],
    ['Risk', ENVIRONMENTS.map((e) => `${e} ${code(o.risk[e])}`).join(', ')], ['Approval', ENVIRONMENTS.map((e) => `${e} ${code(o.approval[e])}`).join(', ')],
    ['Scope', `one ${o.scope.boundary}. Targets: ${words(o.scope.targets)}`], ['Effect', code(o.effect)],
    ...(o.impacts.length ? [['Also touches', words(o.impacts)] as [string, string]] : []),
    ['Pages', o.paging ? `${PAGING[o.paging.codec]}, the provider gives at most ${o.paging.pageSize} records at a time${o.paging.pageSize < 100 ? ', also for a higher \`limit\`' : ''}, and ${o.paging.maxPages === 1 ? 'one page is' : `${o.paging.maxPages} pages are`} the most` : 'none'],
    ...(o.windowHours === null ? [] : [['Time window', `at most ${o.windowHours} hours`] as [string, string]]),
    ['Limits', `${o.budget.calls} calls, ${o.budget.deadlineMs} ms, ${o.budget.responseBytes} bytes for one answer. Rate class ${code(o.budget.rateClass)}`],
    ['Retries', o.retries.max ? `at most ${o.retries.max}, after ${words(o.retries.on)}` : 'never'], ['Repeating it', code(o.idempotency)],
    ['Errors', words(o.errors)], ['Audit', words(o.audit)], ['Source', `${text(o.source.source)}, read on ${text(o.source.readOn)}, ${o.source.kind === 'synthetic' ? 'not confirmed by the provider' : 'from the provider'}`],
  ];
  const of = (name: string): (typeof o.examples)[number] | undefined => o.examples.find((e) => e.name === name);
  const examples = on && o.exposure === 'tool' ? ['', 'A request:', '', block(of('success')!.request), '', 'Its answer:', '', block(of('success')!.result), '', 'The same request without the grant. It does not say whether the target exists:', '', block(of('refusal')!.result)] : [];
  return [`### ${code(o.operation)}`, '', text(o.description), '', table(['', ''], facts), '', fieldsOf(o.inputSchema), ...examples].join('\n');
}

export function handbookMarkdown(index: HandbookIndex, families: Families): string {
  const state = (tool: string): string => {
    const any = index.operations.filter((o) => o.tool === tool), all = any.filter((o) => o.exposure === 'tool');
    if (!all.length) return any.length ? 'internal, cannot be called' : index.removed.some((r) => r.startsWith(`${tool}/`)) ? '**removed**' : 'planned, not available';
    const on = all.filter((o) => o.availability === 'offline').length;
    return on === all.length ? 'offline' : on ? `offline, ${on} of ${all.length} variants` : '**not available**';
  };
  const parts: string[] = [
    '# Cloudflare operations', '',
    `Generated from ${index.covers === 'seeds' ? 'the stand-in fragments of the catalogue only, so an operation of another issue may exist and still be called planned here' : 'every fragment in this checkout'}. Do not edit it: change the fragment and generate it again.`, '',
    'Everything here runs on made-up data. No operation can reach a real account, and permission names are candidates that nobody has confirmed with the provider.', '',
    `The full schemas and fields are in \`index.v1.json\` next to this file. Catalogue \`${index.catalogDigest}\`.`, '',
    'How to read it:', '', table(['Word', 'Meaning'], [...LEGEND, ...FORMATS.map(([name, , meaning]): [string, string] => [name, meaning])]),
  ];
  for (const f of [...families.families, { name: null, title: 'Not in a family yet', tools: [] }]) {
    const own = index.operations.filter((o) => o.family === f.name);
    if (!f.tools.length && !own.length) continue;
    parts.push('', `## ${text(f.title)}`);
    if (f.tools.length) parts.push('', table(['Tool', 'Status', 'Purpose', 'Issue'], f.tools.map((t) => [code(t.tool), state(t.tool), text(t.purpose), `[${t.issue}](https://github.com/Scenographist/model/issues/${t.issue})`])));
    for (const o of own) {
      try { parts.push('', section(o)); } catch (e) { throw e instanceof Refusal ? new Refusal(e.code, `${o.operation}: ${e.problems.join(', ')}`) : e; }
    }
  }
  if (index.removed.length) parts.push('', '## Removed', '', 'These were reviewed once and no fragment defines them any more. A call to one is refused.', '', table(['Operation'], index.removed.map((r) => [code(r)])));
  const callable = (operation: string): string => {
    const [tool, variant] = operation.split('/') as [string, string | undefined];
    const all = index.operations.filter((o) => o.tool === tool && (variant === undefined || o.variant === variant) && o.exposure === 'tool');
    if (!all.length && variant !== undefined && index.operations.some((o) => o.tool === tool)) return 'no: there is no such variant';
    return all.some((o) => o.availability === 'offline') ? 'yes' : 'no';
  };
  parts.push('', '## Words for them', '', 'These are not tools and cannot be called.', '', table(['You say', 'You mean', 'Available'], index.aliases.map((a) => [text(a.words), code(a.operation), callable(a.operation)])));
  parts.push('', '## Not supported', '', 'No operation does any of this, and none may be added that does.', '', table(['Action', 'Instead'], index.unsupported.map((u) => [text(u.action), text(u.instead)])), '');
  const page = parts.join('\n');
  if (looksReal(page)) throw new Refusal('UNSAFE_TEXT', 'something looks like a real identifier, a token or a private path');
  return page;
}

/** One line for each operation, so that a difference shows which one changed. */
function indexText({ operations, ...rest }: HandbookIndex): string {
  const lines = [...Object.entries(rest).map(([k, v]) => `  ${JSON.stringify(k)}: ${canonicalJson(v)}`), `  "operations": [\n${operations.map((o) => `    ${canonicalJson(o)}`).join(',\n')}\n  ]`];
  return `{\n${lines.join(',\n')}\n}\n`;
}

export function handbookFiles(catalog: Catalog, families: Families, covers: 'seeds' | 'all'): Readonly<Record<string, string>> {
  const index = handbookIndex(catalog, families, covers);
  return { 'handbook.md': handbookMarkdown(index, families), 'index.v1.json': indexText(index) };
}

/** What differs between two indexes, by operation and field. */
export function drift(before: HandbookIndex, after: HandbookIndex): readonly string[] {
  const [old, now] = [before, after].map((i) => new Map(i.operations.map((o) => [o.operation, o as unknown as JsonObject]))) as [Map<string, JsonObject>, Map<string, JsonObject>];
  const out: string[] = [];
  for (const id of new Set([...old.keys(), ...now.keys()])) {
    const [a, b] = [old.get(id), now.get(id)];
    if (!a || !b) { out.push(`${id}: ${a ? 'removed' : 'added'}`); continue; }
    out.push(...Object.keys({ ...a, ...b }).filter((k) => k !== 'digest' && digestJson(a[k] ?? null) !== digestJson(b[k] ?? null)).map((k) => `${id}: ${k}`));
  }
  for (const k of ['planned', 'removed', 'aliases', 'unsupported', 'covers', 'familiesDigest'] as const) if (digestJson(before[k] ?? null) !== digestJson(after[k])) out.push(k);
  return out.sort();
}
