// Puts one deployment together. Every part belongs to one project, and nothing
// here has a default that another deployment could share.
import type { Clock } from '../../../core/clock.ts';
import { digestJson } from '../../../core/digest.ts';
import type { JsonObject } from '../../../core/json-schema.ts';
import { Refusal } from '../../../core/refusal.ts';
import { type BrokerPort, type Envelope, readEnvelope, requestIdOf, SessionIssuer, type TrustedSession } from '../boundary/port.ts';
import { type Catalog, checkResult, type ErrorCode, type OperationSpec, type ResolvedCall, resolveCall, type Result, type Status } from '../catalog/index.ts';
import { type AuditIntent, BoundedTransport, type ResolvedScope, type TransportOptions, type Wire } from '../transport/index.ts';
import { type Activation, isActivation } from './activation.ts';
import type { Installation } from './installation.ts';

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

export class Deployment implements BrokerPort {
  readonly #installation: Installation;
  readonly #epoch: number;
  readonly #cacheMs: number;
  readonly #ports: DeploymentPorts;
  readonly #transport: BoundedTransport;
  readonly #cache = new Map<string, { readonly until: number; readonly result: Result }>();
  /** Stays with the host. Another deployment does not know its sessions. */
  readonly sessions: SessionIssuer;

  constructor(installation: Installation, ports: DeploymentPorts) {
    const active = installation.active;
    if (!active) throw new Refusal('NOT_INSTALLED', 'nothing is installed');
    const { release, configuration, epoch } = active, { catalog, source } = ports;
    if (catalog.reviewedDigest === null) throw new Refusal('NOT_READY', 'the catalogue was not compiled with review records');
    if (catalog.digest !== release.manifest.catalogDigest) throw new Refusal('NOT_READY', 'the catalogue is not the one of the package');
    if (source.kind === 'provider' && !(isActivation(source.activation) && source.activation.releaseDigest === release.digest && source.activation.configurationDigest === digestJson(configuration))) throw new Refusal('NOT_ACTIVATED', 'this package and configuration may not reach a provider');
    if (source.kind !== 'provider' && source.kind !== 'simulated') throw new Refusal('NOT_ACTIVATED', 'the source must be simulated or activated');
    this.#installation = installation; this.#epoch = epoch; this.#cacheMs = configuration.cacheMs; this.#ports = ports;
    this.sessions = new SessionIssuer(ports.clock);
    this.#transport = new BoundedTransport({ ...ports, wire: source.wire, concurrency: configuration.concurrency });
  }

  async call(envelope: Envelope, session: TrustedSession, signal: AbortSignal): Promise<Result> {
    const requestId = requestIdOf(envelope) ?? readEnvelope(envelope).requestId;
    const active = this.#installation.active;
    // An upgrade or a rollback ends everything that was opened before it.
    const known = this.#installation.isCurrent(this.#epoch) && this.sessions.holds(session) && session.project === this.#installation.project && session.environment === active!.configuration.environment;
    if (!known) return this.#refuse(requestId, null, null, 'denied', 'DENIED');
    if (!(signal instanceof AbortSignal)) return this.#refuse(requestId, session, null, 'denied', 'INVALID');
    let call: ResolvedCall;
    try { const { tool, input } = readEnvelope(envelope); call = resolveCall(this.#ports.catalog, tool, input); } catch (e) {
      return this.#refuse(requestId, session, null, 'denied', e instanceof Refusal && e.code === 'INVALID' ? 'INVALID' : 'DENIED');
    }
    const { spec, operation, input } = call;
    let scope: ResolvedScope | null = null;
    try { scope = await this.#ports.authorize(session, spec, input); } catch { /* the same as no */ }
    // The scope has to be about this very session. A policy engine that mixes up two of them stops here.
    if (!scope || scope.tenant !== session.project || scope.environment !== session.environment || scope.subject !== session.subject || scope.policyRevision !== session.policyRevision || scope.credentialGeneration !== session.credentialGeneration) return this.#refuse(requestId, session, operation, 'denied', 'DENIED');
    if (spec.provider.kind === 'local' || spec.provider.kind === 'journal') return this.#refuse(requestId, session, operation, 'unavailable', 'UNAVAILABLE');

    const { requestId: _r, deadlineMs: _d, ...asked } = input as JsonObject;
    const cacheable = this.#cacheMs > 0 && spec.effect === 'read' && spec.risk[session.environment] === 'R';
    const key = digestJson({ operation, scope: { ...scope, values: Object.fromEntries(Object.entries(scope.values).filter(([, v]) => v !== undefined)) }, asked });
    const now = this.#ports.clock.now(), hit = cacheable ? this.#cache.get(key) : undefined;
    if (hit && hit.until > now && !signal.aborted) {
      const auditId = this.#auditId(), result = { ...hit.result, requestId, auditId, warnings: [...new Set([...hit.result.warnings, 'cached'])].sort() };
      return (await this.#record(auditId, requestId, session, operation, 'ok', null)) ? result : this.#answer(requestId, auditId, 'unavailable', 'UNAVAILABLE', ['audit-unavailable']);
    }
    const raw = await this.#transport.request(operation, scope, input as JsonObject, signal);
    let result: Result;
    try { result = checkResult(call, raw); } catch { return this.#answer(requestId, raw.auditId, spec.effect === 'read' ? 'failed' : 'unknown', spec.effect === 'read' ? 'PROVIDER' : 'UNKNOWN'); }
    if (!this.#installation.isCurrent(this.#epoch) && spec.effect === 'read') return this.#answer(requestId, result.auditId, 'denied', 'DENIED');
    if (cacheable && result.status === 'ok') {
      for (const [k, e] of this.#cache) if (e.until <= now || this.#cache.size >= CACHE_MOST) this.#cache.delete(k); else break;
      this.#cache.delete(key);
      this.#cache.set(key, { until: now + this.#cacheMs, result });
    }
    return result;
  }

  #auditId(): string { return `ref_${this.#ports.newId()}`; }
  #answer(requestId: string, auditId: string, status: Status, code: ErrorCode, warnings: readonly string[] = []): Result {
    return { v: 1, requestId, status, evidenceRefs: [], observedAt: new Date(this.#ports.clock.now()).toISOString(), warnings, auditId, error: { code, retryable: false } } as Result;
  }
  /** Denials are in the same trail as calls, with no attempt. */
  async #refuse(requestId: string, session: TrustedSession | null, operation: string | null, status: 'denied' | 'unavailable', code: ErrorCode): Promise<Result> {
    const auditId = this.#auditId();
    return (await this.#record(auditId, requestId, session, operation ?? 'unknown', status, code)) ? this.#answer(requestId, auditId, status, code) : this.#answer(requestId, auditId, 'unavailable', 'UNAVAILABLE', ['audit-unavailable']);
  }
  async #record(auditId: string, requestId: string, session: TrustedSession | null, operation: string, status: Status, code: ErrorCode | null): Promise<boolean> {
    const at = this.#ports.clock.now(), { project, active } = this.#installation, { audit } = this.#ports;
    try {
      await audit.begin(Object.freeze({ auditId, operation, requestId, tenant: project, subject: session?.subject ?? 'unknown', environment: active!.configuration.environment, policyRevision: session?.policyRevision ?? 'unknown', inputDigest: digestJson({ requestId, operation }), at, ...(code === null ? {} : { refused: code }) }));
      await audit.end(auditId, Object.freeze({ status, code, attempts: [], resultDigest: null, at }));
      return true;
    } catch { return false; }
  }
}
