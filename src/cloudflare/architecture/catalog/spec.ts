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
export const SCOPE_VALUES = ['account.id', 'zone.id', 'target.id', 'target.name', 'parent.id', 'parent.name', 'request.window.from', 'request.window.to'] as const;
export type ScopeValue = (typeof SCOPE_VALUES)[number];

export type Provider =
  /** Computed in the broker. Nothing is sent. */
  | { readonly kind: 'local' }
  | {
    readonly kind: 'rest';
    readonly method: (typeof METHODS)[number];
    /** Under /client/v4. Every {name} has an entry in `params`. */
    readonly path: string;
    readonly params: Readonly<Record<string, ScopeValue>>;
    /** Fixed text, or a value from the resolved scope. Paging parameters come from the codec. */
    readonly query: Readonly<Record<string, { readonly fixed: string } | { readonly from: ScopeValue }>>;
  }
  /** A reviewed document that the broker stores. The query text is never an input. */
  | { readonly kind: 'graphql'; readonly documentId: string; readonly documentSha256: string };

export const EFFECTS = ['none', 'read', 'write', 'delete'] as const;
export type Effect = (typeof EFFECTS)[number];
/** Writes here always need a person, also in development. */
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
    /** JSON pointer to the list in the provider's response, or null for a single object. */
    readonly collection: string | null;
    readonly fields: readonly { readonly from: string; readonly to: string; readonly transform: (typeof TRANSFORMS)[number] }[];
    readonly supplied: readonly string[];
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
  readonly paging: { readonly codec: (typeof CODECS)[number]; readonly maxPages: number; readonly pageSize: number; readonly stableId: string } | null;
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

/** The lowest risk an operation can have, whatever its author says. */
export function riskFloor(o: Pick<OperationSpec, 'effect' | 'impacts' | 'provider' | 'permissions'>, environment: Environment): Risk {
  if (o.effect === 'delete' || (o.provider.kind === 'rest' && o.provider.method === 'DELETE')) return 'X';
  if (o.effect === 'write') return environment === 'development' && !o.impacts.length ? 'D' : 'H';
  if (o.effect === 'none' && o.provider.kind === 'local') return 'L';
  // Some reads need a grant that could also write. That is not an ordinary read.
  return o.permissions.candidates.some((c) => !/\bread\b/i.test(c.group) || /\b(write|edit|admin)\b/i.test(c.group)) ? 'S' : 'R';
}

type Derived = 'v' | 'inputSchema' | 'outputSchema' | 'approval' | 'risk' | 'retries' | 'idempotency' | 'audit' | 'errors' | 'exposure' | 'uses' | 'impacts' | 'windowHours';
export interface OperationDraft extends Omit<OperationSpec, Derived>, Partial<Pick<OperationSpec, 'exposure' | 'uses' | 'impacts' | 'windowHours' | 'errors' | 'retries'>> {
  readonly input?: Omit<InputShape, 'paged' | 'windowed'>;
  readonly data: Schema;
  /** Raises the risk above the floor. It cannot lower it. */
  readonly atLeast?: Partial<Record<Environment, Risk>>;
}

/** Fills in everything that follows from the rest. The registry checks the result again. */
export function operation(draft: OperationDraft): OperationSpec {
  const { input = {}, data, atLeast = {}, ...given } = draft;
  const base = { exposure: 'tool' as const, uses: [], impacts: [], windowHours: null, ...given };
  const per = <T>(f: (e: Environment) => T) => Object.fromEntries(ENVIRONMENTS.map((e) => [e, f(e)])) as Record<Environment, T>;
  const risk = per((e) => maxRisk(riskFloor(base, e), atLeast[e] ?? 'L'));
  const read = base.effect === 'read';
  const local = base.provider.kind === 'local';
  const discriminator: Record<string, Schema> = base.discriminator === null ? {} : { [base.discriminator]: { const: base.variant } };
  return {
    errors: local ? ['DENIED', 'INVALID', 'STALE'] : [...ERROR_CODES].filter((c) => read ? c !== 'UNKNOWN' : c !== 'PARTIAL').sort(),
    retries: read ? { max: LIMITS.retries, on: ['THROTTLED', 'TIMEOUT', 'UNAVAILABLE'] } : { max: 0, on: [] },
    ...base,
    v: SPEC_VERSION,
    inputSchema: inputSchema({ ...input, properties: { ...input.properties, ...discriminator }, paged: base.paging !== null, windowed: base.windowHours !== null }),
    outputSchema: outputSchema(data, base.paging !== null),
    risk,
    approval: per((e) => APPROVAL_FOR[risk[e]]),
    idempotency: local && base.effect === 'none' ? 'local-digest' : read ? 'safe-read' : 'single-use-ledger',
    audit: [...AUDIT_FIELDS],
  };
}

