// Puts one deployment together. Every part belongs to one project, and nothing
// here has a default that another deployment could share.
import type { Clock } from '../../../core/clock.ts';
import { digestJson } from '../../../core/digest.ts';
import type { JsonObject } from '../../../core/json-schema.ts';
import { Refusal } from '../../../core/refusal.ts';
import { type BrokerPort, type Envelope, readEnvelope, requestIdOf, SessionIssuer, type TrustedSession } from '../boundary/port.ts';
import { type Catalog, checkResult, type ErrorCode, type OperationSpec, type ResolvedCall, resolveCall, type Result, type Status } from '../catalog/runtime.ts';
import { type AuditIntent, BoundedTransport, type ResolvedScope, type TransportOptions, type Wire } from '../transport/index.ts';
import { type Activation, isActivation } from './activation.ts';
import type { Installation } from './installation.ts';
import { isCatalogOf } from './release.ts';
import { activationOf } from './wires.ts';

export type WireSource = { readonly kind: 'simulated'; readonly wire: Wire } | { readonly kind: 'provider'; readonly wire: Wire; readonly activation: Activation };
/** `refused` is there when nothing was or will be sent. */
export interface DeploymentIntent extends AuditIntent { readonly refused?: ErrorCode }
export interface DeploymentPorts extends Pick<TransportOptions, 'templates' | 'credentials' | 'refs' | 'supply' | 'writes' | 'random' | 'newId'> {
  readonly audit: { begin(intent: DeploymentIntent): void | Promise<void>; end: TransportOptions['audit']['end'] };
  readonly clock: Clock;
  readonly catalog: Catalog;
  readonly source: WireSource;
  /** The policy engine (#83) with the handles of #75. Null says no, and the caller does not learn why. */
  readonly authorize: (session: TrustedSession, spec: OperationSpec, input: ResolvedCall['input']) => ResolvedScope | null | Promise<ResolvedScope | null>;
}
const CACHE_MOST = 500;
/** The policy engine and one audit record have to answer in this time. The deadline of the request itself starts after that. */
const PART_MS = 5000;
/** Stands in when no random id could be made. Then nothing is sent either. */
const NO_RECORD = 'ref_no-audit-record-0000';

/** A copy of what counts, or null if it is about anything else than this very session. A policy engine that mixes up two of them stops here. */
function scopeFor(given: ResolvedScope | null, session: TrustedSession): ResolvedScope | null {
  if (typeof given !== 'object' || given === null || typeof given.values !== 'object' || given.values === null) return null;
  const { tenant, subject, environment, credentialRef, credentialGeneration, policyRevision } = given, values = Object.entries(given.values).filter(([, v]) => v !== undefined);
  if (tenant !== session.project || environment !== session.environment || subject !== session.subject || policyRevision !== session.policyRevision || credentialGeneration !== session.credentialGeneration) return null;
  if (typeof credentialRef !== 'string' || !values.every(([, v]) => typeof v === 'string')) return null;
  return Object.freeze({ tenant, subject, environment, credentialRef, credentialGeneration, policyRevision, values: Object.freeze(Object.fromEntries(values)) });
}
const digestOf = (v: unknown): string => { try { return digestJson(v); } catch { return digestJson(null); } };

export class Deployment implements BrokerPort {
  readonly #installation: Installation;
  readonly #epoch: number;
  readonly #cacheMs: number;
  readonly #ports: DeploymentPorts;
  readonly #transport: BoundedTransport;
  readonly #cache = new Map<string, { readonly until: number; readonly writes: number; readonly result: Result }>();
  readonly #sessionOf = new WeakMap<ResolvedScope, TrustedSession>();
  /** Calls whose package was replaced before their record was finished. */
  readonly #withdrawn = new Set<string>();
  /** Stays with the host. Another deployment does not know its sessions. */
  readonly sessions: SessionIssuer;
  /** What an adapter gets: it can call, and cannot make a session. */
  readonly port: { readonly call: Deployment['call'] };

