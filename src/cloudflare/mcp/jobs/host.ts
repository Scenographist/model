/**
 * Runs jobs through policy (#83) and the ledger (#84). Those two decide whether
 * a write may start and what became of it. The job manager only keeps the queue.
 */
import type { Clock } from '../../../core/clock.ts';
import { digestJson } from '../../../core/digest.ts';
import { Refusal } from '../../../core/refusal.ts';
import { AuditedPolicy, type AuditedPolicyOptions, type EffectResult, type Entry, HOUSEKEEPING, operationKey, type Outcome, ProviderRefused, QUIET_MS, undone } from '../../identity/audit/index.ts';
import type { DispatchContext } from '../../identity/policy/index.ts';
import type { ProfileAuthority, ResourceKind, TrustedSession as RealSession } from '../../identity/profile/index.ts';
import type { Envelope } from '../server/contract.ts';
import type { HostSessions } from '../server/host.ts';
import type { JobJournal } from './journal.ts';
import type { EffectAdapter, JobRecord, OpenRecord, TargetPort } from './contract.ts';

/** The null of a refusal, and nothing of any other error. */
const orNull = <T>(work: () => T): T | null => { try { return work(); } catch (e) { if (e instanceof Refusal) return null; throw e; } };
const resolve = (authority: ProfileAuthority, s: RealSession, name: string): string | null => { const [kind, alias] = name.split('/') as [ResourceKind, string]; return orNull(() => authority.resolve(s, { kind, alias }).ref); };

/** A resource by kind and alias, which the profile fixes. Its handle differs in every session. */
export const authorityTargets = (authority: ProfileAuthority, sessions: HostSessions): TargetPort => ({
  name(session, handle) { const real = sessions.real(session); return real && orNull(() => { const { kind, alias } = authority.open(real, handle); return `${kind}/${alias}`; }); },
  handle(session, name) { const real = sessions.real(session); return real && resolve(authority, real, name); },
});

/** How long a lost change may still land. Before that, seeing the old state proves nothing. A host can name a longer time, for all or for each change. */
export const landingMs = (audit: AuditedPolicyOptions): ((e: Entry) => number) => {
  const given = (audit.settleMs ?? 0) as number | ((e: Entry) => number);
  return (e) => Math.max(QUIET_MS, typeof given === 'number' ? given : given(e));
};
/** The policy of the host, but it never says earlier that a change did not happen. Without this it would say so after a minute. */
export function patientPolicy(audit: AuditedPolicyOptions): AuditedPolicy {
  const given = (audit.settleMs ?? 0) as unknown;
  return new AuditedPolicy({ ...audit, settleMs: (typeof given === 'number' ? Math.max(QUIET_MS, given) : landingMs(audit)) as NonNullable<AuditedPolicyOptions['settleMs']> });
}

const turns = new WeakMap<object, Map<string, Promise<unknown>>>();
/**
 * Looks and statements about one case of a ledger go one after the other, whoever makes them, so that
 * none misses what another saw. Do not ask for a second turn inside of one.
 */
export function inTurn<T>(ledger: AuditedPolicyOptions['ledger'], auditId: string, work: () => Promise<T>): Promise<T> {
  const own = turns.get(ledger) ?? new Map<string, Promise<unknown>>(), mine = (own.get(auditId) ?? Promise.resolve()).then(work, work), done = (): void => { if (own.get(auditId) === mine) own.delete(auditId); };
  turns.set(ledger, own); own.set(auditId, mine);
  void mine.then(done, done);
  return mine;
}

/** After this a look that has not ended is given up. The policy engine ends its own reads earlier. */
export const LOOK_LIMIT_MS = 60_000;
/** How old the loss was when each look began, by its record, and when looks began that were given up and may still write. */
const began = new WeakMap<object, { readonly of: Map<string, number>; readonly loose: Map<string, number[]> }>();
const ages = (ledger: AuditedPolicyOptions['ledger']) => { const a = began.get(ledger) ?? { of: new Map<string, number>(), loose: new Map<string, number[]>() }; began.set(ledger, a); return a; };
/** How old the loss was when this look began, in the time of the ledger. Null for one of which only the record is known. */
export function lookAge(ledger: AuditedPolicyOptions['ledger'], auditId: string, recordDigest: string): number | null {
  const { of, loose } = ages(ledger), late = loose.get(auditId) ?? [];
  return of.get(recordDigest) ?? (late.length ? Math.min(...late) : null);
}
/**
 * One look at the target of an unknown write, in turn and with an end. Null when it was given up. It may still
 * write its line later. That line counts from when the look began, because what it saw can be that old.
 */
