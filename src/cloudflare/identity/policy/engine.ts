// Decides whether one session may run one registered operation on one target
// now, and lets it run at most once per approval. The decision uses the
// catalogue, the installed profile, the plan store and signed approvals. It
// never uses anything a model says about risk, approval or identity.
import type { Clock } from '../../../core/clock.ts';
import { digestJson } from '../../../core/digest.ts';
import { canonicalJson, validate } from '../../../core/json-schema.ts';
import { Refusal } from '../../../core/refusal.ts';
import { type Catalog, isCatalog, operationId, type OperationSpec, type Plan, PLAN, type Risk, riskRank } from '../../architecture/catalog/index.ts';
import {
  type CredentialLease, deepFreeze, type HandleKind, IdentityRefusal, instant, ownerKind, type LeaseGate, type LeaseRequest, type ProfileAuthority, type ResourceHandle, type SensitiveReadGate, type Slot, type TrustedSession,
} from '../profile/index.ts';
import { type ApprovalBinding, type ApprovalRequest, type ApprovalVerifier, type Cost, REQUEST_SCHEMA } from './approvals.ts';
import { approvalFor, changes, type DenialCode, DENIALS, riskOf, type RiskPart, roleMay, slotFor, usesOf } from './rules.ts';

/** What a caller names. There is deliberately no field for risk, approval, role or project. */
export interface ActionRequest {
  /** Registered operation, as tool/variant. */
  readonly operation: string;
  /** Handle of the target. */
  readonly target: string;
  readonly planRef?: string;
  readonly recoveryEvidenceRef?: string;
  /** The caller's id for this request. It decides nothing. The ledger uses its digest to find repeats. */
  readonly requestId?: string;
}

interface DecisionBase { readonly operation: string; readonly risk: Risk | null; readonly riskParts: readonly RiskPart[]; readonly policyRevision: string; readonly at: string }
export type Decision =
  | (DecisionBase & { readonly outcome: 'deny'; readonly code: DenialCode; readonly reason: string })
  /** Class L or R. `slot` is null when nothing leaves the broker. */
  | (DecisionBase & { readonly outcome: 'read'; readonly slot: Slot | null })
  | (DecisionBase & { readonly outcome: 'needsGrant'; readonly approval: string; readonly approvalsNeeded: 1 | 2; readonly approvalsGiven: number })
  | (DecisionBase & { readonly outcome: 'approved'; readonly slot: Slot; readonly approvalRef: string; readonly bindingDigest: string });

export class PolicyRefusal extends Refusal {
  readonly decision: Decision;
  readonly errorClass: 'DENIED' | 'STALE' | 'UNAVAILABLE';
  /** The approval that this attempt had already used up, or null. The effect did not run either way. */
  readonly usedApproval: string | null;
  constructor(decision: Decision, code: DenialCode, usedApproval: string | null = null) {
    super(code, DENIALS[code][1]);
    this.name = 'PolicyRefusal';
    this.decision = decision;
    this.usedApproval = usedApproval;
    this.errorClass = DENIALS[code][0];
  }
}

export interface Reservation {
  readonly approvalRef: string;
  readonly nonce: string;
  readonly bindingDigest: string;
  readonly planRef: string;
  readonly planDigest: string;
  readonly subject: string;
  readonly project: string;
  readonly environment: string;
  readonly operation: string;
  readonly target: { readonly kind: HandleKind; readonly alias: string };
  readonly policyRevision: string;
  readonly risk: Risk;
  readonly beforeDigest: string;
  readonly afterDigest: string;
  readonly rollbackRef: string;
  readonly cost: Cost;
  /** What the project may spend in all. The store adds up what it has reserved. */
  readonly budgetMicroUsd: number;
  /** Digest of the caller's request id, or null when it gave none. */
  readonly requestDigest: string | null;
}
/**
 * Must compare and consume in one step, across every process that shares it.
 * It takes each nonce once and each plan once, whoever asks, and refuses with
 * COST_OVER_BUDGET when all reserved costs together pass the budget. #84 makes
 * it durable. It may throw a Refusal, which the caller then sees.
 */
