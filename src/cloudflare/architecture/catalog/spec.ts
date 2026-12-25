// One OperationSpec says everything about one variant of one tool: what goes in
// and out, which fixed provider call it stands for, and what it may cost.
import type { JsonObject, Schema } from '../../../core/json-schema.ts';
import {
  CODE, DIGEST, type Environment, ENVIRONMENTS, ERROR_CODES, type ErrorCode, type InputShape, inputSchema, int, LIMITS, list, maxRisk, object, oneOf, outputSchema,
  RESOURCE_KINDS, type ResourceKind, type Risk, RISKS, riskRank, text,
} from './primitives.ts';

export const SPEC_VERSION = 1;
export const FRAGMENT_SCHEMA = 'sceno.model.cloudflare.fragment/v1';

export const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
/** Where a path or query value comes from. Never from the request itself. */
export const SCOPE_VALUES = [
  'account.id', 'zone.id', 'target.id', 'target.name', 'parent.id', 'parent.name', 'request.window.from', 'request.window.to',
  /** From an approved plan that the ledger holds, never from the request. */
  'plan.desired', 'plan.artifact',
] as const;
/** `request.enum.<field>` is a required field of the request whose schema lists every value it can have. */
export type ScopeValue = (typeof SCOPE_VALUES)[number] | `request.enum.${string}`;

/** A fixed request body that was reviewed. Only its blanks are filled in, from the scope. */
export interface Body { readonly templateId: string; readonly templateSha256: string; readonly values: Readonly<Record<string, ScopeValue>> }

export type Provider =
  /** Computed in the broker, or put together from the operations in `uses`. */
  | { readonly kind: 'local' }
  /**
   * Reads or changes the broker's own job records. Nothing is sent. The policy
   * engine must also ask for whatever the job itself needs.
   */
  | { readonly kind: 'journal'; readonly riskFrom: 'job' }
  | {
    readonly kind: 'rest';
    readonly method: (typeof METHODS)[number];
    /** Under /client/v4. Every {name} has an entry in `params`. */
    readonly path: string;
    readonly params: Readonly<Record<string, ScopeValue>>;
    /** Fixed text, or a value from the resolved scope. Paging parameters come from the codec. */
    readonly query: Readonly<Record<string, { readonly fixed: string } | { readonly from: ScopeValue }>>;
    readonly body: Body | null;
  }
  /** A reviewed document that the broker stores. The query text is never an input. */
  | { readonly kind: 'graphql'; readonly documentId: string; readonly documentSha256: string; /** At least the account or the zone, so that no document can ask for more. */ readonly variables: Readonly<Record<string, ScopeValue>> };

export const EFFECTS = ['none', 'read', 'write', 'delete'] as const;
export type Effect = (typeof EFFECTS)[number];
/** What a write also touches. Any of these needs a person, also in development. */
export const IMPACTS = ['dns', 'route', 'tls', 'waf', 'access', 'secret', 'migration', 'account-security', 'billing'] as const;
export const APPROVALS = ['none', 'sensitive-grant', 'development-grant', 'human', 'human-and-independent'] as const;
export type Approval = (typeof APPROVALS)[number];
export const APPROVAL_FOR: Readonly<Record<Risk, Approval>> = Object.freeze({ L: 'none', R: 'none', S: 'sensitive-grant', D: 'development-grant', H: 'human', X: 'human-and-independent' });

export const CODECS = ['single', 'page', 'cursor', 'page_token'] as const;
export const TRANSFORMS = ['copy', 'ref', 'alias', 'digest', 'time', 'code'] as const;
/** What the audit record of every call holds (#62). */
export const AUDIT_FIELDS = [
  'actor', 'approvalRef', 'costBasis', 'decision', 'durationMs', 'environment', 'inputDigest', 'operation', 'policyRevision', 'project', 'providerRequestId', 'resultDigest', 'retryCount',
  'rollbackRef', 'targetAlias', 'timestamps',
] as const;

/** Where a fact was read. The digest is that of the document or package. */
export interface Evidence { readonly kind: 'synthetic' | 'provider'; readonly source: string; readonly readOn: string; readonly sha256: string }

