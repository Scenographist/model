// Compiles fragments from several sessions into one closed, sorted catalogue,
// or refuses with every problem it found.
import { sha256 } from '../../../core/digest.ts';
import { canonicalJson, checkSchema, isPlainObject, type JsonObject, type Schema, SchemaError, validate } from '../../../core/json-schema.ts';
import { Refusal } from '../../../core/refusal.ts';
import { type CatalogDiff, diffOperations, type Review, unreviewed } from './diff.ts';
import { BASE_INPUT, type BaseInput, ENVIRONMENTS, LIMITS, pageSchema, outputSchema, type Result, riskRank, WINDOW } from './primitives.ts';
import { APPROVAL_FOR, AUDIT_FIELDS, type Fragment, FRAGMENT_JSON_SCHEMA, operationId, type OperationSpec, riskFloor, SCOPE_VALUES, SPEC_JSON_SCHEMA } from './spec.ts';

export const CATALOG_SCHEMA = 'sceno.model.cloudflare.catalog/v1';

export interface ToolDefinition { readonly name: string; readonly description: string; readonly variants: readonly string[]; readonly inputSchema: Schema; readonly outputSchema: Schema }

export interface Catalog {
  readonly schema: typeof CATALOG_SCHEMA;
  /** Covers the operations and what discovery shows. */
  readonly digest: string;
  readonly fragments: readonly { readonly domain: string; readonly issue: number; readonly seed: boolean; readonly operations: readonly string[] }[];
  /** Every operation, also the ones that cannot be called. Sorted by id. */
  readonly operations: readonly OperationSpec[];
  /** Operations that cannot be called, with the reason. */
  readonly unavailable: readonly { readonly operation: string; readonly reason: 'disabled' | 'needs-review' | 'depends-on-unavailable' }[];
  /** What an agent may discover. */
  readonly tools: readonly ToolDefinition[];
}

export interface CompileOptions {
  /** The operations that were reviewed last. A changed one stays unavailable until its change is reviewed. */
  readonly baseline?: readonly OperationSpec[];
  readonly reviews?: readonly Review[];
}

const digest = (v: unknown): string => sha256(canonicalJson(v));
const same = (a: unknown, b: unknown): boolean => canonicalJson(a) === canonicalJson(b);
const byId = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
export const deepFreeze = <T>(v: T): T => { if (v !== null && typeof v === 'object' && !Object.isFrozen(v)) { Object.freeze(v); Object.values(v).forEach(deepFreeze); } return v; };

/** Names an agent must not be able to fill in, whatever the schema says about them. */
const FORBIDDEN_INPUT = /^(account|zone)(_?id)?s?$|^(url|uri|path|host|endpoint|method|headers?|sql|graphql|query|command|cmd|args|flags|code|script|expression|template)$|token|secret|password|credential|api_?key|^approved|^approver$|^grant$|^risk$|^role$/i;
const FORBIDDEN_OUTPUT = /token|secret(?!Name|s?Count)|password|credential|api_?key|^(raw|body|headers?|email)$|^(account|zone)(_?id)$/i;
/** Text that looks like a provider identifier, a token or a private address. */
const SUSPICIOUS = /(?<![0-9a-f])[0-9a-f]{32}(?![0-9a-f])|bearer\s|-----BEGIN|[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]|\/(home|Users)\//i;

/** Finds text and lists without a limit, references and names that are not allowed. */
function lint(schema: unknown, forbidden: RegExp, at: string, out: string[]): void {
  if (!isPlainObject(schema)) return;
  if ('$ref' in schema || '$defs' in schema) out.push(`${at}: SCHEMA_REFERENCE: write the schema out in full`);
  const types = Array.isArray(schema['type']) ? schema['type'] : [schema['type']];
  if (types.includes('string') && !('maxLength' in schema) && !('enum' in schema) && !('const' in schema)) out.push(`${at}: UNBOUNDED: a string needs maxLength`);
  if (types.includes('array') && !('maxItems' in schema)) out.push(`${at}: UNBOUNDED: a list needs maxItems`);
  if ((types.includes('integer') || types.includes('number')) && !(('minimum' in schema || 'exclusiveMinimum' in schema) && 'maximum' in schema)) out.push(`${at}: UNBOUNDED: a number needs a minimum and a maximum`);
  for (const [name, s] of Object.entries((schema['properties'] ?? {}) as JsonObject)) {
    if (forbidden.test(name)) out.push(`${at}/${name}: FORBIDDEN_FIELD: this name is not allowed here`);
    lint(s, forbidden, `${at}/${name}`, out);
  }
  if (isPlainObject(schema['items'])) lint(schema['items'], forbidden, `${at}/*`, out);
  for (const key of ['oneOf', 'anyOf', 'prefixItems']) for (const s of (schema[key] ?? []) as readonly unknown[]) lint(s, forbidden, at, out);
}

