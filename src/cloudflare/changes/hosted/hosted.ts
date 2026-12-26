// Runs the changes of #96 to #99 on the host of #106: under the policy engine
// (#83), with a signed approval, on the durable ledger (#84). An executor keeps
// its own last check. It runs here right before the one request, and a kind of
// change that has such a check is never sent without it.
import { AsyncLocalStorage } from 'node:async_hooks';
import type { Clock } from '../../../core/clock.ts';
import { digestJson } from '../../../core/digest.ts';
import { Refusal } from '../../../core/refusal.ts';
import { assigned, type ChangeSender, type JournalPlanStore, type PlannedChanges, projectRef, type StateReader, subjectRef, targetOf } from '../../architecture/broker-release/host/index.ts';
import type { Ledger as Journal, Outcome } from '../../identity/audit/index.ts';
import type { ActionRequest, PolicyEngine } from '../../identity/policy/index.ts';
import type { ProfileAuthority, TrustedSession } from '../../identity/profile/index.ts';
import { lookInTurn } from '../../mcp/jobs/host.ts';
import {
  type ApprovalSource, type ChangePlan, type EffectHost, type EffectRequest, type EffectResult, type Entry, type Guard, type Kind, OPEN_STATES, type Provider, type Observer, parseTime, planProblems,
} from '../planner/index.ts';
import { type DeskOptions, ReconciliationDesk } from '../reconcile/index.ts';
import type { LeasedTransport, Lend } from './leased.ts';
import { LedgerView } from './view.ts';

/** The adapter of one change issue, on a transport that this host leases credentials to. */
export interface Executor {
  readonly kinds: readonly Kind[];
  readonly adapter: Observer & Provider;
  readonly transport: LeasedTransport;
  /** Other targets that the last check or the write reads, such as the frontend of a release. */
  readonly around?: (plan: ChangePlan) => readonly { readonly ref: string; readonly kind: Kind }[];
}
export interface HostedOptions { readonly clock: Clock; readonly authority: ProfileAuthority; readonly plans: JournalPlanStore; readonly executors: readonly Executor[] }
export interface HostParts { readonly changes: PlannedChanges; readonly engine: PolicyEngine; readonly ledger: Journal }

/** Whether the write of this plan may leave now. */
export type Witness = (planRef: string) => Promise<boolean>;
interface Work { readonly session: TrustedSession; readonly plan: ChangePlan }

export class HostedChanges {
  readonly #o: HostedOptions;
  readonly #executors: ReadonlyMap<Kind, Executor>;
  readonly #work = new AsyncLocalStorage<Work>();
  readonly #witness = new AsyncLocalStorage<{ readonly ask: Witness; readonly still: () => boolean }>();
  #parts: HostParts | null = null;

