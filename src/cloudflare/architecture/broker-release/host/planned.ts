// Runs the plans of #89 under the policy engine (#83) and the ledger (#84).
//
// `execute` of the planner is the only path from a plan to a write, and
// `AuditedPolicy.run` is the only path from an approval to an action. Here the
// first runs inside the second. So there is one approval, one reservation and
// one record: the planner's ledger is a view of that record and keeps nothing.
import { AsyncLocalStorage } from 'node:async_hooks';
import { digestJson } from '../../../../core/digest.ts';
import { Refusal } from '../../../../core/refusal.ts';
import type { Plan } from '../../catalog/index.ts';
import {
  type ChangePlan, type DispatchRequest, type DispatchResult, type EffectPorts, type EffectReceipt, type EffectResult, type Entry as PlannerEntry, type Evidence, execute, type Grant, type Guard, type Kind, KINDS, type Ledger as PlannerLedger,
  MAX_START_DELAY_MS, planData, planProblems, QUIET_MS, type Snapshot, stateDigest,
} from '../../../changes/planner/index.ts';
import { AcceptedUnseen, AuditedPolicy, type Entry, Ledger, NotSent, type Outcome, ProviderRefused } from '../../../identity/audit/index.ts';
import { type ActionRequest, type ApprovalRequest, type DispatchContext, type LeaseFor, PolicyEngine, type PolicyOptions, type SignedApproval } from '../../../identity/policy/index.ts';
import type { ProfileAuthority, ResourceHandle, TrustedSession } from '../../../identity/profile/index.ts';
import { assigned, projectRef, resourceRef, subjectRef, targetOf } from './refs.ts';
import { JournalPlanStore } from './plan-store.ts';

/** Reads the provider. `lease` opens a read credential for this one resource and ends with the read. */
export interface StateReader {
  read(resource: ResourceHandle, kind: Kind, targetRef: string, lease: LeaseFor): Promise<Snapshot>;
  landed?(resource: ResourceHandle, kind: Kind, idempotencyDigest: string, lease: LeaseFor): Promise<boolean>;
}
/** Sends the one write. `lease` opens the credential that the class of this action allows. */
export interface ChangeSender { dispatch(request: DispatchRequest, resource: ResourceHandle, lease: LeaseFor): Promise<DispatchResult> }

export interface PlannedOptions extends Pick<EffectPorts, 'clock' | 'catalogue' | 'policy' | 'prices' | 'desired' | 'ownership' | 'evidence'> {
  readonly authority: ProfileAuthority;
  readonly plans: JournalPlanStore;
  readonly reader: StateReader;
  readonly sender: ChangeSender;
  /**
   * Whether a plan of this kind may only run with a guard, the last check of the flow that made it (a release, a migration, an edge change, a recovery).
   * It has to be answered, so that no host drops those checks without saying so.
   */
  readonly needsGuard: (plan: ChangePlan) => boolean;
  /** For tests and exercises: allows records and plans that end with the process. It has to be said, so that no real host gets them by accident. */
  readonly simulated?: true;
}
export interface ApplyRequest {
  readonly planRef: string;
  readonly requestId: string;
  readonly deadlineMs?: number;
  /** Runs right before the write, once the target is reserved. It can only stop it. */
  readonly guard?: Guard;
}
export interface ApplyResult {
  readonly status: 'ok' | 'denied' | 'unavailable' | 'failed' | 'pending' | 'unknown';
  readonly code: string | null;
  /** Null only when nothing could be recorded. */
  readonly auditId: string | null;
  readonly duplicateOf: string | null;
  readonly receipt: EffectReceipt | null;
}

/**
 * Words of the planner that may stand in a record. Give them to the ledger as `reasons`,
 * which drops every other word.
 */
