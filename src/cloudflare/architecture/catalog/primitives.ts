// The shapes every connector tool shares (#62): requests, results, references,
// pages, windows, resources, plans and jobs. Types and closed schemas together.
import type { JsonObject, Schema } from '../../../core/json-schema.ts';

export const ENVIRONMENTS = ['development', 'preview', 'production'] as const;
export type Environment = (typeof ENVIRONMENTS)[number];

/** In rising order. L local, R read, S sensitive read, D development write, H human approval, X destructive. */
export const RISKS = ['L', 'R', 'S', 'D', 'H', 'X'] as const;
export type Risk = (typeof RISKS)[number];
export const riskRank = (r: Risk): number => RISKS.indexOf(r);
export const maxRisk = (...risks: readonly Risk[]): Risk => risks.reduce((a, b) => (riskRank(b) > riskRank(a) ? b : a), 'L');

export const ERROR_CODES = ['INVALID', 'DENIED', 'UNAVAILABLE', 'STALE', 'THROTTLED', 'TIMEOUT', 'PROVIDER', 'PARTIAL', 'UNKNOWN'] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];
export const STATUSES = ['ok', 'partial', 'denied', 'unavailable', 'failed', 'pending', 'unknown'] as const;
export type Status = (typeof STATUSES)[number];

/** Which error codes may come with which status. An empty list means that there is no error. */
export const CODES_FOR_STATUS: Readonly<Record<Status, readonly ErrorCode[]>> = Object.freeze({
  ok: [], pending: [], partial: ['PARTIAL'],
  denied: ['DENIED', 'STALE', 'INVALID'], // decided here, before anything was sent
  unavailable: ['UNAVAILABLE', 'THROTTLED', 'TIMEOUT'],
  failed: ['PROVIDER'],
  unknown: ['UNKNOWN'], // a write may or may not have happened
});

export const RESOURCE_KINDS = [
  'project', 'account', 'zone', 'worker', 'worker-version', 'worker-deployment', 'worker-build', 'route', 'domain', 'pages-project', 'pages-deployment',
  'd1', 'r2', 'kv', 'queue', 'queue-consumer', 'durable-object', 'vectorize', 'ai-model', 'ai-gateway', 'workflow', 'container', 'dns-record', 'ruleset', 'access-app',
  'access-policy', 'api-operation', 'gateway-rule', 'release', 'snapshot', 'artifact', 'plan', 'job', 'incident',
] as const;
export type ResourceKind = (typeof RESOURCE_KINDS)[number];

/**
 * An opaque handle made by the broker, from random text. It is neither a
 * credential nor a provider identifier, and must not contain one.
 */
export type Ref = string;

export interface BaseInput { readonly v: 1; readonly requestId: string; readonly target: Ref; readonly deadlineMs?: number }
export interface Page { readonly limit?: number; readonly cursor?: string; readonly filter?: JsonObject }
export interface Window { readonly from: string; readonly to: string }
export interface ResultError { readonly code: ErrorCode; readonly retryable: boolean; readonly retryAfterMs?: number }

export interface Result<T = unknown> {
  readonly v: 1;
  readonly requestId: string;
  readonly status: Status;
  readonly data?: T;
  readonly evidenceRefs: readonly Ref[];
  readonly observedAt: string;
  readonly next?: string;
  readonly warnings: readonly string[];
  readonly auditId: Ref;
  readonly error?: ResultError;
}

export interface Resource {
  readonly ref: Ref;
  readonly kind: ResourceKind;
  readonly nameAlias: string;
  readonly environment: Environment;
  readonly revision?: string;
  readonly observedAt: string;
  readonly source: 'declared' | 'observed' | 'fixture';
  readonly relations: readonly Ref[];
}

export interface Plan {
  readonly ref: Ref;
  readonly action: string;
  readonly scopeRef: Ref;
  readonly beforeDigest: string;
  readonly afterDigest: string;
  readonly artifactDigest?: string;
  readonly preconditions: readonly string[];
  readonly risk: Risk;
  readonly estimatedCost?: { readonly currency: string; readonly amount: string };
  readonly expiry: string;
  readonly rollbackRef: Ref;
  readonly policyRevision: string;
}

export const JOB_STATES = ['queued', 'reserved', 'sent', 'verifying', 'done', 'failed', 'unknown', 'cancelled'] as const;
export interface Job { readonly ref: Ref; readonly state: (typeof JOB_STATES)[number]; readonly progress?: number; readonly retryAfterMs?: number; readonly receiptRef?: Ref }

export const LIMITS = Object.freeze({ deadlineMs: { min: 100, max: 30_000 }, pageSize: 100, pages: 10, retries: 2, windowHours: 24, localWindowHours: 744, responseBytes: 1_048_576, evidence: 50, warnings: 20 });

type Properties = Readonly<Record<string, Schema>>;
/** A closed object. Everything is required unless it is listed as optional. */
export const object = (properties: Properties, optional: readonly string[] = []): Schema =>
  ({ type: 'object', additionalProperties: false, required: Object.keys(properties).filter((k) => !optional.includes(k)).sort(), properties });