export interface OperationSpec {
  readonly v: typeof SPEC_VERSION;
  /** Dotted, for example worker.inspect. */
  readonly tool: string;
  /** The value of the tool's discriminator, or `default` for a tool with one variant. */
  readonly variant: string;
  readonly discriminator: string | null;
  readonly description: string;
  /** An `internal` operation is only called by the operations that list it in `uses`. */
  readonly exposure: 'tool' | 'internal';
  readonly uses: readonly string[];
  readonly inputSchema: Schema;
  readonly outputSchema: Schema;
  /** The only provider fields that may leave the adapter. `supplied` is added by the broker. */
  readonly projection: {
    /** JSON pointer to the list inside `result` (REST) or `data` (GraphQL), or null for a single object. */
    readonly collection: string | null;
    readonly fields: readonly { readonly from: string; readonly to: string; readonly transform: (typeof TRANSFORMS)[number] }[];
    readonly supplied: readonly string[];
    /** Fields next to `items` in a list, for example a unit or the coverage. The broker adds them. */
    readonly beside: readonly string[];
  };
  readonly provider: Provider;
  readonly permissions: {
    readonly auth: 'none' | 'account-token' | 'user-token';
    /** Names from the provider that are thought to be enough. A real grant is checked in the project profile. */
    readonly candidates: readonly { readonly group: string; readonly scope: 'account' | 'zone' | 'user' }[];
    readonly evidence: Evidence | null;
  };
  readonly scope: { readonly boundary: 'project' | 'account' | 'zone'; readonly targets: readonly ResourceKind[] };
  readonly effect: Effect;
  readonly impacts: readonly (typeof IMPACTS)[number][];
  readonly risk: Readonly<Record<Environment, Risk>>;
  readonly approval: Readonly<Record<Environment, Approval>>;
  readonly paging: {
    /** `cursor` reads result_info.cursor or result_info.cursors.after, `page_token` reads result_info.next_page_token, and `single` has everything in one answer. */
    readonly codec: (typeof CODECS)[number];
    readonly maxPages: number;
    readonly pageSize: number;
    /** JSON pointer inside an item to what identifies it. */
    readonly stableId: string;
    /** What the provider calls the page size. Null for `single`, and for a route that has no such parameter. */
    readonly sizeParam: 'per_page' | 'limit' | null;
  } | null;
  /** At most 24 for a call to the provider. An operation that sends nothing itself may cover a billing period, 31 days. */
  readonly windowHours: number | null;
  readonly retries: { readonly max: number; readonly on: readonly ErrorCode[] };
  readonly idempotency: 'local-digest' | 'safe-read' | 'single-use-ledger';
  readonly budget: { readonly rateClass: string; readonly deadlineMs: number; readonly calls: number; readonly responseBytes: number };
  readonly errors: readonly ErrorCode[];
  readonly audit: readonly string[];
  /** `offline` runs against fakes. There is no live state in version 1. */
  readonly feature: { readonly state: 'offline' | 'disabled'; readonly reason: string | null };
  readonly source: Evidence;
  readonly examples: readonly { readonly name: 'success' | 'refusal'; readonly request: JsonObject; readonly result: JsonObject }[];
}

/** One session's operations. Export it as the default of `src/cloudflare/<area>/<name>/fragment.ts`. */
export interface Fragment {
  readonly schema: typeof FRAGMENT_SCHEMA;
  readonly domain: string;
  readonly issue: number;
  /** A stand-in that gives way, tool by tool, to a fragment that defines the same tool. */
  readonly seed: boolean;
  /** Tools of other fragments that this one adds variants to. */
  readonly extends: readonly string[];
  readonly operations: readonly OperationSpec[];
}

export const operationId = (o: Pick<OperationSpec, 'tool' | 'variant'>): string => `${o.tool}/${o.variant}`;

/**
 * Routes that a development grant may write to. Every other write needs a
 * person: an unknown route is not a safe one. A whole-script upload is left out,
 * because it can also carry migrations and secret bindings.
 */