export const PLANNER_REASONS: ReadonlySet<string> = new Set([
  'APPROVALS_MISSING', 'APPROVER_NOT_HUMAN', 'COST_CHANGED', 'COST_OVER_CAP', 'COST_UNKNOWN', 'DEPENDENCY_MISSING', 'DEPENDENTS_EXIST', 'DESIRED_CHANGED', 'DESIRED_INVALID', 'DESIRED_MISMATCH', 'DESTRUCTIVE_DISABLED', 'FORBIDDEN_COMMAND', 'FORBIDDEN_SECRET', 'FORBIDDEN_SQL', 'FORBIDDEN_URL',
  'GRANT_EXPIRED', 'GUARD', 'GUARD_MISSING', 'GRANT_MISMATCH', 'GRANT_MISSING', 'GRANT_TOO_WEAK', 'NAME_TAKEN', 'NO_CHANGE', 'OMITTED_FIELD', 'OPERATION_CHANGED', 'OWNER_CONFLICT', 'OWNER_MISMATCH', 'OWNER_PARTIAL', 'OWNER_PENDING', 'OWNER_UNVERIFIED',
  'PLAN_EXPIRED', 'PLAN_FOREIGN', 'PLAN_INVALID', 'PLAN_MISMATCH', 'POLICY_CHANGED', 'RECOVERY_UNVERIFIED', 'REQUEST_INVALID', 'REVIEW_ONLY', 'SOURCE_UNAVAILABLE', 'STALE_STATE', 'UNREADABLE',
]);

interface About { readonly plan: ChangePlan; readonly evidence: Evidence | null }
/** Beyond the time in which a change shows itself, as in the planner. */
const MARGIN_MS = 30_000;

