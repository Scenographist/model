/**
 * Runs each accepted change at most once.
 *
 * A worker takes a lease with a rising number, the fence. Every step after a
 * wait checks the fence again, so a worker that was slow or replaced can no
 * longer send or report. Once a job is sent, all later work only reads.
 */
import { isoTime, type Clock } from '../../../core/clock.ts';
import { digestJson } from '../../../core/digest.ts';
import { REF, STATUS_OF } from '../server/contract.ts';
import { validate } from '../../../core/json-schema.ts';
import type { Action, AuditPort, Decision, DecisionRecord, EffectPort, Envelope, ErrorCode, PolicyPort, Result, Status, TrustedSession } from '../server/contract.ts';
import { canMove, isSettled, JOB_LIMITS, type EffectAdapter, type JobLimits, type JobRecord, type Lease, type LedgerPort, type State, type TargetPort } from './contract.ts';

export interface JobDeps {
  readonly clock: Clock;
  readonly policy: PolicyPort;
  /** Whether this exact session object is live, as `SessionIssuer.holds` in #72. */
  readonly holds: (session: unknown) => boolean;
  readonly audit: AuditPort;
  readonly ledger: LedgerPort;
  readonly adapter: EffectAdapter;
  /** Left out only where a handle means the same to every session. */
  readonly targets?: TargetPort;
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
  /** The ledger does not have the start that `dispatchAuditId` names. */
  unstored: boolean;
  /** Ends when the ledger has stored the job, or has not. */
  stored: Promise<boolean>;
  receiptRef: string | null;
  sentAt: number | null;
  settledAt: number | null;
  stopAsked: boolean;
}
/** Steps passed, not a forecast of time. */
const PROGRESS: Readonly<Record<State, number>> = { queued: 0, reserved: 25, sent: 50, verifying: 75, unknown: 75, done: 100, failed: 100, 'cancelled-before-send': 100 };
const READ_PAUSE_MS = [1_000, 2_000, 4_000, 8_000, 15_000] as const;
export const ownerOf = (s: TrustedSession): string => digestJson([s.project, s.environment, s.subject]);
const planOf = (e: Envelope): string | null => (validate(REF, e.input['planRef'] ?? null).valid ? String(e.input['planRef']) : null);

const SAME: TargetPort = { name: (_, handle) => handle, handle: (_, name) => name };

export class JobManager implements EffectPort {
  readonly #d: JobDeps;
  readonly #limits: JobLimits;
  readonly #targets: TargetPort;
  readonly #jobs = new Map<string, Job>();
  readonly #waiting = new Set<() => void>();
  #closed = false;

