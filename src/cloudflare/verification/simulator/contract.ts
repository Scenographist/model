/**
 * The seam between the connector and the provider. An adapter hands over one
 * typed request; the provider answers with a status, headers and body text.
 *
 * This is a simulator. It opens no socket, and it has no URL to fall back to.
 * Envelopes follow Cloudflare's public v4 shapes, but every value is made up.
 */
export const SIMULATOR_VERSION = 'sceno.model.cf-simulator/v1';

export type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
export type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json };
export interface TypedRequest {
  /** The registry operation that this call serves. */
  readonly operationId: string;
  readonly method: Method;
  /** Below /client/v4, such as `/accounts/<id>/workers/scripts`. No host, query or fragment. */
  readonly path: string;
  readonly query?: Readonly<Record<string, string | number>>;
  readonly body?: Json;
}
export interface SendContext {
  /** From the credential resolver, at the last moment before sending. */
  readonly credential: { readonly ref: string; readonly secret: string };
  readonly requestId: string;
  readonly signal?: AbortSignal;
  /** Milliseconds until the caller stops waiting. 30 000 when left out. */
  readonly timeoutMs?: number;
}
export interface ProviderResponse {
  readonly status: number;
  /** Lower-case names. */
  readonly headers: Readonly<Record<string, string>>;
  /** Text as it came. Parsing it, and refusing what does not parse, is the adapter's work. */
  readonly body: string;
}
export interface Transport { send(request: TypedRequest, context: SendContext): Promise<ProviderResponse> }

/** No usable answer. For a write this never says whether the provider applied it. */
export class TransportFault extends Error {
  readonly code: 'TIMEOUT' | 'CANCELLED' | 'CONNECTION_RESET';
  constructor(code: TransportFault['code']) { super(code); this.name = 'TransportFault'; this.code = code; }
}

export type Tenant = 'aurora' | 'borealis';
export type Environment = 'production' | 'preview' | 'development';
export interface Resource {
  readonly id: string;
  readonly kind: string;
  readonly tenant: Tenant;
  /** Null for what environments share, such as aurora's first account. */
  readonly environment: Environment | null;
  readonly accountId: string;
  readonly zoneId: string | null;
  /** The resource that this one lives inside, such as a version inside a Worker. */
  readonly parent: string | null;
  /** What the provider shows for it. */
  readonly data: Readonly<Record<string, Json>>;
}

/** Permission groups are candidate names: a verified mapping belongs to #73 and #75. */
export interface CredentialRecord {
  readonly ref: string;
  readonly type: 'user' | 'account';
  /** Whose it is meant to be. The simulator checks this; a real provider would not know. */
  readonly tenant: Tenant;
  readonly environment: Environment;
  readonly secret: string;
  readonly generation: number;
  readonly expiresAt: number;
  readonly revoked: boolean;
  readonly accounts: readonly string[];
  readonly zones: readonly string[];
  readonly permissions: readonly string[];
}

export interface Match { readonly operationId?: string; readonly method?: Method; /** Part of the path. */ readonly path?: string; /** Skip this many matching calls first. */ readonly after?: number; /** Hit this many calls; 1 when left out. */ readonly times?: number }
export type Fault =
  | { readonly kind: 'status'; readonly status: 400 | 401 | 403 | 404 | 409 | 429 | 500 | 502 | 503 | 504; readonly retryAfterSeconds?: number }
  /** HTTP 200 with success: false. */
  | { readonly kind: 'refused-with-200' }
  | { readonly kind: 'malformed'; readonly as: 'truncated' | 'html' | 'empty' | 'wrong-shape' }
  /** The next cursor, token or page leads back to one already read. */
  | { readonly kind: 'pagination-loop' }
  /** The first item of the page comes twice. */
  | { readonly kind: 'duplicate-item' }
  | { readonly kind: 'graphql-partial' }
  | { readonly kind: 'expired-credential' }
  | { readonly kind: 'timeout-before-effect' }
  | { readonly kind: 'timeout-after-effect' }
  /** No answer comes, and the call takes effect only `ms` after it was sent. */
  | { readonly kind: 'late-effect'; readonly ms: number }
  | { readonly kind: 'connection-reset' }
  /** The network delivers one request twice. The caller sees one answer. */
  | { readonly kind: 'duplicate-delivery' }
  /** Someone else changes a resource just before this request is handled. */
  | { readonly kind: 'drift'; readonly resourceId: string; readonly set: Readonly<Record<string, Json>> }
  /** The write shows up in reads only after this long. */
  | { readonly kind: 'delayed-consistency'; readonly ms: number }
  | { readonly kind: 'latency'; readonly ms: number }
  // Deliberate provider or adapter defects, to prove that a harness notices them.
  | { readonly kind: 'defect-cross-tenant' }
  | { readonly kind: 'defect-leak-credential' };
export interface ScriptedFault { readonly match: Match; readonly fault: Fault }

export interface Effect { readonly action: 'create' | 'update' | 'delete'; readonly kind: string; readonly resourceId: string; readonly tenant: Tenant; readonly environment: Environment | null; readonly before: string | null; readonly after: string | null }
/** Append-only, and each entry carries the digest of the one before. No body, header or secret is ever stored. */
export interface JournalEntry {
  readonly seq: number;
  readonly at: number;
  readonly type: 'attempt' | 'effect' | 'response' | 'fault' | 'no-response';
  readonly requestId: string;
  readonly operationId: string;
  readonly method: Method;
  readonly path: string;
  /** Names of query fields, with a digest of query and body. */
  readonly queryFields: readonly string[];
  readonly inputDigest: string;
  readonly credentialRef: string;
  /** True when this call can change provider state. A POST can be a read. */
  readonly mutating: boolean;
  /** Null when the simulator was given no list of operations. */
  readonly registered: boolean | null;
  readonly accountId: string | null;
  readonly zoneId: string | null;
  /** Of the resource that the path names, when it names one. */
  readonly tenant: Tenant | null;
  readonly environment: Environment | null;
  readonly status: number | null;
  readonly fault: string | null;
  readonly effect: Effect | null;
  readonly previous: string;
  readonly digest: string;
}
