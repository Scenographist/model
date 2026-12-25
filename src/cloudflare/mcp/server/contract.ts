/**
 * The shared request and result shapes from issue #62, and the ports this
 * server needs from other issues: the broker (#72), the operation registry
 * (#73), sessions (#75), policy (#83) and audit (#84). The types are written
 * here first so that work can start; each port is small enough to adapt.
 */
import type { Schema } from '../../../core/json-schema.ts';

/** L local, R read, S sensitive read, D isolated development write, H human approval, X destructive. */
export const RISKS = ['L', 'R', 'S', 'D', 'H', 'X'] as const;
export type Risk = (typeof RISKS)[number];
export const riskRank = (r: Risk): number => RISKS.indexOf(r);
export const hasEffect = (r: Risk): boolean => r === 'D' || r === 'H' || r === 'X';

export const STATUSES = ['ok', 'partial', 'denied', 'unavailable', 'failed', 'pending', 'unknown'] as const;
export type Status = (typeof STATUSES)[number];
export const ERROR_CODES = ['INVALID', 'DENIED', 'UNAVAILABLE', 'STALE', 'THROTTLED', 'TIMEOUT', 'PROVIDER', 'PARTIAL', 'UNKNOWN'] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];
/** Each code belongs to one status, as in the catalogue of #73. */
export const STATUS_OF: Readonly<Record<ErrorCode, Status>> = Object.freeze({
  INVALID: 'denied', DENIED: 'denied', STALE: 'denied', UNAVAILABLE: 'unavailable', THROTTLED: 'unavailable', TIMEOUT: 'unavailable', PROVIDER: 'failed', PARTIAL: 'partial', UNKNOWN: 'unknown',
});

export interface ToolError { readonly code: ErrorCode; readonly retryable: boolean; readonly retryAfterMs?: number }
export interface Result {
  readonly v: 1;
  readonly requestId: string;
  readonly status: Status;
  readonly data?: unknown;
  readonly evidenceRefs: readonly string[];
  readonly observedAt: string;
  readonly next?: string;
  readonly warnings: readonly string[];
  readonly auditId: string;
  readonly error?: ToolError;
}

// Shapes on the wire. They equal those of #73 (`primitives.ts` at cf/catalog 06ca14b) and give way to them once that is on main.
type Properties = Readonly<Record<string, Schema>>;
export const text = (pattern: string, maxLength: number): Schema => ({ type: 'string', maxLength, pattern });
export const REF = text('^ref_[A-Za-z0-9_-]{16,64}$', 68);
export const CURSOR = text('^cur_[A-Za-z0-9_-]{16,64}$', 68);
export const REQUEST_ID = text('^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$', 36);
export const UTC = text('^20[0-9]{2}-[01][0-9]-[0-3][0-9]T[0-2][0-9]:[0-5][0-9]:[0-5][0-9]\\.[0-9]{3}Z$', 24);
export const DIGEST = text('^[0-9a-f]{64}$', 64);
export const ALIAS = text('^[A-Za-z0-9][A-Za-z0-9._ -]*$', 63);
/** A short word for machines. Never free text from a provider. */
export const CODE = text('^[a-z][a-z0-9-]*$', 48);
export const int = (minimum: number, maximum: number): Schema => ({ type: 'integer', minimum, maximum });
export const list = (items: Schema, maxItems: number, extra: Schema = {}): Schema => ({ type: 'array', maxItems, items, ...extra });
export const oneOf = (...values: readonly string[]): Schema => ({ enum: values });
/** A closed object. Everything is required unless listed as optional. */
export const object = (properties: Properties, optional: readonly string[] = []): Schema => ({ type: 'object', additionalProperties: false, required: Object.keys(properties).filter((k) => !optional.includes(k)).sort(), properties });
export const JOB_STATES = ['queued', 'reserved', 'sent', 'verifying', 'done', 'failed', 'unknown', 'cancelled'] as const;
export const JOB = object({ ref: REF, state: oneOf(...JOB_STATES), progress: int(0, 100), retryAfterMs: int(0, 86_400_000), receiptRef: REF }, ['progress', 'retryAfterMs', 'receiptRef']);
export const MAX_EVIDENCE = 50, MAX_WARNINGS = 20;
/** Stands in when a request had no readable id. */
export const NO_REQUEST = '00000000-0000-4000-8000-000000000000';

/** A closed input with the base fields of #62, plus the fields of one operation. */
export const inputSchema = (o: { properties?: Properties; optional?: readonly string[]; paged?: boolean; filter?: Properties; windowed?: boolean } = {}): Schema => object({
  ...o.properties, v: { const: 1 }, requestId: REQUEST_ID, target: REF, deadlineMs: int(100, 30_000),
  ...(o.paged ? { page: object({ limit: int(1, 100), cursor: CURSOR, ...(o.filter ? { filter: object(o.filter, Object.keys(o.filter)) } : {}) }, ['limit', 'cursor', 'filter']) } : {}),
  ...(o.windowed ? { window: object({ from: UTC, to: UTC }) } : {}),
}, ['deadlineMs', 'page', ...(o.optional ?? [])]);