const DEVELOPMENT_WRITES = [
  /^POST \/accounts\/\{account_id\}\/workers\/scripts\/\{[a-z_]+\}\/(versions|deployments)$/,
  /^POST \/accounts\/\{account_id\}\/builds\/triggers\/\{[a-z_]+\}\/builds$/,
  /^POST \/accounts\/\{account_id\}\/(d1\/database|r2\/buckets|storage\/kv\/namespaces|queues)$/,
  /^(PUT|PATCH) \/accounts\/\{account_id\}\/queues\/\{[a-z_]+\}$/,
  /^POST \/accounts\/\{account_id\}\/queues\/\{[a-z_]+\}\/consumers$/,
  /^POST \/accounts\/\{account_id\}\/pages\/projects\/\{[a-z_]+\}\/deployments$/,
];
/** POST routes that can be a read, if the body is a reviewed template. Never an ordinary read. */
const POST_READS = [/^\/accounts\/\{account_id\}\/d1\/database\/\{[a-z_]+\}\/query$/, /^\/accounts\/\{account_id\}\/workers\/observability\/telemetry\/query$/];
/** A search in the logs. The provider asks for a write group although it only reads. */
export const isTelemetry = (p: Provider): boolean => p.kind === 'rest' && POST_READS[1]!.test(p.path);
export const isPostRead = (p: Provider): boolean => p.kind === 'rest' && p.method === 'POST' && p.body !== null && POST_READS.some((x) => x.test(p.path));

/** Groups that can also change something. */
export const canWrite = (group: string): boolean => !/\bread\b/i.test(group) || /\b(write|edit|admin)\b/i.test(group);
/** A route whose own name says that something is gone afterwards, whatever the method is. */
const DESTROYS = /\/[a-z0-9_-]*(delete|purge|destroy|truncate|wipe|revoke)[a-z0-9_-]*(\/|$)/;

/** The lowest risk an operation can have, whatever its author says. What it uses is added by the compiler. */
export function riskFloor(o: Pick<OperationSpec, 'effect' | 'impacts' | 'provider' | 'permissions'>, environment: Environment): Risk {
  const p = o.provider;
  if (o.effect === 'delete' || (p.kind === 'rest' && (p.method === 'DELETE' || (o.effect === 'write' && DESTROYS.test(p.path))))) return 'X';
  if (p.kind === 'journal') return 'R'; // the job that it is about has its own risk
  if (o.effect === 'write') return environment === 'development' && !o.impacts.length && (p.kind !== 'rest' || DEVELOPMENT_WRITES.some((x) => x.test(`${p.method} ${p.path}`))) ? 'D' : 'H';
  if (p.kind === 'local') return 'L';
  // Some reads need a grant that could also write, or send a body. That is not an ordinary read.
  return isPostRead(p) || o.permissions.candidates.some((c) => canWrite(c.group)) ? 'S' : 'R';
}

/** The error codes that an operation must be able to report. */
export function neededErrors(o: Pick<OperationSpec, 'effect' | 'provider' | 'uses' | 'paging'>): ErrorCode[] {
  const reaches = o.provider.kind === 'rest' || o.provider.kind === 'graphql' || o.uses.length > 0;
  const writes = o.effect === 'write' || o.effect === 'delete';
  const partial = o.effect === 'read' && (o.paging !== null || o.uses.length > 0);
  const codes: ErrorCode[] = ['DENIED', 'INVALID', 'STALE', ...(reaches ? ['PROVIDER', 'THROTTLED', 'TIMEOUT'] as const : []), ...(reaches || o.provider.kind === 'journal' ? ['UNAVAILABLE'] as const : []), ...(partial ? ['PARTIAL'] as const : []), ...(writes ? ['UNKNOWN'] as const : [])];
  return codes.sort();
}
export const idempotencyFor = (o: Pick<OperationSpec, 'effect'>): OperationSpec['idempotency'] => (o.effect === 'read' ? 'safe-read' : o.effect === 'none' ? 'local-digest' : 'single-use-ledger');
/** Only a read that sends something itself is sent again. What an operation uses retries on its own. */
export const mayRetry = (o: Pick<OperationSpec, 'effect' | 'provider'>): boolean => o.effect === 'read' && (o.provider.kind === 'rest' || o.provider.kind === 'graphql');

