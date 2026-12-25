// The one shape an audit record can have. It is built from an allowlist: a value
// that does not fit its field is dropped and counted, never stored in part.
import { digestJson } from '../../../core/digest.ts';
import type { Schema } from '../../../core/json-schema.ts';
import { CODE, DIGEST, object, oneOf, REF, UTC } from '../../architecture/catalog/index.ts';
import { DENIALS } from '../policy/index.ts';
import { REFUSALS } from '../profile/index.ts';

export const RECORD_SCHEMA = 'sceno.cloudflare.audit-record/v1';

export const EVENTS = ['decided', 'reserved', 'started', 'accepted', 'succeeded', 'failed', 'unknown', 'readback', 'reconciled', 'recovered'] as const;
export type AuditEvent = (typeof EVENTS)[number];
export const DECISIONS = ['deny', 'needsGrant', 'read', 'approved', 'duplicate'] as const;
export type AuditDecision = (typeof DECISIONS)[number];
export type Outcome = 'applied' | 'not-applied';

/** Reasons that come from the ledger itself. */
export const LEDGER_REASONS = {
  AUDIT_UNAVAILABLE: 'the audit journal cannot be written, so nothing may run',
  JOURNAL_DAMAGED: 'the journal does not verify',
  JOURNAL_TRUNCATED: 'the journal lacks a record that is known to have existed',
  JOURNAL_FOREIGN: 'the journal belongs to another project or environment',
  JOURNAL_LOCKED: 'another process holds the journal',
  RECONCILE_FIRST: 'an earlier write has an unknown result, so its target must be read first',
  TARGET_BUSY: 'another write to this target is still running',
  TARGET_QUIET: 'an earlier write to this target got no answer and may still land, so nothing else is sent to it yet',
  DUPLICATE_REQUEST: 'this request was already made',
  IDEMPOTENCY_CONFLICT: 'this request id was used for a different action',
  ILLEGAL_TRANSITION: 'the record is not in a state that allows this',
  RETENTION: 'records of this age must be kept',
  EXPORT_DENIED: 'this session may not export the audit record',
  RESOLUTION_INVALID: 'the resolution breaks its contract or does not fit the record',
  NOT_SENT: 'the write was reserved and never sent',
  RESTART: 'the broker stopped while the write was running',
  NO_ANSWER: 'no usable answer came back',
  ACCEPTED_UNSEEN: 'the provider took the write, and the target does not show it yet',
  PROVIDER_REFUSED: 'the provider refused the write',
  READ_FAILED: 'the read failed',
  TORN_TAIL: 'an unfinished line at the end of the journal was dropped',
  RETIRED: 'records past their retention were dropped, up to the place that the digest names',
  OTHER: 'a reason outside the known set was dropped',
} as const;
export type LedgerReason = keyof typeof LEDGER_REASONS;
const REASONS: ReadonlySet<string> = new Set([...Object.keys(LEDGER_REASONS), ...Object.keys(DENIALS), ...Object.keys(REFUSALS)]);

const NONE: ReadonlySet<string> = new Set();
const REASON_FORM = /^[A-Z][A-Z_]{0,39}$/;
const nullable = (s: Schema): Schema => ({ oneOf: [s, { type: 'null' }] });
const text = (pattern: string, maxLength: number): Schema => ({ type: 'string', pattern, maxLength });
const count = (maximum: number): Schema => ({ type: 'integer', minimum: 0, maximum });

/** Every field that can hold something other than a fixed word, with the only form it may take. */
const FIELDS = {
  actor: text('^(agent|person|broker):[a-z0-9]+(-[a-z0-9]+)*$', 80),
  project: text('^[a-z0-9]+(-[a-z0-9]+)*$', 64),
  environment: oneOf('development', 'preview', 'production'),
  operation: text('^([a-z][A-Za-z0-9-]*(\\.[a-z][A-Za-z0-9-]*)+/[a-z][A-Za-z0-9-]*|unregistered)$', 100),
  targetAlias: nullable(text('^[a-z0-9]+(-[a-z0-9]+)*$', 64)),
  targetKind: nullable(CODE),
  policyRevision: text('^[a-z0-9][a-z0-9.-]*$', 64),
  inputDigest: nullable(DIGEST),
  approvalRef: nullable(REF),
  nonceDigest: nullable(DIGEST),
  /** Of the plan's reference. A plan is reserved once. */
  planRefDigest: nullable(DIGEST),
  beforeDigest: nullable(DIGEST),
  afterDigest: nullable(DIGEST),
  observedDigest: nullable(DIGEST),
  resultDigest: nullable(DIGEST),
  /** A ray id and nothing wider: a wider form could hold a token. */
  providerRequestId: nullable(text('^[0-9a-f]{16}(-[A-Z]{3})?$', 20)),
  costBasis: nullable(object({ currency: text('^[A-Z]{3}$', 3), amount: text('^(0|[1-9][0-9]{0,11})(\\.[0-9]{1,6})?$', 20) })),
  rollbackRef: nullable(REF),
  receiptRef: nullable(REF),
} as const;

