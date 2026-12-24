// The only path from a plan to an effect. One plan and one grant give at most
// one write. Nothing here ever sends a write twice.
import type { Clock } from '../../../core/clock.ts';
import { digestJson } from '../../../core/digest.ts';
import { Refusal } from '../../../core/refusal.ts';
import { KINDS, type Kind } from './kinds.ts';
import { claimDigest, resolveOwner } from './ownership.ts';
import { estimate, readDesired, stateDigest, type ChangePlan } from './plan.ts';
import type {
  ApprovalSource, Catalogue, DesiredStore, DispatchResult, Entry, EvidenceSource, Grant, Ledger, Observer, OwnershipSource, PolicySource, PriceSource, Provider, Snapshot,
} from './ports.ts';
import { iso, parseTime, riskRank, type Risk, type Value } from './primitives.ts';
import { planProblems } from './verify.ts';

export const RECEIPT_SCHEMA_ID = 'sceno.cloudflare.effect-receipt/v1';

export interface EffectPorts {
  readonly clock: Clock;
  readonly ledger: Ledger;
  readonly approvals: ApprovalSource;
  readonly catalogue: Catalogue;
  readonly policy: PolicySource;
  readonly prices: PriceSource;
  readonly desired: DesiredStore;
  readonly ownership: OwnershipSource;
  readonly evidence: EvidenceSource;
  readonly observer: Observer;
  readonly provider: Provider;
}

export interface EffectRequest {
  readonly requestId: string;
  readonly projectRef: string;
  readonly actorRef: string;
  readonly plan: unknown;
  readonly grantRef: string;
  readonly deadlineMs?: number;
}

export interface Attempt { readonly type: 'read' | 'write'; readonly what: string; readonly targetRef: string }

export interface EffectReceipt {
  readonly schema: typeof RECEIPT_SCHEMA_ID;
  /** This repository has no live provider, so no receipt it writes can claim one. */
  readonly evidence: 'simulated';
  readonly entryRef: string;
  readonly planRef: string;
  readonly planDigest: string;
  readonly operationId: string;
  readonly beforeDigest: string;
  readonly afterDigest: string;
  readonly observedDigest: string | null;
  readonly outcome: 'succeeded' | 'failed' | 'pending' | 'unknown';
  readonly code: string;
  readonly at: string;
}

export type EffectStatus = 'ok' | 'denied' | 'failed' | 'pending' | 'unknown';
export interface EffectResult {
  readonly status: EffectStatus;
  readonly code: string;
  readonly auditId: string | null;
  readonly entryRef: string | null;
  readonly receipt: EffectReceipt | null;
  /** Every call made for this request, in order. */
  readonly attempts: readonly Attempt[];
}

export const DEFAULT_DEADLINE_MS = 10_000;

class TimedOut extends Error {}

/** Settles with the promise or, when the clock passes the limit first, throws TimedOut. */
export function within<T>(clock: Clock, ms: number, start: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const cancel = clock.after(ms, () => reject(new TimedOut('deadline')));
    Promise.resolve().then(start).then((v) => { cancel(); resolve(v); }, (e: unknown) => { cancel(); reject(e as Error); });
  });
}