type Derived = 'v' | 'inputSchema' | 'outputSchema' | 'approval' | 'risk' | 'retries' | 'idempotency' | 'audit' | 'errors' | 'exposure' | 'uses' | 'impacts' | 'windowHours' | 'projection' | 'provider' | 'paging';
type DraftProvider = Exclude<Provider, { kind: 'rest' | 'journal' }> | { readonly kind: 'journal' } | (Omit<Extract<Provider, { kind: 'rest' }>, 'body'> & { readonly body?: Body | null });
export interface OperationDraft extends Omit<OperationSpec, Derived>, Partial<Pick<OperationSpec, 'exposure' | 'uses' | 'impacts' | 'windowHours' | 'errors' | 'retries'>> {
  readonly input?: Omit<InputShape, 'paged' | 'windowed'>;
  readonly data: Schema;
  readonly provider: DraftProvider;
  readonly projection: Omit<OperationSpec['projection'], 'beside'> & { readonly beside?: readonly string[] };
  readonly paging: (Omit<NonNullable<OperationSpec['paging']>, 'sizeParam'> & { readonly sizeParam?: 'per_page' | 'limit' | null }) | null;
  /** Raises the risk above the floor. It cannot lower it. An operation with `uses` must reach what it uses. */
  readonly atLeast?: Partial<Record<Environment, Risk>>;
}

/** Fills in everything that follows from the rest. The compiler checks the result again. */
export function operation(draft: OperationDraft): OperationSpec {
  const { input = {}, data, atLeast = {}, ...given } = draft;
  const provider: Provider = given.provider.kind === 'rest' ? { ...given.provider, body: given.provider.body ?? null } : given.provider.kind === 'journal' ? { kind: 'journal', riskFrom: 'job' } : given.provider;
  const paging = given.paging && { ...given.paging, sizeParam: given.paging.codec === 'single' || provider.kind !== 'rest' ? null : given.paging.sizeParam === undefined ? 'per_page' as const : given.paging.sizeParam };
  const base = { exposure: 'tool' as const, uses: [], impacts: [], windowHours: null, ...given, provider, paging, projection: { ...given.projection, beside: given.projection.beside ?? [] } };
  const per = <T>(f: (e: Environment) => T) => Object.fromEntries(ENVIRONMENTS.map((e) => [e, f(e)])) as Record<Environment, T>;
  const risk = per((e) => maxRisk(riskFloor(base, e), atLeast[e] ?? 'L'));
  const discriminator: Record<string, Schema> = base.discriminator === null ? {} : { [base.discriminator]: { const: base.variant } };
  return {
    errors: neededErrors(base),
    retries: mayRetry(base) ? { max: LIMITS.retries, on: ['THROTTLED', 'TIMEOUT', 'UNAVAILABLE'] } : { max: 0, on: [] },
    ...base,
    v: SPEC_VERSION,
    inputSchema: inputSchema({ ...input, properties: { ...input.properties, ...discriminator }, paged: base.paging !== null, windowed: base.windowHours !== null }),
    outputSchema: outputSchema(data, base.paging !== null),
    risk,
    approval: per((e) => APPROVAL_FOR[risk[e]]),
    idempotency: idempotencyFor(base),
    audit: [...AUDIT_FIELDS],
  };
}

const NAME = '[a-z][a-zA-Z0-9]*(-[a-z0-9]+)*';
const TOOL = text(`^${NAME}\\.${NAME}$`, 48);
export const WORD = text(`^${NAME}$`, 48);
/** What `operationId` makes. */
export const OPERATION_ID = text(`^${NAME}\\.${NAME}/${NAME}$`, 97);
const POINTER = text('^(/[A-Za-z0-9_-]+)*$', 200);
const SENTENCE = text('^[A-Z][A-Za-z0-9 ,.:;()\'/%-]*$', 300);
const FROM: Schema = { anyOf: [oneOf(...SCOPE_VALUES), text('^request\\.enum\\.[a-z][A-Za-z0-9]*$', 60)] };
/** At most eight named values, each from the scope. */
const VALUES = (value: Schema): Schema => list(object({ name: text('^[A-Za-z][A-Za-z0-9_.]*$', 40), value }), 8);
const EVIDENCE = object({ kind: oneOf('synthetic', 'provider'), source: text('^[A-Za-z0-9][A-Za-z0-9 @._:/#-]*$', 200), readOn: text('^20[0-9]{2}-[01][0-9]-[0-3][0-9]$', 10), sha256: DIGEST });
const nullable = (s: Schema): Schema => ({ anyOf: [{ type: 'null' }, s] });
const each = (s: Schema): Schema => object(Object.fromEntries(ENVIRONMENTS.map((e) => [e, s])));
const unique = { uniqueItems: true };