/** The whole result for one kind of data: one closed alternative for each group of statuses. */
export function outputSchema(data: Schema, paged = false): Schema {
  const base = { v: { const: 1 }, requestId: REQUEST_ID, evidenceRefs: list(REF, MAX_EVIDENCE), observedAt: UTC, warnings: list(CODE, MAX_WARNINGS, { uniqueItems: true }), auditId: REF };
  const error = (status: Status): Schema => object({ code: oneOf(...ERROR_CODES.filter((c) => STATUS_OF[c] === status)), retryable: { type: 'boolean' }, retryAfterMs: int(0, 86_400_000) }, ['retryAfterMs']);
  const next: Properties = paged ? { next: CURSOR } : {};
  return { oneOf: [
    object({ ...base, status: { const: 'ok' }, data, ...next }, ['next']),
    object({ ...base, status: { const: 'partial' }, data, ...next, error: error('partial') }, ['next']),
    object({ ...base, status: { const: 'pending' }, data: JOB }),
    ...(['denied', 'unavailable', 'failed'] as const).map((s) => object({ ...base, status: { const: s }, error: error(s) })),
    object({ ...base, status: { const: 'unknown' }, data: JOB, error: error('unknown') }, ['data']),
  ] };
}

/** One reviewed variant of a tool. #73 owns the real list; `fromCatalog` reads it. */
export interface Variant {
  /** The value of the discriminator, or `default`. */
  readonly name: string;
  readonly description: string;
  /** In the environment of this session. */
  readonly risk: Risk;
  /** The whole closed request and result, base fields included. */
  readonly input: Schema;
  readonly output: Schema;
  readonly windowHours: number | null;
  readonly deadlineMs: number;
}
export interface Operation { readonly name: string; /** The input field that selects the variant, or null for a single one. */ readonly discriminator: string | null; readonly variants: readonly Variant[] }

/** Made by the host. Nothing in it comes from a tool argument. The fields are those of #72. */
export interface TrustedSession {
  readonly subject: string;
  readonly project: string;
  readonly environment: 'development' | 'preview' | 'production';
  readonly policyRevision: string;
  readonly credentialGeneration: number;
  /** Milliseconds since the epoch. */
  readonly expiresAt: number;
}
export interface SessionPort {
  /** The same object as long as the session lives. null once it is revoked. */
  current(): TrustedSession | null;
  /** Calls back when the session is revoked. Returns a function that stops it. */
  onChange?(fn: () => void): () => void;
}

export type Decision = { readonly effect: 'allow' | 'deny' | 'needs-approval'; /** For the audit record only. */ readonly reason: string };
/** The exact action that is asked for. */
export interface Action { readonly tool: string; readonly variant: string; readonly risk: Risk; readonly target: string; /** Every other handle in the input, such as a plan. Policy must refuse one of another project. */ readonly refs: readonly string[]; readonly inputDigest: string }
export interface PolicyPort {
  /** Changes with every grant, scope or revocation. */
  epoch(session: TrustedSession): string;
  /** Whether the tool, or one variant of it, may be named to this session at all. */
  offers(session: TrustedSession, tool: string, variant?: string): boolean;
  /** The full decision for one call. Asked again every time. */
  authorize(session: TrustedSession, action: Action): Decision | Promise<Decision>;
  /** Calls back after a change. Returns a function that stops it. */
  onChange?(fn: () => void): () => void;
}

/** What a project may use in all, over every connection of all its agents. */
export interface BudgetPort {
  /** Counts one call. Null, or how many milliseconds to wait when none is left. */
  take(session: TrustedSession): number | null;
  /** Takes a place for one call to the provider. Null when all are taken. The function gives it back. */
  hold(session: TrustedSession): (() => void) | null;
}

export interface Envelope { readonly tool: string; readonly input: Readonly<Record<string, unknown>> }
/** The port of #72. The broker decides again and keeps its own record. */
export interface BrokerPort { call(envelope: Envelope, session: TrustedSession, signal: AbortSignal): Promise<Result> }

export interface DecisionRecord {
  readonly requestId: string;
  readonly subject: string;
  readonly project: string;
  readonly environment: string;
  /** Registered names, or `unregistered`. Text from the caller is never stored. */
  readonly tool: string;
  readonly variant: string;
  readonly risk: Risk | null;
  /** Digests only. The target handle and the input stay out of the record. */
  readonly targetDigest: string | null;
  readonly inputDigest: string;
  readonly policyEpoch: string;
  readonly effect: Decision['effect'];
  readonly reason: string;
  readonly at: string;
}
export interface OutcomeRecord { readonly status: Status; readonly code: ErrorCode | null; readonly resultDigest: string; readonly brokerAuditId: string | null; readonly durationMs: number; readonly redactions: number }
export interface AuditPort {
  /** Stores the decision before anything is sent and returns its reference. */
  decide(record: DecisionRecord): string | Promise<string>;
  finish(auditId: string, outcome: OutcomeRecord): void | Promise<void>;
}

/** Runs operations that change something. #100 supplies it. Without it, such calls are unavailable. */
export interface EffectPort {
  submit(envelope: Envelope, action: Action, session: TrustedSession, auditId: string): Promise<Result>;
}
