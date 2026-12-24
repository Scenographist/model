// What the inventory needs from prerequisites that are not published yet: the
// assigned scope (#75), the decision (#83), the transport (#82) and the audit
// record (#84). Only test doubles implement these today. Shared shapes and
// operations come from the catalogue (#73).
import type { Clock } from '../../../core/clock.ts';
import type { Environment, ErrorCode, ResourceKind, Risk } from '../../architecture/catalog/index.ts';

/** Established by the broker. Nothing in it comes from a tool argument. */
export interface TrustedSession {
  readonly subject: string;
  readonly project: string;
  readonly environment: Environment;
  readonly expiresAt: number;
}

export interface AssignedAccount {
  readonly alias: string;
  readonly accountId: string;
  /** Permission groups an operator has verified. A group missing here is not granted. */
  readonly grants: readonly string[];
}

export interface AssignedZone {
  readonly alias: string;
  readonly zoneId: string;
  readonly account: string;
  readonly grants: readonly string[];
}

export interface AssignedResource {
  readonly alias: string;
  readonly kind: ResourceKind;
  /** Alias of the account that holds it. */
  readonly account: string;
  /** Alias of the zone that holds it, for a zone resource. */
  readonly zone?: string;
  readonly providerId: string;
  /** The name the product configuration uses for it. Stated, never guessed. */
  readonly declaredAs?: string;
  /** Key or object prefixes that may be listed. None means no listing. */
  readonly prefixes?: readonly string[];
}

/** One project in one environment. A session sees nothing outside it. */
export interface AssignedScope {
  readonly project: string;
  readonly environment: Environment;
  readonly policyRevision: string;
  readonly credentialGeneration: number;
  readonly expiresAt: number;
  readonly accounts: readonly AssignedAccount[];
  readonly zones: readonly AssignedZone[];
  readonly resources: readonly AssignedResource[];
  readonly allowedOps: readonly string[];
}

export interface ScopePort {
  /** The scope as it is now, or null when the session has none. Read before every use. */
  current(session: TrustedSession): AssignedScope | null;
}

export type Decision = 'deny' | 'read' | 'needsGrant' | 'approved';

export interface PolicyPort {
  /** `resource` is a digest of the target, or of the scope for a collection. */
  authorize(session: TrustedSession, resource: string, action: { readonly operationId: string; readonly risk: Risk }, clock: Clock): Decision;
}

export interface AuditEvent {
  readonly at: string;
  readonly actor: string;
  readonly project: string;
  readonly environment: string;
  readonly operation: string;
  readonly phase: 'intent' | 'result' | 'denied';
  readonly policyRevision: string | null;
  readonly inputDigest: string;
  readonly outcome: string;
  readonly providerRequestIds: readonly string[];
  readonly calls: number;
  readonly durationMs: number;
}

export interface AuditPort {
  /** Returns the record's ref (`ref_…`), or null when it could not be stored. */
  record(event: AuditEvent): string | null;
}

/**
 * The shared codes, and two more. A resource that is not there must not look
 * like one that may not be seen. And a read that the broker itself refused must
 * not look like an answer of the provider.
 */
export type FailureCode = ErrorCode | 'NOT_FOUND' | 'NOT_SENT';

/** Every value was resolved from the assigned scope. */
export interface ResolvedScope {
  readonly accountId: string;
  readonly zoneId?: string;
  readonly path: Readonly<Record<string, string>>;
}

export type Params = Readonly<Record<string, string | number | boolean>>;

export type TransportResult =
  | {
      readonly ok: true;
      /** The provider's `result`, not yet projected. */
      readonly result: unknown;
      /** Opaque continuation, or null on the last page. */
      readonly next: string | null;
      readonly requestId: string | null;
      /** Parts of a GraphQL answer that failed although the request succeeded. */
      readonly partialErrors?: number;
      /** The list ends here although there may be more. */
      readonly incomplete?: true;
    }
  | { readonly ok: false; readonly code: FailureCode; readonly requestId: string | null };

/** One page per call. Retries, throttling and envelopes are the transport's concern. */
export interface TransportPort {
  request(operationId: string, scope: ResolvedScope, params: Params, signal: AbortSignal, next?: string): Promise<TransportResult>;
}