/** Refuses unless this grant is one live human decision on exactly this plan. */
export function checkGrant(grant: Grant | null, plan: ChangePlan, actorRef: string, grantRef: string, now: number): Grant {
  if (!grant || grant.ref !== grantRef) throw new Refusal('GRANT_MISSING', 'no such grant');
  if (grant.planRef !== plan.ref || grant.planDigest !== plan.digest) throw new Refusal('GRANT_MISMATCH', 'the grant is for another plan');
  if (grant.environment !== plan.target.environment || grant.scopeRef !== plan.scopeRef) throw new Refusal('GRANT_MISMATCH', 'the grant is for another environment or account');
  if (grant.actorRef !== actorRef) throw new Refusal('GRANT_MISMATCH', 'the grant is for another actor');
  if (grant.policyRevision !== plan.policyRevision) throw new Refusal('GRANT_MISMATCH', 'the grant was given under another policy');
  if (riskRank(grant.risk) < riskRank(plan.risk)) throw new Refusal('GRANT_TOO_WEAK', `the plan is class ${plan.risk}`);
  if (!(parseTime(grant.expiresAt) > now)) throw new Refusal('GRANT_EXPIRED', 'the approval has expired');
  const created = parseTime(plan.createdAt);
  if (grant.approvals.some((a) => a.principalKind !== 'human')) throw new Refusal('APPROVER_NOT_HUMAN', 'only a person can approve');
  if (grant.approvals.some((a) => { const at = parseTime(a.at); return !(at >= created && at <= now); })) throw new Refusal('GRANT_MISMATCH', 'an approval was not given for this plan');
  // The one who acts cannot be the one who allows it.
  const people = new Set(grant.approvals.map((a) => a.principalRef).filter((p) => p !== actorRef));
  if (people.size < plan.approval.humans) throw new Refusal('APPROVALS_MISSING', `${plan.approval.humans} person(s) other than the actor must approve`);
  return grant;
}

/** Everything that can be known to be wrong without calling the provider. */
async function preflight(request: EffectRequest, ports: EffectPorts): Promise<{ plan: ChangePlan; value: Value | null; grant: Grant }> {
  const problems = planProblems(request.plan);
  if (problems.length) throw new Refusal('PLAN_INVALID', problems);
  const plan = request.plan as ChangePlan;
  if (plan.status === 'no-op') throw new Refusal('NO_CHANGE', 'there is nothing to do');
  if (plan.dispatch !== 'executor' || !plan.operation) throw new Refusal('REVIEW_ONLY', 'a person applies this change through the owner of the resource');
  const now = ports.clock.now();
  if (!(parseTime(plan.expiry) > now && parseTime(plan.createdAt) <= now)) throw new Refusal('PLAN_EXPIRED', 'the plan is not valid now');
  const { kind, environment } = plan.target;

  const policy = await ports.policy.current();
  if (policy.revision !== plan.policyRevision) throw new Refusal('POLICY_CHANGED', 'the policy changed after planning');
  if (plan.action === 'delete' && !policy.destructive) throw new Refusal('DESTRUCTIVE_DISABLED', 'deletion is switched off');
  const entry = ports.catalogue.operation(plan.operation.id, environment);
  if (!entry?.active || entry.digest !== plan.operation.digest || entry.permission !== plan.operation.permission) throw new Refusal('OPERATION_CHANGED', 'the catalogue changed after planning');
  const prices = await ports.prices.current();
  const priced = plan.preconditions.find((c) => c.code === 'PRICE_REVISION')?.expected;
  if (priced !== prices.revision || digestJson(estimate(prices, policy, kind, plan.action)) !== digestJson(plan.estimatedCost)) throw new Refusal('COST_CHANGED', 'the prices changed after planning');
  if (plan.estimatedCost.status === 'known' && plan.estimatedCost.monthlyMinor > 0) {
    const total = prices.committedMinor(environment) + plan.estimatedCost.monthlyMinor;
    if (total > policy.capMinor) throw new Refusal('COST_OVER_CAP', 'the monthly cost would pass the cap');
    if (total > policy.approvalAboveMinor && riskRank(plan.risk) < riskRank('H')) throw new Refusal('COST_CHANGED', 'other spending since planning makes this a budget decision');
  }
  const owner = resolveOwner({
    set: await ports.ownership.claims(plan.target.ref), ownerRef: plan.owner.ref, targetRef: plan.target.ref, kind, environment, changes: plan.diff, now, maxAgeMs: policy.maxOwnerAgeMs,
  });
  if (claimDigest(owner) !== plan.owner.claimDigest) throw new Refusal('OWNER_CONFLICT', 'ownership changed after planning');
  const desired = readDesired(await ports.desired.get(plan.desiredRef), kind, plan.desiredRef);
  if (stateDigest(kind, desired.value) !== plan.afterDigest) throw new Refusal('DESIRED_CHANGED', 'the desired state changed after planning');
  if (plan.recovery.evidenceRef !== null) {
    const e = await ports.evidence.get(plan.recovery.evidenceRef);
    if (!e || e.ref !== plan.recovery.evidenceRef || !e.verified || e.environment !== environment || !(parseTime(e.expiresAt) > now)) throw new Refusal('RECOVERY_UNVERIFIED', 'the recovery evidence is missing, unverified or out of date');
    if (e.subjectRef !== plan.target.ref && !plan.dependencies.some((d) => d.ref === e.subjectRef)) throw new Refusal('RECOVERY_UNVERIFIED', 'the recovery evidence is about another resource');
  }
  const grant = checkGrant(await ports.approvals.get(request.grantRef), plan, request.actorRef, request.grantRef, now);
  return { plan, value: desired.value, grant };
}