  constructor(options: HostedOptions) {
    this.#o = options;
    const all = options.executors.flatMap((e) => e.kinds.map((k) => [k, e] as const));
    this.#executors = new Map(all);
    if (this.#executors.size !== all.length) throw new TypeError('two executors take the same kind of change');
  }
  /** Once, after `PlannedChanges` was made with the reader and the sender below. */
  connect(parts: HostParts): void { if (this.#parts) throw new Error('this is already connected'); this.#parts = parts; }

  /** For `PlannedOptions`. */
  readonly reader: StateReader = {
    read: (_resource, kind, targetRef, lease) => { const e = this.#of(kind); return e.transport.under({ read: async (group, work) => (await lease(group)).use(work), write: null }, () => e.adapter.read(targetRef, kind)); },
    landed: async (_resource, kind, mark, lease) => {
      const e = this.#of(kind), plan = this.#work.getStore()?.plan;
      return plan !== undefined && e.adapter.landed !== undefined && e.transport.under({ read: async (group, work) => (await lease(group)).use(work), write: null }, () => e.adapter.landed!(plan.target.ref, kind, mark));
    },
  };
  /** For `PlannedOptions`. A plan that comes without the last check of its executor is refused, and its approval stays unused. */
  readonly needsGuard = (): boolean => true;
  /** For `PlannedOptions`. It is called after every check of the planner and the policy engine, for the one write. */
  readonly sender: ChangeSender = {
    dispatch: async (request, resource, lease) => {
      const work = this.#work.getStore(), notSent = { kind: 'not-sent', code: 'NOT_SENT' } as const;
      if (!work || work.plan.target.ref !== request.targetRef || digestJson({ plan: work.plan.ref }) !== request.idempotencyDigest) return notSent;
      const { session, plan } = work, e = this.#of(plan.target.kind), own = targetOf(this.#o.authority.profile(session), plan);
      // Policy opened the credential for this resource, so the plan has to mean the same one.
      if (own.kind !== resource.kind || own.alias !== resource.alias) return notSent;
      // Another journal, such as the queue of the jobs, may want a line about the write before it leaves.
      const witness = this.#witness.getStore();
      if (witness && !(await witness.ask(plan.ref))) return notSent;
      // The ledger had the intent of this write before its last check ran. Another write may have lost its answer meanwhile, and then nobody knows what this one would meet.
      const clear = (): boolean => this.#connected().ledger.unresolved().length === 0;
      if (!clear()) return { kind: 'not-sent', code: 'RECONCILE_FIRST' };
      let gone = false, over = false;
      // `over` is a second barrier: the policy engine refuses a credential for an attempt that has ended, too.
      const mayLeave = (): boolean => !over && parseTime(request.notAfter) > this.#o.clock.now() && (witness?.still() ?? true);
      const write = { permission: plan.operation!.permission, lend: (async (group, go) => (await lease(group)).use((material) => {
        // Opening the credential takes time, so both are asked again, with nothing to wait for before the bytes leave.
        if (!clear()) throw new Refusal('RECONCILE_FIRST', 'another write lost its answer meanwhile');
        if (!mayLeave()) throw new Refusal('TOO_LATE', 'the time of this write has ended');
        gone = true; return go(material);
      })) as Lend };
      try { return await e.transport.under({ read: this.#lend(session, plan, e), write }, () => e.adapter.dispatch(request)); } catch (error) {
        // Without a credential no byte left. After that nobody knows.
        if (!gone) return notSent;
        throw error;
      } finally { over = true; }
    },
  };

  /** The ports that an executor of this session uses in place of its stand-ins. */
  for(session: TrustedSession): { readonly host: EffectHost; readonly ledger: LedgerView; readonly approvals: ApprovalSource; readonly plans: JournalPlanStore; readonly projectRef: string; readonly actorRef: string; readonly observer: Observer } {
    const { engine, ledger: journal } = this.#connected(), { plans, authority } = this.#o, profile = authority.profile(session), project = projectRef(profile);
    const ledger = new LedgerView({ journal, plans, projectRef: project, actorRef: subjectRef, subject: session.subject });
    return {
      ledger, plans, projectRef: project, actorRef: subjectRef(session.subject),
      host: { run: (request, guard) => this.#run(session, ledger, request, guard), look: (entryRef, plan) => this.#look(session, ledger, entryRef, plan) },
      observer: { read: (ref, kind) => this.reading(session, { ref, kind }, () => this.#of(kind).adapter.read(ref, kind)) },
      // Only who signed. What they signed for is checked by the policy engine and the planner.
      approvals: {
        get: async (grantRef) => {
          const a = engine.approval(grantRef), plan = a?.request.plan ? plans.read(a.request.plan.ref) : null;
          if (!a || !plan) return null;
          return {
            ref: a.ref, planRef: plan.ref, planDigest: plan.digest, projectRef: projectRef(a.request), environment: a.request.environment, scopeRef: plan.scopeRef, risk: a.request.risk, policyRevision: plan.policyRevision, actorRef: subjectRef(a.request.subject), expiresAt: a.request.expiresAt,
            approvals: a.approvers.map(({ approver, receivedAt }) => ({ principalRef: subjectRef(approver), principalKind: approver.startsWith('person:') ? 'human' as const : 'service' as const, at: receivedAt })),
          };
        },
      },
    };
  }

  /** The approval that would let this session carry out the plan now, or null. It uses nothing up. */
  grantRef(session: TrustedSession, plan: ChangePlan): string | null {
    const d = this.#connected().engine.authorize(session, this.#action(session, plan), plan.beforeDigest);
    return d.outcome === 'approved' ? d.approvalRef : null;
  }

  /** Lets an adapter read around one target outside of an approved change, such as for a plan or a review. It cannot write. */
  async reading<T>(session: TrustedSession, target: { readonly ref: string; readonly kind: Kind }, work: () => Promise<T>, around: readonly { readonly ref: string; readonly kind: Kind }[] = []): Promise<T> {
    this.#o.authority.assertSession(session);
    return this.#of(target.kind).transport.under({ read: this.#lendFor(session, [target, ...around]), write: null }, work);
  }

  /** The operator's desk for these changes. `audit` is what the host gave its `AuditedPolicy`. */
  desk({ audit, jobs }: Omit<DeskOptions, 'read'>): ReconciliationDesk { return new ReconciliationDesk({ audit, read: (session, auditId) => this.settle(session, auditId), ...(jobs ? { jobs } : {}) }); }

  /**
   * Asks `witness` once before each write that `work` makes. Unless it says true, nothing is sent. One that is set around another one is asked as well.
   * `still` is asked again when the credential is open and the write is about to leave. A witness with a time limit needs it.
   */
  witnessed<T>(witness: Witness, work: () => Promise<T>, still: () => boolean = () => true): Promise<T> {
    const outer = this.#witness.getStore();
    return this.#witness.run(outer ? { ask: async (planRef) => (await outer.ask(planRef)) && (await witness(planRef)), still: () => outer.still() && still() } : { ask: witness, still }, work);
  }

  /** Reads the target of an unknown write once more. Null while nobody can tell. Only the plan says what the state of its target is, and which executor can read it. */
  async settle(session: TrustedSession, auditId: string): Promise<Outcome | null> {
    const { changes, ledger } = this.#connected(), digest = ledger.entry(auditId)?.facts.planRefDigest ?? null, plan = digest === null ? null : this.#o.plans.byRefDigest(digest);
    if (!plan) throw new Refusal('PLAN_MISSING', 'the plan of this change is not in the store');
    return this.#work.run({ session, plan }, () => changes.settle(session, plan.ref));
  }

  // ---- Inside -------------------------------------------------------------

  #connected(): HostParts { if (!this.#parts) throw new Error('connect the host first'); return this.#parts; }
  #of(kind: Kind): Executor { const e = this.#executors.get(kind); if (!e) throw new Refusal('NO_EXECUTOR', 'nothing here changes or reads this kind of resource'); return e; }

  #action(session: TrustedSession, plan: ChangePlan): ActionRequest {
    if (!plan.operation) throw new Refusal('REVIEW_ONLY', 'there is nothing here for an executor');
    const { evidenceRef } = plan.recovery, { authority } = this.#o;
    return { operation: plan.operation.id, target: authority.resolve(session, targetOf(authority.profile(session), plan)).ref, planRef: plan.ref, ...(evidenceRef === null ? {} : { recoveryEvidenceRef: evidenceRef }) };
  }

  #lend(session: TrustedSession, plan: ChangePlan, e: Executor): Lend { return this.#lendFor(session, [plan.target, ...plan.dependencies, ...(e.around?.(plan) ?? [])]); }
  /** Opens the read under the first of these targets that policy lets read with this permission. Each is assigned to the project, or it is not asked. */
  #lendFor(session: TrustedSession, targets: readonly { readonly ref: string; readonly kind: Kind }[]): Lend {
    const { authority } = this.#o, { engine } = this.#connected(), profile = authority.profile(session);
    return async (group, work) => {
      for (const t of targets) {
        const a = assigned(profile, t.kind, t.ref);
        if (!a) continue;
        const handle = authority.resolve(session, a).ref;
        let opened = false;
        try { return await engine.reading(session, handle, async (lease) => { const c = await lease(group); opened = true; return c.use(work); }); } catch (error) { if (opened) throw error; }
      }
      throw new Refusal('NO_CREDENTIAL', `policy opens no credential for this read: ${group}`);
    };
  }

  /** The last check of an executor, with read permits only. The host runs it once the target is reserved. */
  #checked(session: TrustedSession, plan: ChangePlan, grantRef: string, guard: Guard): Guard {
    const e = this.#of(plan.target.kind);
    return async () => {
      // An approval that came after the first look is not the one that the caller named.
      if (this.#connected().ledger.byPlan(plan.ref)?.facts.approvalRef !== grantRef) return 'GRANT_MISMATCH';
      try { return await e.transport.under({ read: this.#lend(session, plan, e), write: null }, guard); } catch { return 'GUARD_UNREADABLE'; }
    };
  }

  async #run(session: TrustedSession, view: LedgerView, request: EffectRequest, guard: Guard | null): Promise<EffectResult> {
    const answer = (status: EffectResult['status'], code: string, more: Partial<EffectResult> = {}): EffectResult => ({ status, code, auditId: null, entryRef: null, receipt: null, attempts: [], ...more });
    const { changes, ledger } = this.#connected();
    const deny = async (code: string): Promise<EffectResult> => {
      const auditId = await ledger.recordDecision({ decision: 'deny', reason: code, facts: { actor: session.subject, operation: 'unregistered', policyRevision: session.policyRevision, inputDigest: digestJson({ requestId: request.requestId }) } }).catch(() => null);
      return answer('denied', auditId === null ? 'AUDIT_UNAVAILABLE' : code, { auditId });
    };
    this.#o.authority.assertSession(session);
    if (planProblems(request.plan).length) return deny('PLAN_INVALID');
    const plan = request.plan as ChangePlan;
    // The stored plan runs, so the caller's copy has to be that one.
    if (this.#o.plans.read(plan.ref)?.digest !== plan.digest) return deny('PLAN_MISMATCH');
    if (request.projectRef !== projectRef(this.#o.authority.profile(session)) || request.actorRef !== subjectRef(session.subject)) return deny('REQUEST_INVALID');
    if (ledger.byPlan(plan.ref) !== null) {
      // It ran, or tried to, and never runs again. Whoever asks gets what is known.
      try {
        const known = (await view.find(plan.ref))!, facts = { actor: session.subject, operation: known.operation, policyRevision: session.policyRevision, inputDigest: digestJson({ planRef: plan.ref, requestId: request.requestId }) };
        return answer(statusOf(known), 'DUPLICATE', { entryRef: known.ref, auditId: await ledger.recordDecision({ decision: 'duplicate', reason: 'DUPLICATE_REQUEST', facts, predecessor: known.ref }) });
      } catch { return answer('denied', 'AUDIT_UNAVAILABLE'); }
    } else {
      let given: string | null;
      try { given = this.grantRef(session, plan); } catch { given = null; }
      // An approval of this plan that the caller did not name is not theirs to use without knowing it. Without any, the engine says why below.
      if (given !== null && given !== request.grantRef) return deny('GRANT_MISMATCH');
    }
    if (!this.#executors.has(plan.target.kind)) return deny('NO_EXECUTOR');
    const done = await this.#work.run({ session, plan }, () => changes.apply(session, { planRef: plan.ref, requestId: request.requestId, ...(guard === null ? {} : { guard: this.#checked(session, plan, request.grantRef, guard) }), ...(request.deadlineMs === undefined ? {} : { deadlineMs: request.deadlineMs }) }));
    const { auditId } = done;
    let entry: Entry | null;
    try { entry = await view.find(plan.ref); } catch { return answer('unknown', 'AUDIT_UNAVAILABLE', { auditId }); }
    if (done.status === 'unavailable') return answer('denied', done.code ?? 'AUDIT_UNAVAILABLE', { auditId });
    if (done.duplicateOf !== null) return answer(entry ? statusOf(entry) : 'denied', 'DUPLICATE', { auditId, entryRef: entry?.ref ?? null });
    if (!entry || done.status === 'denied') return answer('denied', done.code ?? 'POLICY', { auditId, entryRef: entry?.ref ?? null });
    return answer(statusOf(entry), entry.code, { auditId, entryRef: entry.ref, receipt: done.receipt });
  }

  async #look(session: TrustedSession, view: LedgerView, entryRef: string, plan: ChangePlan): Promise<EffectResult> {
    const answer = (status: EffectResult['status'], code: string): EffectResult => ({ status, code, auditId: null, entryRef, receipt: null, attempts: [] });
    let entry: Entry | null;
    try { entry = await view.get(entryRef); } catch { return answer('unknown', 'AUDIT_UNAVAILABLE'); }
    if (!entry || entry.planRef !== plan.ref || entry.planDigest !== plan.digest) return answer('denied', 'ENTRY_MISMATCH');
    // One that is still running belongs to the call that runs it. The ledger closes it when the process starts again.
    if (!OPEN_STATES.includes(entry.state) || this.#connected().ledger.entry(entryRef)?.status !== 'unknown') return answer(statusOf(entry), entry.code);
    try {
      // One that hangs is given up, and then the case stays as it was.
      await lookInTurn(this.#connected().ledger, this.#o.clock, entryRef, () => this.#work.run({ session, plan }, () => this.#connected().changes.settle(session, plan.ref)));
      entry = await view.get(entryRef);
    } catch { return answer('unknown', 'UNREADABLE'); }
    return entry ? answer(statusOf(entry), entry.code) : answer('unknown', 'AUDIT_UNAVAILABLE');
  }
}

const statusOf = ({ state, code }: Entry): EffectResult['status'] => (state === 'succeeded' ? 'ok' : state === 'failed' ? 'failed' : state === 'reconciled' ? (code === 'NOT_APPLIED' ? 'failed' : 'ok') : state === 'unknown' ? 'unknown' : 'pending');