export function lookInTurn<T>(ledger: AuditedPolicyOptions['ledger'], clock: Clock, auditId: string, read: () => Promise<T>): Promise<T | null> {
  return inTurn(ledger, auditId, async () => {
    const { of, loose } = ages(ledger), age = ledger.sinceLoss(auditId), from = ledger.head.seq, late = loose.get(auditId) ?? [];
    // Nobody can tell the lines of two looks apart, so each counts from the one that began first.
    const date = (): void => { const first = Math.min(age, ...late); for (const r of ledger.records) if (r.auditId === auditId && r.event === 'readback' && r.seq > from && !of.has(r.digest)) of.set(r.digest, first); };
    let stop = (): void => {}, over = false;
    const work = read().finally(() => { date(); if (over) late.splice(late.indexOf(age), 1); });
    work.catch(() => {});
    const given = new Promise<null>((r) => { stop = clock.after(LOOK_LIMIT_MS, () => { over = true; late.push(age); loose.set(auditId, late); r(null); }); });
    try { return await Promise.race([work, given]); } finally { stop(); }
  });
}

/** What the ledger and the queue know about a job, whatever carries its change out. */
interface Common {
  readonly sessions: HostSessions;
  /** The host's own session for readbacks, because the agent's may be gone. Null while there is none. */
  readonly reader: () => RealSession | null;
  /**
   * The queue on disk, as the second witness of a send. A change is sent only when both
   * the ledger and the queue have a line about it, so one that neither knows was not sent.
   */
  readonly queue: Pick<JobJournal, 'sending' | 'sent' | 'fence'>;
}
export interface AuditedEffects extends Common {
  /** What the host gives its own `AuditedPolicy`. The jobs get one that waits long enough. */
  readonly audit: AuditedPolicyOptions;
  /** Throws `ProviderRefused` only if the provider certainly did not act. */
  readonly effect: (context: DispatchContext, envelope: Envelope, signal: AbortSignal) => Promise<EffectResult<unknown>>;
}
export interface LedgerEffects extends Common {
  readonly clock: Clock;
  readonly ledger: AuditedPolicyOptions['ledger'];
  readonly engine: AuditedPolicyOptions['engine'];
  /**
   * Carries out the plan under the ledger. It asks `witness` right before the write, and sends nothing unless that says true.
   * `rejected` only if the provider certainly did not act, `not-sent` only if it was never asked. Anything else throws.
   */
  readonly carry: (session: RealSession, envelope: Envelope & { readonly input: { readonly planRef: string } }, action: JobRecord['action'], signal: AbortSignal, witness: () => Promise<boolean>) => Promise<'accepted' | 'rejected' | 'not-sent'>;
  /** Reads the target of an unknown write. Null while nobody can tell. */
  readonly settle: (session: RealSession, entry: Entry) => Promise<Outcome | null>;
  /** Whether the target shows a write to which the provider said yes. */
  readonly shown: (session: RealSession, entry: Entry, record: JobRecord) => Promise<boolean>;
}

const MAX_RUNS = 1_024;

export function auditedEffects({ audit, effect, ...common }: AuditedEffects): EffectAdapter {
  const audited = patientPolicy(audit), { ledger, engine, authority } = audit;
  return ledgerEffects({
    ...common, ledger, engine, clock: audit.clock,
    async carry(real, envelope, { tool, variant, target }, signal, witness) {
      const { input } = envelope;
      let withheld = false;
      const r = await audited.run(real, { operation: `${tool}/${variant}`, target, planRef: input.planRef, requestId: String(input['requestId']) }, async (context) => {
        if (!(await witness())) { withheld = true; throw new ProviderRefused(); }
        return effect(context, envelope, signal);
      });
      if (withheld) return 'not-sent';
      // Denied and unavailable come only from before the effect. After it, `run` answers ok, failed or unknown.
      if (r.status === 'ok') return 'accepted';
      if (r.status === 'failed') return 'rejected';
      if (r.status === 'denied' || r.status === 'unavailable') return 'not-sent';
      throw new Error('the outcome is not known');
    },
    settle: (session, e) => audited.reconcile(session, e.auditId),
    async shown(session, e, record) { const ref = resolve(authority, session, record.resource); return ref !== null && await engine.stateOf(session, ref) === e.facts.afterDigest; },
  });
}