  constructor(deps: JobDeps) {
    this.#d = deps;
    this.#limits = { ...JOB_LIMITS, ...deps.limits };
    this.#targets = deps.targets ?? SAME;
    // After a restart the inputs are gone. What was not started is ended; what was started is only looked up.
    for (const { dispatchAuditId, ...record } of deps.ledger.open()) this.#jobs.set(record.jobRef, this.#restored(record, dispatchAuditId));
  }
  get held(): number { return this.#jobs.size; }
  get queued(): number { return [...this.#jobs.values()].filter((j) => j.state === 'queued' || j.state === 'reserved').length; }

  #job(record: JobRecord, state: State, reason: string): Job {
    return { record, envelope: null, session: null, epoch: '', state, reason, fence: 0, leaseEnds: null, begun: 0, attempts: 0, dispatchAuditId: null, unstored: false, stored: Promise.resolve(true), receiptRef: null, sentAt: null, settledAt: null, stopAsked: false };
  }
  #restored(record: JobRecord, stored: string | null): Job {
    const dispatchAuditId = stored ?? this.#d.adapter.started?.(record) ?? null, j = this.#job(record, dispatchAuditId ? 'verifying' : 'queued', 'restarted');
    j.dispatchAuditId = dispatchAuditId; j.unstored = stored === null && dispatchAuditId !== null; j.sentAt = dispatchAuditId ? this.#d.clock.now() : null;
    return j;
  }
  #move(j: Job, to: State, reason: string): void {
    if (!canMove(j.state, to)) throw new Error(`a job cannot go from ${j.state} to ${to}`);
    j.state = to; j.reason = reason;
    if (to !== 'queued' && to !== 'reserved') j.envelope = null;
    if (isSettled(to) || to === 'unknown') { j.settledAt = this.#d.clock.now(); j.leaseEnds = null; }
  }
  /** Ends a job that was not sent. Moves first, so that nothing can start meanwhile. `auditId` is the request or decision that ended it. When it was time or a restart, that is the record under which the job was accepted. */
  async #drop(j: Job, reason: string, auditId = j.record.submitAuditId): Promise<void> {
    j.fence++;
    this.#move(j, 'cancelled-before-send', reason);
    // Nothing was sent, so a missing receipt hides nothing. After a restart the ledger still says "not started".
    try { j.receiptRef = await this.#port(() => this.#d.ledger.settle(j.record.jobRef, 'cancelled-before-send', reason, auditId)); } catch { /* no receipt */ }
  }
  /** Ends a job that was sent. The outcome is shown, and the target free, only when its receipt is stored. */
  async #settle(j: Job, to: 'done' | 'failed' | 'unknown', reason: string): Promise<void> {
    const from = j.state;
    // Nobody else may take the job over during this wait, which has a limit of its own.
    j.leaseEnds = Infinity;
    // The write itself, if the audit ledger has one, and else the decision to send.
    const auditId = this.#d.adapter.started?.(j.record) ?? j.dispatchAuditId ?? j.record.submitAuditId;
    const work = Promise.resolve().then(() => this.#d.ledger.settle(j.record.jobRef, to, reason, auditId));
    let receipt: string | null = null;
    try { receipt = await this.#port(() => work); } catch { void work.then((late) => this.#arrived(j, to, reason, late), () => {}); }
    if (j.state !== from) return;
    const stored = receipt !== null && validate(REF, receipt).valid;
    this.#move(j, stored ? to : 'unknown', stored || to === 'unknown' ? reason : 'receipt-missing');
    j.receiptRef = stored ? receipt : null;
    const [status, code] = j.state === 'done' ? ['ok', null] as const : j.state === 'failed' ? ['failed', 'PROVIDER'] as const : ['unknown', 'UNKNOWN'] as const;
    if (j.dispatchAuditId) await this.#close(j, j.dispatchAuditId, status, code);
  }
  /** The receipt came after the wait for it had ended. */
  #arrived(j: Job, to: 'done' | 'failed' | 'unknown', reason: string, receipt: string): void {
    if (j.state !== 'unknown' || !validate(REF, receipt).valid) return;
    if (to !== 'unknown') { this.#move(j, 'verifying', reason); this.#move(j, to, reason); }
    j.receiptRef = receipt;
  }
  async #close(j: Job, auditId: string, status: Status, code: ErrorCode | null): Promise<void> {
    try { await this.#port(() => this.#d.audit.finish(auditId, { status, code, resultDigest: digestJson([j.record.jobRef, j.state, j.reason]), brokerAuditId: j.receiptRef, durationMs: this.#d.clock.now() - j.record.createdAt, redactions: 0 })); } catch { /* The ledger holds the outcome. */ }
  }
  #port<T>(work: () => T | Promise<T>): Promise<T> { return this.#within(Promise.resolve().then(work), this.#limits.portMs); }

  // --- for the gateway of #94 ---
  async submit(asked: Envelope, of: Action, session: TrustedSession, auditId: string): Promise<Result> {
    // Copied before the first wait, so that what was authorized is what is sent.
    const envelope = structuredClone(asked), action = structuredClone(of);
    const requestId = String(envelope.input['requestId']), answer = (code: ErrorCode, warning: string, retryAfterMs?: number): Result => this.#error(requestId, auditId, code, warning, retryAfterMs);
    if (envelope.tool === 'job.cancel') return this.cancel(String(envelope.input['jobRef']), action.target, session, requestId, auditId);
    await this.sweep();
    if (this.#closed || !this.#d.holds(session)) return answer('DENIED', 'access-changed');
    const owner = ownerOf(session), key = digestJson([owner, action.tool, action.variant, requestId]);
    const same = [...this.#jobs.values()].find((j) => j.record.key === key);
    if (same) return same.record.action.inputDigest !== action.inputDigest ? answer('INVALID', 'input-request-id-reused') : await same.stored ? this.#show(same, requestId, auditId) : answer('UNAVAILABLE', 'ledger-unavailable');
    let resource: string | null = null;
    try { resource = this.#targets.name(session, action.target); } catch { /* refused below */ }
    if (typeof resource !== 'string') return answer('DENIED', 'target-not-available');
    // Two changes to one target could each undo the other, and an unresolved one must be cleared up first.
    const planRef = planOf(envelope), alike = (r: JobRecord): boolean => r.project === session.project && r.environment === session.environment;
    const busy = [...this.#jobs.values()].find((j) => alike(j.record) && j.record.resource === resource && !isSettled(j.state));
    if (busy) return answer('STALE', busy.state === 'unknown' ? 'target-unresolved' : 'target-busy');
    const mine = [...this.#jobs.values()].filter((j) => j.record.owner === owner && !isSettled(j.state)), waiting = mine.filter((j) => j.state === 'queued' || j.state === 'reserved').length;
    if (this.queued >= this.#limits.queued || waiting >= this.#limits.queuedPerOwner || mine.length >= this.#limits.openPerOwner || this.#jobs.size >= this.#limits.held) return answer('THROTTLED', 'queue-full', 5_000);

    const record: JobRecord = { jobRef: `ref_${this.#d.newId()}`, owner, project: session.project, environment: session.environment, key, requestDigest: digestJson(requestId), action, resource, planRef, submitAuditId: auditId, createdAt: this.#d.clock.now() };
    const j = this.#job(record, 'queued', 'submitted');
    j.envelope = envelope; j.session = session;
    try { j.epoch = this.#d.policy.epoch(session); } catch { return answer('UNAVAILABLE', 'policy-unavailable'); }
    // Holds the place, so that an equal request that comes during the wait finds it.
    j.leaseEnds = Infinity;
    let stored = (_: boolean): void => {};
    j.stored = new Promise((r) => { stored = r; });
    this.#jobs.set(record.jobRef, j);
    const reserving = Promise.resolve().then(() => this.#d.ledger.reserve(record));
    try {
      const r = await this.#port(() => reserving);
      if (!r.isNew) {
        this.#jobs.delete(record.jobRef); stored(false);
        // A plan was made and approved for one change. Only a job that sent nothing gives it back.
        if (r.key !== key) return answer('STALE', 'plan-already-used');
        const first = this.#jobs.get(r.jobRef);
        return r.inputDigest !== action.inputDigest ? answer('INVALID', 'input-request-id-reused') : first ? this.#show(first, requestId, auditId) : answer('STALE', 'already-submitted');
      }
    } catch {
      this.#jobs.delete(record.jobRef); stored(false);
      // Stored too late, it would hold its plan for ever, and nobody would work on it.
      void reserving.then((r) => (r.isNew ? this.#d.ledger.settle(record.jobRef, 'cancelled-before-send', 'not-accepted', auditId) : '')).catch(() => {});
      return answer('UNAVAILABLE', 'ledger-unavailable');
    }
    stored(true);
    if (j.state === 'queued') j.leaseEnds = null;
    return this.#show(j, requestId, auditId);
  }

  /** Foreign, unknown, expired and no longer permitted handles all give the same answer. */
  async #find(jobRef: string, target: string, session: TrustedSession, tool: 'job.get' | 'job.cancel'): Promise<Job | null> {
    await this.sweep();
    const j = this.#jobs.get(jobRef);
    if (this.#closed || !j || !this.#d.holds(session) || j.record.owner !== ownerOf(session)) return null;
    try {
      // The catalogue of #73 has the job itself as the target. The resource is accepted too.
      const own = this.#targets.handle(session, j.record.resource);
      if (typeof own !== 'string' || (target !== jobRef && target !== own)) return null;
      const epoch = this.#d.policy.epoch(session), a = j.record.action;
      if (tool === 'job.cancel' && !this.#d.policy.offers(session, a.tool, a.variant)) return null;
      // Reading needs a read of the target. Cancelling carries the risk of the change itself.
      const decision = await this.#port(() => this.#d.policy.authorize(session, { tool, variant: 'default', risk: tool === 'job.get' ? 'R' : a.risk, target: own, refs: [jobRef], inputDigest: digestJson(jobRef) }));
      if (decision?.effect !== 'allow' || !this.#d.holds(session) || this.#d.policy.epoch(session) !== epoch) return null;
      // A new connection of the same agent takes the job over when the old one has ended. The policy revision stays the one of the submission.
      // A job accepted under an older credential is not sent under a new one.
      if (!j.session || (!this.#d.holds(j.session) && j.session.credentialGeneration === session.credentialGeneration)) j.session = session;
      return j;
    } catch { return null; }
  }
  /** For policy: whether this handle was given to this agent and is still known. */
  knows(session: TrustedSession, jobRef: string): boolean { return this.#jobs.get(jobRef)?.record.owner === ownerOf(session); }
  async get(jobRef: string, target: string, session: TrustedSession, requestId: string, auditId: string): Promise<Result> {
    const j = await this.#find(jobRef, target, session, 'job.get');
    return j ? this.#show(j, requestId, auditId) : this.#error(requestId, auditId, 'DENIED');
  }
  /** Before sending this ends the job. After sending it only notes the wish. */
  async cancel(jobRef: string, target: string, session: TrustedSession, requestId: string, auditId: string): Promise<Result> {
    const j = await this.#find(jobRef, target, session, 'job.cancel');
    if (!j) return this.#error(requestId, auditId, 'DENIED');
    if (j.state === 'queued' || j.state === 'reserved') await this.#drop(j, 'cancelled', auditId); else if (!isSettled(j.state)) j.stopAsked = true;
    return this.#show(j, requestId, auditId);
  }

  #error(requestId: string, auditId: string, code: ErrorCode, warning?: string, retryAfterMs?: number): Result {
    return { v: 1, requestId, status: STATUS_OF[code], evidenceRefs: [], observedAt: isoTime(this.#d.clock), warnings: warning ? [warning] : [], auditId, error: { code, retryable: retryAfterMs !== undefined, ...(retryAfterMs === undefined ? {} : { retryAfterMs }) } };
  }
  #show(j: Job, requestId: string, auditId: string): Result {
    // The place among the agent's own jobs only: the whole queue would tell about others.
    const over = isSettled(j.state), state = j.state === 'cancelled-before-send' ? 'cancelled' : j.state;
    const ahead = [...this.#jobs.values()].filter((x) => x.state === 'queued' && x.record.owner === j.record.owner).indexOf(j);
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
    const end = async (reason: string, by?: string): Promise<State> => { if (this.#valid(j, l) && j.state === 'reserved') await this.#drop(j, reason, by); return j.state; };
    /** Why this job may not be sent now, or null. */
    const barred = (): string | null => {
      if (clock.now() - j.record.createdAt >= this.#limits.queueMs) return 'deadline';
      if (!session || !envelope || !this.#d.holds(session)) return 'session-ended';
      try { return policy.epoch(session) === epoch && policy.offers(session, j.record.action.tool, j.record.action.variant) ? null : 'policy-changed'; } catch { return 'policy-unavailable'; }
    };
    let why = barred();
    if (why || !session || !envelope) return end(why ?? 'session-ended');
    let effect: DecisionRecord['effect'] = 'deny', reason = 'policy-error';
    try { const d = await this.#port(() => policy.authorize(session, j.record.action)); if (d?.effect === 'allow' || d?.effect === 'needs-approval') effect = d.effect; reason = typeof d?.reason === 'string' ? d.reason : 'policy'; } catch { /* stays refused */ }
    const a = j.record.action, record: DecisionRecord = {
      requestId: String(envelope.input['requestId']), subject: session.subject, project: session.project, environment: session.environment, tool: a.tool, variant: a.variant, risk: a.risk,
      targetDigest: digestJson(a.target), inputDigest: a.inputDigest, policyEpoch: epoch, effect, reason: `dispatch:${reason}`, at: isoTime(clock),
    };
    let auditId: string;
    try { auditId = await this.#port(() => audit.decide(record)); if (!validate(REF, auditId).valid) throw new Error('no reference'); } catch { return end('audit-unavailable'); }
    if (effect !== 'allow') return end('not-authorized', auditId);
    /** The stored permission was not used, and its record says so. */
    const unused = async (why: string): Promise<State> => { const state = await end(why, auditId); await this.#close(j, auditId, 'denied', 'DENIED'); return state; };
    if ((why = barred())) return unused(why);
    if (!this.#valid(j, l) || !is('reserved')) return unused('lease-ended');
    try { await this.#port(() => ledger.start(j.record.jobRef, auditId)); } catch { return unused('ledger-unavailable'); }
    // A cancel, a new lease, a revocation or a stop may have come meanwhile. Not every stop changes the
    // revision, so policy is asked once more. After its answer nothing waits before the send.
    let last: Decision['effect'] = 'deny';
    try { last = (await this.#port(() => policy.authorize(session, j.record.action)))?.effect; } catch { /* stays refused */ }
    if (!this.#valid(j, l) || !is('reserved')) return unused('lease-ended');
    if (last !== 'allow' || (why = barred())) return unused(why ?? 'not-authorized');

    j.dispatchAuditId = auditId;
    this.#move(j, 'sent', 'sent'); j.sentAt = clock.now();
    const ctl = new AbortController();
    let outcome: 'accepted' | 'rejected' | 'not-sent' | 'unclear' = 'unclear';
    try { outcome = await this.#within(adapter.send(envelope, { jobRef: j.record.jobRef, action: a, session, signal: ctl.signal }), this.#limits.sendMs, ctl); } catch { /* It may have arrived. */ }
    if (!this.#valid(j, l) || !is('sent')) return j.state;
    if (outcome === 'rejected' || outcome === 'not-sent') { await this.#settle(j, 'failed', outcome === 'rejected' ? 'provider-refused' : 'not-sent'); return j.state; }
    this.#move(j, 'verifying', outcome === 'accepted' ? 'accepted' : 'no-clear-answer');
    await this.#verify(j, l);
    return j.state;
  }

  /** Reads the target until the change shows or time runs out. It cannot send: it has no input. */
  async #verify(j: Job, l: Lease): Promise<void> {
    if (j.unstored) {
      // Without it no outcome could be stored. If it fails, the job ends as unknown.
      try { await this.#port(() => this.#d.ledger.start(j.record.jobRef, j.dispatchAuditId!)); j.unstored = false; } catch { /* unknown below */ }
      if (!this.#valid(j, l) || j.state !== 'verifying') return;
    }
    const { clock, adapter } = this.#d, until = (j.sentAt ?? clock.now()) + this.#limits.verifyMs;
    for (let n = 0; ; n++) {
      const ctl = new AbortController();
      let seen: 'applied' | 'absent' | 'never' | 'unclear' = 'unclear';
      try { seen = await this.#within(adapter.readback({ ...j.record, dispatchAuditId: j.dispatchAuditId }, ctl.signal), this.#limits.readMs, ctl); } catch { /* unclear */ }
      if (!this.#valid(j, l) || j.state !== 'verifying') return;
      if (seen === 'applied') return this.#settle(j, 'done', 'change-observed');
      if (seen === 'never') return this.#settle(j, 'failed', 'change-did-not-happen');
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
        j.leaseEnds = null;
        if (j.attempts >= this.#limits.attempts) { await this.#drop(j, 'too-many-attempts'); continue; }
        j.fence++;
        this.#move(j, 'queued', 'lease-ended');
      }
      if (j.state === 'queued' && j.leaseEnds === null && (j.reason === 'restarted' || now - j.record.createdAt >= this.#limits.queueMs)) await this.#drop(j, j.reason === 'restarted' ? 'restarted' : 'deadline');
      if (isSettled(j.state) && j.settledAt !== null && now - j.settledAt >= this.#limits.keepMs) this.#jobs.delete(ref);
    }
    const kept = new Map<string, number>();
    for (const [ref, j] of [...this.#jobs].reverse()) if (isSettled(j.state)) { const n = (kept.get(j.record.owner) ?? 0) + 1; kept.set(j.record.owner, n); if (n > this.#limits.keptPerOwner) this.#jobs.delete(ref); }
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