const receiptOf = (plan: ChangePlan, entryRef: string, observedDigest: string | null, outcome: EffectReceipt['outcome'], code: string, clock: Clock): EffectReceipt => ({
  schema: RECEIPT_SCHEMA_ID, evidence: 'simulated', entryRef, planRef: plan.ref, planDigest: plan.digest, operationId: plan.operation?.id ?? '', beforeDigest: plan.beforeDigest,
  afterDigest: plan.afterDigest, observedDigest, outcome, code, at: iso(clock.now()),
});

const observedDigest = (s: Snapshot, plan: ChangePlan): string | null =>
  (s.state === 'inaccessible' || !s.complete || s.targetRef !== plan.target.ref || s.kind !== plan.target.kind || s.environment !== plan.target.environment ? null : stateDigest(s.kind, s.value));

const statusOf = (state: Entry['state'], code: string): EffectStatus =>
  (state === 'succeeded' ? 'ok' : state === 'failed' ? 'failed' : state === 'reconciled' ? (code === 'NOT_APPLIED' ? 'failed' : 'ok') : state === 'unknown' ? 'unknown' : 'pending');

const planRisk = (plan: unknown): { ref: string | null; target: string | null; risk: Risk | null; policy: string | null; operation: string; environment: ChangePlan['target']['environment'] | null } => {
  // Only a plan that passed its own checks is trusted enough to be quoted in the audit.
  if (planProblems(plan).length) return { ref: null, target: null, risk: null, policy: null, operation: 'unknown', environment: null };
  const p = plan as ChangePlan;
  return { ref: p.ref, target: p.target.ref, risk: p.risk, policy: p.policyRevision, operation: p.operation?.id ?? 'review', environment: p.target.environment };
};