export function ledgerEffects({ clock, ledger, engine, sessions, reader, queue, carry, settle, shown }: LedgerEffects): EffectAdapter {
  /** The end of the ledger when this process began to use it. */
  const opened = ledger.head.seq;
  /** The plans that ran here. */
  const runs = new Map<string, 'running' | 'ended'>();
  /** The write that a plan was reserved for. A plan is reserved at most once. */
  const reservedFor = (planRefDigest: string) => {
    const found = ledger.records.find((r) => r.event === 'reserved' && r.planRefDigest === planRefDigest);
    return found ? ledger.entry(found.auditId) : null;
  };
  /**
   * After a restart: this process has written to both journals, so an older one can no longer
   * write to either, and nothing is sent before both are written. And the queue has no send.
   */
  const unsent = async ({ jobRef }: OpenRecord): Promise<boolean> => {
    try {
      await queue.fence();
      if (ledger.head.seq === opened) await ledger.recordDecision({ decision: 'read', facts: { ...HOUSEKEEPING, operation: 'job.get/default' } });
      return !queue.sent(jobRef);
    } catch (e) { if (e instanceof Refusal) return false; throw e; }
  };
  const nameOf = ({ tool, variant }: JobRecord['action']): string => `${tool}/${variant}`;
  /**
   * An earlier write that already answers the request of this job, with another plan. The ledger
   * finds it by the request, so it is also found after a restart.
   */
  const earlier = (record: OpenRecord) => {
    const asked = ledger.entry(record.dispatchAuditId ?? record.submitAuditId);
    return asked && ledger.find(operationKey({ project: record.project, environment: record.environment, actor: asked.facts.actor, operation: nameOf(record.action), idempotency: record.requestDigest }));
  };
  return {
    async send(envelope, { action, jobRef, session, signal }) {
      const real = sessions.real(session), { planRef } = envelope.input;
      if (!real || typeof planRef !== 'string') return 'not-sent';
      const plan = digestJson(planRef);
      runs.set(plan, 'running');
      // The oldest that ended is forgotten, which only makes an answer less certain.
      if (runs.size > MAX_RUNS) for (const [k, v] of runs) if (v !== 'running') { runs.delete(k); break; }
      const witness = async (): Promise<boolean> => {
        // Without this line nobody could tell later whether anything was sent, so without it nothing is.
        try { await queue.sending(jobRef); } catch { return false; }
        // Writing both took time. The wait may be over, and the engine offers nothing to a session that ended or during a stop.
        return !signal.aborted && engine.discover(real).includes(nameOf(action));
      };
      // The end can come long after the job manager stopped waiting.
      try { return await carry(real, { ...envelope, input: { ...envelope.input, planRef } }, action, signal, witness); } finally { runs.set(plan, 'ended'); }
    },
    async readback(record) {
      if (record.planRef === null || ledger.halted) return 'unclear';
      const plan = digestJson(record.planRef);
      // The queue is asked first: nothing can be sent for this job after it has said no.
      const never = !runs.has(plan) && await unsent(record);
      const run = runs.get(plan), own = reservedFor(plan), e = own ?? earlier(record), session = reader();
      /** What to say when nothing in the ledger changed anything for this job. */
      const nothing = (): 'never' | 'unclear' => {
        // The ledger ends a reservation that it finds without a start as not sent. If the queue
        // has a send, the ledger has lost the line in between, and its word proves nothing.
        if (own) return own.startedAt === null && queue.sent(record.jobRef) ? 'unclear' : 'never';
        // Nothing is sent without a reservation. That proves something only if none can still
        // come, and if none was lost: the ledger must know the decision that came before it.
        // After a restart the queue has to agree, because the ledger could be an older copy.
        const knows = record.dispatchAuditId !== null && ledger.entry(record.dispatchAuditId) !== null;
        return knows && (run === 'ended' || (run === undefined && never)) ? 'never' : 'unclear';
      };
      if (!e) return nothing();
      if (undone(e)) return nothing();
      if (e.status === 'reconciled') return 'applied';
      if (!session) return 'unclear';
      if (e.status === 'unknown') { const outcome = await lookInTurn(ledger, clock, e.auditId, () => settle(session, e)); return outcome === 'applied' ? 'applied' : outcome === 'not-applied' ? nothing() : 'unclear'; }
      if (e.status !== 'succeeded') return 'unclear';
      // The provider said yes. It counts once the target shows it.
      return await shown(session, e, record) ? 'applied' : 'absent';
    },
    started: (record) => (record.planRef === null ? null : reservedFor(digestJson(record.planRef))?.auditId ?? null),
  };
}
