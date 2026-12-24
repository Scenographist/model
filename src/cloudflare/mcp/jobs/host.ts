/**
 * Runs jobs through policy (#83) and the ledger (#84). Those two decide whether
 * a write may start and what became of it. The job manager only keeps the queue.
 */
import { digestJson } from '../../../core/digest.ts';
import { Refusal } from '../../../core/refusal.ts';
import type { AuditedPolicy, EffectResult, Ledger } from '../../identity/audit/index.ts';
import type { DispatchContext, PolicyEngine } from '../../identity/policy/index.ts';
import type { ProfileAuthority, ResourceKind, TrustedSession as RealSession } from '../../identity/profile/index.ts';
import type { Envelope } from '../server/contract.ts';
import type { HostSessions } from '../server/host.ts';
import type { EffectAdapter, JobRecord, TargetPort } from './contract.ts';

/** The null of a refusal, and nothing of any other error. */
const orNull = <T>(work: () => T): T | null => { try { return work(); } catch (e) { if (e instanceof Refusal) return null; throw e; } };
const resolve = (authority: ProfileAuthority, s: RealSession, name: string): string | null => { const [kind, alias] = name.split('/') as [ResourceKind, string]; return orNull(() => authority.resolve(s, { kind, alias }).ref); };

/** A resource by kind and alias, which the profile fixes. Its handle differs in every session. */
export const authorityTargets = (authority: ProfileAuthority, sessions: HostSessions): TargetPort => ({
  name(session, handle) { const real = sessions.real(session); return real && orNull(() => { const { kind, alias } = authority.open(real, handle); return `${kind}/${alias}`; }); },
  handle(session, name) { const real = sessions.real(session); return real && resolve(authority, real, name); },
});

export interface AuditedEffects {
  readonly audited: AuditedPolicy;
  readonly ledger: Ledger;
  readonly engine: PolicyEngine;
  readonly authority: ProfileAuthority;
  readonly sessions: HostSessions;
  /** The host's own session for readbacks, because the agent's may be gone. Null while there is none. */
  readonly reader: () => RealSession | null;
  /** Throws `ProviderRefused` only if the provider certainly did not act. */
  readonly effect: (context: DispatchContext, envelope: Envelope, signal: AbortSignal) => Promise<EffectResult<unknown>>;
}

export function auditedEffects({ audited, ledger, engine, authority, sessions, reader, effect }: AuditedEffects): EffectAdapter {
  /** The write that a job's plan was reserved for. A plan is reserved at most once. */
  const entryOf = (record: JobRecord) => {
    const planRefDigest = digestJson(record.planRef), found = ledger.records.find((r) => r.event === 'reserved' && r.planRefDigest === planRefDigest);
    return found ? ledger.entry(found.auditId) : null;
  };
  return {
    async send(envelope, { action, session, signal }) {
      const real = sessions.real(session), { input } = envelope;
      if (!real || typeof input['planRef'] !== 'string') return 'not-sent';
      const r = await audited.run(real, { operation: `${action.tool}/${action.variant}`, target: action.target, planRef: input['planRef'], requestId: String(input['requestId']) }, (context) => effect(context, envelope, signal));
      // Denied and unavailable come only from before the effect. After it, `run` answers ok, failed or unknown.
      if (r.status === 'ok') return 'accepted';
      if (r.status === 'failed') return 'rejected';
      if (r.status === 'denied' || r.status === 'unavailable') return 'not-sent';
      throw new Error('the outcome is not known');
    },
    async readback(record) {
      if (record.planRef === null || ledger.halted) return 'unclear';
      const e = entryOf(record), session = reader();
      // Nothing runs without a reservation, unless its record was retired.
      if (!e) return ledger.retired === 0 ? 'never' : 'unclear';
      if (e.status === 'failed' || (e.status === 'reconciled' && e.outcome === 'not-applied')) return 'never';
      if (e.status === 'reconciled') return 'applied';
      if (!session) return 'unclear';
      if (e.status === 'unknown') { const outcome = await audited.reconcile(session, e.auditId); return outcome === 'applied' ? 'applied' : outcome === 'not-applied' ? 'never' : 'unclear'; }
      if (e.status !== 'succeeded') return 'unclear';
      // The provider said yes. It counts once the target shows it.
      const ref = resolve(authority, session, record.resource);
      return ref !== null && await engine.stateOf(session, ref) === e.facts.afterDigest ? 'applied' : 'absent';
    },
  };
}
