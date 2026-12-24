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
export const hasEffect = (r: Risk): boolean => r === 'D' || r === 'H' || r === 'X';

export const STATUSES = ['ok', 'partial', 'denied', 'unavailable', 'failed', 'pending', 'unknown'] as const;
export type Status = (typeof STATUSES)[number];
export const ERROR_CODES = ['INVALID', 'DENIED', 'UNAVAILABLE', 'STALE', 'THROTTLED', 'TIMEOUT', 'PROVIDER', 'PARTIAL', 'UNKNOWN'] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export interface ToolError { code: ErrorCode; retryable: boolean; retryAfterMs?: number }
export interface Result {
  v: 1;
  requestId: string;
  status: Status;
  data?: unknown;
  evidenceRefs: string[];
  observedAt: string;
  next?: string;
  warnings: string[];
  auditId: string;
  error?: ToolError;
}
/** What a broker may say. It cannot choose the request id, the audit id or a refusal. */
export type BrokerReply = Omit<Result, 'v' | 'requestId' | 'auditId' | 'status'> & { status: Exclude<Status, 'denied'> };

export const REF = '^[a-z]{2,12}_[A-Za-z0-9]{12,48}$';
export const UUID = '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
const UTC = '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d{3})?Z$';
const WARNING = '^[a-z][A-Za-z0-9:/_.-]{0,159}$';
/** Stands in when a request had no readable id. */
export const NO_REQUEST = '00000000-0000-0000-0000-000000000000';

export const ref: Schema = { type: 'string', pattern: REF, maxLength: 64 };
export const utc: Schema = { type: 'string', pattern: UTC, maxLength: 24 };
export const label = (maxLength = 64): Schema => ({ type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9 ._-]*$', maxLength });

/** A closed input with the base fields of #62, plus the fields of one operation. */
export function inputSchema(fields: Readonly<Record<string, Schema>> = {}, required: readonly string[] = [], o: { paged?: boolean; window?: boolean } = {}): Schema {
  return {
    type: 'object', additionalProperties: false, required: ['v', 'requestId', 'target', ...(o.window ? ['window'] : []), ...required],
    properties: {
      v: { const: 1 },
      requestId: { type: 'string', pattern: UUID, description: 'A new UUID for each request' },
      target: { ...ref, description: 'A handle from an earlier result. Not an account id' },
      deadlineMs: { type: 'integer', minimum: 100, maximum: 30_000 },
      ...(o.paged ? { limit: { type: 'integer', minimum: 1, maximum: 100 }, cursor: ref } : {}),
      ...(o.window ? { window: { type: 'object', additionalProperties: false, required: ['from', 'to'], properties: { from: utc, to: utc } } } : {}),
      ...fields,
    },
  };
}

export function resultSchema(data: Schema): Schema {
  return {
    type: 'object', additionalProperties: false, required: ['v', 'requestId', 'status', 'evidenceRefs', 'observedAt', 'warnings', 'auditId'],
    properties: {
      v: { const: 1 }, requestId: { type: 'string', pattern: UUID }, status: { enum: STATUSES }, data,
      evidenceRefs: { type: 'array', maxItems: 100, items: ref }, observedAt: utc, next: ref,
      warnings: { type: 'array', maxItems: 32, items: { type: 'string', pattern: WARNING } }, auditId: ref,
      error: { type: 'object', additionalProperties: false, required: ['code', 'retryable'], properties: { code: { enum: ERROR_CODES }, retryable: { type: 'boolean' }, retryAfterMs: { type: 'integer', minimum: 0, maximum: 3_600_000 } } },
    },
  };
}

/** One reviewed operation. #73 owns the real list. */
export interface Operation {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly risk: Risk;
  /** The whole closed input, base fields included. */
  readonly input: Schema;
  /** The schema of `data` alone. */
  readonly data: Schema;
}

/** Made by the launcher. Nothing in it comes from a tool argument. */
export interface TrustedSession {
  readonly id: string;
  readonly actor: string;
  readonly tenant: string;
  readonly project: string;
  readonly environment: string;
  /** Milliseconds since the epoch. */
  readonly expiresAt: number;
}
export interface SessionPort {
  /** null once the session is revoked. */
  current(): TrustedSession | null;
}

export type Decision = { readonly effect: 'allow' | 'deny' | 'needs-approval'; /** For the audit record only. */ readonly reason: string };
export interface PolicyPort {
  /** Changes with every grant, scope or revocation. */
  epoch(session: TrustedSession): string;
  /** Whether the operation may be named to this session at all. */
  offers(session: TrustedSession, op: Operation): boolean;
  /** The full decision for one call. Asked again every time. */
  authorize(session: TrustedSession, op: Operation, target: string): Decision | Promise<Decision>;
  /** Calls back after a change. Returns a function that stops it. */
  onChange?(fn: () => void): () => void;
}

export interface Envelope { readonly operation: string; readonly input: Readonly<Record<string, unknown>>; readonly auditId: string; readonly policyEpoch: string }
export interface BrokerPort {
  call(envelope: Envelope, session: TrustedSession, signal: AbortSignal): Promise<BrokerReply>;
}

export interface DecisionRecord {
  readonly requestId: string;
  readonly actor: string;
  readonly tenant: string;
  readonly project: string;
  readonly environment: string;
  /** The registered name, or `unregistered`. Text from the caller is never stored. */
  readonly operation: string;
  /** Digests only. The target handle and the input stay out of the record. */
  readonly targetDigest: string | null;
  readonly inputDigest: string;
  readonly policyEpoch: string;
  readonly effect: Decision['effect'];
  readonly reason: string;
  readonly at: string;
}
export interface OutcomeRecord { readonly status: Status; readonly code: ErrorCode | null; readonly resultDigest: string; readonly durationMs: number; readonly redactions: number }
export interface AuditPort {
  /** Stores the decision before anything is sent and returns its reference. */
  decide(record: DecisionRecord): string | Promise<string>;
  finish(auditId: string, outcome: OutcomeRecord): void | Promise<void>;
}

/** Runs operations that change something. #100 supplies it. Without it, such calls are unavailable. */
export interface EffectPort {
  submit(op: Operation, envelope: Envelope, session: TrustedSession): Promise<BrokerReply>;
}