/** Runs one approved plan. Every refusal before the reservation makes no provider call at all. */
export async function execute(request: EffectRequest, ports: EffectPorts): Promise<EffectResult> {
  const { clock, ledger } = ports;
  const deadlineMs = Math.min(30_000, Math.max(100, request.deadlineMs ?? DEFAULT_DEADLINE_MS));
  const attempts: Attempt[] = [];
  let auditId: string | null = null;
  const result = (status: EffectStatus, code: string, entryRef: string | null = null, receipt: EffectReceipt | null = null): EffectResult => ({ status, code, auditId, entryRef, receipt, attempts });
  const decide = async (outcome: 'allowed' | 'denied', code: string): Promise<boolean> => {
    const q = planRisk(request.plan);
    try {
      auditId = await ledger.recordDecision({
        requestId: request.requestId, projectRef: request.projectRef, actorRef: request.actorRef, operation: q.operation, environment: q.environment, targetRef: q.target, planRef: q.ref,
        risk: q.risk, policyRevision: q.policy, outcome, code, at: iso(clock.now()),
      });
      return true;
    } catch { return false; }
  };

  let ready: Awaited<ReturnType<typeof preflight>>;
  try { ready = await preflight(request, ports); } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    await decide('denied', error.code);
    return result('denied', error.code);
  }
  const { plan, value } = ready;
  const operation = plan.operation as NonNullable<ChangePlan['operation']>;
  if (!await decide('allowed', 'ALLOWED')) return result('denied', 'AUDIT_UNAVAILABLE');

  let entry: Entry;
  try {
    const r = await ledger.reserve({
      projectRef: request.projectRef, environment: plan.target.environment, actorRef: request.actorRef, operation: operation.id, idempotencyDigest: digestJson({ plan: plan.ref }),
      planRef: plan.ref, planDigest: plan.digest, targetRef: plan.target.ref, grantRef: request.grantRef,
    });
    if (r.status === 'grant-used') return result('denied', 'GRANT_USED');
    if (r.status === 'busy') return result('denied', 'TARGET_BUSY', r.entry.ref);
    if (r.status === 'duplicate') return result(statusOf(r.entry.state, r.entry.code), 'DUPLICATE', r.entry.ref);
    entry = r.entry;
  } catch { return result('denied', 'AUDIT_UNAVAILABLE'); }

  const read = (targetRef: string, kind: Kind): Promise<Snapshot> => {
    attempts.push({ type: 'read', what: kind, targetRef });
    return within(clock, deadlineMs, () => ports.observer.read(targetRef, kind));
  };
  /** Ends an entry for which nothing was sent. */
  const stop = async (code: string): Promise<EffectResult> => {
    try { await ledger.finalize(entry.ref, 'failed', code, null); } catch { return result('failed', 'AUDIT_UNAVAILABLE', entry.ref); }
    return result('failed', code, entry.ref);
  };
  /** Stores an outcome. When that fails the entry stays open and the answer is "unknown". */
  const close = async (outcome: 'succeeded' | 'failed' | 'pending' | 'unknown', code: string, seen: string | null): Promise<EffectResult> => {
    const receipt = receiptOf(plan, entry.ref, seen, outcome, code, clock);
    try { await ledger.finalize(entry.ref, outcome, code, digestJson(receipt)); } catch { return result('unknown', 'AUDIT_UNAVAILABLE', entry.ref, { ...receipt, outcome: 'unknown', code: 'AUDIT_UNAVAILABLE' }); }
    return result(outcome === 'succeeded' ? 'ok' : outcome, code, entry.ref, receipt);
  };

  // The target is reserved now, so what is read here cannot be changed by another plan.
  try {
    const live = await read(plan.target.ref, plan.target.kind);
    if (observedDigest(live, plan) !== plan.beforeDigest || live.unknownFields.length || live.isolated !== plan.target.isolated || live.scopeRef !== plan.scopeRef) return await stop('STALE_STATE');
    if (plan.action === 'create' && live.aliasTaken) return await stop('NAME_TAKEN');
    if (plan.action === 'delete' && live.dependents.length) return await stop('DEPENDENTS_EXIST');
    for (const [ref, kind] of new Map(plan.dependencies.map((d) => [d.ref, d.kind]))) {
      const dep = await read(ref, kind);
      if (dep.state !== 'present' || dep.targetRef !== ref || dep.kind !== kind || dep.environment !== plan.target.environment || dep.scopeRef !== plan.scopeRef) return await stop('DEPENDENCY_MISSING');
    }
  } catch { return stop('UNREADABLE'); }
  // Reading took time. An approval that ran out meanwhile no longer counts.
  if (!(Math.min(parseTime(plan.expiry), parseTime(ready.grant.expiresAt)) > clock.now())) return stop('GRANT_EXPIRED');
  try { entry = await ledger.start(entry.ref, iso(clock.now())); } catch { return stop('AUDIT_UNAVAILABLE'); }

  attempts.push({ type: 'write', what: operation.id, targetRef: plan.target.ref });
  let sent: DispatchResult | null = null;
  try {
    sent = await within(clock, deadlineMs, () => ports.provider.dispatch({
      operationId: operation.id, targetRef: plan.target.ref, environment: plan.target.environment, value, afterDigest: plan.afterDigest, idempotencyDigest: entry.idempotencyDigest, deadlineMs,
    }));
  } catch { /* no answer: the write may have happened */ }
  if (sent?.kind === 'rejected') return close('failed', 'PROVIDER_REJECTED', null);
  if (sent?.kind === 'not-sent') return close('failed', 'NOT_SENT', null);

  let seen: string | null = null;
  try { seen = observedDigest(await read(plan.target.ref, plan.target.kind), plan); } catch { /* stays null */ }
  if (seen === plan.afterDigest) return close('succeeded', sent ? 'APPLIED' : 'APPLIED_WITHOUT_ACK', seen);
  if (seen === plan.beforeDigest) return sent ? close('pending', 'PROPAGATING', seen) : close('unknown', 'NO_ACK', seen);
  return close('unknown', seen === null ? 'UNREADABLE' : 'DIVERGED', seen);
}