const properties = (s: unknown): Readonly<Record<string, Schema>> => (isPlainObject(s) && isPlainObject(s['properties']) ? (s['properties'] as Record<string, Schema>) : {});
const dataOf = (o: OperationSpec): Schema | undefined => properties((o.outputSchema['oneOf'] as readonly unknown[] | undefined)?.[0])['data'];

const UNCHECKED = ['inputSchema', 'outputSchema', 'examples'];
/** Routes that name no account or zone, because they are about the token itself. */
const UNSCOPED_ROUTES = ['/user/tokens/verify'];

function checkProvider(o: OperationSpec, fail: (code: string, message: string) => void): void {
  const p = o.provider;
  if (p.kind !== 'rest') return;
  const names = [...p.path.matchAll(/\{([a-z_]+)\}/g)].map((m) => m[1]!);
  if (new Set(names).size !== names.length || !same(Object.keys(p.params).sort(), [...names].sort())) fail('PATH_PARAMETERS', 'params must name each {parameter} of the path once');
  const sources: readonly string[] = SCOPE_VALUES;
  for (const [name, from] of Object.entries(p.params)) {
    if (!sources.includes(from)) fail('PATH_PARAMETERS', `${name} does not come from the resolved scope`);
    const owner = name === 'account_id' ? 'account.id' : name === 'zone_id' ? 'zone.id' : null;
    if (owner && from !== owner) fail('PATH_PARAMETERS', `${name} must come from ${owner}`);
  }
  for (const [name, value] of Object.entries(p.query)) {
    const keys = isPlainObject(value) ? Object.keys(value) : [];
    const good = keys.length === 1 && ('fixed' in value ? typeof value.fixed === 'string' && /^[A-Za-z0-9._,:-]{1,64}$/.test(value.fixed) : 'from' in value && sources.includes(value.from));
    if (!good || !/^[a-z][a-zA-Z0-9_.]{0,39}$/.test(name)) fail('QUERY_PARAMETERS', `${JSON.stringify(name)} needs fixed text or a value from the scope`);
    if (['page', 'per_page', 'cursor', 'page_token', 'limit'].includes(name)) fail('QUERY_PARAMETERS', `${name} belongs to the paging codec`);
  }
  const scoped = names.includes('account_id') || names.includes('zone_id') || Object.values(p.query).some((v) => 'from' in v && (v.from === 'account.id' || v.from === 'zone.id'));
  if (!scoped && !UNSCOPED_ROUTES.includes(p.path)) fail('UNSCOPED_ROUTE', 'the call is not limited to one account or zone');
  if ((o.effect === 'write' || o.effect === 'delete') && p.method === 'GET') fail('EFFECT', 'a GET cannot be a write');
  if (o.effect === 'read' && !['GET', 'POST'].includes(p.method)) fail('EFFECT', `a ${p.method} is not a read`);
}

function checkProjection(o: OperationSpec, fail: (code: string, message: string) => void): void {
  const data = dataOf(o);
  if (!data || data['type'] !== 'object') return fail('PROJECTION', 'data must be an object');
  let item = data;
  if (o.paging || o.projection.collection !== null) {
    if (!same(Object.keys(properties(data)), ['items'])) return fail('PROJECTION', 'the data of a list holds `items` and nothing else');
    item = (properties(data)['items']?.['items'] ?? {}) as Schema;
    if (o.provider.kind === 'rest' && o.projection.collection === null) fail('PROJECTION', 'a list needs the pointer to the provider\'s collection');
  }
  const named = [...o.projection.fields.map((f) => f.to), ...o.projection.supplied];
  if (new Set(named).size !== named.length || !same([...named].sort(), Object.keys(properties(item)).sort())) fail('PROJECTION', 'fields and supplied must name every output field exactly once');
  if (o.provider.kind === 'local' && o.projection.fields.length) fail('PROJECTION', 'a local operation has no provider fields');
  if (o.paging && !o.projection.fields.some((f) => f.from === o.paging!.stableId)) fail('PROJECTION', 'the stable id must be one of the projected fields');
}

