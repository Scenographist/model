// Compiles fragments from several sessions into one closed, sorted catalogue,
// or refuses with every problem it found.
import { digestJson } from '../../../core/digest.ts';
import { canonicalJson, checkSchema, isPlainObject, type JsonObject, type Schema, SchemaError, validate } from '../../../core/json-schema.ts';
import { Refusal } from '../../../core/refusal.ts';
import { operationDigest, type Reviewed } from './diff.ts';
import { byText, deepFreeze, forbiddenSource, holdsSecret, lintSchema, looksReal, properties, property, required, same } from './lint.ts';
import { BASE_INPUT, type BaseInput, DIGEST, ENVIRONMENTS, LIMITS, list, object, oneOf, outputSchema, pageSchema, type Result, RISKS, riskRank, text, WINDOW } from './primitives.ts';
import {
  APPROVAL_FOR, AUDIT_FIELDS, canWrite, EFFECTS, type Evidence, type Fragment, FRAGMENT_JSON_SCHEMA, idempotencyFor, isPostRead, isTelemetry, mayRetry, neededErrors, OPERATION_ID, operationId, type OperationSpec, riskFloor, SPEC_JSON_SCHEMA,
  TOOL_NAME, VARIANT_NAME,
} from './spec.ts';

export const CATALOG_SCHEMA = 'sceno.model.cloudflare.catalog/v1';

export interface ToolDefinition { readonly name: string; readonly description: string; readonly variants: readonly string[]; readonly inputSchema: Schema; readonly outputSchema: Schema }
export type UnavailableReason = 'disabled' | 'needs-review' | 'depends-on-unavailable' | 'removed';

export interface Catalog {
  readonly schema: typeof CATALOG_SCHEMA;
  /** Covers everything below. */
  readonly digest: string;
  /** Digest of the review records that decided what is callable, or null if none were asked for. */
  readonly reviewedDigest: string | null;
  readonly fragments: readonly { readonly domain: string; readonly issue: number; readonly seed: boolean; readonly operations: readonly string[] }[];
  /** Every operation, also the ones that cannot be called. Sorted by id. */
  readonly operations: readonly OperationSpec[];
  /** Operations that cannot be called. `removed` was reviewed once and is not here any more. */
  readonly unavailable: readonly { readonly operation: string; readonly reason: UnavailableReason }[];
  /** What an agent may discover. */
  readonly tools: readonly ToolDefinition[];
}

/** Either the review records, or an explicit statement that this catalogue is for tests and drafts only. */
export type CompileOptions = { readonly reviewed: readonly Reviewed[] } | { readonly ungated: true };

/** A copy that is plain JSON all the way down, or a Refusal that repeats nothing. */
function plain<T>(v: T, code: string, message: string): T {
  try { const copy = structuredClone(v); canonicalJson(copy); return copy; } catch { throw new Refusal(code, message); }
}

const dataOf = (o: OperationSpec): Schema | undefined => property((o.outputSchema['oneOf'] as readonly unknown[] | undefined)?.[0], 'data');

const entries = (v: unknown): unknown => (isPlainObject(v) ? Object.entries(v).map(([name, value]) => ({ name, value })) : v);
/** A spec without its schemas and examples, and with the maps of its provider as lists, so that a closed schema can check it. */
function checkable(o: OperationSpec): JsonObject {
  const { inputSchema: _i, outputSchema: _o, examples: _e, ...rest } = o as unknown as Record<string, unknown>;
  const p = rest['provider'];
  if (!isPlainObject(p)) return rest;
  const body = isPlainObject(p['body']) ? { body: { ...p['body'], values: entries(p['body']['values']) } } : {};
  const maps = Object.fromEntries(['params', 'query', 'variables'].filter((k) => k in p).map((k) => [k, entries(p[k])]));
  return { ...rest, provider: { ...p, ...maps, ...body } };
}

const realDate = (d: string): boolean => { const ms = Date.parse(`${d}T00:00:00Z`); return Number.isFinite(ms) && new Date(ms).toISOString().startsWith(d); };
const goodEvidence = (e: Evidence | null): boolean => e === null || (realDate(e.readOn) && !/^0+$/.test(e.sha256));

type Fail = (code: string, message: string) => void;

/** A route starts at one account or one zone. These two have no such prefix. */
const scopedRoute = (path: string, query: Readonly<Record<string, unknown>>): boolean =>
  /^\/(accounts\/\{account_id\}|zones\/\{zone_id\})(\/|$)/.test(path) || path === '/user/tokens/verify' || (path === '/zones' && same(query['account.id'] ?? null, { from: 'account.id' }));