export class PlannedChanges {
  readonly #o: PlannedOptions;
  #engine: PolicyEngine | null = null;
  #ledger: Ledger | null = null;
  #audited: AuditedPolicy | null = null;
  /** The plan that the current work is about. The engine asks for the state of a target, and only the plan says which kind of state. */
  readonly #about = new AsyncLocalStorage<About>();
  constructor(options: PlannedOptions) { this.#o = options; }

  /** What the policy engine asks. Give these to `PolicyOptions` and, with `settleMs`, to `AuditedPolicyOptions`. */
  readonly ports: Pick<PolicyOptions, 'plan' | 'observe'> & Required<Pick<PolicyOptions, 'recovery'>> & { readonly settleMs: (entry: Entry) => number } = {
    plan: (session, planRef) => this.#shared(session, planRef),
    observe: async (session, target, lease) => {
      const resource = this.#o.authority.open(session, target), plan = this.#about.getStore()?.plan ?? this.#unknownAt(resource);
      if (!plan) throw new Refusal('STATE_UNAVAILABLE', 'only the state that a plan is about can be read');
      // Nobody can see such a value, so a read says neither that the write arrived nor that it did not.
      if (KINDS[plan.target.kind].hidden && this.#unknownAt(resource)) throw new Refusal('STATE_UNAVAILABLE', 'the provider never shows this value');
      const digest = digestOf(await this.#o.reader.read(resource, plan.target.kind, plan.target.ref, lease), plan);
      if (digest === null) throw new Refusal('STATE_UNAVAILABLE', 'the state of the target is not fully known');
      return digest;
    },
    recovery: (evidenceRef) => { const e = this.#about.getStore()?.evidence; return e?.ref === evidenceRef && e.verified && Date.parse(e.expiresAt) > this.#o.clock.now(); },
    // Without its plan nobody knows how long a change takes to show, so then only a person can say that it did not happen.
    settleMs: ({ facts }) => { const plan = facts.planRefDigest === null ? null : this.#o.plans.byRefDigest(facts.planRefDigest); return plan ? Math.max(QUIET_MS, KINDS[plan.target.kind].settleMs + MAX_START_DELAY_MS + MARGIN_MS) : Number.POSITIVE_INFINITY; },
  };

  /** Once, before anything else. The engine needs the ports, and these need the engine. */
  connect(o: { readonly engine: PolicyEngine; readonly ledger: Ledger; readonly audited: AuditedPolicy }): void {
    if (this.#engine) throw new Error('this is already connected');
    const real = o.engine instanceof PolicyEngine && o.ledger instanceof Ledger && o.audited instanceof AuditedPolicy && this.#o.plans instanceof JournalPlanStore;
    if (!real) throw new Refusal('HOST_UNSAFE', 'approvals, records and plans need the real engine, ledger and store');
    if (!this.#o.simulated && !(o.ledger.durable && this.#o.plans.durable)) throw new Refusal('HOST_UNSAFE', 'records and plans have to outlive the process');
    this.#engine = o.engine; this.#ledger = o.ledger; this.#audited = o.audited;
  }

  /** What an approver has to sign for this plan. They read the plan itself, by the reference in it, which comes from its digest. */
  async requestApproval(session: TrustedSession, planRef: string): Promise<ApprovalRequest> {
    const { engine } = this.#parts(), about = await this.#know(planRef);
    if (!about || planProblems(about.plan).length) throw new Refusal('PLAN_INVALID', 'there is no such plan that follows the rules of today');
    return this.#about.run(about, () => engine.requestApproval(session, this.#action(session, about.plan), about.plan.beforeDigest));
  }

  /** Carries out an approved plan at most once. The caller names a plan, and may add a check that can stop it: no approval, class, target or state. */
  async apply(session: TrustedSession, { planRef, requestId, deadlineMs, guard }: ApplyRequest): Promise<ApplyResult> {
    const { audited, engine } = this.#parts();
    // Without a live session there is nobody to record.
    this.#o.authority.assertSession(session);
    let about: About | null, action: ActionRequest;
    try {
      about = await this.#know(planRef);
      if (!about || planProblems(about.plan).length) throw new Refusal('PLAN_INVALID', 'there is no such plan that follows the rules of today');
      action = { ...this.#action(session, about.plan), requestId };
      if (typeof guard !== 'function' && this.#o.needsGuard(about.plan) !== false) throw new Refusal('GUARD_MISSING', 'a plan of this kind runs only with the last check of its own flow');
    } catch (e) { return this.#deny(session, about! ?? null, e instanceof Refusal ? e.code : 'SOURCE_UNAVAILABLE', requestId); }
    const { plan } = about, request = { requestId, projectRef: projectRef(session), actorRef: subjectRef(session.subject), plan, ...(deadlineMs === undefined ? {} : { deadlineMs }) };
    return this.#about.run(about, async () => {
      const decision = engine.authorize(session, action, plan.beforeDigest);
      // Everything that the planner can refuse without a request is asked first, so that it does not cost the approval.
      if (decision.outcome === 'approved' && this.#ledger!.byPlan(plan.ref) === null) {
        const objection = await this.#objection({ ...request, grantRef: decision.approvalRef });
        if (objection !== null) return this.#deny(session, about, objection, requestId);
      }
      let receipt: EffectReceipt | null = null;
      const done = await audited.run(session, action, async (context) => {
        const { out, sent } = await this.#effect(session, context, request, guard ?? null);
        receipt = out.receipt;
        if (out.status === 'ok' && out.code !== 'APPLIED_WITHOUT_ACK' && out.receipt) return { value: out.receipt };
        if (!sent || out.code === 'NOT_SENT') throw new NotSent(out.code);
        if (out.code === 'PROVIDER_REJECTED') throw new ProviderRefused();
        if (out.code === 'PROPAGATING' || out.code.startsWith('ACCEPTED_')) throw new AcceptedUnseen();
        // The ledger reads the target again and keeps it quiet, because the write may still be on its way.
        throw new Error('no usable answer');
      });
      return { status: done.status, code: done.code, auditId: done.auditId, duplicateOf: done.duplicateOf, receipt };
    });
  }

  /** Reads the target of a plan whose outcome is unknown. Null while it still is. Works after a restart and in another session of the project. */
  async settle(session: TrustedSession, planRef: string): Promise<Outcome | null> {
    const { audited, ledger } = this.#parts(), about = await this.#know(planRef), entry = ledger.byPlan(planRef);
    if (!about || !entry) throw new Refusal('PLAN_INVALID', 'this plan was never carried out');
    targetOf(this.#o.authority.profile(session), about.plan);
    if (entry.status === 'succeeded') return 'applied';
    if (entry.status === 'failed') return 'not-applied';
    return this.#about.run(about, () => audited.reconcile(session, entry.auditId));
  }
  /** Plans that have to be settled before another write of this project may start. */
  unsettled(): readonly string[] { return this.#parts().ledger.unresolved().flatMap((e) => (e.facts.planRefDigest === null ? [] : this.#o.plans.byRefDigest(e.facts.planRefDigest)?.ref ?? [])); }

  // ---- Inside -------------------------------------------------------------

  #parts(): { readonly engine: PolicyEngine; readonly ledger: Ledger; readonly audited: AuditedPolicy } {
    if (!this.#engine || !this.#ledger || !this.#audited) throw new Error('connect the policy engine and its ledger first');
    return { engine: this.#engine, ledger: this.#ledger, audited: this.#audited };
  }

  /** The plan of the unknown write on this resource, for whoever settles by record and not by plan. The ledger lets no second write start there. */
  #unknownAt({ alias, kind }: ResourceHandle): ChangePlan | null {
    const facts = this.#ledger?.unresolved().find((e) => e.facts.targetAlias === alias && e.facts.targetKind === kind)?.facts;
    return facts?.planRefDigest ? this.#o.plans.byRefDigest(facts.planRefDigest) : null;
  }

  async #know(planRef: string): Promise<About | null> {
    const plan = this.#o.plans.read(planRef);
    if (!plan) return null;
    const { evidenceRef } = plan.recovery, evidence = evidenceRef === null ? null : await this.#o.evidence.get(evidenceRef);
    return { plan, evidence: evidence?.environment === plan.target.environment ? evidence : null };
  }

  #action(session: TrustedSession, plan: ChangePlan): ActionRequest & { readonly planRef: string } {
    if (!plan.operation) throw new Refusal(plan.status === 'no-op' ? 'NO_CHANGE' : 'REVIEW_ONLY', 'there is nothing here for an executor');
    const { evidenceRef } = plan.recovery;
    return { operation: plan.operation.id, target: this.#o.authority.resolve(session, targetOf(this.#o.authority.profile(session), plan)).ref, planRef: plan.ref, ...(evidenceRef === null ? {} : { recoveryEvidenceRef: evidenceRef }) };
  }

  /** The plan in the shared form of #62, for this session. Its reference stands for every other field: it is made of the digest of them all. */
  #shared(session: TrustedSession, planRef: string): Plan | null {
    const plan = this.#o.plans.read(planRef);
    if (!plan || plan.dispatch !== 'executor') return null;
    const { action, scopeRef: _account, preconditions: _own, policyRevision: _revision, ref, beforeDigest, afterDigest, artifactDigest, risk, estimatedCost, expiry, rollbackRef } = planData(plan);
    // The planner checks its own policy revision and all other preconditions, twice, in `execute`.
    return {
      ref, action, scopeRef: this.#action(session, plan).target, beforeDigest, afterDigest, ...(artifactDigest === undefined ? {} : { artifactDigest }), preconditions: ['state-unchanged'], risk,
      ...(estimatedCost === undefined ? {} : { estimatedCost }), expiry, rollbackRef, policyRevision: session.policyRevision,
    } as Plan;
  }

  #sources(): Pick<EffectPorts, 'clock' | 'catalogue' | 'policy' | 'prices' | 'desired' | 'ownership' | 'evidence' | 'approvals'> {
    const { clock, catalogue, policy, prices, desired, ownership, evidence } = this.#o;
    return { clock, catalogue, policy, prices, desired, ownership, evidence, approvals: { get: async (ref) => grantOf(this.#engine!.approval(ref), this.#about.getStore()?.plan ?? null, this.#o.authority) } };
  }

  /** Asks `execute` with a ledger that takes no reservation. It stops there, before any request. */
  async #objection(request: Parameters<typeof execute>[0]): Promise<string | null> {
    let willing = false;
    const never = (): never => { throw new Error('this is only a question'); };
    const ledger: PlannerLedger = {
      find: async () => null, unanswered: async () => null, get: async () => null, start: never, abandon: never, finalize: never, reconcile: never, reserve: never,
      async recordDecision(d) { if (d.outcome === 'allowed') { willing = true; return never(); } return 'ref_question-only-000000'; },
    };
    const { code } = await execute(request, { ...this.#sources(), ledger, observer: { read: never }, provider: { dispatch: never } });
    return willing ? null : code;
  }

  async #effect(session: TrustedSession, context: DispatchContext, request: Omit<Parameters<typeof execute>[0], 'grantRef'>, guard: Guard | null): Promise<{ readonly out: EffectResult; readonly sent: boolean }> {
    const { engine, ledger } = this.#parts(), { decision, target, lease } = context, plan = request.plan as ChangePlan;
    const own = ledger.byPlan(plan.ref);
    // The engine has just reserved it, and the ledger has stored the start.
    if (decision.outcome !== 'approved' || own?.status !== 'started' || own.facts.approvalRef !== decision.approvalRef) throw new NotSent('ILLEGAL_TRANSITION');
    const { approvalRef } = decision;
    let entry: PlannerEntry = {
      ref: own.auditId, projectRef: request.projectRef, environment: plan.target.environment, actorRef: request.actorRef, operation: decision.operation, idempotencyDigest: digestJson({ plan: plan.ref }), planRef: plan.ref, planDigest: plan.digest,
      targetRef: plan.target.ref, grantRef: approvalRef, state: 'reserved', code: 'RESERVED', startedAt: null, receiptDigest: null,
    };
    let sent = false;
    const change = (c: Partial<PlannerEntry>): PlannerEntry => (entry = { ...entry, ...c });
    const view: PlannerLedger = {
      // It is recorded already, by the ledger itself. How it ends is recorded there too.
      recordDecision: async () => own.auditId,
      reserve: async () => ({ status: 'reserved', entry }),
      start: async (_ref, startedAt) => change({ state: 'pending', code: 'STARTED', startedAt }),
      abandon: async (_ref, code) => change({ state: 'failed', code }),
      finalize: async (_ref, state, code, receiptDigest) => change({ state, code, receiptDigest }),
      reconcile: async () => { throw new Refusal('ILLEGAL_TRANSITION', 'only the ledger settles a write'); },
      get: async () => entry, find: async () => entry,
      // The ledger has refused the reservation if the target has to stay quiet.
      unanswered: async () => null,
    };
    const { authority, reader, sender } = this.#o;
    const look = <T>(ref: string, kind: Kind, work: (handle: ResourceHandle, lease: LeaseFor) => Promise<T>): Promise<T> => {
      const a = assigned(authority.profile(session), kind, ref);
      if (!a) throw new Refusal('NOT_ASSIGNED', 'this is not a resource of the project');
      const handle = authority.resolve(session, a);
      return engine.reading(session, handle.ref, (l) => work(handle, l));
    };
    const { landed } = reader;
    const out = await execute({ ...request, grantRef: approvalRef }, {
      ...this.#sources(), ledger: view,
      observer: {
        read: async (ref, kind) => look(ref, kind, (handle, l) => reader.read(handle, kind, ref, l)),
        ...(landed ? { landed: async (ref: string, kind: Kind, mark: string) => look(ref, kind, (handle, l) => landed.call(reader, handle, kind, mark, l)) } : {}),
      },
      provider: {
        dispatch: async (q) => {
          // Reading took time. A stop or a revocation since then still counts. A rejection is refused by the engine from the start of the effect on, and whoever rejects is told so.
          try { authority.assertSession(session); } catch { return { kind: 'not-sent', code: 'SESSION_NOT_LIVE' }; }
          if (engine.approval(approvalRef) === null || !engine.discover(session).includes(decision.operation)) return { kind: 'not-sent', code: 'APPROVAL_REQUIRED' };
          sent = true;
          // A store may take a while to open a credential. After the time of the write a sender gets none.
          const inTime: LeaseFor = async (group) => {
            const opened = await lease(group);
            if (!(Date.parse(q.notAfter) > this.#o.clock.now())) throw new Refusal('TOO_LATE', 'the time of this write has ended');
            return opened;
          };
          const answer = await sender.dispatch(q, target, inTime);
          // Also if nobody waits for it any more.
          if (answer.kind === 'accepted') await ledger.accept(own.auditId);
          return answer;
        },
      },
    }, guard);
    return { out, sent };
  }

  async #deny(session: TrustedSession, about: About | null, code: string, requestId: string): Promise<ApplyResult> {
    const { ledger, engine } = this.#parts(), plan = about?.plan ?? null, operation = plan?.operation?.id ?? '';
    let place: { targetAlias: string; targetKind: string } | null = null;
    try { if (plan) { const { alias, kind } = targetOf(this.#o.authority.profile(session), plan); place = { targetAlias: alias, targetKind: kind }; } } catch { /* its name is not for this project to know */ }
    // Without the digest of the plan alone: the ledger takes that as a sign that the plan was used.
    const facts = { actor: session.subject, operation: engine.registered(operation) ? operation : 'unregistered', policyRevision: session.policyRevision, inputDigest: digestJson({ planRef: plan?.ref ?? null, requestId }), ...place };
    try { return { status: 'denied', code, auditId: await ledger.recordDecision({ decision: 'deny', reason: code, facts }), duplicateOf: null, receipt: null }; } catch (e) {
      if (!(e instanceof Refusal)) throw e;
      return { status: 'unavailable', code: 'AUDIT_UNAVAILABLE', auditId: null, duplicateOf: null, receipt: null };
    }
  }
}

/** Null when the state is not known in full. A field that nobody understands could be the one that differs. */
function digestOf(s: Snapshot, { target }: ChangePlan): string | null {
  const known = !s.unknownFields.length && s.complete && s.state !== 'inaccessible' && (s.state === 'absent') === (s.value === null) && s.targetRef === target.ref && s.kind === target.kind && s.environment === target.environment;
  return known ? stateDigest(s.kind, s.value) : null;
}

/** The signed approval in the words of the planner. Every field comes from what was signed, and none from the plan that is about to run. */
export function grantOf(a: SignedApproval | null, plan: ChangePlan | null, authority: ProfileAuthority): Grant | null {
  const r = a?.request;
  if (!a || !r?.plan || !plan || r.plan.ref !== plan.ref || !authority.isCurrentEpoch(r.epoch)) return null;
  // The approver signed for this target. If the plan means another one, its reference differs.
  if (resourceRef(r, r.target.kind, r.target.alias) !== plan.target.ref) return null;
  return {
    ref: a.ref, planRef: r.plan.ref, planDigest: plan.digest, projectRef: projectRef(r), environment: r.environment, scopeRef: plan.scopeRef, risk: r.risk, policyRevision: plan.policyRevision, actorRef: subjectRef(r.subject),
    approvals: a.approvers.map(({ approver, receivedAt }) => ({ principalRef: subjectRef(approver), principalKind: approver.startsWith('person:') ? 'human' : 'service', at: receivedAt })), expiresAt: r.expiresAt,
  };
}
