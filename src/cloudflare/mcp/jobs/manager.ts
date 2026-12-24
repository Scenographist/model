/**
 * Runs each accepted change at most once.
 *
 * A worker takes a lease with a rising number, the fence. Every step after a
 * wait checks the fence again, so a worker that was slow or replaced can no
 * longer send or report. Once a job is sent, all later work only reads.
 */
import { isoTime, type Clock } from '../../../core/clock.ts';
import { digestJson } from '../../../core/digest.ts';
import type { Action, AuditPort, DecisionRecord, EffectPort, Envelope, ErrorCode, PolicyPort, Result, TrustedSession } from '../server/contract.ts';
import { STATUS_OF } from '../server/contract.ts';
import { canMove, isSettled, JOB_LIMITS, type EffectAdapter, type JobLimits, type JobRecord, type Lease, type LedgerPort, type State } from './contract.ts';

export interface JobDeps {
  readonly clock: Clock;
  readonly policy: PolicyPort;
  /** Whether this exact session object is live, as `SessionIssuer.holds` in #72. */
  readonly holds: (session: unknown) => boolean;
  readonly audit: AuditPort;
  readonly ledger: LedgerPort;
  readonly adapter: EffectAdapter;
  readonly newId: () => string;
  readonly limits?: Partial<JobLimits>;
}
interface Job {
  readonly record: JobRecord;
  /** Dropped once sent. */
  envelope: Envelope | null;
  session: TrustedSession | null;
  epoch: string;
  state: State;
  reason: string;
  fence: number;
  leaseEnds: number | null;
  /** The last fence that a worker began with. A lease is good for one worker. */
  begun: number;
  attempts: number;
  dispatchAuditId: string | null;
  /** The dispatch was allowed, so its audit record waits for an outcome. */
  auditOpen: boolean;
  receiptRef: string | null;
  sentAt: number | null;
  settledAt: number | null;
  stopAsked: boolean;
}
/** Steps passed, not a forecast of time. */
const PROGRESS: Readonly<Record<State, number>> = { queued: 0, reserved: 25, sent: 50, verifying: 75, unknown: 75, done: 100, failed: 100, 'cancelled-before-send': 100 };
const READ_PAUSE_MS = [1_000, 2_000, 4_000, 8_000, 15_000] as const;
export const ownerOf = (s: TrustedSession): string => digestJson([s.project, s.environment, s.subject, s.credentialGeneration]);

export class JobManager implements EffectPort {
  readonly #d: JobDeps;
  readonly #limits: JobLimits;
  readonly #jobs = new Map<string, Job>();
  readonly #waiting = new Set<() => void>();
  #closed = false;