export const RECORD_JSON_SCHEMA: Schema = object({
  schema: { const: RECORD_SCHEMA }, seq: count(1e12), previous: DIGEST, digest: DIGEST,
  auditId: REF, predecessor: nullable(REF), event: oneOf(...EVENTS), key: nullable(DIGEST), decision: nullable(oneOf(...DECISIONS)), reason: nullable(text('^[A-Z][A-Z_]*$', 40)), outcome: nullable(oneOf('applied', 'not-applied')),
  ...FIELDS,
  timestamps: object({ recordedAt: UTC, startedAt: nullable(UTC), finishedAt: nullable(UTC) }),
  durationMs: nullable(count(1e12)), retryCount: count(1e6), redacted: count(100),
});

/** Of an export, with every record in full. */
export const EXPORT_JSON_SCHEMA: Schema = object({
  schema: { const: 'sceno.cloudflare.audit-export/v1' }, project: FIELDS.project, environment: FIELDS.environment, window: object({ from: UTC, to: UTC }), exportedAt: UTC,
  head: object({ seq: { type: 'integer', minimum: -1, maximum: 1e12 }, digest: DIGEST }), counters: object({ records: count(1e12), redactedValues: count(1e12), retiredRecords: count(1e12), unresolved: count(1e12) }),
  records: { type: 'array', items: RECORD_JSON_SCHEMA },
});

export interface AuditRecord {
  readonly schema: typeof RECORD_SCHEMA;
  readonly seq: number;
  /** Digest of the record before this one. */
  readonly previous: string;
  readonly digest: string;
  /** All records of one operation share it. */
  readonly auditId: string;
  /** The earlier operation that this one repeats or follows. */
  readonly predecessor: string | null;
  readonly event: AuditEvent;
  /** Project, environment, actor, operation and idempotency digest, in one digest. Null for what cannot be repeated. */
  readonly key: string | null;
  readonly decision: AuditDecision | null;
  readonly reason: string | null;
  readonly outcome: Outcome | null;
  readonly actor: string;
  readonly project: string;
  readonly environment: string;
  readonly operation: string;
  readonly targetAlias: string | null;
  readonly targetKind: string | null;
  readonly policyRevision: string;
  readonly inputDigest: string | null;
  readonly approvalRef: string | null;
  readonly nonceDigest: string | null;
  readonly planRefDigest: string | null;
  readonly beforeDigest: string | null;
  readonly afterDigest: string | null;
  readonly observedDigest: string | null;
  readonly resultDigest: string | null;
  readonly providerRequestId: string | null;
  readonly costBasis: { readonly currency: string; readonly amount: string } | null;
  readonly rollbackRef: string | null;
  readonly receiptRef: string | null;
  readonly timestamps: { readonly recordedAt: string; readonly startedAt: string | null; readonly finishedAt: string | null };
  readonly durationMs: number | null;
  readonly retryCount: number;
  /** How many values were dropped because they did not fit. */
  readonly redacted: number;
}

export type Facts = { -readonly [K in keyof typeof FIELDS]: AuditRecord[K] };

const fits = (schema: Schema, value: unknown): boolean => {
  const inner = (schema['oneOf'] as readonly Schema[] | undefined)?.[0] ?? schema;
  if (value === null) return schema['oneOf'] !== undefined;
  if (inner['enum']) return (inner['enum'] as readonly unknown[]).includes(value);
  if (inner['type'] === 'object') {
    const properties = inner['properties'] as Readonly<Record<string, Schema>>;
    return typeof value === 'object' && Object.keys(value).length === Object.keys(properties).length && Object.entries(properties).every(([k, s]) => Object.hasOwn(value, k) && fits(s, Reflect.get(value, k)));
  }
  return typeof value === 'string' && value.length <= (inner['maxLength'] as number) && new RegExp(inner['pattern'] as string).test(value);
};

/** Keeps what fits and counts what does not. A required field that does not fit is a bug in the caller. */
export function allowlisted(input: { readonly [K in keyof Facts]?: unknown }): { readonly facts: Facts; readonly redacted: number } {
  let redacted = 0;
  const facts = Object.fromEntries(Object.entries(FIELDS).map(([name, schema]) => {
    const value = Reflect.get(input, name) ?? null;
    if (fits(schema, value)) return [name, value !== null && typeof value === 'object' ? { ...value } : value];
    if (schema['oneOf'] === undefined) throw new TypeError(`an audit record needs a valid ${name}`);
    redacted++;
    return [name, null];
  })) as unknown as Facts;
  return { facts, redacted };
}

/** `more` holds the fixed words of a host, for example those of its planner. A word that breaks the form of the field is dropped like any other text. */
export const knownReason = (code: string | null, more: ReadonlySet<string> = NONE): { readonly reason: string | null; readonly redacted: number } => (code === null || REASONS.has(code) || (more.has(code) && REASON_FORM.test(code)) ? { reason: code, redacted: 0 } : { reason: 'OTHER', redacted: 1 });
export const recordDigest = (record: Omit<AuditRecord, 'digest'>): string => digestJson(record);