export const list = (items: Schema, maxItems: number, extra: JsonObject = {}): Schema => ({ type: 'array', maxItems, items, ...extra });
export const text = (pattern: string, maxLength: number): Schema => ({ type: 'string', maxLength, pattern });
export const oneOf = (...values: readonly string[]): Schema => ({ enum: values });
export const int = (minimum: number, maximum: number): Schema => ({ type: 'integer', minimum, maximum });

export const REF = text('^ref_[A-Za-z0-9_-]{16,64}$', 68);
export const CURSOR = text('^cur_[A-Za-z0-9_-]{16,64}$', 68);
export const REQUEST_ID = text('^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$', 36);
export const UTC = text('^20[0-9]{2}-[01][0-9]-[0-3][0-9]T[0-2][0-9]:[0-5][0-9]:[0-5][0-9]\\.[0-9]{3}Z$', 24);
export const DIGEST = text('^[0-9a-f]{64}$', 64);
export const ALIAS = text('^[A-Za-z0-9][A-Za-z0-9._ -]*$', 63);
/** A short machine-readable word. Never free text from a provider. */
export const CODE = text('^[a-z][a-z0-9-]*$', 48);
export const REVISION = text('^[A-Za-z0-9][A-Za-z0-9._:-]*$', 64);

export const WINDOW = object({ from: UTC, to: UTC });
export const pageSchema = (filter: Properties = {}): Schema =>
  object({ limit: int(1, LIMITS.pageSize), cursor: CURSOR, ...(Object.keys(filter).length ? { filter: object(filter, Object.keys(filter)) } : {}) }, ['limit', 'cursor', 'filter']);

export const RESOURCE = object({
  ref: REF, kind: oneOf(...RESOURCE_KINDS), nameAlias: ALIAS, environment: oneOf(...ENVIRONMENTS), revision: REVISION, observedAt: UTC,
  source: oneOf('declared', 'observed', 'fixture'), relations: list(REF, 100, { uniqueItems: true }),
}, ['revision']);
export const PLAN = object({
  ref: REF, action: CODE, scopeRef: REF, beforeDigest: DIGEST, afterDigest: DIGEST, artifactDigest: DIGEST, preconditions: list(CODE, 20, { uniqueItems: true }), risk: oneOf(...RISKS),
  estimatedCost: object({ currency: text('^[A-Z]{3}$', 3), amount: text('^[0-9]{1,9}(\\.[0-9]{1,4})?$', 14) }), expiry: UTC, rollbackRef: REF, policyRevision: REVISION,
}, ['artifactDigest', 'estimatedCost']);
export const JOB = object({ ref: REF, state: oneOf(...JOB_STATES), progress: int(0, 100), retryAfterMs: int(0, 86_400_000), receiptRef: REF }, ['progress', 'retryAfterMs', 'receiptRef']);

/** The fields every request has. A tool adds its own and cannot redefine these. */
export const BASE_INPUT: Properties = Object.freeze({ v: { const: 1 }, requestId: REQUEST_ID, target: REF, deadlineMs: int(LIMITS.deadlineMs.min, LIMITS.deadlineMs.max) });

export interface InputShape { readonly properties?: Properties; readonly optional?: readonly string[]; readonly paged?: boolean; readonly filter?: Properties; readonly windowed?: boolean }
export const inputSchema = ({ properties = {}, optional = [], paged = false, filter = {}, windowed = false }: InputShape = {}): Schema =>
  object({ ...properties, ...BASE_INPUT, ...(paged ? { page: pageSchema(filter) } : {}), ...(windowed ? { window: WINDOW } : {}) }, ['deadlineMs', 'page', ...optional]);

/** A result for one kind of data: one closed alternative per group of statuses. */
export function outputSchema(data: Schema, paged = false): Schema {
  const base = { v: { const: 1 }, requestId: REQUEST_ID, evidenceRefs: list(REF, LIMITS.evidence), observedAt: UTC, warnings: list(CODE, LIMITS.warnings, { uniqueItems: true }), auditId: REF };
  const error = (codes: readonly ErrorCode[]): Schema => object({ code: oneOf(...codes), retryable: { type: 'boolean' }, retryAfterMs: int(0, 86_400_000) }, ['retryAfterMs']);
  const next = paged ? { next: CURSOR } : {};
  return {
    oneOf: [
      object({ ...base, status: { const: 'ok' }, data, ...next }, ['next']),
      object({ ...base, status: { const: 'partial' }, data, ...next, error: error(CODES_FOR_STATUS.partial) }, ['next']),
      object({ ...base, status: { const: 'pending' }, data: JOB }),
      ...(['denied', 'unavailable', 'failed'] as const).map((status) => object({ ...base, status: { const: status }, error: error(CODES_FOR_STATUS[status]) })),
      object({ ...base, status: { const: 'unknown' }, data: JOB, error: error(CODES_FOR_STATUS.unknown) }, ['data']),
    ],
  };
}