function checkExamples(o: OperationSpec, fail: (code: string, message: string) => void): void {
  const seen = o.examples.map((e) => e.name);
  if (o.feature.state === 'offline' && !same([...seen].sort(), ['refusal', 'success'])) fail('EXAMPLES', 'needs one success and one refusal');
  for (const e of o.examples) {
    if (!isPlainObject(e) || !same(Object.keys(e).sort(), ['name', 'request', 'result']) || !['success', 'refusal'].includes(e.name)) { fail('EXAMPLES', 'an example has a name, a request and a result'); continue; }
    const problems = [...validate(o.inputSchema, e.request).errors.map((x) => `request${x.path} ${x.keyword}`), ...validate(o.outputSchema, e.result).errors.map((x) => `result${x.path} ${x.keyword}`)];
    if (problems.length) fail('EXAMPLES', `${e.name}: ${problems.slice(0, 3).join(', ')}`);
    if (e.request['requestId'] !== e.result['requestId']) fail('EXAMPLES', `${e.name}: the result answers another request`);
    if ((e.result['status'] === 'denied') !== (e.name === 'refusal')) fail('EXAMPLES', `${e.name}: has the wrong status`);
    if (SUSPICIOUS.test(canonicalJson(e))) fail('EXAMPLES', `${e.name}: holds text that looks real`);
  }
}

/** Every problem of one operation on its own. Text from the spec is not repeated, except names that passed a pattern. */
function specProblems(o: OperationSpec, id: string): string[] {
  const out: string[] = [];
  const fail = (code: string, message: string): void => { out.push(`${id}: ${code}: ${message}`); };
  const { params: _params, query: _query, ...provider } = (isPlainObject(o.provider) ? o.provider : {}) as Record<string, unknown>;
  const rest = provider['kind'] === 'rest' ? { ...provider } : o.provider;
  const checked = { ...Object.fromEntries(Object.entries(o).filter(([k]) => !UNCHECKED.includes(k))), provider: rest };
  for (const e of validate(SPEC_JSON_SCHEMA, checked).errors) fail('SPEC', `${e.path || '/'} ${e.message}`);
  for (const k of UNCHECKED) if (!(k in o)) fail('SPEC', `/ is missing ${k}`);
  if (provider['kind'] === 'rest' && !(isPlainObject(_params) && isPlainObject(_query))) fail('SPEC', '/provider needs params and query');
  if (!Array.isArray(o.examples)) fail('SPEC', '/examples must be a list');
  if (out.length) return out; // the checks below need the shape
  for (const [name, schema] of [['input', o.inputSchema], ['output', o.outputSchema]] as const) {
    try { checkSchema(schema); } catch (e) { if (!(e instanceof SchemaError)) throw e; fail('SCHEMA', `${name}: ${e.message}`); }
  }
  if (out.length) return out;
  lint(o.inputSchema, FORBIDDEN_INPUT, `${id}: input`, out);
  lint(o.outputSchema, FORBIDDEN_OUTPUT, `${id}: output`, out);

  const input = properties(o.inputSchema);
  const required = (o.inputSchema['required'] ?? []) as readonly string[];
  for (const [name, schema] of Object.entries(BASE_INPUT)) if (!same(input[name] ?? null, schema) || required.includes(name) !== (name !== 'deadlineMs')) fail('BASE_FIELDS', `${name} differs from the shared request`);
  if (o.paging ? !(input['page'] && same(input['page'], pageSchema(properties(properties(input['page'])['filter'])))) : 'page' in input) fail('BASE_FIELDS', '`page` must be the shared one, on lists only');
  if (o.windowHours !== null ? !(input['window'] && same(input['window'], WINDOW) && required.includes('window')) : 'window' in input) fail('BASE_FIELDS', '`window` must be the shared one, where windowHours is set');
  const data = dataOf(o);
  if (!data || !same(o.outputSchema, outputSchema(data, o.paging !== null))) fail('BASE_FIELDS', 'the result differs from the shared one');
  if (o.discriminator === null ? o.variant !== 'default' : !(same(input[o.discriminator] ?? null, { const: o.variant }) && required.includes(o.discriminator))) fail('VARIANT', 'the discriminator must be a required constant equal to the variant');

  checkProvider(o, fail);
  checkProjection(o, fail);

  const local = o.provider.kind === 'local';
  if ((o.effect === 'none') !== (local && !o.uses.length)) fail('EFFECT', 'effect none is for local operations that use nothing, and only for those');
  if (local ? o.permissions.auth !== 'none' || o.permissions.candidates.length > 0 : o.permissions.auth === 'none' || !o.permissions.candidates.length) fail('PERMISSIONS', 'a provider call needs a token type and candidate permission groups, and a local one has none');
  if (!local && o.feature.state === 'offline' && o.permissions.evidence === null) fail('PERMISSION_EVIDENCE_MISSING', 'say where the permission groups were read, or disable the operation');
  if (o.provider.kind === 'graphql' && !o.permissions.candidates.some((c) => /analytics/i.test(c.group))) fail('PERMISSIONS', 'a GraphQL document needs an analytics group');
  for (const e of ENVIRONMENTS) {
    if (riskRank(o.risk[e]) < riskRank(riskFloor(o, e))) fail('RISK_DOWNGRADE', `${e} is ${o.risk[e]} and cannot be below ${riskFloor(o, e)}`);
    if (o.approval[e] !== APPROVAL_FOR[o.risk[e]]) fail('APPROVAL', `${e} needs ${APPROVAL_FOR[o.risk[e]]} for ${o.risk[e]}`);
  }
  const read = o.effect === 'read';
  if (!read && (o.retries.max || o.retries.on.length)) fail('RETRIES', 'only a read may be sent again');
  if (!read && o.paging) fail('PAGING', 'only a read has pages');
  if (o.idempotency !== (read ? 'safe-read' : o.effect === 'none' ? 'local-digest' : 'single-use-ledger')) fail('IDEMPOTENCY', 'does not fit the effect');
  const calls = (o.paging?.maxPages ?? 1) * (o.retries.max + 1);
  if (local ? !o.uses.length && o.budget.calls !== 0 : o.budget.calls < 1 || o.budget.calls > calls) fail('BUDGET', `calls must be ${local ? 'zero' : `1 to ${calls}`}`);
  const needs = ['DENIED', 'INVALID', 'STALE', ...(local ? [] : ['PROVIDER', 'THROTTLED', 'TIMEOUT', 'UNAVAILABLE']), ...(o.paging ? ['PARTIAL'] : []), ...(o.effect === 'write' || o.effect === 'delete' ? ['UNKNOWN'] : [])];
  const missing = needs.filter((c) => !(o.errors as readonly string[]).includes(c));
  if (missing.length) fail('ERRORS', `also needs ${missing.join(', ')}`);
  if (o.audit.length !== AUDIT_FIELDS.length) fail('AUDIT', 'must hold every shared field');
  checkExamples(o, fail);
  return out;
}