/** Everything in a spec except its schemas and examples. The maps of a provider are given as lists of names and values. */
export const SPEC_JSON_SCHEMA: Schema = object({
  v: { const: SPEC_VERSION }, tool: TOOL, variant: WORD, discriminator: nullable(WORD), description: SENTENCE, exposure: oneOf('tool', 'internal'),
  uses: list(OPERATION_ID, 20, unique),
  projection: object({ collection: nullable(POINTER), fields: list(object({ from: POINTER, to: WORD, transform: oneOf(...TRANSFORMS) }), 60), supplied: list(WORD, 30, unique), beside: list(WORD, 10, unique) }),
  provider: { oneOf: [
    object({ kind: { const: 'local' } }),
    object({ kind: { const: 'journal' }, riskFrom: { const: 'job' } }),
    object({
      kind: { const: 'rest' }, method: oneOf(...METHODS), path: text('^(/([a-z0-9][a-z0-9_-]*|\\{[a-z_]+\\}))+$', 200), params: VALUES(FROM),
      query: VALUES({ anyOf: [object({ fixed: text('^[A-Za-z0-9._,:-]+$', 64) }), object({ from: FROM })] }),
      body: nullable(object({ templateId: CODE, templateSha256: DIGEST, values: VALUES(FROM) })),
    }),
    object({ kind: { const: 'graphql' }, documentId: CODE, documentSha256: DIGEST, variables: VALUES(FROM) }),
  ] },
  permissions: object({
    auth: oneOf('none', 'account-token', 'user-token'), candidates: list(object({ group: text('^[A-Za-z0-9][A-Za-z0-9 :&-]*$', 80), scope: oneOf('account', 'zone', 'user') }), 10, unique), evidence: nullable(EVIDENCE),
  }),
  scope: object({ boundary: oneOf('project', 'account', 'zone'), targets: list(oneOf(...RESOURCE_KINDS), RESOURCE_KINDS.length, { ...unique, minItems: 1 }) }),
  effect: oneOf(...EFFECTS), impacts: list(oneOf(...IMPACTS), IMPACTS.length, unique), risk: each(oneOf(...RISKS)), approval: each(oneOf(...APPROVALS)),
  paging: nullable(object({ codec: oneOf(...CODECS), maxPages: int(1, LIMITS.pages), pageSize: int(1, LIMITS.pageSize), stableId: POINTER, sizeParam: nullable(oneOf('per_page', 'limit')) })),
  windowHours: nullable(int(1, LIMITS.localWindowHours)),
  retries: object({ max: int(0, LIMITS.retries), on: list(oneOf('THROTTLED', 'TIMEOUT', 'UNAVAILABLE'), 3, unique) }),
  idempotency: oneOf('local-digest', 'safe-read', 'single-use-ledger'),
  budget: object({ rateClass: CODE, deadlineMs: int(LIMITS.deadlineMs.min, LIMITS.deadlineMs.max), calls: int(0, LIMITS.pages * (LIMITS.retries + 1)), responseBytes: int(0, LIMITS.responseBytes) }),
  errors: list(oneOf(...ERROR_CODES), ERROR_CODES.length, { ...unique, minItems: 1 }), audit: list(oneOf(...AUDIT_FIELDS), AUDIT_FIELDS.length, unique),
  feature: { oneOf: [object({ state: { const: 'offline' }, reason: { type: 'null' } }), object({ state: { const: 'disabled' }, reason: SENTENCE })] },
  source: EVIDENCE,
});

export const FRAGMENT_JSON_SCHEMA: Schema = object({ schema: { const: FRAGMENT_SCHEMA }, domain: WORD, issue: int(1, 99_999), seed: { type: 'boolean' }, extends: list(TOOL, 20, unique) });
export const TOOL_NAME = new RegExp(TOOL['pattern'] as string, 'u');
export const VARIANT_NAME = new RegExp(WORD['pattern'] as string, 'u');
export { riskRank };
