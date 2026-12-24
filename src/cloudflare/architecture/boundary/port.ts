// The one way into the connector. Every adapter calls a BrokerPort, and none
// of them holds a credential, an address or a provider client.
import { isPlainObject, type JsonObject } from '../../../core/json-schema.ts';
import { Refusal } from '../../../core/refusal.ts';
import type { Clock } from '../../../core/clock.ts';

export interface Envelope {
  /** A name from the operation catalogue (#73). */
  readonly tool: string;
  /** The closed request of that tool. It holds at least v, requestId and target. */
  readonly input: JsonObject;
}

/** What every result has. The catalogue (#73) defines the complete, closed shape. */
export interface BrokerResult {
  readonly v: 1;
  readonly requestId: string;
  readonly status: 'ok' | 'partial' | 'denied' | 'unavailable' | 'failed' | 'pending' | 'unknown';
  readonly data?: unknown;
  readonly evidenceRefs: readonly string[];
  readonly observedAt: string;
  readonly next?: string;
  readonly warnings: readonly string[];
  readonly auditId: string;
  readonly error?: { readonly code: string; readonly retryable: boolean; readonly retryAfterMs?: number };
}

export interface BrokerPort {
  /**
   * Resolves with a result, also when it is denied or not valid. Rejects with a
   * Refusal `INVALID` only when there is no request id to answer.
   */
  call(envelope: Envelope, session: TrustedSession, signal: AbortSignal): Promise<BrokerResult>;
}

/** Who is asking. It comes from the host's authentication, never from a model or a request. */
export interface SessionFacts {
  readonly subject: string;
  readonly project: string;
  readonly environment: 'development' | 'preview' | 'production';
  readonly policyRevision: string;
  /** Goes up when the credentials change, so that old continuations stop working. */
  readonly credentialGeneration: number;
  readonly expiresAt: number;
}
declare const trusted: unique symbol;
export type TrustedSession = SessionFacts & { readonly [trusted]: true };

/**
 * Issues sessions, and knows only its own. Each deployment has one, so that a
 * session of one project means nothing to another. The host keeps `issue`; the
 * broker is given `holds`.
 */
export class SessionIssuer {
  readonly #issued = new WeakSet<object>();
  readonly #clock: Clock;
  constructor(clock: Clock) { this.#clock = clock; }

  issue(facts: SessionFacts): TrustedSession {
    if (!isPlainObject(facts)) throw new Refusal('INVALID_SESSION', 'the facts of a session are not valid');
    const { subject, project, environment, policyRevision, credentialGeneration, expiresAt } = facts;
    const words = [subject, project, policyRevision].every((s) => typeof s === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(s));
    if (!words || !['development', 'preview', 'production'].includes(environment) || !Number.isSafeInteger(credentialGeneration) || credentialGeneration < 0 || !Number.isSafeInteger(expiresAt)) throw new Refusal('INVALID_SESSION', 'the facts of a session are not valid');
    const session = Object.freeze({ subject, project, environment, policyRevision, credentialGeneration, expiresAt }) as TrustedSession;
    this.#issued.add(session);
    return session;
  }

  /** True for a session that this issuer made and that has not expired. */
  readonly holds = (session: unknown): session is TrustedSession =>
    typeof session === 'object' && session !== null && this.#issued.has(session) && (session as SessionFacts).expiresAt > this.#clock.now();
}

const REQUEST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** The request id of an envelope, if it has one that can be answered. */
export function requestIdOf(envelope: unknown): string | null {
  try {
    const input = isPlainObject(envelope) ? envelope['input'] : null;
    const id = isPlainObject(input) ? input['requestId'] : null;
    return typeof id === 'string' && REQUEST_ID.test(id) ? id : null;
  } catch { return null; }
}

/** A private copy of the envelope, or a Refusal that repeats nothing of it. */
export function readEnvelope(envelope: unknown): Envelope & { readonly requestId: string } {
  if (!isPlainObject(envelope) || Object.keys(envelope).sort().join() !== 'input,tool' || typeof envelope['tool'] !== 'string' || !isPlainObject(envelope['input'])) throw new Refusal('INVALID', 'an envelope holds a tool and an input, and nothing else');
  let input: JsonObject;
  try { input = structuredClone(envelope['input']) as JsonObject; } catch { throw new Refusal('INVALID', 'the input must be plain data'); }
  const requestId = input['requestId'];
  if (typeof requestId !== 'string' || !REQUEST_ID.test(requestId)) throw new Refusal('INVALID', 'the input needs a request id: a UUID in lower case');
  return { tool: envelope['tool'], input, requestId };
}
