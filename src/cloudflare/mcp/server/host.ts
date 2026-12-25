/**
 * Connects this server to the real sessions (#75), policy (#83) and ledger (#84).
 * It runs in the broker's process. The model's process never gets any of these objects.
 */
import type { Clock } from '../../../core/clock.ts';
import { isoTime } from '../../../core/clock.ts';
import { Refusal } from '../../../core/refusal.ts';
import { SessionIssuer } from '../../architecture/boundary/port.ts';
import { type Catalog, operationId } from '../../architecture/catalog/index.ts';
import type { AuditedPolicy, Ledger } from '../../identity/audit/index.ts';
import { type DenialCode, DENIALS, type PolicyEngine } from '../../identity/policy/index.ts';
import type { ProfileAuthority, TrustedSession as RealSession } from '../../identity/profile/index.ts';
import { hasEffect, STATUS_OF, type AuditPort, type BrokerPort, type BudgetPort, type Decision, type Envelope, type ErrorCode, type PolicyPort, type Result, type SessionPort, type TrustedSession } from './contract.ts';
import { UNRECORDED } from './gateway.ts';

/** Keeps the session of #75 in here and hands out the smaller one of #72 in its place. */
export class HostSessions {
  readonly #authority: ProfileAuthority;
  readonly #issuer: SessionIssuer;
  readonly #real = new WeakMap<object, RealSession>();
  #epoch = '';
  #generation = 0;
  constructor(authority: ProfileAuthority, clock: Clock) { this.#authority = authority; this.#issuer = new SessionIssuer(clock); }

  /** One connection. `real` comes from `openSession`, which checked a signed assertion. */
  open(real: RealSession): { readonly session: TrustedSession; readonly port: SessionPort } {
    const { epoch } = this.#authority.assertSession(real);
    // Anything that ends old credentials gives a new epoch, so each epoch counts as a generation.
    if (epoch !== this.#epoch) { this.#epoch = epoch; this.#generation++; }
    const { subject, project, environment, policyRevision } = real;
    const session = this.#issuer.issue({ subject, project, environment, policyRevision, credentialGeneration: this.#generation, expiresAt: Date.parse(real.expiresAt) });
    this.#real.set(session, real);
    return { session, port: { current: () => (this.holds(session) ? session : null) } };
  }
  /** The live session behind one that was handed out, or null. */
  real(session: unknown): RealSession | null {
    if (!this.#issuer.holds(session)) return null;
    const real = this.#real.get(session);
    try { if (real) this.#authority.assertSession(real); return real ?? null; } catch (e) { if (e instanceof Refusal) return null; throw e; }
  }
  readonly holds = (session: unknown): boolean => this.real(session) !== null;
}

export interface EnginePolicy {
  readonly engine: PolicyEngine;
  readonly authority: ProfileAuthority;
  readonly catalog: Catalog;
  readonly sessions: HostSessions;
  /** The plan store that the engine uses too. */
  readonly plan: (session: RealSession, ref: string) => unknown;
  /** Whether a handle that is neither a plan nor a resource, such as a job or a release, was given to this session. */
  readonly knows?: (session: TrustedSession, ref: string) => boolean;
}
const deny = (reason: string): Decision => ({ effect: 'deny', reason });

/** Every answer comes from the engine. Nothing is remembered between two questions. */
export function enginePolicy({ engine, authority, catalog, sessions, plan, knows }: EnginePolicy): PolicyPort {
  const spec = new Map(catalog.operations.map((o) => [operationId(o), o])), live = (s: TrustedSession): RealSession => { const real = sessions.real(s); if (!real) throw new Refusal('SESSION_NOT_LIVE', 'the session has ended'); return real; };
  const isPlan = (s: RealSession, ref: string): boolean => { try { return (plan(s, ref) ?? null) !== null; } catch { return false; } };
  const isResource = (s: RealSession, ref: string): boolean => { try { authority.open(s, ref); return true; } catch (e) { if (e instanceof Refusal) return false; throw e; } };
  return {
    epoch: (s) => authority.assertSession(live(s)).epoch,
    offers: (s, tool, variant) => { const real = sessions.real(s); return real !== null && engine.discover(real).some((id) => (variant === undefined ? id.startsWith(`${tool}/`) : id === `${tool}/${variant}`)); },
    authorize(s, action) {
      const real = sessions.real(s), id = `${action.tool}/${action.variant}`, o = spec.get(id);
      if (!real) return deny('SESSION_NOT_LIVE');
      // A job is no resource of the profile, so `knows` answers for it. The job manager asks again about the resource
      // behind it, and lets nobody stop a change who may not make it.
      if (o?.provider.kind === 'journal') {
        if (!engine.discover(real).includes(id)) return deny('OPERATION_DISABLED');
        return [action.target, ...action.refs].every((ref) => isResource(real, ref) || knows?.(s, ref) === true) ? { effect: 'allow', reason: 'job' } : deny('TARGET_NOT_AVAILABLE');
      }
      let planRef: string | undefined;
      for (const ref of action.refs) {
        if (hasEffect(action.risk) && planRef === undefined && isPlan(real, ref)) planRef = ref;
        else if (!isResource(real, ref) && knows?.(s, ref) !== true) return deny('TARGET_NOT_AVAILABLE');
      }
      // The state that the plan expects. The real state is read when the action runs.
      const before = planRef === undefined ? null : (plan(real, planRef) as { beforeDigest?: string }).beforeDigest ?? null;
      const d = engine.authorize(real, { operation: id, target: action.target, ...(planRef === undefined ? {} : { planRef }) }, before);
      return d.outcome === 'deny' ? deny(d.code) : d.outcome === 'needsGrant' ? { effect: 'needs-approval', reason: 'APPROVAL_REQUIRED' } : { effect: 'allow', reason: d.outcome };
    },
  };
}

const MINUTE = 60_000;
/** The budgets of the profile (#75), counted over all connections of the project. */
export function profileBudget({ authority, sessions, clock }: { readonly authority: ProfileAuthority; readonly sessions: HostSessions; readonly clock: Clock }): BudgetPort {
  const used = new Map<string, { calls: number[]; places: number }>();
  const of = (s: TrustedSession) => {
    const real = sessions.real(s);
    if (!real) throw new Refusal('SESSION_NOT_LIVE', 'the session has ended');
    const key = `${real.project}/${real.environment}`, own = used.get(key) ?? { calls: [], places: 0 };
    used.set(key, own);
    return { own, budgets: authority.profile(real).budgets };
  };
  return {
    take(s) {
      const { own, budgets } = of(s), now = clock.now();
      own.calls = own.calls.filter((t) => t > now - MINUTE);
      if (own.calls.length >= budgets.callsPerMinute) return (own.calls[0] ?? now) + MINUTE - now;
      own.calls.push(now);
      return null;
    },
    hold(s) {
      const { own, budgets } = of(s);
      if (own.places >= budgets.concurrentCalls) return null;
      own.places++;
      let held = true;
      return () => { if (held) { held = false; own.places--; } };
    },
  };
}

/** Our reasons in the words of the ledger, which drops any other. */
const REASONS: Readonly<Record<string, string>> = { 'no-session': 'SESSION_NOT_LIVE', 'not-offered': 'UNKNOWN_OPERATION', 'request-id-reused': 'IDEMPOTENCY_CONFLICT' };
const known = (reason: string): string => { const r = reason.replace(/^dispatch:/, ''); return REASONS[r] ?? (Object.hasOwn(DENIALS, r) ? r : 'OTHER'); };
const SUBJECT = /^(agent|person|broker):[a-z0-9]+(-[a-z0-9]+)*$/;

/** Decisions of the server in the ledger of #84. A write has an entry of its own there, made by `AuditedPolicy`. */
export function ledgerAudit(ledger: Ledger, policyRevision: () => string): AuditPort {
  /** Whether an id stands for the asking for a change, for carrying it out, or for a read. */
  const allowed = new Map<string, 'asked' | 'carried-out' | 'read'>();
  return {
    async decide(r) {
      const effect = r.risk !== null && hasEffect(r.risk), id = await ledger.recordDecision({
        decision: r.effect === 'allow' ? (effect ? 'approved' : 'read') : r.effect === 'needs-approval' ? 'needsGrant' : 'deny', reason: r.effect === 'allow' ? null : known(r.reason),
        facts: { actor: SUBJECT.test(r.subject) ? r.subject : 'broker:unknown-caller', operation: r.tool === 'unregistered' ? r.tool : `${r.tool}/${r.variant}`, policyRevision: policyRevision(), inputDigest: r.inputDigest },
      });
      if (r.effect === 'allow') allowed.set(id, !effect ? 'read' : r.reason.startsWith('dispatch:') ? 'carried-out' : 'asked');
      return id;
    },
    async finish(auditId, o) {
      const kind = allowed.get(auditId);
      if (kind === undefined) throw new Refusal('ILLEGAL_TRANSITION', 'nothing was allowed under this id');
      allowed.delete(auditId);
      // Neither success nor failure. The entry of the write itself says that it is unknown.
      if (o.status === 'unknown') return;
      const good = o.status === 'ok' || o.status === 'partial' || o.status === 'pending';
      // The job was taken, or an earlier one was shown. Neither means that anything changed.
      if (good && kind === 'asked') return;
      await ledger.finalize(auditId, { status: good ? 'succeeded' : 'failed', reason: good ? null : kind === 'read' ? 'READ_FAILED' : 'OTHER', resultDigest: o.resultDigest });
    },
  };
}

export interface AuditedReads { readonly audited: AuditedPolicy; readonly sessions: HostSessions; readonly catalog: Catalog; readonly clock: Clock; /** Does the reading, once policy has decided again and the ledger has it. */ readonly read: BrokerPort }
/** The broker's side of a read: its own decision, its own record, then the adapter. */
export const auditedReads = ({ audited, sessions, catalog, clock, read }: AuditedReads): BrokerPort => ({
  async call(e: Envelope, session, signal): Promise<Result> {
    const requestId = String(e.input['requestId']);
    const no = (code: ErrorCode, auditId: string | null, warnings: string[] = []): Result => ({ v: 1, requestId, status: STATUS_OF[code], evidenceRefs: [], observedAt: isoTime(clock), warnings: auditId === null ? ['audit-unavailable'] : warnings, auditId: auditId ?? UNRECORDED, error: { code, retryable: false } });
    const real = sessions.real(session), field = catalog.operations.find((o) => o.tool === e.tool)?.discriminator;
    if (!real) return no('DENIED', null);
    let reply: Result | undefined;
    const r = await audited.run(real, { operation: `${e.tool}/${field ? String(e.input[field]) : 'default'}`, target: String(e.input['target']), requestId }, async () => {
      reply = await read.call(e, session, signal);
      // The ledger must not call this a success.
      if (reply.status !== 'ok' && reply.status !== 'partial') throw new Error('the read failed');
      return { value: reply };
    });
    if (r.auditId !== null && reply && (r.status === 'ok' || r.code === 'READ_FAILED')) return { ...reply, auditId: r.auditId, evidenceRefs: [...new Set([reply.auditId, ...reply.evidenceRefs])].slice(0, 50) };
    if (r.status === 'failed') return no('PROVIDER', r.auditId);
    if (r.status === 'unavailable') return no('UNAVAILABLE', r.auditId);
    return no(DENIALS[r.code as DenialCode]?.[0] === 'STALE' ? 'STALE' : 'DENIED', r.auditId, r.code === 'APPROVAL_REQUIRED' ? ['approval-required'] : []);
  },
});
