// What the transport needs from others. None of these has a default that
// reaches a network, and there is no address anywhere: the host owns that.
import type { Clock } from '../../../core/clock.ts';
import type { JsonObject } from '../../../core/json-schema.ts';
import type { Catalog, Environment, OperationSpec, Result, ScopeValue } from '../catalog/runtime.ts';

/** One request to the provider, below /client/v4. Fits the simulator of #74. */
export interface WireRequest { readonly operationId: string; readonly method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; readonly path: string; readonly query?: Readonly<Record<string, string | number>>; readonly body?: WireJson }
export type WireJson = null | boolean | number | string | readonly WireJson[] | { readonly [key: string]: WireJson };
export interface WireContext {
  readonly credential: Credential;
  readonly requestId: string;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  /** A host must stop reading here. The transport checks the length again. */
  readonly maxBytes: number;
}
export interface WireResponse { readonly status: number; /** Lower-case names. */ readonly headers: Readonly<Record<string, string>>; readonly body: string }
/** Sends once. It must not follow a redirect or send again on its own. */
export interface Wire { send(request: WireRequest, context: WireContext): Promise<WireResponse> }

export interface Credential { readonly ref: string; readonly secret: string }

/** What the policy engine decided on (#75, #83). It never comes from the request. */
export interface ResolvedScope {
  readonly tenant: string;
  readonly subject: string;
  readonly environment: Environment;
  readonly credentialRef: string;
  readonly credentialGeneration: number;
  readonly policyRevision: string;
  /** Provider identifiers for this one call. */
  readonly values: Readonly<Partial<Record<ScopeValue, string>>>;
}

export interface AuditIntent { readonly auditId: string; readonly operation: string; readonly requestId: string; readonly tenant: string; readonly subject: string; readonly environment: Environment; readonly policyRevision: string; readonly inputDigest: string; readonly at: number }
export interface Attempt { readonly page: number; readonly try: number; readonly at: number; readonly durationMs: number; readonly outcome: string; readonly providerRequestId: string | null }
export interface AuditOutcome { readonly status: Result['status']; readonly code: string | null; readonly attempts: readonly Attempt[]; readonly resultDigest: string | null; readonly at: number }

/** Requests under way, and until when the provider wants quiet, for each credential. */
export class CredentialLimits {
  readonly active = new Map<string, number>();
  readonly quiet = new Map<string, number>();
}

export interface TransportOptions {
  readonly catalog: Catalog;
  readonly wire: Wire;
  readonly clock: Clock;
  /** Reviewed documents and bodies by id. A digest that differs from the catalogue's refuses the call. */
  readonly templates?: Readonly<Record<string, string>>;
  /** At the last moment before sending. Null when the grant or its generation is gone. */
  readonly credentials: { lease(scope: ResolvedScope, operation: string): Promise<Credential | null> };
  /**
   * Turns a provider identifier into a reference. The only place where one may go.
   * Null means that the thing is not in this scope: accounts can be shared, so a
   * list may hold rows of others. Such a row is left out. When a value has parts
   * and only some are in scope, `incomplete` makes the whole result partial.
   */
  readonly refs: { mint(scope: ResolvedScope, operation: string, field: string, value: unknown): string | readonly string[] | null | { readonly refs: readonly string[]; readonly incomplete: true } };
  /** Adds the fields that the projection lists as `supplied`, or as `beside` for a list. */
  readonly supply: { item(scope: ResolvedScope, spec: OperationSpec, projected: JsonObject): JsonObject; beside?(scope: ResolvedScope, spec: OperationSpec, items: readonly JsonObject[]): JsonObject };
  /** Durable before it returns, or before its promise resolves. If either fails or takes too long, there is no answer. */
  readonly audit: { begin(intent: AuditIntent): void | Promise<void>; end(auditId: string, outcome: AuditOutcome): void | Promise<void> };
  /** Uses up the single-use grant of a write (#84), right before it is sent. Only `true` lets it through. Without it every write is denied. */
  readonly writes?: { claim(scope: ResolvedScope, operation: string, requestId: string, inputDigest: string): boolean | Promise<boolean> };
  /** Between 0 and 1. For jitter only. */
  readonly random: () => number;
  /** 32 characters of [A-Za-z0-9_-] that cannot be guessed. */
  readonly newId: () => string;
  /** Requests that may be under way at once for one credential. */
  readonly concurrency?: number;
  /** Shared by every transport that uses the same credentials. Without it a transport only knows its own requests. */
  readonly limits?: CredentialLimits;
}

export interface TransportPort { request(operationId: string, scope: ResolvedScope, params: JsonObject, signal: AbortSignal): Promise<Result> }