/**
 * Looks again at an open entry. It only reads, however often it is called.
 * "Not applied" is concluded only after the time in which the write could still land.
 */
export async function observe(entryRef: string, planInput: unknown, ports: Pick<EffectPorts, 'clock' | 'ledger' | 'observer'>, deadlineMs = DEFAULT_DEADLINE_MS): Promise<EffectResult> {
  const { clock, ledger } = ports;
  const attempts: Attempt[] = [];
  const result = (status: EffectStatus, code: string, receipt: EffectReceipt | null = null): EffectResult => ({ status, code, auditId: null, entryRef, receipt, attempts });
  if (planProblems(planInput).length) return result('denied', 'PLAN_INVALID');
  const plan = planInput as ChangePlan;
  let entry: Entry | null;
  try { entry = await ledger.get(entryRef); } catch { return result('unknown', 'AUDIT_UNAVAILABLE'); }
  if (!entry || entry.planRef !== plan.ref || entry.planDigest !== plan.digest) return result('denied', 'ENTRY_MISMATCH');
  if (entry.state !== 'reserved' && entry.state !== 'pending' && entry.state !== 'unknown') return result(statusOf(entry.state, entry.code), entry.code);
  const settle = async (outcome: 'succeeded' | 'failed', code: string, seen: string | null): Promise<EffectResult> => {
    const receipt = receiptOf(plan, entryRef, seen, outcome, code, clock);
    try {
      if (entry.startedAt === null) await ledger.finalize(entryRef, 'failed', code, digestJson(receipt));
      else await ledger.reconcile(entryRef, outcome, code, digestJson(receipt));
    } catch { return result('unknown', 'AUDIT_UNAVAILABLE'); }
    return result(outcome === 'succeeded' ? 'ok' : 'failed', code, receipt);
  };
  // The start is stored before anything is sent, so without it nothing was.
  if (entry.startedAt === null) return settle('failed', 'NOT_STARTED', null);

  let seen: string | null = null;
  attempts.push({ type: 'read', what: plan.target.kind, targetRef: plan.target.ref });
  try { seen = observedDigest(await within(clock, deadlineMs, () => ports.observer.read(plan.target.ref, plan.target.kind)), plan); } catch { /* stays null */ }
  if (seen === plan.afterDigest) return settle('succeeded', 'APPLIED', seen);
  const open = entry.state === 'pending' ? 'pending' : 'unknown';
  if (seen === null) return result('unknown', 'UNREADABLE');
  if (seen !== plan.beforeDigest) return result('unknown', 'DIVERGED');
  if (clock.now() - parseTime(entry.startedAt) >= KINDS[plan.target.kind].settleMs + 30_000) return settle('failed', 'NOT_APPLIED', seen);
  return result(open, open === 'pending' ? 'PROPAGATING' : 'NO_ACK');
}