const NAME = '[a-z][a-zA-Z0-9]*(-[a-z0-9]+)*';
const TOOL = text(`^${NAME}\\.${NAME}$`, 48);
export const WORD = text(`^${NAME}$`, 48);
const POINTER = text('^(/[A-Za-z0-9_-]+)*$', 200);
const SENTENCE = text('^[A-Z][A-Za-z0-9 ,.:;()\'/%-]*$', 300);
const EVIDENCE = object({ kind: oneOf('synthetic', 'provider'), source: text('^[A-Za-z0-9][A-Za-z0-9 @._:/#-]*$', 200), readOn: text('^20[0-9]{2}-[01][0-9]-[0-3][0-9]$', 10), sha256: DIGEST });
const nullable = (s: Schema): Schema => ({ anyOf: [{ type: 'null' }, s] });
const each = (s: Schema): Schema => object(Object.fromEntries(ENVIRONMENTS.map((e) => [e, s])));
const unique = { uniqueItems: true };

/** Everything in a spec except its schemas, provider parameters and examples, which are checked in code. */
export const SPEC_JSON_SCHEMA: Schema = object({
  v: { const: SPEC_VERSION }, tool: TOOL, variant: WORD, discriminator: nullable(WORD), description: SENTENCE, exposure: oneOf('tool', 'internal'),
  uses: list(text(`^${NAME}\\.${NAME}/${NAME}$`, 97), 20, unique),
  projection: object({ collection: nullable(POINTER), fields: list(object({ from: POINTER, to: WORD, transform: oneOf(...TRANSFORMS) }), 60), supplied: list(WORD, 30, unique) }),
  provider: { oneOf: [
    object({ kind: { const: 'local' } }),
    object({ kind: { const: 'rest' }, method: oneOf(...METHODS), path: text('^(/([a-z0-9][a-z0-9_-]*|\\{[a-z_]+\\}))+$', 200) }),
    object({ kind: { const: 'graphql' }, documentId: CODE, documentSha256: DIGEST }),
  ] },
  permissions: object({
    auth: oneOf('none', 'account-token', 'user-token'), candidates: list(object({ group: text('^[A-Za-z0-9][A-Za-z0-9 :&-]*$', 80), scope: oneOf('account', 'zone', 'user') }), 10, unique), evidence: nullable(EVIDENCE),
  }),
  scope: object({ boundary: oneOf('project', 'account', 'zone'), targets: list(oneOf(...RESOURCE_KINDS), RESOURCE_KINDS.length, { ...unique, minItems: 1 }) }),
  effect: oneOf(...EFFECTS), impacts: list(oneOf(...IMPACTS), IMPACTS.length, unique), risk: each(oneOf(...RISKS)), approval: each(oneOf(...APPROVALS)),
  paging: nullable(object({ codec: oneOf(...CODECS), maxPages: int(1, LIMITS.pages), pageSize: int(1, LIMITS.pageSize), stableId: POINTER })),
  windowHours: nullable(int(1, LIMITS.windowHours)),
  retries: object({ max: int(0, LIMITS.retries), on: list(oneOf('THROTTLED', 'TIMEOUT', 'UNAVAILABLE'), 3, unique) }),
  idempotency: oneOf('local-digest', 'safe-read', 'single-use-ledger'),
  budget: object({ rateClass: CODE, deadlineMs: int(LIMITS.deadlineMs.min, LIMITS.deadlineMs.max), calls: int(0, LIMITS.pages * (LIMITS.retries + 1)), responseBytes: int(0, LIMITS.responseBytes) }),
  errors: list(oneOf(...ERROR_CODES), ERROR_CODES.length, { ...unique, minItems: 1 }), audit: list(oneOf(...AUDIT_FIELDS), AUDIT_FIELDS.length, unique),
  feature: { oneOf: [object({ state: { const: 'offline' }, reason: { type: 'null' } }), object({ state: { const: 'disabled' }, reason: SENTENCE })] },
  source: EVIDENCE,
});

export const FRAGMENT_JSON_SCHEMA: Schema = object({ schema: { const: FRAGMENT_SCHEMA }, domain: WORD, issue: int(1, 99_999), seed: { type: 'boolean' }, extends: list(TOOL, 20, unique) });
export { riskRank };