export interface ReservationStore { consume(reservation: Reservation): Promise<'consumed' | 'already-used'> }

export class MemoryReservationStore implements ReservationStore {
  readonly #used = new Set<string>();
  readonly #spent = new Map<string, bigint>();
  async consume(r: Reservation): Promise<'consumed' | 'already-used'> {
    if (this.#used.has(r.nonce) || this.#used.has(r.planRef)) return 'already-used';
    const scope = `${r.project} ${r.environment}`;
    const spent = (this.#spent.get(scope) ?? 0n) + costMicroUsd(r.cost)!;
    if (spent > BigInt(r.budgetMicroUsd)) throw overBudget();
    this.#spent.set(scope, spent);
    this.#used.add(r.nonce).add(r.planRef);
    return 'consumed';
  }
}

export type LeaseFor = (permissionGroup: string, ref?: string) => Promise<CredentialLease>;

export interface PolicyOptions {
  readonly authority: ProfileAuthority;
  readonly catalog: Catalog;
  readonly clock: Clock;
  /** 32 fresh hex digits on each call. */
  readonly ids: () => string;
  readonly verifier: ApprovalVerifier;
  readonly reservations: ReservationStore;
  /** Broker-held plans of #89. Returns null when this session has no such plan. */
  readonly plan: (session: TrustedSession, planRef: string) => unknown;
  /**
   * Reads the digest of the target's state from the provider now. Runs only after
   * every local check has passed. `lease` opens the read slot, for this target and
   * for permission groups of registered class R reads of its kind.
   */
  readonly observe: (session: TrustedSession, target: string, lease: LeaseFor) => Promise<string>;
  /** Checks a precondition other than `state-unchanged`. Unknown ones fail. */
  readonly precondition?: (session: TrustedSession, code: string, plan: Plan) => boolean;
  /** Is this verified evidence that the target can be restored from this state? */
  readonly recovery?: (evidenceRef: string, target: ResourceHandle, beforeDigest: string) => boolean;
  /** The emergency stop. Anything but `false`, and any error, counts as engaged. */
  readonly stopped: () => unknown;
  /** Subjects with the separate destructive identity. Nobody by default. */
  readonly destructiveSubjects?: readonly string[];
}

export const MAX_APPROVAL_MS: Readonly<Record<'S' | 'D' | 'H' | 'X', number>> = Object.freeze({ S: 3_600_000, D: 3_600_000, H: 900_000, X: 900_000 });
const MAX_REQUESTS = 1_000;
/** So that one subject cannot take every place. */
const MAX_REQUESTS_PER_SUBJECT = 100;
/** A state read that takes longer counts as failed. */
export const OBSERVE_MS = 30_000;
const CLOCK_SKEW_MS = 30_000;

/** An approval as it stands now. `receivedAt` is the time of this process, not of the approver. */
export interface SignedApproval { readonly ref: string; readonly request: ApprovalRequest; readonly approvers: readonly { readonly approver: string; readonly receivedAt: string }[] }
interface Pending { readonly request: ApprovalRequest; readonly text: string; readonly approvalRef: string; readonly approvers: string[]; /** When the broker received each decision. */ readonly received: number[]; rejected: boolean; used: boolean; /** The effect was started. */ sent: boolean }
interface Permit { readonly session: TrustedSession; readonly slot: Slot; readonly groups: readonly string[]; /** Those of the reads inside a zone that the operation uses. */ readonly zoneGroups: readonly string[]; readonly target: ResourceHandle }

/** What an adapter gets while its one dispatch runs. */
export interface DispatchContext {
  readonly decision: Decision;
  readonly target: ResourceHandle;
  /** The plan that was approved, or null for a read. */
  readonly plan: Plan | null;
  /** A credential of the class that was decided, for a permission group the operation registered. */
  readonly lease: LeaseFor;
}

interface Evaluated { readonly decision: Decision; readonly spec: OperationSpec | null; readonly target: ResourceHandle | null; readonly plan: Plan | null; readonly binding: ApprovalBinding | null; readonly pending: Pending | null }

export class PolicyEngine {
  readonly #o: PolicyOptions;
  readonly #operations: ReadonlyMap<string, OperationSpec>;
  readonly #requests = new Map<string, Pending>();
  readonly #permits = new Set<Permit>();
  readonly #unavailable: ReadonlySet<string>;
  #latest = Number.NEGATIVE_INFINITY;

  constructor(options: PolicyOptions) {
    if (!isCatalog(options.catalog)) throw new TypeError('policy needs a compiled catalogue');
    if (options.catalog.reviewedDigest === null) throw new TypeError('policy needs a catalogue that was checked against its review records');
    this.#o = options;
    this.#operations = new Map(options.catalog.operations.map((o) => [operationId(o), o]));
    this.#unavailable = new Set(options.catalog.unavailable.map((u) => u.operation));
  }

  /** Is this the name of an operation, rather than some text of the caller? */
  registered(operation: string): boolean { return this.#operations.has(operation); }

  /** The operations this session could ask for on some target. It applies the very checks a call does. */
  discover(session: TrustedSession): readonly string[] {
    return [...this.#operations.values()].filter((spec) => spec.scope.targets.some((kind) => {
      try { return this.#admit(session, spec, kind, null) === null; } catch (e) { if (e instanceof IdentityRefusal) return false; throw e; }
    })).map(operationId).sort();
  }

  /**
   * Decides without side effects and without calling the provider. `observedDigest`
   * is the state of the target as the broker last read it, for a write.
   */
  authorize(session: TrustedSession, action: ActionRequest, observedDigest: string | null = null): Decision {
    return this.#evaluate(session, action, observedDigest, null).decision;
  }

  /** The time, which never goes back: an expired approval stays expired when a clock is corrected. */
  #now(): number { return (this.#latest = Math.max(this.#latest, this.#o.clock.now())); }

  // ---- The decision -------------------------------------------------------

  #stopped(): boolean {
    try { return this.#o.stopped() !== false; } catch { return true; }
  }

  /** The checks shared by discovery and calls. Null means that none of them objects. */
  #admit(session: TrustedSession, spec: OperationSpec, kind: string, plan: Plan | null): DenialCode | null {
    // Throws when the session is not the live object that was handed out.
    this.#o.authority.assertSession(session);
    if (spec.feature.state !== 'offline' || this.#unavailable.has(operationId(spec))) return 'OPERATION_DISABLED';
    if (spec.exposure !== 'tool') return 'UNKNOWN_OPERATION';
    const { risk } = riskOf(this.#o.catalog, spec, session.environment, kind, plan);
    if (risk !== 'L' && this.#stopped()) return 'EMERGENCY_STOP';
    if (!(spec.scope.targets as readonly string[]).includes(kind)) return 'TARGET_KIND';
    try { this.#o.authority.allowedOperation(session, spec.tool, spec.variant, risk); } catch (e) {
      if (e instanceof IdentityRefusal && e.code === 'OPERATION_NOT_ALLOWED') return 'NOT_IN_PROFILE';
      throw e;
    }
    if (!roleMay(session.role, risk)) return 'ROLE';
    if (risk === 'S' && !session.entitlements.includes('sensitive-read')) return 'ENTITLEMENT';
    if (risk === 'X' && !(this.#o.destructiveSubjects ?? []).includes(session.subject)) return 'DESTRUCTIVE_DISABLED';
    return null;
  }

  /** `reserved` is the request this very dispatch consumed, which may still be used by it and by nothing else. */
  #evaluate(session: TrustedSession, action: ActionRequest, observedDigest: string | null, reserved: Pending | null): Evaluated {
    const now = this.#now();
    const spec = this.#operations.get(action.operation) ?? null;
    // An unregistered name is the caller's text, so it is not repeated.
    let base: DecisionBase = { operation: spec ? operationId(spec) : 'unregistered', risk: null, riskParts: [], policyRevision: session.policyRevision, at: new Date(now).toISOString() };
    let target: ResourceHandle | null = null;
    let plan: Plan | null = null;
    const deny = (code: DenialCode): Evaluated => ({ decision: deepFreeze({ ...base, outcome: 'deny', code, reason: DENIALS[code][1] }), spec, target, plan, binding: null, pending: null });
    try {
      const { epoch, profileVersion } = this.#o.authority.assertSession(session);
      if (!spec) return deny('UNKNOWN_OPERATION');
      target = this.#o.authority.open(session, action.target);
      // The catalogue sees to it that an operation has at least the effect of what it uses.
      const writes = changes(spec);
      let planProblem: DenialCode | null = null;
      if (writes) {
        const found = this.#plan(session, action, target, now);
        if (typeof found === 'string') planProblem = found; else plan = found;
      }
      const { risk, parts } = riskOf(this.#o.catalog, spec, session.environment, target.kind, plan);
      base = { ...base, risk, riskParts: parts };
      const refused = this.#admit(session, spec, target.kind, plan);
      if (refused) return deny(refused);
      if (planProblem) return deny(planProblem);
      // Only class S has a grant that may be used again. Everything above runs once, under a plan.
      if (riskRank(risk) > riskRank('S') && !plan) return deny('PLAN_REQUIRED');
      if (risk === 'L' || risk === 'R') return { decision: deepFreeze({ ...base, outcome: 'read', slot: slotFor(risk, session.environment) }), spec, target, plan, binding: null, pending: null };

      if (plan) {
        if (observedDigest !== plan.beforeDigest) return deny('STATE_CHANGED');
        for (const code of plan.preconditions) if (code !== 'state-unchanged' && !holds(() => this.#o.precondition?.(session, code, plan!))) return deny('PRECONDITION');
        if (!plan.estimatedCost) return deny('COST_UNKNOWN');
        const cost = costMicroUsd(plan.estimatedCost);
        if (cost === null || cost > BigInt(this.#o.authority.profile(session).budgets.spendMicroUsd)) return deny('COST_OVER_BUDGET');
      }
      const recoveryEvidenceRef = risk === 'X' ? action.recoveryEvidenceRef ?? null : null;
      if (risk === 'X' && (recoveryEvidenceRef === null || !plan || !holds(() => this.#o.recovery?.(recoveryEvidenceRef, target!, plan!.beforeDigest)))) return deny('RECOVERY_EVIDENCE');

      const binding: ApprovalBinding = {
        sessionRef: session.ref, subject: session.subject, role: session.role, project: session.project, environment: session.environment, operation: operationId(spec), operationDigest: digestJson(spec),
        target: { ref: target.ref, kind: target.kind, alias: target.alias }, risk,
        plan: plan && {
          ref: plan.ref, digest: digestJson(plan), action: plan.action, beforeDigest: plan.beforeDigest, afterDigest: plan.afterDigest, artifactDigest: plan.artifactDigest ?? null,
          preconditions: plan.preconditions, rollbackRef: plan.rollbackRef, expiry: plan.expiry, costCap: plan.estimatedCost!,
        },
        recoveryEvidenceRef, policyRevision: session.policyRevision, profileVersion, epoch,
      };
      const bindingDigest = digestJson(binding);
      const pending = this.#requests.get(bindingDigest) ?? null;
      // What was reserved is what runs, even if the plan store now says something else.
      if (reserved && pending !== reserved) return deny('PLAN_INVALID');
      const done = (decision: Decision): Evaluated => ({ decision: deepFreeze(decision), spec, target, plan, binding, pending });
      const approvalsNeeded = risk === 'X' ? 2 : 1;
      const open = pending !== null && now < instant(pending.request.expiresAt);
      if (open && pending.rejected) return deny('APPROVAL_REJECTED');
      if (open && pending.used && pending !== reserved) return deny('APPROVAL_USED');
      if (!open || pending.approvers.length < approvalsNeeded || pending.approvers.some((a) => this.#o.authority.isRevoked(a))) {
        return done({ ...base, outcome: 'needsGrant', approval: approvalFor(risk), approvalsNeeded, approvalsGiven: open ? pending.approvers.length : 0 });
      }
      return done({ ...base, outcome: 'approved', slot: slotFor(risk, session.environment)!, approvalRef: pending.approvalRef, bindingDigest });
    } catch (e) {
      if (!(e instanceof IdentityRefusal)) throw e;
      if (e.errorClass === 'UNAVAILABLE') return deny('IDENTITY_UNAVAILABLE');
      return deny(/^(SESSION|PROFILE|GRANTS)_/.test(e.code) ? 'SESSION_NOT_LIVE' : 'TARGET_NOT_AVAILABLE');
    }
  }

  #plan(session: TrustedSession, action: ActionRequest, target: ResourceHandle, now: number): Plan | DenialCode {
    if (action.planRef === undefined) return 'PLAN_REQUIRED';
    let raw: unknown;
    try { raw = this.#o.plan(session, action.planRef); } catch { return 'PLAN_INVALID'; }
    if (raw === null || !validate(PLAN, raw).valid) return 'PLAN_INVALID';
    const plan = deepFreeze(structuredClone(raw)) as Plan;
    const current = plan.ref === action.planRef && plan.scopeRef === target.ref && plan.policyRevision === session.policyRevision && now < instant(plan.expiry);
    return current ? plan : 'PLAN_INVALID';
  }

  // ---- Approvals ----------------------------------------------------------

  /** Prepares what an approver must sign. The same action gives the same request until it expires. */
  requestApproval(session: TrustedSession, action: ActionRequest, observedDigest: string | null = null): ApprovalRequest {
    const { decision, binding, pending, plan } = this.#evaluate(session, action, observedDigest, null);
    if (decision.outcome === 'deny') throw new PolicyRefusal(decision, decision.code);
    if (decision.outcome !== 'needsGrant' || !binding) throw new Refusal('APPROVAL_NOT_NEEDED', 'this action needs no further approval');
    const now = this.#now();
    if (pending && now < instant(pending.request.expiresAt)) return pending.request;
    for (const [key, p] of this.#requests) if (instant(p.request.expiresAt) <= now) this.#requests.delete(key);
    const own = [...this.#requests.values()].filter(({ request: r }) => r.subject === binding.subject && r.project === binding.project).length;
    if (this.#requests.size >= MAX_REQUESTS || own >= MAX_REQUESTS_PER_SUBJECT) throw new PolicyRefusal(decision, 'APPROVAL_UNAVAILABLE');
    const expires = Math.min(now + MAX_APPROVAL_MS[binding.risk as 'S' | 'D' | 'H' | 'X'], instant(session.expiresAt), plan ? instant(plan.expiry) : Number.POSITIVE_INFINITY);
    const request: ApprovalRequest = deepFreeze({
      schema: REQUEST_SCHEMA, ...binding, nonce: this.#o.ids(), approvalsNeeded: decision.approvalsNeeded, issuedAt: new Date(now).toISOString(), expiresAt: new Date(expires).toISOString(),
    });
    this.#requests.set(digestJson(binding), { request, text: canonicalJson(request), approvalRef: `ref_${this.#o.ids()}`, approvers: [], received: [], rejected: false, used: false, sent: false });
    return request;
  }

  /** Records a decision that a person signed. It counts only for the request they were shown, unchanged. */
  submitApproval(document: unknown): { readonly approvalsGiven: number; readonly approvalsNeeded: number } {
    const refuse = (code: string, why: string): Refusal => new Refusal(code, why);
    const v = this.#o.verifier.verify(document);
    const p = [...this.#requests.values()].find((x) => x.request.nonce === v.nonce);
    if (!p || p.text !== v.requestText) throw refuse('APPROVAL_UNKNOWN', 'no open request looks like this');
    const now = this.#now();
    const { request } = p;
    if (now >= instant(request.expiresAt) || !this.#o.authority.isCurrentEpoch(request.epoch)) throw refuse('APPROVAL_EXPIRED', 'the request is no longer open');
    if (v.decidedAt < instant(request.issuedAt) - CLOCK_SKEW_MS || v.decidedAt > now + CLOCK_SKEW_MS) throw refuse('APPROVAL_INVALID', 'the decision was not made while the request was open');
    if (!v.approver.startsWith('person:')) throw refuse('APPROVAL_INVALID', 'only a person can approve');
    if (v.approver.slice('person:'.length) === request.subject.replace(/^(agent|person):/, '')) throw refuse('SELF_APPROVAL', 'the subject cannot approve its own request');
    if (this.#o.authority.isRevoked(v.approver)) throw refuse('APPROVER_REVOKED', 'this approver was revoked');
    // A rejection still counts between the reservation and the effect.
    if (p.rejected || p.sent) throw refuse('APPROVAL_EXPIRED', 'the request is no longer open');
    if (v.decision === 'reject') { p.rejected = true; return { approvalsGiven: 0, approvalsNeeded: request.approvalsNeeded }; }
    if (p.approvers.includes(v.approver)) throw refuse('NOT_INDEPENDENT', 'this approver has already decided');
    if (p.approvers.length >= request.approvalsNeeded || v.decision !== (p.approvers.length === 0 ? 'approve' : 'confirm')) throw refuse('APPROVAL_INVALID', 'this is not the decision the request is waiting for');
    p.approvers.push(v.approver);
    p.received.push(now);
    return { approvalsGiven: p.approvers.length, approvalsNeeded: request.approvalsNeeded };
  }

  /**
   * What was signed for this approval, and by whom. Null once it was rejected, has expired or
   * lost an approver, so whoever asks again before sending learns of it. It allows nothing by itself.
   */
  approval(approvalRef: string): SignedApproval | null {
    const p = [...this.#requests.values()].find((x) => x.approvalRef === approvalRef);
    if (!p || p.rejected || p.approvers.length < p.request.approvalsNeeded || this.#now() >= instant(p.request.expiresAt)) return null;
    if (!this.#o.authority.isCurrentEpoch(p.request.epoch) || p.approvers.some((a) => this.#o.authority.isRevoked(a))) return null;
    return deepFreeze({ ref: approvalRef, request: p.request, approvers: p.approvers.map((approver, i) => ({ approver, receivedAt: new Date(p.received[i]!).toISOString() })) });
  }

  // ---- Dispatch -----------------------------------------------------------

  /**
   * Runs `effect` once if policy allows it now. For a write it reads the state,
   * decides, consumes the approval, then reads and decides again, so a change
   * or a stop at any point before the effect prevents it.
   */
  async dispatch<T>(session: TrustedSession, action: ActionRequest, effect: (context: DispatchContext) => Promise<T>): Promise<T> {
    const fixed: ActionRequest = deepFreeze({ ...action });
    let state: string | null = null;
    // Everything local is decided with the state the plan expects, so a denial costs no provider call.
    const first = this.#evaluate(session, fixed, this.#expected(session, fixed), null);
    this.#mustRun(first.decision);
    const writes = first.plan !== null;
    if (writes) state = await this.#observe(session, first);
    const second = this.#evaluate(session, fixed, state, null);
    this.#mustRun(second.decision);
    if (second.decision.outcome === 'approved' && writes) {
      const p = second.pending!;
      let answer: string;
      try { answer = await this.#o.reservations.consume(this.#reservation(second, fixed, this.#o.authority.profile(session).budgets.spendMicroUsd)); } catch (e) { if (e instanceof Refusal) throw e; throw new PolicyRefusal(second.decision, 'APPROVAL_UNAVAILABLE'); }
      if (answer !== 'consumed') throw new PolicyRefusal(second.decision, 'APPROVAL_USED');
      p.used = true;
      state = await this.#observe(session, second, p.approvalRef);
      const last = this.#evaluate(session, fixed, state, p);
      this.#mustRun(last.decision, p.approvalRef);
      p.sent = true;
      return this.#run(session, last, effect);
    }
    return this.#run(session, second, effect);
  }

  #expected(session: TrustedSession, action: ActionRequest): string | null {
    if (action.planRef === undefined) return null;
    try { return (this.#o.plan(session, action.planRef) as Plan | null)?.beforeDigest ?? null; } catch { return null; }
  }

  #mustRun(decision: Decision, usedApproval: string | null = null): void {
    if (decision.outcome === 'deny') throw new PolicyRefusal(decision, decision.code, usedApproval);
    if (decision.outcome === 'needsGrant') throw new PolicyRefusal(decision, 'APPROVAL_REQUIRED', usedApproval);
  }

  /** The state of a target now, for a readback after an unclear write. It needs a live session and no stop, and changes nothing. */
  stateOf(session: TrustedSession, target: string): Promise<string> { return this.reading(session, target, (lease) => this.#o.observe(session, target, lease)); }

  /** One read by the broker itself, with a read credential for this target that closes when `work` ends. For planners and executors, which need more than a digest. */
  async reading<T>(session: TrustedSession, target: string, work: (lease: LeaseFor) => Promise<T>): Promise<T> {
    const handle = this.#o.authority.open(session, target);
    if (this.#stopped()) throw new Refusal('EMERGENCY_STOP', DENIALS.EMERGENCY_STOP[1]);
    const permit = this.#readPermit(session, handle);
    try { return await this.#look(permit, work); } catch { throw new Refusal('STATE_UNAVAILABLE', DENIALS.STATE_UNAVAILABLE[1]); }
  }

  /**
   * Class R reads that can show this target: those of its own kind, of the resource that it is a part of,
   * and, for something in a zone, of that zone. A DNS record is seen only in the list of its zone.
   */
  #readPermit(session: TrustedSession, target: ResourceHandle): Permit {
    const profile = this.#o.authority.profile(session), parent = profile.resources.find((r) => r.alias === target.alias)?.parentAlias;
    const kinds = new Set<string>([target.kind, ownerKind(target.kind), ...(profile.zoneAllowlist.some((z) => z.alias === parent) ? ['zone'] : [])]);
    const reads = this.#o.catalog.operations.filter((o) => o.effect === 'read' && o.feature.state === 'offline' && !this.#unavailable.has(operationId(o)) && o.scope.targets.some((k) => kinds.has(k) && riskOf(this.#o.catalog, o, session.environment, k, null).risk === 'R'));
    return { session, slot: 'read', groups: reads.flatMap((o) => this.#groups(o)), zoneGroups: [], target };
  }

  async #observe(session: TrustedSession, { decision, target }: Evaluated, usedApproval: string | null = null): Promise<string> {
    const permit = this.#readPermit(session, target!);
    try { return await this.#look(permit, (lease) => this.#o.observe(session, target!.ref, lease)); } catch { throw new PolicyRefusal(decision, 'STATE_UNAVAILABLE', usedApproval); }
  }

  /** One read, with an end. */
  #look<T>(permit: Permit, work: (lease: LeaseFor) => Promise<T>): Promise<T> {
    return this.#with(permit, () => new Promise((resolve, reject) => {
      const cancel = this.#o.clock.after(OBSERVE_MS, () => reject(new Error('the state read took too long')));
      Promise.resolve().then(() => work(this.#leaseFor(permit))).then(resolve, reject).finally(cancel);
    }));
  }

  /** Credentials open for `permit` only until `work` has finished. */
  async #with<T>(permit: Permit | null, work: () => Promise<T>): Promise<T> {
    if (permit) this.#permits.add(permit);
    try { return await work(); } finally { if (permit) this.#permits.delete(permit); }
  }

  #leaseFor(permit: Permit | null): LeaseFor {
    return async (permissionGroup, ref = permit?.target.ref) => {
      if (!permit) throw new Refusal('NO_CREDENTIAL', 'a local operation has no credential');
      // A lease kept from a finished dispatch opens nothing, also while another one runs.
      if (!this.#permits.has(permit)) throw new Refusal('NO_CREDENTIAL', 'the dispatch this credential was for has ended');
      return this.#o.authority.lease(permit.session, { slot: permit.slot, permissionGroup, ref: ref! });
    };
  }

  #reservation({ decision, plan, pending, target, binding }: Evaluated, { requestId }: ActionRequest, budgetMicroUsd: number): Reservation {
    if (decision.outcome !== 'approved') throw new Error('only an approved action can be reserved');
    return deepFreeze({
      approvalRef: decision.approvalRef, nonce: pending!.request.nonce, bindingDigest: decision.bindingDigest, planRef: plan!.ref, planDigest: digestJson(plan), subject: binding!.subject, project: binding!.project, environment: binding!.environment,
      operation: decision.operation, target: { kind: target!.kind, alias: target!.alias }, policyRevision: decision.policyRevision, risk: decision.risk!, beforeDigest: plan!.beforeDigest, afterDigest: plan!.afterDigest,
      rollbackRef: plan!.rollbackRef, cost: plan!.estimatedCost!, budgetMicroUsd, requestDigest: requestId === undefined ? null : digestJson(requestId),
    });
  }

  async #run<T>(session: TrustedSession, { decision, spec, target, plan }: Evaluated, effect: (context: DispatchContext) => Promise<T>): Promise<T> {
    const slot = decision.outcome === 'read' || decision.outcome === 'approved' ? decision.slot : null;
    const permit: Permit | null = slot && { session, slot, groups: this.#groups(spec!), zoneGroups: this.#zoneGroups(spec!), target: target! };
    return this.#with(permit, () => effect({ decision, target: target!, plan, lease: this.#leaseFor(permit) }));
  }

  /** Its own permission groups and those of everything it uses. */
  #groups(spec: OperationSpec): string[] { return [spec, ...usesOf(this.#o.catalog, spec)].flatMap((o) => o?.permissions.candidates.map((c) => c.group) ?? []); }

  /** A Worker has routes in zones, but it is not in one. Reads that were registered for that may open the zone, and nothing else may. */
  #zoneGroups(spec: OperationSpec): string[] { return usesOf(this.#o.catalog, spec).flatMap((o) => (o?.effect === 'read' && o.scope.boundary === 'zone' ? o.permissions.candidates.map((c) => c.group) : [])); }

  #reaches(p: Permit, { ref, permissionGroup }: LeaseRequest): boolean {
    if (p.target.ref === ref) return true;
    const inZone = p.zoneGroups.includes(permissionGroup);
    if (p.target.kind !== 'project' && !inZone) return false;
    // Opens only what belongs to the session's own project.
    const { kind } = this.#o.authority.open(p.session, ref);
    return p.target.kind === 'project' || kind === 'zone';
  }

  /** For ProfileAuthority: a credential opens only while a dispatch that policy allowed is running. */
  permits(session: TrustedSession, request: LeaseRequest): boolean {
    if (this.#stopped()) return false;
    return [...this.#permits].some((p) => p.session === session && p.slot === request.slot && p.groups.includes(request.permissionGroup) && this.#reaches(p, request));
  }
}

/** Breaks the circle between the authority, which needs a gate, and the engine, which needs the authority. Shut until connected. */
export class PolicyGate implements LeaseGate {
  #engine: PolicyEngine | null = null;
  connect(engine: PolicyEngine): void {
    if (this.#engine) throw new Error('the gate is already connected');
    this.#engine = engine;
  }
  permits(session: TrustedSession, request: LeaseRequest): boolean { return this.#engine?.permits(session, request) ?? false; }
}

/** The class S check for identity.inspect. */
export const sensitiveReads = (engine: PolicyEngine, target: string): SensitiveReadGate => (session, operation, view) => engine.authorize(session, { operation: `${operation}/${view}`, target }).outcome === 'approved';

/** Exact decimal arithmetic in millionths. Only US dollars can be compared with the profile's budget. */
export function costMicroUsd(cost: { readonly currency: string; readonly amount: string }): bigint | null {
  if (cost.currency !== 'USD') return null;
  const [whole = '0', part = ''] = cost.amount.split('.');
  return BigInt(whole) * 1_000_000n + BigInt(part.padEnd(6, '0'));
}
export const overBudget = (): Refusal => new Refusal('COST_OVER_BUDGET', DENIALS.COST_OVER_BUDGET[1]);
/** A check that fails to answer has not passed. */
function holds(check: () => unknown): boolean { try { return check() === true; } catch { return false; } }