function fragmentProblems(f: Fragment, index: number): string[] {
  const { operations, ...head } = (isPlainObject(f) ? f : {}) as unknown as Fragment;
  const at = `fragment ${index}`;
  const out = validate(FRAGMENT_JSON_SCHEMA, head).errors.map((e) => `${at}: FRAGMENT: ${e.path || '/'} ${e.message}`);
  if (!Array.isArray(operations) || !operations.length) out.push(`${at}: ORPHAN_FRAGMENT: it has no operations`);
  else if (operations.some((o) => !isPlainObject(o))) out.push(`${at}: SPEC: an operation must be a plain object`);
  return out;
}

/** Problems between operations: names, owners and what they use. */
function crossProblems(fragments: readonly Fragment[], all: ReadonlyMap<string, OperationSpec>): string[] {
  const out: string[] = [];
  const owners = new Map<string, Fragment>();
  const discriminators = new Map<string, string | null>();
  const seen = new Set<string>();
  for (const f of fragments) for (const tool of new Set(f.operations.map((o) => o.tool))) {
    if (f.extends.includes(tool)) continue;
    const other = owners.get(tool);
    if (other) out.push(`${tool}: DUPLICATE_TOOL: both ${[other.domain, f.domain].sort(byId).join(' and ')} define it. List it in \`extends\` to add variants`);
    owners.set(tool, f);
  }
  for (const f of fragments) {
    for (const tool of f.extends) {
      if (!owners.has(tool)) out.push(`${tool}: ORPHAN_FRAGMENT: ${f.domain} extends it, and nothing defines it`);
      if (!f.operations.some((o) => o.tool === tool)) out.push(`${tool}: ORPHAN_FRAGMENT: ${f.domain} extends it without adding a variant`);
    }
    for (const o of f.operations) {
      const id = operationId(o);
      if (seen.has(id)) out.push(`${id}: DUPLICATE_OPERATION: it is defined twice`);
      seen.add(id);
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
      const dependency = all.get(u);
      if (!dependency) { out.push(`${id}: USES: ${u} is not in the catalogue`); continue; }
      for (const e of ENVIRONMENTS) if (riskRank(o.risk[e]) < riskRank(dependency.risk[e])) out.push(`${id}: RISK_DOWNGRADE: ${e} is below ${u}, which it uses`);
    }
  }
  return out;
}