  constructor(deps: JobDeps) {
    this.#d = deps;
    this.#limits = { ...JOB_LIMITS, ...deps.limits };
    // After a restart the inputs are gone. What was not started is ended; what was started is only looked up.
    for (const { started, ...record } of deps.ledger.open()) this.#jobs.set(record.jobRef, this.#restored(record, started));
  }
  get held(): number { return this.#jobs.size; }
  get queued(): number { return [...this.#jobs.values()].filter((j) => j.state === 'queued' || j.state === 'reserved').length; }

  #job(record: JobRecord, state: State, reason: string): Job {
    return { record, envelope: null, session: null, epoch: '', state, reason, fence: 0, leaseEnds: null, begun: 0, attempts: 0, dispatchAuditId: null, auditOpen: false, receiptRef: null, sentAt: null, settledAt: null, stopAsked: false };
  }
  #restored(record: JobRecord, started: boolean): Job { const j = this.#job(record, started ? 'verifying' : 'queued', 'restarted'); j.sentAt = started ? this.#d.clock.now() : null; return j; }
  #move(j: Job, to: State, reason: string): void {
    if (!canMove(j.state, to)) throw new Error(`a job cannot go from ${j.state} to ${to}`);
    j.state = to; j.reason = reason;
    if (to !== 'queued' && to !== 'reserved') j.envelope = null;
    if (isSettled(to) || to === 'unknown') { j.settledAt = this.#d.clock.now(); j.leaseEnds = null; }
  }
  /** Moves first, so that nothing can start meanwhile; the receipt follows. */
  async #settle(j: Job, to: 'done' | 'failed' | 'unknown' | 'cancelled-before-send', reason: string): Promise<void> {
    this.#move(j, to, reason);
    try { j.receiptRef = await this.#d.ledger.settle(j.record.jobRef, to, reason); } catch {
      // No receipt: what was sent stays unresolved, whatever was seen.
      if (to === 'done' || to === 'failed') { j.state = 'unknown'; j.reason = 'receipt-missing'; }
    }
    if (!j.auditOpen || !j.dispatchAuditId) return;
    j.auditOpen = j.state === 'unknown';
    const [status, code] = j.state === 'done' ? ['ok', null] as const : j.state === 'unknown' ? ['unknown', 'UNKNOWN'] as const : j.state === 'failed' ? ['failed', 'PROVIDER'] as const : ['denied', 'DENIED'] as const;
    try { await this.#d.audit.finish(j.dispatchAuditId, { status, code, resultDigest: digestJson([j.record.jobRef, j.state, j.reason]), brokerAuditId: j.receiptRef, durationMs: this.#d.clock.now() - j.record.createdAt, redactions: 0 }); } catch { /* The ledger holds the outcome. */ }
  }

  // --- for the gateway of #94 ---
  async submit(envelope: Envelope, action: Action, session: TrustedSession, auditId: string): Promise<Result> {
    const requestId = String(envelope.input['requestId']), answer = (code: ErrorCode, warning: string, retryAfterMs?: number): Result => this.#error(requestId, auditId, code, warning, retryAfterMs);
    if (envelope.tool === 'job.cancel') return this.cancel(String(envelope.input['jobRef']), session, requestId, auditId);
    await this.sweep();
    if (this.#closed || !this.#d.holds(session)) return answer('DENIED', 'access-changed');
    const owner = ownerOf(session), key = digestJson([owner, action.tool, action.variant, requestId]);
    const same = [...this.#jobs.values()].find((j) => j.record.key === key);
    if (same) return same.record.action.inputDigest === action.inputDigest ? this.#show(same, requestId, auditId) : answer('INVALID', 'input-request-id-reused');
    // Two changes to one target could each undo the other, and an unresolved one must be cleared up first.
    const busy = [...this.#jobs.values()].find((j) => j.record.project === session.project && j.record.environment === session.environment && j.record.action.target === action.target && !isSettled(j.state));
    if (busy) return answer('STALE', busy.state === 'unknown' ? 'target-unresolved' : 'target-busy');
    const mine = [...this.#jobs.values()].filter((j) => j.record.owner === owner && (j.state === 'queued' || j.state === 'reserved')).length;
    if (this.queued >= this.#limits.queued || mine >= this.#limits.queuedPerOwner || this.#jobs.size >= this.#limits.held) return answer('THROTTLED', 'queue-full', 5_000);

    const record: JobRecord = { jobRef: `ref_${this.#d.newId()}`, owner, project: session.project, environment: session.environment, key, action, submitAuditId: auditId, createdAt: this.#d.clock.now() };
    const j = this.#job(record, 'queued', 'submitted');
    j.envelope = structuredClone(envelope); j.session = session;
    try { j.epoch = this.#d.policy.epoch(session); } catch { return answer('UNAVAILABLE', 'policy-unavailable'); }
    // Holds the place, so that an equal request that comes during the wait finds it.
    j.leaseEnds = Infinity;
    this.#jobs.set(record.jobRef, j);
    try {
      const r = await this.#d.ledger.reserve(record);
      if (!r.isNew) {
        this.#jobs.delete(record.jobRef);
        const first = this.#jobs.get(r.jobRef);
        return r.inputDigest !== action.inputDigest ? answer('INVALID', 'input-request-id-reused') : first ? this.#show(first, requestId, auditId) : answer('STALE', 'already-finished');
      }
    } catch { this.#jobs.delete(record.jobRef); return answer('UNAVAILABLE', 'ledger-unavailable'); }
    if (j.state === 'queued') j.leaseEnds = null;
    return this.#show(j, requestId, auditId);
  }

  /** Foreign, unknown, expired and no longer permitted handles all give the same answer. */
  async #find(jobRef: string, session: TrustedSession, tool: 'job.get' | 'job.cancel'): Promise<Job | null> {
    await this.sweep();
    const j = this.#jobs.get(jobRef);
    if (this.#closed || !j || !this.#d.holds(session) || j.record.owner !== ownerOf(session)) return null;
    try {
      const epoch = this.#d.policy.epoch(session), a = j.record.action;
      // Reading needs a read of the target. Cancelling carries the risk of the change itself.
      const decision = await this.#within(this.#d.policy.authorize(session, { tool, variant: 'default', risk: tool === 'job.get' ? 'R' : a.risk, target: a.target, inputDigest: digestJson(jobRef) }), this.#limits.readMs);
      if (decision?.effect !== 'allow' || !this.#d.holds(session) || this.#d.policy.epoch(session) !== epoch) return null;
      // A new connection of the same agent takes the job over, once it is allowed again.
      j.session = session; j.epoch = epoch;
      return j;
    } catch { return null; }
  }
  async get(jobRef: string, session: TrustedSession, requestId: string, auditId: string): Promise<Result> {
    const j = await this.#find(jobRef, session, 'job.get');
    return j ? this.#show(j, requestId, auditId) : this.#error(requestId, auditId, 'DENIED');
  }
  /** Before sending this ends the job. After sending it only notes the wish. */
  async cancel(jobRef: string, session: TrustedSession, requestId: string, auditId: string): Promise<Result> {
    const j = await this.#find(jobRef, session, 'job.cancel');
    if (!j) return this.#error(requestId, auditId, 'DENIED');
    if (j.state === 'queued' || j.state === 'reserved') { j.fence++; await this.#settle(j, 'cancelled-before-send', 'cancelled'); } else if (!isSettled(j.state)) j.stopAsked = true;
    return this.#show(j, requestId, auditId);
  }

  #error(requestId: string, auditId: string, code: ErrorCode, warning?: string, retryAfterMs?: number): Result {
    return { v: 1, requestId, status: STATUS_OF[code], evidenceRefs: [], observedAt: isoTime(this.#d.clock), warnings: warning ? [warning] : [], auditId, error: { code, retryable: retryAfterMs !== undefined, ...(retryAfterMs === undefined ? {} : { retryAfterMs }) } };
  }
  #show(j: Job, requestId: string, auditId: string): Result {
    const over = isSettled(j.state), state = j.state === 'cancelled-before-send' ? 'cancelled' : j.state;
    const ahead = [...this.#jobs.values()].filter((x) => x.state === 'queued').indexOf(j);
    const data = { ref: j.record.jobRef, state, progress: PROGRESS[j.state], ...(over ? {} : { retryAfterMs: j.state === 'queued' ? Math.min(30_000, 1_000 * (ahead + 2)) : 2_000 }), ...(j.receiptRef ? { receiptRef: j.receiptRef } : {}) };
    // `job-…` names the state again, because `ok` here only says that the job could be read.
    const warnings = [...new Set([`job-${j.state}`, j.reason, ...(j.stopAsked && !over ? ['cancel-too-late'] : [])])];
    const evidenceRefs = [...new Set([j.record.submitAuditId, ...(j.dispatchAuditId ? [j.dispatchAuditId] : [])])];
    const base = { v: 1, requestId, data, evidenceRefs, observedAt: isoTime(this.#d.clock), warnings, auditId } as const;
    return j.state === 'unknown' ? { ...base, status: 'unknown', error: { code: 'UNKNOWN', retryable: false } } : { ...base, status: over ? 'ok' : 'pending' };
  }

  // --- for the host's workers ---
  /** The oldest job that needs work, or null. */
  async lease(): Promise<Lease | null> {
    await this.sweep();
    if (this.#closed) return null;
    const now = this.#d.clock.now(), free = (j: Job): boolean => j.leaseEnds === null || j.leaseEnds <= now;
    const j = [...this.#jobs.values()].find((x) => free(x) && (x.state === 'queued' || x.state === 'sent' || x.state === 'verifying'));
    if (!j) return null;
    const mode = j.state === 'queued' ? 'send' : 'reconcile';
    if (mode === 'send') { this.#move(j, 'reserved', 'leased'); j.attempts++; }
    return this.#hold(j, mode);
  }
  #hold(j: Job, mode: Lease['mode']): Lease {
    j.leaseEnds = this.#d.clock.now() + this.#limits.leaseMs;
    return { jobRef: j.record.jobRef, fence: ++j.fence, mode, expiresAt: j.leaseEnds };
  }
  /** Asks again about an outcome that stayed unknown. For an operator, not for an agent. */
  reconcileUnknown(jobRef: string): Lease | null {
    const j = this.#jobs.get(jobRef);
    if (this.#closed || j?.state !== 'unknown') return null;
    this.#move(j, 'verifying', 'asked-again');
    j.settledAt = null; j.sentAt = this.#d.clock.now();
    return this.#hold(j, 'reconcile');
  }

  #valid(j: Job, l: Lease): boolean { return !this.#closed && j.fence === l.fence && j.leaseEnds !== null && j.leaseEnds > this.#d.clock.now(); }

  /** Works on a leased job. Never rejects, and does nothing when the lease is no longer valid. */
  async work(l: Lease): Promise<State | null> {
    const j = this.#jobs.get(l.jobRef);
    if (!j || !this.#valid(j, l) || j.begun === l.fence) return null;
    j.begun = l.fence;
    if (l.mode === 'reconcile') { if (j.state === 'sent') this.#move(j, 'verifying', 'worker-replaced'); await this.#verify(j, l); return j.state; }
    if (j.state !== 'reserved') return null;

    const { clock, policy, audit, ledger, adapter } = this.#d, session = j.session, envelope = j.envelope, epoch = j.epoch;
    // Other calls move the state during a wait, which the type checker cannot see.
    const is = (s: State): boolean => j.state === s;
    const end = async (reason: string): Promise<State> => { if (this.#valid(j, l) && j.state === 'reserved') { j.fence++; await this.#settle(j, 'cancelled-before-send', reason); } return j.state; };
    /** Why this job may not be sent now, or null. */
    const barred = (): string | null => {
      if (clock.now() - j.record.createdAt >= this.#limits.queueMs) return 'deadline';
      if (!session || !envelope || !this.#d.holds(session)) return 'session-ended';
      try { return policy.epoch(session) === epoch && policy.offers(session, j.record.action.tool) ? null : 'policy-changed'; } catch { return 'policy-unavailable'; }
    };
    let why = barred();
    if (why || !session || !envelope) return end(why ?? 'session-ended');
    let allowed = false, reason = 'policy-error';
    try { const d = await this.#within(policy.authorize(session, j.record.action), this.#limits.readMs); allowed = d?.effect === 'allow'; reason = typeof d?.reason === 'string' ? d.reason : 'policy'; } catch { /* stays refused */ }
    const a = j.record.action, record: DecisionRecord = {
      requestId: String(envelope.input['requestId']), subject: session.subject, project: session.project, environment: session.environment, tool: a.tool, variant: a.variant, risk: a.risk,
      targetDigest: digestJson(a.target), inputDigest: a.inputDigest, policyEpoch: epoch, effect: allowed ? 'allow' : 'deny', reason: `dispatch:${reason}`, at: isoTime(clock),
    };
    let auditId: string;
    try { auditId = await audit.decide(record); } catch { return end('audit-unavailable'); }
    if (!this.#valid(j, l)) return j.state;
    j.dispatchAuditId = auditId;
    if (!allowed) return end('not-authorized');
    j.auditOpen = true;
    if ((why = barred())) return end(why);
    try { await ledger.start(j.record.jobRef, auditId); } catch { return end('ledger-unavailable'); }
    // A cancel, a new lease or a revocation may have come during the last wait.
    if (!this.#valid(j, l) || !is('reserved')) return j.state;
    if ((why = barred())) return end(why);

    this.#move(j, 'sent', 'sent'); j.sentAt = clock.now();
    const ctl = new AbortController();
    let outcome: 'accepted' | 'rejected' | 'unclear' = 'unclear';
    try { outcome = await this.#within(adapter.send(envelope, { jobRef: j.record.jobRef, session, signal: ctl.signal }), this.#limits.sendMs, ctl); } catch { /* It may have arrived. */ }
    if (!this.#valid(j, l) || !is('sent')) return j.state;
    if (outcome === 'rejected') { await this.#settle(j, 'failed', 'provider-refused'); return j.state; }
    this.#move(j, 'verifying', outcome === 'accepted' ? 'accepted' : 'no-clear-answer');
    await this.#verify(j, l);
    return j.state;
  }

  /** Reads the target until the change shows or time runs out. It cannot send: it has no input. */
  async #verify(j: Job, l: Lease): Promise<void> {
    const { clock, adapter } = this.#d, until = (j.sentAt ?? clock.now()) + this.#limits.verifyMs;
    for (let n = 0; ; n++) {
      const ctl = new AbortController();
      let seen: 'applied' | 'absent' | 'unclear' = 'unclear';
      try { seen = await this.#within(adapter.readback(j.record, ctl.signal), this.#limits.readMs, ctl); } catch { /* unclear */ }
      if (!this.#valid(j, l) || j.state !== 'verifying') return;
      if (seen === 'applied') return this.#settle(j, 'done', 'change-observed');
      // Not seen is not the same as not done, so this never ends as failed.
      if (clock.now() >= until) return this.#settle(j, 'unknown', seen === 'absent' ? 'change-not-observed' : 'no-clear-answer');
      j.leaseEnds = clock.now() + this.#limits.leaseMs;
      await this.#pause(READ_PAUSE_MS[Math.min(n, READ_PAUSE_MS.length - 1)]!);
      if (!this.#valid(j, l) || j.state !== 'verifying') return;
    }
  }

  /** Ends what is too old, gives back lost leases and forgets settled jobs. Every entry point calls it. */
  async sweep(): Promise<void> {
    const now = this.#d.clock.now();
    for (const [ref, j] of [...this.#jobs]) {
      if (j.state === 'reserved' && j.leaseEnds !== null && j.leaseEnds <= now) {
        j.fence++; j.leaseEnds = null;
        if (j.attempts >= this.#limits.attempts) { await this.#settle(j, 'cancelled-before-send', 'too-many-attempts'); continue; }
        this.#move(j, 'queued', 'lease-ended');
      }
      if (j.state === 'queued' && j.leaseEnds === null && (j.reason === 'restarted' || now - j.record.createdAt >= this.#limits.queueMs)) { j.fence++; await this.#settle(j, 'cancelled-before-send', j.reason === 'restarted' ? 'restarted' : 'deadline'); }
      if (isSettled(j.state) && j.settledAt !== null && now - j.settledAt >= this.#limits.keepMs) this.#jobs.delete(ref);
    }
  }
  /** Stops local waiting. The ledger still holds every open job. */
  close(): void { this.#closed = true; for (const f of [...this.#waiting]) f(); }

  #pause(ms: number): Promise<void> {
    if (this.#closed) return Promise.resolve();
    return new Promise((done) => {
      const end = (): void => { this.#waiting.delete(end); cancel(); done(); }, cancel = this.#d.clock.after(ms, end);
      this.#waiting.add(end);
    });
  }
  async #within<T>(work: T | Promise<T>, ms: number, ctl?: AbortController): Promise<T> {
    let end!: () => void;
    const late = new Promise<never>((_, reject) => { end = () => { reject(new Error('time is up')); ctl?.abort(); }; });
    late.catch(() => {});
    const cancel = this.#d.clock.after(ms, end);
    this.#waiting.add(end);
    try { return await Promise.race([work, late]); } finally { cancel(); this.#waiting.delete(end); }
  }
}