/** Collections whose parts have names that people choose. A name in a route would be one customer's thing. */
const NAMED = /\/(scripts|buckets|projects|workflows|gateways|indexes|databases?|namespaces|queues|applications)\/(?!\{|search(\/|$)|bulk(\/|$))[^/]+/;
/** A read of one of these gives the secret itself. */
const givesSecret = (path: string): boolean => { const last = path.split('/').at(-1)!; return holdsSecret(last) && !/^(tokens|secrets)$/.test(last); };

/** Names of groups that fit the call at least in kind. Whether one is enough is only known from the provider. */
function checkGroups(o: OperationSpec, fail: Fail): void {
  const p = o.provider, { candidates } = o.permissions;
  if (p.kind !== 'rest' && p.kind !== 'graphql') return;
  if (candidates.some((c) => /administrator|full access|\ball (accounts|zones|users)\b/i.test(c.group))) fail('PERMISSIONS', 'a group for everything is never the one that is needed');
  const scopes = p.kind === 'graphql' ? [...('accountTag' in p.variables ? ['account'] : []), ...('zoneTag' in p.variables ? ['zone'] : [])] : p.path === '/zones' ? ['account', 'zone'] : p.path.startsWith('/zones/') ? ['zone'] : p.path.startsWith('/user/') ? ['user'] : ['account'];
  if (candidates.some((c) => !scopes.includes(c.scope))) fail('PERMISSIONS', `a call like this needs a group for the ${scopes.join(' or ')}`);
  const writes = o.effect === 'write' || o.effect === 'delete';
  if (writes && candidates.length && !candidates.some((c) => canWrite(c.group))) fail('PERMISSIONS', `a group that only reads is not enough for a ${o.effect}`);
  if (isPostRead(p) && !isTelemetry(p) && candidates.some((c) => canWrite(c.group))) fail('PERMISSIONS', 'a query that only reads needs a group that only reads, so that the provider refuses anything else');
}

function checkProvider(o: OperationSpec, fail: Fail): void {
  const p = o.provider;
  checkGroups(o, fail);
  if (p.kind === 'graphql') {
    if (o.effect !== 'read') fail('EFFECT', 'a GraphQL document can only read');
    if (p.variables['accountTag'] !== 'account.id' && p.variables['zoneTag'] !== 'zone.id') fail('UNSCOPED_ROUTE', 'a document needs accountTag from account.id or zoneTag from zone.id');
    for (const [name, from] of Object.entries(p.variables)) if ((/account/i.test(name) && from !== 'account.id') || (/zone/i.test(name) && from !== 'zone.id')) fail('UNSCOPED_ROUTE', `${name} must come from the scope of the same name`);
    if (!o.permissions.candidates.some((c) => /analytics/i.test(c.group))) fail('PERMISSIONS', 'a GraphQL document needs an analytics group');
    return;
  }
  if (p.kind !== 'rest') return;
  const names = [...p.path.matchAll(/\{([a-z_]+)\}/g)].map((m) => m[1]!);
  if (new Set(names).size !== names.length || !same(Object.keys(p.params).sort(), [...names].sort())) fail('PATH_PARAMETERS', 'params must name each {parameter} of the path once');
  for (const [name, from] of Object.entries(p.params)) {
    const owner = name === 'account_id' ? 'account.id' : name === 'zone_id' ? 'zone.id' : null;
    if (owner ? from !== owner : !/^(target|parent)\./.test(from)) fail('PATH_PARAMETERS', `${name} must come from ${owner ?? 'the target or its parent'}`);
  }
  if (Object.keys(p.query).some((n) => ['page', 'per_page', 'cursor', 'page_token', 'limit'].includes(n))) fail('QUERY_PARAMETERS', 'paging belongs to the codec');
  if (!scopedRoute(p.path, p.query)) fail('UNSCOPED_ROUTE', 'a route starts at {account_id} or {zone_id}');
  if (/[0-9a-f]{12}/.test(p.path) || Object.values(p.query).some((q) => 'fixed' in q && /[0-9a-f]{12}/i.test(q.fixed))) fail('FIXED_IDENTIFIER', 'an identifier comes from the scope, not from the spec');
  if (NAMED.test(p.path) || Object.entries(p.query).some(([k, q]) => 'fixed' in q && /(^|[._-])(id|name|tag|script|worker|bucket|project|database|queue|service|zone|account)s?$/.test(k))) fail('FIXED_IDENTIFIER', 'the name of one resource comes from the scope, not from the spec');
  if (o.effect === 'read' && givesSecret(p.path)) fail('FORBIDDEN_FIELD', 'this route answers with a secret');
  if (['GET', 'DELETE'].includes(p.method) && p.body !== null) fail('BODY', `a ${p.method} has no body`);
  if (['POST', 'PUT', 'PATCH'].includes(p.method) && p.body === null) fail('BODY', 'the request body must be a reviewed template');
  if (o.effect === 'read' ? p.method !== 'GET' && !isPostRead(p) : p.method === 'GET') fail('EFFECT', `a ${p.method} on this route is not a ${o.effect}`);
}

/** A value that the caller chooses may reach the provider only from a closed list of plain words. */
function checkEnums(o: OperationSpec, fail: Fail): void {
  const p = o.provider;
  const from = p.kind === 'graphql' ? Object.values(p.variables) : p.kind === 'rest' ? [...Object.values(p.query).flatMap((q) => ('from' in q ? [q.from] : [])), ...Object.values(p.body?.values ?? {})] : [];
  for (const f of from) {
    if (!f.startsWith('request.')) continue;
    if (f.startsWith('request.window.')) { if (o.windowHours === null) fail('QUERY_PARAMETERS', 'a window value needs windowHours'); continue; }
    const name = f.slice('request.enum.'.length), s = property(o.inputSchema, name);
    const values = s && ('const' in s ? [s['const']] : s['enum']);
    if (!Array.isArray(values) || !required(o.inputSchema).includes(name) || !values.every((v) => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(v))) fail('QUERY_PARAMETERS', `${name} must be a required field with a closed list of plain words`);
  }
}

/** Examples of what a transform gives. A name, a word or a copied value depends on the provider, so those are not checked. */
const MADE: Readonly<Record<string, readonly unknown[]>> = { ref: ['ref_0000000000000000', ['ref_0000000000000000']], digest: ['0'.repeat(64)], time: ['2026-01-01T00:00:00.000Z'] };
function checkProjection(o: OperationSpec, fail: Fail): void {
  const { collection, fields, supplied, beside } = o.projection;
  const data = dataOf(o);
  if (!data || data['type'] !== 'object') return fail('PROJECTION', 'data must be an object');
  const lists = o.paging !== null || collection !== null;
  let item = data;
  if (lists) {
    if (!same(Object.keys(properties(data)).sort(), ['items', ...beside].sort())) return fail('PROJECTION', 'the data of a list holds `items` and the fields in `beside`');
    item = (property(data, 'items')?.['items'] ?? {}) as Schema;
    if (o.provider.kind === 'rest' && collection === null) fail('PROJECTION', 'a list needs the pointer to the provider\'s collection');
  } else if (beside.length) fail('PROJECTION', 'only a list has fields beside it');
  const named = [...fields.map((f) => f.to), ...supplied];
  if (new Set(named).size !== named.length || !same([...named].sort(), Object.keys(properties(item)).sort())) fail('PROJECTION', 'fields and supplied must name every output field exactly once');
  // What the transport makes of a provider value has to fit the field, or every real answer would fail.
  for (const f of fields) {
    const field = property(item, f.to), made = MADE[f.transform];
    if (field && made && !made.some((v) => validate(field, v).valid)) fail('PROJECTION', `${f.to} cannot hold what \`${f.transform}\` makes`);
  }
  if (fields.some((f) => forbiddenSource(f.from))) fail('FORBIDDEN_FIELD', 'a provider field with this name does not leave the adapter, whatever it is called here');
  const sends = o.provider.kind === 'rest' || o.provider.kind === 'graphql';
  if (!sends && fields.length) fail('PROJECTION', 'there are no provider fields without a provider call');
  if (o.paging && !(sends ? fields.some((f) => f.from === o.paging!.stableId) : supplied.includes(o.paging.stableId.slice(1)))) fail('PROJECTION', 'the stable id must be one of the fields of an item');
}

function checkExamples(o: OperationSpec, fail: Fail): void {
  if (o.examples.length || o.feature.state === 'offline') if (!same(o.examples.map((e) => e.name).sort(), ['refusal', 'success'])) fail('EXAMPLES', 'needs one success and one refusal');
  for (const e of o.examples) {
    const problems = [...validate(o.inputSchema, e.request).errors.map((x) => `request${x.path} ${x.keyword}`), ...validate(o.outputSchema, e.result).errors.map((x) => `result${x.path} ${x.keyword}`)];
    if (problems.length) fail('EXAMPLES', `${e.name}: ${problems.slice(0, 3).join(', ')}`);
    if (e.request['requestId'] !== e.result['requestId']) fail('EXAMPLES', `${e.name}: the result answers another request`);
    const good = e.name === 'refusal' ? ['denied'] : o.effect === 'write' || o.effect === 'delete' ? ['ok', 'pending'] : ['ok'];
    if (!good.includes(e.result['status'] as string)) fail('EXAMPLES', `${e.name}: the status must be ${good.join(' or ')}`);
  }
}

const EXAMPLES_SHAPE = (v: unknown): boolean => Array.isArray(v) && v.every((e) => isPlainObject(e) && same(Object.keys(e).sort(), ['name', 'request', 'result']) && ['success', 'refusal'].includes(e['name'] as string) && isPlainObject(e['request']) && isPlainObject(e['result']));

/** An id that can be shown: names that do not fit their pattern are never repeated. */
const label = (o: OperationSpec): string => (typeof o.tool === 'string' && o.tool.length <= 48 && TOOL_NAME.test(o.tool) && typeof o.variant === 'string' && o.variant.length <= 48 && VARIANT_NAME.test(o.variant) ? operationId(o) : 'an operation');

/** Every problem of one operation on its own. */
function specProblems(o: OperationSpec): string[] {
  const id = label(o);
  const out: string[] = [];
  const fail: Fail = (code, message) => { out.push(`${id}: ${code}: ${message}`); };
  for (const e of validate(SPEC_JSON_SCHEMA, checkable(o)).errors) fail('SPEC', `${/^[/A-Za-z0-9_-]{1,80}$/.test(e.path) ? e.path : '/'} ${e.keyword}`);
  if (!EXAMPLES_SHAPE(o.examples)) fail('EXAMPLES', 'each example has a name, a request and a result');
  for (const [name, schema] of [['input', o.inputSchema], ['output', o.outputSchema]] as const) {
    try { checkSchema(schema); } catch (e) { fail('SCHEMA', `${name}: ${e instanceof SchemaError ? 'not in the closed subset of JSON Schema' : 'cannot be read'}`); }
  }
  if (out.length) return out; // the checks below need the shape
  lintSchema(o.inputSchema, 'input', `${id}: input`, out);
  lintSchema(o.outputSchema, 'output', `${id}: output`, out);
  if (looksReal([o.description, o.feature, o.inputSchema, o.outputSchema, o.examples, o.provider])) fail('LOOKS_REAL', 'holds text that looks like a real identifier, token or address');
  if (!goodEvidence(o.source) || !goodEvidence(o.permissions.evidence)) fail('EVIDENCE', 'needs a real date and digest');

  for (const [name, schema] of Object.entries(BASE_INPUT)) if (!same(property(o.inputSchema, name) ?? null, schema) || required(o.inputSchema).includes(name) !== (name !== 'deadlineMs')) fail('BASE_FIELDS', `${name} differs from the shared request`);
  const page = property(o.inputSchema, 'page');
  if (o.paging ? !(page && same(page, pageSchema(properties(property(page, 'filter'))))) : page) fail('BASE_FIELDS', '`page` must be the shared one, on lists only');
  const window = property(o.inputSchema, 'window');
  if (o.windowHours !== null && o.windowHours > LIMITS.windowHours && o.provider.kind !== 'local') fail('WINDOW', `a call has a window of at most ${LIMITS.windowHours} h`);
  if (o.windowHours !== null ? !(window && same(window, WINDOW) && required(o.inputSchema).includes('window')) : window) fail('BASE_FIELDS', '`window` must be the shared one, where windowHours is set');
  const data = dataOf(o);
  if (!data || !same(o.outputSchema, outputSchema(data, o.paging !== null))) fail('BASE_FIELDS', 'the result differs from the shared one');
  if (o.discriminator === null ? o.variant !== 'default' : !(same(property(o.inputSchema, o.discriminator) ?? null, { const: o.variant }) && required(o.inputSchema).includes(o.discriminator))) fail('VARIANT', 'the discriminator must be a required constant equal to the variant');

  checkProvider(o, fail);
  checkEnums(o, fail);
  checkProjection(o, fail);

  const sends = o.provider.kind === 'rest' || o.provider.kind === 'graphql';
  if (o.provider.kind === 'local' ? (o.effect === 'none') !== !o.uses.length : o.effect === 'none') fail('EFFECT', 'only a local operation that uses nothing has no effect');
  if (o.provider.kind === 'journal' && !same(o.scope.targets, ['job'])) fail('SCOPE', 'the journal holds jobs and nothing else');
  if (o.provider.kind !== 'local' && o.uses.length) fail('USES', 'only a local operation puts others together');
  if (sends ? o.permissions.auth === 'none' || !o.permissions.candidates.length : o.permissions.auth !== 'none' || o.permissions.candidates.length > 0) fail('PERMISSIONS', 'a provider call needs a token type and candidate permission groups, and nothing else has them');
  if (sends && o.feature.state === 'offline' && o.permissions.evidence === null) fail('PERMISSION_EVIDENCE_MISSING', 'say where the permission groups were read, or disable the operation');
  for (const e of ENVIRONMENTS) {
    if (riskRank(o.risk[e]) < riskRank(riskFloor(o, e))) fail('RISK_DOWNGRADE', `${e} is ${o.risk[e]} and cannot be below ${riskFloor(o, e)}`);
    if (o.approval[e] !== APPROVAL_FOR[o.risk[e]]) fail('APPROVAL', `${e} needs ${APPROVAL_FOR[o.risk[e]]} for ${o.risk[e]}`);
  }
  if (!mayRetry(o) && (o.retries.max || o.retries.on.length)) fail('RETRIES', 'only a read that sends something may be sent again');
  if (o.retries.max && o.budget.calls < 1 + o.retries.max) fail('RETRIES', 'the budget has fewer calls than one request and its retries');
  if (o.effect !== 'read' && o.paging) fail('PAGING', 'only a read has pages');
  if (o.paging && o.paging.sizeParam !== null && (o.paging.codec === 'single' || o.provider.kind !== 'rest')) fail('PAGING', 'only a paged REST call has a size parameter');
  if (o.paging && o.paging.codec !== 'single' && o.provider.kind === 'graphql') fail('PAGING', 'a GraphQL document has no provider pages, so its codec is single');
  if (o.idempotency !== idempotencyFor(o)) fail('IDEMPOTENCY', 'does not fit the effect');
  const most = sends ? (o.paging?.maxPages ?? 1) * (o.retries.max + 1) : o.uses.length ? LIMITS.pages * (LIMITS.retries + 1) : 0;
  if (o.budget.calls > most || (most > 0 && o.budget.calls < 1)) fail('BUDGET', `calls must be ${most ? `1 to ${most}` : 'zero'}`);
  if (sends && o.budget.responseBytes < 1) fail('BUDGET', 'a call needs room for its answer');
  const missing = neededErrors(o).filter((c) => !o.errors.includes(c));
  if (missing.length) fail('ERRORS', `also needs ${missing.join(', ')}`);
  if (o.audit.length !== AUDIT_FIELDS.length) fail('AUDIT', 'must hold every shared field');
  checkExamples(o, fail);
  return out;
}

function fragmentProblems(f: Fragment, index: number): string[] {
  const { operations, ...head } = (isPlainObject(f) ? f : {}) as unknown as Fragment;
  const at = `fragment ${index}`;
  const out = validate(FRAGMENT_JSON_SCHEMA, head).errors.map((e) => `${at}: FRAGMENT: ${/^[/A-Za-z0-9_-]{1,80}$/.test(e.path) ? e.path : '/'} ${e.keyword}`);
  if (!Array.isArray(operations) || !operations.length) out.push(`${at}: ORPHAN_FRAGMENT: it has no operations`);
  else if (operations.some((o) => !isPlainObject(o))) out.push(`${at}: SPEC: an operation must be a plain object`);
  return out;
}

const sorted = <T extends string>(v: readonly T[]): readonly T[] => [...v].sort(byText);
/** Puts lists whose order means nothing in order, so that two ways to write a spec give the same bytes. */
const normal = (o: OperationSpec): OperationSpec => ({
  ...o, uses: sorted(o.uses), impacts: sorted(o.impacts), errors: sorted(o.errors), audit: sorted(o.audit), retries: { ...o.retries, on: sorted(o.retries.on) }, scope: { ...o.scope, targets: sorted(o.scope.targets) },
  permissions: { ...o.permissions, candidates: [...o.permissions.candidates].sort((a, b) => byText(canonicalJson(a), canonicalJson(b))) },
  projection: { ...o.projection, supplied: sorted(o.projection.supplied), beside: sorted(o.projection.beside), fields: [...o.projection.fields].sort((a, b) => byText(a.to, b.to)) },
  examples: [...o.examples].sort((a, b) => byText(b.name, a.name)),
});

/** Problems between operations: names, owners and what they use. */
function crossProblems(fragments: readonly Fragment[], all: ReadonlyMap<string, OperationSpec>): string[] {
  const out: string[] = [];
  const owners = new Map<string, Fragment>();
  const discriminators = new Map<string, string | null>();
  const seen = new Set<string>();
  for (const f of fragments) for (const tool of new Set(f.operations.map((o) => o.tool))) {
    if (f.extends.includes(tool)) continue;
    const other = owners.get(tool);
    if (other) out.push(`${tool}: DUPLICATE_TOOL: both ${[other.domain, f.domain].sort(byText).join(' and ')} define it. List it in \`extends\` to add variants`);
    owners.set(tool, f);
  }
  for (const f of fragments) {
    for (const tool of f.extends) {
      if (!owners.has(tool)) out.push(`${tool}: ORPHAN_FRAGMENT: ${f.domain} extends it, and nothing defines it`);
      if (!f.operations.some((o) => o.tool === tool)) out.push(`${tool}: ORPHAN_FRAGMENT: ${f.domain} extends it without adding a variant`);
    }
    for (const o of f.operations) {
      const id = operationId(o);
      // Names that differ only in case are too easy to mix up.
      if (seen.has(id.toLowerCase())) out.push(`${id}: DUPLICATE_OPERATION: it is defined twice`);
      seen.add(id.toLowerCase());
      const owner = f.extends.includes(o.tool) ? owners.get(o.tool) : undefined;
      if (owner && owner.operations.filter((x) => x.tool === o.tool).every((x) => EFFECTS.indexOf(x.effect) < EFFECTS.indexOf(o.effect)) && EFFECTS.indexOf(o.effect) >= EFFECTS.indexOf('write')) out.push(`${id}: EFFECT: ${owner.domain} owns this tool and only reads, so another fragment cannot add a ${o.effect} to it`);
      if (discriminators.has(o.tool) && discriminators.get(o.tool) !== o.discriminator) out.push(`${id}: VARIANT: variants of a tool share one discriminator`);
      discriminators.set(o.tool, o.discriminator);
    }
  }
  const used = new Set([...all.values()].flatMap((o) => o.uses));
  const cyclic = (id: string, trail: readonly string[]): boolean => trail.includes(id) || (all.get(id)?.uses ?? []).some((u) => cyclic(u, [...trail, id]));
  for (const [id, o] of all) {
    if (o.exposure === 'internal' && !used.has(id)) out.push(`${id}: ORPHAN_OPERATION: it is internal and nothing uses it`);
    if (cyclic(id, [])) { out.push(`${id}: USES: it uses itself`); continue; }
    for (const u of o.uses) {
      const part = all.get(u);
      if (!part) { out.push(`${id}: USES: ${u} is not in the catalogue`); continue; }
      if (EFFECTS.indexOf(o.effect) < EFFECTS.indexOf(part.effect)) out.push(`${id}: EFFECT: ${u}, which it uses, is a ${part.effect}`);
      for (const e of ENVIRONMENTS) if (riskRank(o.risk[e]) < riskRank(part.risk[e])) out.push(`${id}: RISK_DOWNGRADE: ${e} is below ${u}, which it uses`);
      const hidden = part.impacts.filter((i) => !o.impacts.includes(i));
      if (hidden.length) out.push(`${id}: EFFECT: ${u}, which it uses, also touches ${hidden.join(', ')}`);
      const lost = part.errors.filter((c) => !o.errors.includes(c));
      if (lost.length) out.push(`${id}: ERRORS: ${u}, which it uses, can also give ${lost.join(', ')}`);
    }
  }
  return out;
}

const distinct = (schemas: readonly Schema[]): Schema[] => [...new Map(schemas.map((s) => [canonicalJson(s), s])).values()];
/** One object schema that MCP accepts, and that still allows only the given alternatives. A value may fit more than one of them. */
function union(alternatives: readonly Schema[]): Schema {
  const only = distinct(alternatives);
  if (only.length === 1) return only[0]!;
  const names = [...new Set(only.flatMap((s) => Object.keys(properties(s))))].sort(byText);
  const merged = names.map((n) => { const options = distinct(only.map((s) => property(s, n)).filter((x) => x !== undefined)); return [n, options.length === 1 ? options[0]! : { anyOf: options }] as const; });
  return { type: 'object', additionalProperties: false, required: names.filter((n) => only.every((s) => required(s).includes(n))), properties: Object.fromEntries(merged), anyOf: only };
}

const toolDefinitions = (operations: readonly OperationSpec[]): ToolDefinition[] => [...new Set(operations.map((o) => o.tool))].sort(byText).map((name) => {
  const own = operations.filter((o) => o.tool === name);
  return {
    name, description: own.map((o) => (own.length > 1 ? `${o.variant}: ${o.description}` : o.description)).join(' '), variants: own.map((o) => o.variant),
    inputSchema: union(own.map((o) => o.inputSchema)), outputSchema: union(own.flatMap((o) => [...(o.outputSchema['oneOf'] as readonly Schema[])])),
  };
});

const REVIEWED_SCHEMA = list(object({ operation: OPERATION_ID, digest: DIGEST, risk: object(Object.fromEntries(ENVIRONMENTS.map((e) => [e, oneOf(...RISKS)]))), reviewedIn: text('^https://github\\.com/[A-Za-z0-9._-]+/[A-Za-z0-9._-]+/pull/[0-9]+$', 200) }), 1000);
const sealed = new WeakSet<object>();

/** The same fragments give the same bytes in any order. Throws a Refusal with every problem. */
export function compileCatalog(given: readonly Fragment[], options: CompileOptions): Catalog {
  const gate = plain(options, 'INVALID_CATALOG', 'the options must be plain data') as unknown;
  if (!isPlainObject(gate) || !(same(Object.keys(gate), ['reviewed']) || same(gate, { ungated: true }))) throw new Refusal('INVALID_CATALOG', 'give the review records, or say `ungated: true`');
  const records = 'reviewed' in gate ? (gate['reviewed'] as readonly Reviewed[]) : null;
  if ('reviewed' in gate && !validate(REVIEWED_SCHEMA, records).valid) throw new Refusal('INVALID_CATALOG', 'the review records are not valid');
  const fragments = plain(given, 'INVALID_CATALOG', 'fragments must be plain data');
  if (!Array.isArray(fragments)) throw new Refusal('INVALID_CATALOG', 'give a list of fragments');
  const early = fragments.flatMap(fragmentProblems);
  if (early.length) throw new Refusal('INVALID_CATALOG', early);
  const problems = fragments.flatMap((f: Fragment) => f.operations.flatMap(specProblems)).sort(byText);
  if (problems.length) throw new Refusal('INVALID_CATALOG', problems);

  // A stand-in gives way to the real owner of a tool.
  const real = new Set((fragments as Fragment[]).filter((f) => !f.seed).flatMap((f) => f.operations.map((o) => o.tool).filter((t) => !f.extends.includes(t))));
  const active = (fragments as Fragment[]).map((f) => ({ ...f, operations: f.operations.filter((o) => !f.seed || !real.has(o.tool)).map(normal) })).filter((f) => f.operations.length)
    .sort((a, b) => byText(a.domain, b.domain) || byText(canonicalJson(a.operations.map(operationId).sort()), canonicalJson(b.operations.map(operationId).sort())));
  const all = new Map(active.flatMap((f) => f.operations).map((o) => [operationId(o), o]));
  const cross = crossProblems(active, all);
  if (cross.length) throw new Refusal('INVALID_CATALOG', cross.sort(byText));
  const operations = [...all.values()].sort((a, b) => byText(operationId(a), operationId(b)));

  const reason = new Map<string, UnavailableReason>();
  if (records) {
    const lowered: string[] = [];
    for (const [id, o] of all) {
      const own = records.filter((r) => r.operation === id);
      if (!own.some((r) => r.digest === operationDigest(o) && same(r.risk, o.risk))) reason.set(id, 'needs-review');
      // Any older record that asks for more still counts, wherever it is.
      if (own.some((r) => ENVIRONMENTS.some((e) => riskRank(o.risk[e]) < riskRank(r.risk[e])))) lowered.push(`${id}: the risk is lower than the reviewed one`);
    }
    if (lowered.length) throw new Refusal('RISK_DOWNGRADE', lowered);
    for (const r of records) if (!all.has(r.operation)) reason.set(r.operation, 'removed');
  }
  for (const [id, o] of all) if (o.feature.state === 'disabled') reason.set(id, 'disabled');
  for (let grew = true; grew;) {
    grew = false;
    for (const [id, o] of all) if (!reason.has(id) && o.uses.some((u) => reason.has(u))) { reason.set(id, 'depends-on-unavailable'); grew = true; }
  }
  const body = {
    reviewedDigest: records ? digestJson([...records].sort((a, b) => byText(canonicalJson(a), canonicalJson(b)))) : null,
    fragments: active.map((f) => ({ domain: f.domain, issue: f.issue, seed: f.seed, operations: f.operations.map(operationId).sort(byText) })),
    operations,
    unavailable: [...reason].map(([operation, why]) => ({ operation, reason: why })).sort((a, b) => byText(a.operation, b.operation)),
    tools: toolDefinitions(operations.filter((o) => o.exposure === 'tool' && !reason.has(operationId(o)))),
  };
  const catalog: Catalog = deepFreeze({ schema: CATALOG_SCHEMA, digest: digestJson(body), ...body });
  sealed.add(catalog);
  return catalog;
}

/** Whether `compileCatalog` made this object. It is frozen, so it still is what was checked. */
export const isCatalog = (c: unknown): c is Catalog => typeof c === 'object' && c !== null && sealed.has(c);

const json = (v: unknown): string => `${canonicalJson(v, 2)}\n`;
/**
 * The catalogue as files. `catalog.v1.json` holds everything but the schemas and
 * examples, and names each by its digest. Those are in one file per tool.
 */
export function catalogFiles(c: Catalog): Readonly<Record<string, string>> {
  const operations = c.operations.map(({ inputSchema, outputSchema: output, examples, ...rest }) => ({ ...rest, inputSchemaSha256: digestJson(inputSchema), outputSchemaSha256: digestJson(output), examplesSha256: digestJson(examples) }));
  const tools = c.tools.map(({ inputSchema, outputSchema: output, ...rest }) => ({ ...rest, inputSchemaSha256: digestJson(inputSchema), outputSchemaSha256: digestJson(output) }));
  return Object.fromEntries([
    ['catalog.v1.json', json({ ...c, operations, tools })],
    ...c.tools.map((t) => [`tools/${t.name}.schema.json`, json({ $schema: 'https://json-schema.org/draft/2020-12/schema', name: t.name, inputSchema: t.inputSchema, outputSchema: t.outputSchema })]),
    ...c.tools.map((t) => [`tools/${t.name}.examples.json`, json(c.operations.filter((o) => o.tool === t.name && t.variants.includes(o.variant)).flatMap((o) => o.examples.map((e) => ({ operation: operationId(o), ...e }))))]),
  ]);
}

export interface ResolvedCall { readonly operation: string; readonly spec: OperationSpec; readonly input: BaseInput & JsonObject }

/** A schema cannot say that the times are real, in order and not too far apart. */
export function checkWindow(spec: OperationSpec, input: JsonObject): void {
  if (spec.windowHours === null) return;
  const { from, to } = input['window'] as { from: string; to: string };
  const [a, b] = [from, to].map((t) => { const ms = Date.parse(t); return Number.isFinite(ms) && new Date(ms).toISOString() === t ? ms : NaN; }) as [number, number];
  if (!(a < b && b - a <= spec.windowHours * 3_600_000)) throw new Refusal('INVALID', `/window must be real, in order and at most ${spec.windowHours} h`);
}

/**
 * Finds the operation for a request and checks the request against it. A tool
 * that is disabled, blocked, internal or absent gives the same answer.
 */
export function resolveCall(catalog: Catalog, tool: unknown, given: unknown): ResolvedCall {
  if (!isCatalog(catalog)) throw new Refusal('INVALID_CATALOG', 'the catalogue was not compiled here');
  const definition = catalog.tools.find((t) => t.name === tool);
  if (!definition) throw new Refusal('UNKNOWN_OPERATION', 'no such tool');
  const input: unknown = plain(given, 'INVALID', 'the input must be plain data');
  if (!isPlainObject(input)) throw new Refusal('INVALID', 'the input must be a plain object');
  const own = catalog.operations.filter((o) => o.tool === tool && definition.variants.includes(o.variant));
  const field = own[0]!.discriminator;
  const spec = field === null ? own[0] : own.find((o) => o.variant === input[field]);
  if (!spec) throw new Refusal('INVALID', `/${field} is not one of the variants`);
  const { errors } = validate(spec.inputSchema, input);
  // Only the place and the rule: a value or an unknown name could be anything.
  if (errors.length) throw new Refusal('INVALID', errors.slice(0, 10).map((e) => `${e.path || '/'} ${e.keyword}`));
  checkWindow(spec, input);
  return deepFreeze({ operation: operationId(spec), spec, input: input as unknown as ResolvedCall['input'] });
}

/** Checks a result before it leaves the broker. A wrong one is a defect of the adapter, not of the caller. */
export function checkResult(call: ResolvedCall, given: unknown): Result {
  const r = plain(given, 'INVALID_RESULT', 'the result must be plain data') as Result;
  const { errors } = validate(call.spec.outputSchema, r);
  if (errors.length) throw new Refusal('INVALID_RESULT', errors.slice(0, 10).map((e) => `${e.path || '/'} ${e.keyword}`));
  if (r.requestId !== call.input.requestId) throw new Refusal('INVALID_RESULT', '/requestId belongs to another request');
  if (r.error && !call.spec.errors.includes(r.error.code)) throw new Refusal('INVALID_RESULT', '/error/code is not declared for this operation');
  if (looksReal(r)) throw new Refusal('INVALID_RESULT', 'holds text that looks like a provider identifier, token or address');
  return deepFreeze(r);
}