  constructor(installation: Installation, ports: DeploymentPorts) {
    const active = installation.active;
    if (!active) throw new Refusal('NOT_INSTALLED', 'nothing is installed');
    const { release, configuration, epoch } = active, { catalog, source } = ports;
    if (catalog.reviewedDigest === null) throw new Refusal('NOT_READY', 'the catalogue was not compiled with review records');
    if (!isCatalogOf(release.manifest, catalog)) throw new Refusal('NOT_READY', 'the catalogue is not the one of the package');
    if (source.kind === 'provider' && !(isActivation(source.activation) && source.activation.releaseDigest === release.digest && source.activation.configurationDigest === digestJson(configuration))) throw new Refusal('NOT_ACTIVATED', 'this package and configuration may not reach a provider');
    if (source.kind !== 'provider' && source.kind !== 'simulated') throw new Refusal('NOT_ACTIVATED', 'the source must be simulated or activated');
    // A client that can reach the provider knows its own activation, whatever the source is called.
    const made = activationOf(source.wire);
    if (source.kind === 'provider' ? made === null || source.activation !== made : made !== null) throw new Refusal('NOT_ACTIVATED', 'the client was made for another package or configuration');
    this.#installation = installation; this.#epoch = epoch; this.#cacheMs = configuration.cacheMs; this.#ports = ports;
    this.sessions = new SessionIssuer(ports.clock);
    this.port = Object.freeze({ call: (e: Envelope, s: TrustedSession, signal: AbortSignal) => this.call(e, s, signal) });
    const current = (): boolean => installation.isCurrent(epoch), { wire } = source, { writes } = ports;
    this.#transport = new BoundedTransport({
      ...ports, concurrency: configuration.concurrency, limits: installation.limits,
      // Asked again as late as possible: a package or a session can end while a call waits.
      wire: { send: (r, c) => { if (!current()) throw new Refusal('REPLACED', 'another package is running'); return wire.send(r, c); } },
      credentials: { lease: async (scope, operation) => { if (!this.#stands(scope)) return null; const lease = await ports.credentials.lease(scope, operation); return this.#stands(scope) ? lease : null; } },
      ...(writes ? { writes: { claim: async (scope, o, r, d) => this.#stands(scope) && (await writes.claim(scope, o, r, d)) === true && this.#stands(scope) } } : {}),
      audit: {
        begin: (intent) => ports.audit.begin(intent),
        // The record says what the caller is told. This is never a write: a write holds the package in place.
        end: (auditId, outcome) => {
          if (current()) return ports.audit.end(auditId, outcome);
          this.#withdrawn.add(auditId);
          return ports.audit.end(auditId, Object.freeze({ ...outcome, status: 'denied', code: 'DENIED', resultDigest: null }));
        },
      },
    });
  }

  /** Rejects only for an envelope without a request id, since nothing could be answered. Everything else has a result. */
  async call(envelope: Envelope, session: TrustedSession, signal: AbortSignal): Promise<Result> {
    const requestId = requestIdOf(envelope) ?? readEnvelope(envelope).requestId;
    let inputDigest = digestJson(null), call: ResolvedCall;
    const refuse = (known: boolean, operation: string | null, status: 'denied' | 'unavailable', code: ErrorCode, warnings: readonly string[] = []): Promise<Result> => this.#refuse(requestId, known ? session : null, operation, inputDigest, status, code, warnings);
    if (!this.#knows(session)) { inputDigest = digestOf(envelope.input); return refuse(false, null, 'denied', 'DENIED'); }
    if (!(signal instanceof AbortSignal)) return refuse(true, null, 'denied', 'INVALID');
    try { const { tool, input } = readEnvelope(envelope); inputDigest = digestOf(input); call = resolveCall(this.#ports.catalog, tool, input); } catch (e) {
      return refuse(true, null, 'denied', e instanceof Refusal && e.code === 'INVALID' ? 'INVALID' : 'DENIED');
    }
    return this.#run(call, requestId, session, signal, inputDigest);
  }

  async #run(call: ResolvedCall, requestId: string, session: TrustedSession, signal: AbortSignal, inputDigest: string): Promise<Result> {
    const { spec, operation } = call, input = call.input as JsonObject, { clock } = this.#ports;
    const refuse = (status: 'denied' | 'unavailable', code: ErrorCode, warnings: readonly string[] = []): Promise<Result> => this.#refuse(requestId, session, operation, inputDigest, status, code, warnings);
    const asked = await this.#within(async () => this.#ports.authorize(session, spec, call.input), signal);
    if (asked === 'cancelled') return refuse('unavailable', 'UNAVAILABLE', ['cancelled']);
    if (asked === 'timeout') return refuse('unavailable', 'TIMEOUT');
    let scope: ResolvedScope | null = null;
    try { scope = asked === 'failed' ? null : scopeFor(asked.value, session); } catch { /* the same as no */ }
    if (!scope || !this.#knows(session)) return refuse('denied', 'DENIED');
    if (spec.provider.kind === 'local' || spec.provider.kind === 'journal') return refuse('unavailable', 'UNAVAILABLE');
    this.#sessionOf.set(scope, session);

    const { requestId: _r, deadlineMs: _d, ...rest } = input;
    const cacheable = this.#cacheMs > 0 && spec.effect === 'read' && spec.risk[session.environment] === 'R';
    const key = digestJson({ operation, scope, rest }), now = clock.now(), writes = this.#installation.quietSince, hit = cacheable ? this.#cache.get(key) : undefined;
    if (hit && hit.until > now && hit.writes === writes && !signal.aborted) {
      // A credential that was taken back also takes back what was read with it.
      const { credentials } = this.#ports, held = scope, lease = await this.#within(async () => credentials.lease(held, operation), signal);
      if (typeof lease === 'string' || lease.value?.ref !== scope.credentialRef || !this.#stands(scope)) return refuse('denied', 'DENIED');
      const auditId = this.#auditId(), result = { ...hit.result, requestId, auditId, warnings: [...new Set([...hit.result.warnings, 'cached'])].sort() };
      return (await this.#record(auditId, requestId, session, operation, inputDigest, 'ok', null, true, digestJson(hit.result.data))) ? result : this.#answer(requestId, auditId, 'unavailable', 'UNAVAILABLE', ['audit-unavailable']);
    }
    // While a permitted write is under way no other package can take over. One with an unknown outcome holds it until it is reconciled.
    const end = spec.effect === 'write' || spec.effect === 'delete' ? this.#installation.startWrite() : null;
    let raw: Result | null = null, unknown = true;
    try {
      const result = await this.#send(call, requestId, session, signal, inputDigest, scope, (r) => { raw = r; });
      unknown = result.status === 'unknown';
      // An answer from around a write may be from before it.
      if (cacheable && result.status === 'ok' && writes !== null && writes === this.#installation.quietSince) {
        for (const [k, e] of this.#cache) if (e.until <= now || this.#cache.size >= CACHE_MOST) this.#cache.delete(k); else break;
        this.#cache.delete(key);
        this.#cache.set(key, { until: now + this.#cacheMs, writes, result });
      }
      return result;
    } finally { end?.(unknown ? (raw as Result | null)?.auditId ?? requestId : null); }
  }

  async #send(call: ResolvedCall, requestId: string, session: TrustedSession, signal: AbortSignal, inputDigest: string, scope: ResolvedScope, seen: (r: Result) => void): Promise<Result> {
    const { spec, operation } = call;
    let raw: Result;
    // It throws only before anything is recorded or sent.
    try { raw = await this.#transport.request(operation, scope, call.input as JsonObject, signal); } catch (e) { return this.#refuse(requestId, session, operation, inputDigest, 'denied', e instanceof Refusal && e.code === 'INVALID' ? 'INVALID' : 'DENIED', []); }
    seen(raw);
    if (this.#withdrawn.delete(raw.auditId)) return this.#answer(requestId, raw.auditId, 'denied', 'DENIED');
    try { return checkResult(call, raw); } catch {
      // The record of the request says what was sent. A second one says that its answer was not given.
      const read = spec.effect === 'read', auditId = this.#auditId(), [status, code] = read ? ['failed', 'PROVIDER'] as const : ['unknown', 'UNKNOWN'] as const;
      return this.#answer(requestId, auditId, status, code, (await this.#record(auditId, requestId, session, operation, inputDigest, status, code, true)) ? [] : ['audit-unavailable']);
    }
  }

  /** An upgrade or a rollback ends everything that was opened before it. */
  #knows(session: TrustedSession): boolean {
    return this.#installation.isCurrent(this.#epoch) && this.sessions.holds(session) && session.project === this.#installation.project && session.environment === this.#installation.active!.configuration.environment;
  }
  #stands(scope: ResolvedScope): boolean { const session = this.#sessionOf.get(scope); return session !== undefined && this.#knows(session); }
  /** Runs one part of the host with a limit. It never repeats the text of an error. */
  #within<T>(work: () => Promise<T>, signal: AbortSignal | null): Promise<{ readonly value: T } | 'timeout' | 'cancelled' | 'failed'> {
    return new Promise((resolve) => {
      const end = (v: { readonly value: T } | 'timeout' | 'cancelled' | 'failed'): void => { cancel(); signal?.removeEventListener('abort', aborted); resolve(v); };
      const aborted = (): void => { end('cancelled'); };
      const cancel = this.#ports.clock.after(PART_MS, () => { end('timeout'); });
      if (signal?.aborted) return end('cancelled');
      signal?.addEventListener('abort', aborted, { once: true });
      work().then((value) => { end({ value }); }, () => { end('failed'); });
    });
  }
  #auditId(): string { try { const id = `ref_${this.#ports.newId()}`; return /^ref_[A-Za-z0-9_-]{16,64}$/.test(id) ? id : NO_RECORD; } catch { return NO_RECORD; } }
  #answer(requestId: string, auditId: string, status: Status, code: ErrorCode, warnings: readonly string[] = []): Result {
    return { v: 1, requestId, status, evidenceRefs: [], observedAt: new Date(this.#ports.clock.now()).toISOString(), warnings, auditId, error: { code, retryable: false } } as Result;
  }
  /** Denials are in the same trail as calls, with no attempt. */
  async #refuse(requestId: string, session: TrustedSession | null, operation: string | null, inputDigest: string, status: 'denied' | 'unavailable', code: ErrorCode, warnings: readonly string[]): Promise<Result> {
    const auditId = this.#auditId();
    return (await this.#record(auditId, requestId, session, operation ?? 'unknown', inputDigest, status, code, false)) ? this.#answer(requestId, auditId, status, code, warnings) : this.#answer(requestId, auditId, 'unavailable', 'UNAVAILABLE', ['audit-unavailable']);
  }
  async #record(auditId: string, requestId: string, session: TrustedSession | null, operation: string, inputDigest: string, status: Status, code: ErrorCode | null, answered: boolean, resultDigest: string | null = null): Promise<boolean> {
    if (auditId === NO_RECORD) return false;
    const at = this.#ports.clock.now(), { project, active } = this.#installation, { audit } = this.#ports;
    const intent = Object.freeze({ auditId, operation, requestId, tenant: project, subject: session?.subject ?? 'unknown', environment: active!.configuration.environment, policyRevision: session?.policyRevision ?? 'unknown', inputDigest, at, ...(answered || code === null ? {} : { refused: code }) });
    const parts = [async () => audit.begin(intent), async () => audit.end(auditId, Object.freeze({ status, code, attempts: [], resultDigest, at }))];
    for (const part of parts) if (typeof (await this.#within(part, null)) === 'string') return false;
    return true;
  }
}