const distinct = (schemas: readonly Schema[]): Schema[] => [...new Map(schemas.map((s) => [canonicalJson(s), s])).values()];
/** One object schema that MCP accepts, and that still allows exactly the given alternatives. */
function union(alternatives: readonly Schema[]): Schema {
  const only = distinct(alternatives);
  if (only.length === 1) return only[0]!;
  const names = [...new Set(only.flatMap((s) => Object.keys(properties(s))))].sort(byId);
  const merged = names.map((n) => { const options = distinct(only.map((s) => properties(s)[n]).filter((x) => x !== undefined)); return [n, options.length === 1 ? options[0]! : { anyOf: options }] as const; });
  const required = names.filter((n) => only.every((s) => ((s['required'] ?? []) as readonly string[]).includes(n)));
  return { type: 'object', additionalProperties: false, required, properties: Object.fromEntries(merged), oneOf: only };
}

function toolDefinitions(operations: readonly OperationSpec[]): ToolDefinition[] {
  const names = [...new Set(operations.map((o) => o.tool))].sort(byId);
  return names.map((name) => {
    const own = operations.filter((o) => o.tool === name);
    const flat = own.flatMap((o) => [...(o.outputSchema['oneOf'] as readonly Schema[])]);
    return { name, description: own.map((o) => (own.length > 1 ? `${o.variant}: ${o.description}` : o.description)).join(' '), variants: own.map((o) => o.variant), inputSchema: union(own.map((o) => o.inputSchema)), outputSchema: union(flat) };
  });
}

const sealed = new WeakSet<object>();

/** The same fragments give the same bytes in any order. Throws a Refusal with every problem. */
export function compileCatalog(given: readonly Fragment[], { baseline, reviews = [] }: CompileOptions = {}): Catalog {
  const early = given.flatMap(fragmentProblems);
  if (early.length) throw new Refusal('INVALID_CATALOG', early);
  const fragments = structuredClone(given) as Fragment[];
  // A stand-in gives way to the real owner of a tool.
  const real = new Set(fragments.filter((f) => !f.seed).flatMap((f) => f.operations.map((o) => o.tool).filter((t) => !f.extends.includes(t))));
  const active = fragments.map((f) => (f.seed ? { ...f, operations: f.operations.filter((o) => !real.has(o.tool)) } : f)).filter((f) => f.operations.length)
    .sort((a, b) => byId(a.domain, b.domain) || byId(canonicalJson(a.operations.map(operationId)), canonicalJson(b.operations.map(operationId))));
  const list = active.flatMap((f) => [...f.operations]);
  const problems = list.flatMap((o) => specProblems(o, typeof o.tool === 'string' && typeof o.variant === 'string' ? operationId(o).slice(0, 100) : 'an operation'));
  if (problems.length) throw new Refusal('INVALID_CATALOG', problems.sort(byId));
  const all = new Map(list.map((o) => [operationId(o), o]));
  const cross = crossProblems(active, all);
  if (cross.length) throw new Refusal('INVALID_CATALOG', cross.sort(byId));
  const operations = [...all.values()].sort((a, b) => byId(operationId(a), operationId(b)));

  const diff: CatalogDiff | null = baseline ? diffOperations(baseline, operations) : null;
  const lowered = diff?.changes.filter((c) => c.riskLowered) ?? [];
  if (lowered.length) throw new Refusal('RISK_DOWNGRADE', lowered.map((c) => `${c.operation}: the risk is lower than the reviewed one`));
  const waiting = new Set(diff ? unreviewed(diff, reviews) : []);
  const reason = new Map<string, Catalog['unavailable'][number]['reason']>();
  for (const [id, o] of all) if (o.feature.state === 'disabled') reason.set(id, 'disabled'); else if (waiting.has(id)) reason.set(id, 'needs-review');
  for (let grew = true; grew;) {
    grew = false;
    for (const [id, o] of all) if (!reason.has(id) && o.uses.some((u) => reason.has(u))) { reason.set(id, 'depends-on-unavailable'); grew = true; }
  }
  const callable = operations.filter((o) => o.exposure === 'tool' && !reason.has(operationId(o)));
  const body = {
    fragments: active.map((f) => ({ domain: f.domain, issue: f.issue, seed: f.seed, operations: f.operations.map(operationId).sort(byId) })),
    operations,
    unavailable: [...reason].map(([operation, why]) => ({ operation, reason: why })).sort((a, b) => byId(a.operation, b.operation)),
    tools: toolDefinitions(callable),
  };
  const catalog: Catalog = deepFreeze({ schema: CATALOG_SCHEMA, digest: digest(body), ...body });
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
  const operations = c.operations.map(({ inputSchema, outputSchema: output, examples, ...rest }) => ({ ...rest, inputSchemaSha256: digest(inputSchema), outputSchemaSha256: digest(output), examplesSha256: digest(examples) }));
  const tools = c.tools.map(({ inputSchema, outputSchema: output, ...rest }) => ({ ...rest, inputSchemaSha256: digest(inputSchema), outputSchemaSha256: digest(output) }));
  return Object.fromEntries([
    ['catalog.v1.json', json({ ...c, operations, tools })],
    ...c.tools.map((t) => [`tools/${t.name}.schema.json`, json({ $schema: 'https://json-schema.org/draft/2020-12/schema', name: t.name, inputSchema: t.inputSchema, outputSchema: t.outputSchema })]),
    ...c.tools.map((t) => [`tools/${t.name}.examples.json`, json(c.operations.filter((o) => o.tool === t.name && t.variants.includes(o.variant)).flatMap((o) => o.examples.map((e) => ({ operation: operationId(o), ...e }))))]),
  ]);
}

export interface ResolvedCall { readonly operation: string; readonly spec: OperationSpec; readonly input: BaseInput & JsonObject }

/**
 * Finds the operation for a request and checks the request against it. A tool
 * that is disabled, blocked, internal or absent gives the same answer.
 */
export function resolveCall(catalog: Catalog, tool: unknown, given: unknown): ResolvedCall {
  if (!isCatalog(catalog)) throw new Refusal('INVALID_CATALOG', 'the catalogue was not compiled here');
  const definition = catalog.tools.find((t) => t.name === tool);
  if (!definition) throw new Refusal('UNKNOWN_OPERATION', 'no such tool');
  const own = catalog.operations.filter((o) => o.tool === tool && definition.variants.includes(o.variant));
  const input: unknown = isPlainObject(given) ? structuredClone(given) : null;
  if (!isPlainObject(input)) throw new Refusal('INVALID', 'the input must be a plain object');
  const field = own[0]!.discriminator;
  const spec = field === null ? own[0] : own.find((o) => o.variant === input[field]);
  if (!spec) throw new Refusal('INVALID', `/${field} is not one of the variants`);
  const { errors } = validate(spec.inputSchema, input);
  // Only the place and the rule: a value or an unknown name could be anything.
  if (errors.length) throw new Refusal('INVALID', errors.slice(0, 10).map((e) => `${e.path || '/'} ${e.keyword}`));
  if (spec.windowHours !== null) {
    const { from, to } = input['window'] as { from: string; to: string };
    const [a, b] = [from, to].map((t) => { const ms = Date.parse(t); return Number.isFinite(ms) && new Date(ms).toISOString() === t ? ms : NaN; }) as [number, number];
    if (!(a < b && b - a <= spec.windowHours * 3_600_000)) throw new Refusal('INVALID', `/window must be real, in order and at most ${spec.windowHours} h`);
  }
  return deepFreeze({ operation: operationId(spec), spec, input: input as unknown as ResolvedCall['input'] });
}

/** Checks a result before it leaves the broker. A wrong one is a defect of the adapter, not of the caller. */
export function checkResult(call: ResolvedCall, result: unknown): Result {
  const { errors } = validate(call.spec.outputSchema, result);
  if (errors.length) throw new Refusal('INVALID_RESULT', errors.slice(0, 10).map((e) => `${e.path || '/'} ${e.keyword}`));
  const r = result as Result;
  if (r.requestId !== call.input.requestId) throw new Refusal('INVALID_RESULT', '/requestId belongs to another request');
  if (r.error && !call.spec.errors.includes(r.error.code)) throw new Refusal('INVALID_RESULT', '/error/code is not declared for this operation');
  return deepFreeze(structuredClone(r));
}

export { LIMITS };
