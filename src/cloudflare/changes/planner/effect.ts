// The only path from a plan to an effect. One plan and one grant give at most
// one write. Nothing here ever sends a write twice.
import type { Clock } from '../../../core/clock.ts';
import { digestJson } from '../../../core/digest.ts';
import { Refusal } from '../../../core/refusal.ts';
import { REF, REQUEST_ID } from '../../architecture/catalog/index.ts';
import { canonicalJson, validate } from '../../../core/json-schema.ts';
import { changesOf, isLoss, KINDS, type Kind } from './kinds.ts';
import { claimDigest, resolveOwner } from './ownership.ts';
import { estimate, readDesired, stateDigest, type ChangePlan } from './plan.ts';
import type {
  ApprovalSource, Catalogue, DesiredStore, DispatchResult, Entry, EvidenceSource, Grant, Ledger, Observer, OwnershipSource, PolicySource, PriceSource, Provider, Snapshot,
} from './ports.ts';
import { int, iso, obj, parseTime, riskRank, type Risk, type Value } from './primitives.ts';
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
  /** Where the policy engine and the durable ledger decide. With it, neither this ledger nor this provider takes a write. */
  readonly host?: EffectHost;
}
/** Runs approved plans somewhere that owns the approval, the reservation and the record. `hosted/` is the one implementation. */
export interface EffectHost {
  run(request: EffectRequest, guard: Guard | null): Promise<EffectResult>;
  /** Looks at an open entry again. It sends nothing. */
  look(entryRef: string, plan: ChangePlan): Promise<EffectResult>;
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
/** A write leaves this soon after its start was stored, or not at all. */
export const MAX_START_DELAY_MS = 5_000;
/** How long after the last moment to send a missing change is still not "not applied". */
const MARGIN_MS = 30_000;
/**
 * A write without an answer may still land this long after it was started, whatever a read
 * shows meanwhile. Until then nothing else is sent to its target: a late write would undo it.
 */
export const QUIET_MS = 15 * 60_000;
/** A failing look proves nothing. */
async function proven(entry: Entry, kind: Kind, observer: Observer, limit: <T>(work: () => Promise<T>) => Promise<T>): Promise<boolean> {
  try { return observer.landed !== undefined && await limit(() => (observer.landed as NonNullable<Observer['landed']>).call(observer, entry.targetRef, kind, entry.idempotencyDigest)) === true; } catch { return false; }
}
/** Whether the last write to this target that got no answer may still be on its way. */
async function quiet(targetRef: string, ports: Pick<EffectPorts, 'clock' | 'ledger'>): Promise<boolean> {
  const e = await ports.ledger.unanswered(targetRef);
  return e !== null && !(ports.clock.now() - parseTime(e.startedAt ?? '') >= QUIET_MS);
}

class TimedOut extends Error {}

/** Starts the code of an unclear outcome when the provider did say that it took the write. */
const ACCEPTED = 'ACCEPTED_';

/** A code from outside, or the word that stands for one that is no code. */
const codeOf = (given: string, other: string): string => (/^[A-Z][A-Z0-9_]{0,63}$/.test(given) ? given : other);

/** Settles with the promise or, when the clock passes the limit first, throws TimedOut. */
export function within<T>(clock: Clock, ms: number, start: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const cancel = clock.after(ms, () => reject(new TimedOut('deadline')));
    Promise.resolve().then(start).then((v) => { cancel(); resolve(v); }, (e: unknown) => { cancel(); reject(e as Error); });
  });
}

/** Refuses unless this grant is one live human decision on exactly this plan. */
export function checkGrant(grant: Grant | null, plan: ChangePlan, projectRef: string, actorRef: string, grantRef: string, now: number): Grant {
  if (!grant || grant.ref !== grantRef) throw new Refusal('GRANT_MISSING', 'no such grant');
  if (grant.planRef !== plan.ref || grant.planDigest !== plan.digest) throw new Refusal('GRANT_MISMATCH', 'the grant is for another plan');
  if (grant.environment !== plan.target.environment || grant.scopeRef !== plan.scopeRef) throw new Refusal('GRANT_MISMATCH', 'the grant is for another environment or account');
  if (grant.projectRef !== projectRef) throw new Refusal('GRANT_MISMATCH', 'the grant is for another project');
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

const REQUEST_SCHEMA = obj({ requestId: REQUEST_ID, projectRef: REF, actorRef: REF, grantRef: REF, deadlineMs: int(100, 30_000) }, ['deadlineMs']);

/**
 * What a plan says must follow from what is there and what is wanted. Digests
 * alone do not prove that: a plan that hides a change can carry correct ones.
 */
function follows(plan: ChangePlan, live: Snapshot, value: Value | null): boolean {
  const { kind } = plan.target;
  const spec = KINDS[kind];
  const needs = value === null ? [] : spec.references(value).map((r) => ({ ref: r.ref, kind: r.kind, path: r.path }));
  const artifact = spec.artifact && value !== null ? value[spec.artifact] : null;
  const named = plan.action === 'create' && spec.naming !== null && value !== null ? value[spec.naming] : live.alias;
  return canonicalJson(changesOf(kind, live.value, value)) === canonicalJson(plan.diff)
    && canonicalJson(needs) === canonicalJson(plan.dependencies.map((d) => ({ ref: d.ref, kind: d.kind, path: d.path })))
    && plan.artifactDigest === (artifact ?? null) && live.alias === plan.target.alias && named === plan.target.alias;
}

/** Everything that can be known to be wrong without calling the provider. */
async function preflight(request: EffectRequest, ports: EffectPorts): Promise<{ plan: ChangePlan; value: Value | null; grant: Grant }> {
  const problems = planProblems(request.plan);
  if (problems.length) throw new Refusal('PLAN_INVALID', problems);
  const plan = request.plan as ChangePlan;
  if (plan.projectRef !== request.projectRef) throw new Refusal('PLAN_FOREIGN', 'the plan was made for another project');
  if (plan.status === 'no-op') throw new Refusal('NO_CHANGE', 'there is nothing to do');
  if (plan.dispatch !== 'executor' || !plan.operation) throw new Refusal('REVIEW_ONLY', 'a person applies this change through the owner of the resource');
  const now = ports.clock.now();
  if (!(parseTime(plan.expiry) > now && parseTime(plan.createdAt) <= now)) throw new Refusal('PLAN_EXPIRED', 'the plan is not valid now');
  const { kind, environment } = plan.target;

  const policy = await ports.policy.current();
  if (policy.revision !== plan.policyRevision) throw new Refusal('POLICY_CHANGED', 'the policy changed after planning');
  if (plan.risk === 'X' && !policy.destructive) throw new Refusal('DESTRUCTIVE_DISABLED', 'changes of class X are switched off');
  const entry = ports.catalogue.operation(plan.operation.id, environment);
  if (!entry?.active || entry.digest !== plan.operation.digest || entry.permission !== plan.operation.permission) throw new Refusal('OPERATION_CHANGED', 'the catalogue changed after planning');
  if (parseTime(plan.expiry) - parseTime(plan.createdAt) > policy.planTtlMs) throw new Refusal('PLAN_INVALID', 'the plan lives longer than the policy allows');
  if (riskRank(plan.risk) < riskRank(entry.riskFloor)) throw new Refusal('PLAN_INVALID', 'the class is below that of the operation');
  const prices = await ports.prices.current();
  const priced = plan.preconditions.find((c) => c.code === 'PRICE_REVISION')?.expected;
  if (priced !== prices.revision || digestJson(estimate(prices, policy, kind, plan.action)) !== digestJson(plan.estimatedCost)) throw new Refusal('COST_CHANGED', 'the prices changed after planning');
  if (plan.estimatedCost.status === 'unknown' && policy.budgeted.includes(kind)) throw new Refusal('COST_UNKNOWN', 'this kind of resource needs a known price');
  if (plan.estimatedCost.status === 'known' && plan.estimatedCost.monthlyMinor > 0) {
    const total = prices.committedMinor(environment, plan.ref) + plan.estimatedCost.monthlyMinor;
    if (total > policy.capMinor) throw new Refusal('COST_OVER_CAP', 'the monthly cost would pass the cap');
    if (total > policy.approvalAboveMinor && riskRank(plan.risk) < riskRank('H')) throw new Refusal('COST_CHANGED', 'other spending since planning makes this a budget decision');
  }
  const owner = resolveOwner({
    set: await ports.ownership.claims(plan.target.ref), ownerRef: plan.owner.ref, targetRef: plan.target.ref, kind, environment, changes: plan.diff, now, maxAgeMs: policy.maxOwnerAgeMs,
  });
  if (claimDigest(owner) !== plan.owner.claimDigest) throw new Refusal('OWNER_CONFLICT', 'ownership changed after planning');
  const desired = readDesired(await ports.desired.get(plan.desiredRef), kind, plan.desiredRef);
  if (stateDigest(kind, desired.value) !== plan.afterDigest) throw new Refusal('DESIRED_CHANGED', 'the desired state changed after planning');
  // The planner asks this too, but the plan may have come from somewhere else.
  if (!['create', 'delete'].includes(plan.action) && plan.diff.some((c) => (isLoss(kind, c) || desired.omitted.includes(c.path)) && !desired.removes.includes(c.path))) throw new Refusal('OMITTED_FIELD', 'the plan removes something that nobody asked to remove');
  if (plan.recovery.evidenceRef !== null) {
    const e = await ports.evidence.get(plan.recovery.evidenceRef);
    if (!e || e.ref !== plan.recovery.evidenceRef || !e.verified || e.environment !== environment || !(parseTime(e.expiresAt) > now)) throw new Refusal('RECOVERY_UNVERIFIED', 'the recovery evidence is missing, unverified or out of date');
    const fits = plan.action === 'rollback' ? e.kind === 'release' : plan.action === 'delete' ? e.kind === 'restore-test' : e.kind !== 'release';
    if (!fits) throw new Refusal('RECOVERY_UNVERIFIED', 'this kind of evidence does not cover this change');
    if (e.subjectRef !== plan.target.ref && !plan.dependencies.some((d) => d.ref === e.subjectRef)) throw new Refusal('RECOVERY_UNVERIFIED', 'the recovery evidence is about another resource');
  }
  const grant = checkGrant(await ports.approvals.get(request.grantRef), plan, request.projectRef, request.actorRef, request.grantRef, now);
  return { plan, value: desired.value, grant };
}

const receiptOf = (plan: ChangePlan, entryRef: string, observedDigest: string | null, outcome: EffectReceipt['outcome'], code: string, clock: Clock): EffectReceipt => ({
  schema: RECEIPT_SCHEMA_ID, evidence: 'simulated', entryRef, planRef: plan.ref, planDigest: plan.digest, operationId: plan.operation?.id ?? '', beforeDigest: plan.beforeDigest,
  afterDigest: plan.afterDigest, observedDigest, outcome, code, at: iso(clock.now()),
});

/** Null when the readback proves nothing. A field nobody understands could be the one that differs. */
const observedDigest = (s: Snapshot, plan: ChangePlan): string | null =>
  (s.unknownFields.length || s.state === 'inaccessible' || (s.state === 'absent') !== (s.value === null) || !s.complete || s.targetRef !== plan.target.ref || s.kind !== plan.target.kind || s.environment !== plan.target.environment ? null : stateDigest(s.kind, s.value));

const statusOf = (state: Entry['state'], code: string): EffectStatus =>
  (state === 'succeeded' ? 'ok' : state === 'failed' ? 'failed' : state === 'reconciled' ? (code === 'NOT_APPLIED' ? 'failed' : 'ok') : state === 'unknown' ? 'unknown' : 'pending');

const planRisk = (plan: unknown): { ref: string | null; target: string | null; risk: Risk | null; policy: string | null; operation: string; environment: ChangePlan['target']['environment'] | null } => {
  // Only a plan that passed its own checks is trusted enough to be quoted in the audit.
  if (planProblems(plan).length) return { ref: null, target: null, risk: null, policy: null, operation: 'unknown', environment: null };
  const p = plan as ChangePlan;
  return { ref: p.ref, target: p.target.ref, risk: p.risk, policy: p.policyRevision, operation: p.operation?.id ?? 'review', environment: p.target.environment };
};

/** A caller's own last check. It only reads, and answers with a code to stop with. */
export type Guard = () => Promise<string | null>;

/**
 * Runs one approved plan. Every refusal before the reservation makes no provider call at all.
 * `guard` runs once the target is reserved and read, so nothing that shares the ledger can change it afterwards.
 */
export async function execute(given: EffectRequest, ports: EffectPorts, guard: Guard | null = null): Promise<EffectResult> {
  if (ports.host) return ports.host.run(given, guard);
  const { clock, ledger } = ports;
  const { plan: planGiven, ...rest } = given;
  const sane = validate(REQUEST_SCHEMA, rest).valid;
  // A copy: the caller may change its own object while this waits.
  let copy: unknown = null;
  try { copy = structuredClone(planGiven); } catch { /* not data, so not a plan */ }
  const request: EffectRequest = { ...structuredClone(sane ? rest : { requestId: 'invalid', projectRef: 'invalid', actorRef: 'invalid', grantRef: 'invalid' }), plan: copy };
  const deadlineMs = request.deadlineMs ?? DEFAULT_DEADLINE_MS;
  const store = <T>(work: () => Promise<T>): Promise<T> => within(clock, deadlineMs, work);
  const attempts: Attempt[] = [];
  let auditId: string | null = null;
  const result = (status: EffectStatus, code: string, entryRef: string | null = null, receipt: EffectReceipt | null = null): EffectResult => ({ status, code, auditId, entryRef, receipt, attempts });
  /** `auditId` is the last decision that was stored. A later one that cannot be stored changes nothing. */
  const decide = async (outcome: 'allowed' | 'denied', code: string): Promise<boolean> => {
    const q = planRisk(request.plan);
    try {
      auditId = await store(() => ledger.recordDecision({
        requestId: request.requestId, projectRef: request.projectRef, actorRef: request.actorRef, operation: q.operation, environment: q.environment, targetRef: q.target, planRef: q.ref,
        risk: q.risk, policyRevision: q.policy, outcome, code, at: iso(clock.now()),
      }));
      return true;
    } catch { return false; }
  };

  // One limit for everything before the write, however many sources are asked.
  const before = clock.now() + deadlineMs;
  const soon = <T>(work: () => Promise<T>): Promise<T> => (before > clock.now() ? within(clock, before - clock.now(), work) : Promise.reject(new TimedOut()));
  let ready: Awaited<ReturnType<typeof preflight>>;
  try {
    if (!sane) throw new Refusal('REQUEST_INVALID', 'the request does not fit its schema');
    ready = await soon(() => preflight(request, ports));
  } catch (error) {
    // The message of a failing source could hold anything, so only a code leaves.
    const code = error instanceof Refusal ? error.code : 'SOURCE_UNAVAILABLE';
    await decide('denied', code);
    return result('denied', code);
  }
  const { plan, value } = ready;
  const operation = plan.operation as NonNullable<ChangePlan['operation']>;
  // Asked before the reservation, so that waiting does not cost the approval. A plan that ran already gets its own answer below.
  try {
    if (!await store(() => ledger.find(plan.ref)) && await store(() => quiet(plan.target.ref, ports))) { await decide('denied', 'TARGET_QUIET'); return result('denied', 'TARGET_QUIET'); }
  } catch { return result('denied', 'AUDIT_UNAVAILABLE'); }
  if (!await decide('allowed', 'ALLOWED')) return result('denied', 'AUDIT_UNAVAILABLE');

  let entry: Entry;
  try {
    const r = await store(() => ledger.reserve({
      projectRef: request.projectRef, environment: plan.target.environment, actorRef: request.actorRef, operation: operation.id, idempotencyDigest: digestJson({ plan: plan.ref }),
      planRef: plan.ref, planDigest: plan.digest, targetRef: plan.target.ref, grantRef: request.grantRef,
    }));
    if (r.status === 'grant-used' || r.status === 'busy' || r.status === 'refused') {
      const code = r.status === 'busy' ? 'TARGET_BUSY' : r.status === 'grant-used' ? 'GRANT_USED' : codeOf(r.code, 'POLICY');
      await decide('denied', code);
      return result('denied', code, r.status === 'busy' ? r.entry.ref : null);
    }
    if (r.status === 'duplicate') return result(statusOf(r.entry.state, r.entry.code), 'DUPLICATE', r.entry.ref);
    entry = r.entry;
  } catch { return result('denied', 'AUDIT_UNAVAILABLE'); }

  const read = (targetRef: string, kind: Kind, limit = soon): Promise<Snapshot> => {
    attempts.push({ type: 'read', what: kind, targetRef });
    return limit(() => ports.observer.read(targetRef, kind));
  };
  /** Ends an entry for which nothing was sent. */
  const stop = async (code: string): Promise<EffectResult> => {
    // The record says "allowed" already. Without a second one it would look as if this had been sent.
    await decide('denied', code);
    try { await store(() => ledger.abandon(entry.ref, code)); } catch { return result('failed', 'AUDIT_UNAVAILABLE', entry.ref); }
    return result('failed', code, entry.ref);
  };
  /** Stores an outcome. When that fails the entry stays open and the answer is "unknown". */
  const close = async (outcome: 'succeeded' | 'failed' | 'pending' | 'unknown', code: string, seen: string | null): Promise<EffectResult> => {
    const receipt = receiptOf(plan, entry.ref, seen, outcome, code, clock);
    try { await store(() => ledger.finalize(entry.ref, outcome, code, digestJson(receipt))); } catch { return result('unknown', 'AUDIT_UNAVAILABLE', entry.ref, { ...receipt, outcome: 'unknown', code: 'AUDIT_UNAVAILABLE' }); }
    return result(outcome === 'succeeded' ? 'ok' : outcome, code, entry.ref, receipt);
  };

  // The target is reserved now, so what is read here cannot be changed by another plan.
  try {
    // Another plan may have come and gone since the first look.
    if (await store(() => quiet(plan.target.ref, ports))) return await stop('TARGET_QUIET');
    const live = await read(plan.target.ref, plan.target.kind);
    if (observedDigest(live, plan) !== plan.beforeDigest || live.unknownFields.length || live.isolated !== plan.target.isolated || live.scopeRef !== plan.scopeRef) return await stop('STALE_STATE');
    if (!follows(plan, live, value)) return await stop('PLAN_MISMATCH');
    if (plan.action === 'create' && live.aliasTaken) return await stop('NAME_TAKEN');
    if (plan.action === 'delete' && live.dependents.length) return await stop('DEPENDENTS_EXIST');
    for (const [ref, kind] of new Map(plan.dependencies.map((d) => [d.ref, d.kind]))) {
      const dep = await read(ref, kind);
      if (dep.state !== 'present' || dep.targetRef !== ref || dep.kind !== kind || dep.environment !== plan.target.environment || dep.scopeRef !== plan.scopeRef) return await stop('DEPENDENCY_MISSING');
    }
    const objection = guard ? await soon(guard) : null;
    if (objection !== null) return await stop(codeOf(objection, 'GUARD'));
  } catch { return stop('UNREADABLE'); }
  // Reading took time. Everything that allowed this must still hold now.
  let last: number;
  try {
    const { grant } = await soon(() => preflight(request, ports));
    if (!(parseTime(plan.expiry) > clock.now())) return await stop('PLAN_EXPIRED');
    if (!(parseTime(grant.expiresAt) > clock.now())) return await stop('GRANT_EXPIRED');
    last = Math.min(parseTime(plan.expiry), parseTime(grant.expiresAt));
  } catch (error) { return stop(error instanceof Refusal ? error.code : 'SOURCE_UNAVAILABLE'); }
  const startedAt = clock.now();
  last = Math.min(last, startedAt + MAX_START_DELAY_MS);
  try { entry = await store(() => ledger.start(entry.ref, iso(startedAt))); } catch {
    // Perhaps the start was stored. Nothing was sent and nothing will be, so either way this failed.
    const { ref } = entry;
    try { await store(() => ledger.finalize(ref, 'failed', 'AUDIT_UNAVAILABLE', null)); } catch { return stop('AUDIT_UNAVAILABLE'); }
    return result('failed', 'AUDIT_UNAVAILABLE', ref);
  }
  // From here an observer may count the time in which the write can land, so a late write must not leave.
  if (!(last > clock.now())) return close('failed', 'NOT_SENT', null);

  attempts.push({ type: 'write', what: operation.id, targetRef: plan.target.ref });
  let sent: DispatchResult | null = null;
  try {
    sent = await within(clock, deadlineMs, () => ports.provider.dispatch({
      operationId: operation.id, targetRef: plan.target.ref, environment: plan.target.environment, value, afterDigest: plan.afterDigest, idempotencyDigest: entry.idempotencyDigest, deadlineMs, notAfter: iso(last),
    }));
  } catch { /* no answer: the write may have happened */ }
  if (sent?.kind === 'rejected') return close('failed', 'PROVIDER_REJECTED', null);
  if (sent?.kind === 'not-sent') return close('failed', 'NOT_SENT', null);

  let seen: string | null = null;
  try { seen = observedDigest(await read(plan.target.ref, plan.target.kind, store), plan); } catch { /* stays null */ }
  // The state comes from our own record of the accepted write. Nobody looked at the provider.
  if (seen === plan.afterDigest && KINDS[plan.target.kind].hidden) return sent ? close('succeeded', 'ACCEPTED_NOT_VERIFIABLE', null) : close('unknown', 'UNREADABLE', null);
  if (seen === plan.afterDigest) return close('succeeded', sent || await proven(entry, plan.target.kind, ports.observer, store) ? 'APPLIED' : 'APPLIED_WITHOUT_ACK', seen);
  if (seen === plan.beforeDigest) return sent ? close('pending', 'PROPAGATING', seen) : close('unknown', 'NO_ACK', seen);
  return close('unknown', `${sent ? ACCEPTED : ''}${seen === null ? 'UNREADABLE' : 'DIVERGED'}`, seen);
}

/**
 * Looks again at an open entry. It only reads, however often it is called.
 * "Not applied" is concluded only after the time in which the write could still land,
 * and never for a write that the provider accepted: no waiting time disproves that.
 */
export async function observe(entryRef: string, planInput: unknown, ports: Pick<EffectPorts, 'clock' | 'ledger' | 'observer' | 'host'>, deadlineMs = DEFAULT_DEADLINE_MS): Promise<EffectResult> {
  const { clock, ledger } = ports;
  const attempts: Attempt[] = [];
  const result = (status: EffectStatus, code: string, receipt: EffectReceipt | null = null): EffectResult => ({ status, code, auditId: null, entryRef, receipt, attempts });
  if (planProblems(planInput).length) return result('denied', 'PLAN_INVALID');
  const plan = planInput as ChangePlan;
  if (ports.host) return ports.host.look(entryRef, plan);
  let entry: Entry | null;
  try { entry = await ledger.get(entryRef); } catch { return result('unknown', 'AUDIT_UNAVAILABLE'); }
  if (!entry || entry.planRef !== plan.ref || entry.planDigest !== plan.digest) return result('denied', 'ENTRY_MISMATCH');
  if (entry.state !== 'reserved' && entry.state !== 'pending' && entry.state !== 'unknown') return result(statusOf(entry.state, entry.code), entry.code);
  const settle = async (outcome: 'succeeded' | 'failed', code: string, seen: string | null): Promise<EffectResult> => {
    const receipt = receiptOf(plan, entryRef, seen, outcome, code, clock);
    try {
      if (entry.startedAt === null) await ledger.abandon(entryRef, code);
      else await ledger.reconcile(entryRef, outcome, code, digestJson(receipt));
    } catch { return result('unknown', 'AUDIT_UNAVAILABLE'); }
    return result(outcome === 'succeeded' ? 'ok' : 'failed', code, receipt);
  };
  // The start is stored before anything is sent, so without it nothing was.
  if (entry.startedAt === null) return settle('failed', 'NOT_STARTED', null);

  let seen: string | null = null;
  attempts.push({ type: 'read', what: plan.target.kind, targetRef: plan.target.ref });
  try { seen = observedDigest(await within(clock, deadlineMs, () => ports.observer.read(plan.target.ref, plan.target.kind)), plan); } catch { /* stays null */ }
  const answered = entry.code === 'PROPAGATING' || entry.code.startsWith(ACCEPTED);
  if (seen === plan.afterDigest) {
    if (KINDS[plan.target.kind].hidden) return settle('succeeded', 'ACCEPTED_NOT_VERIFIABLE', null);
    return settle('succeeded', answered || await proven(entry, plan.target.kind, ports.observer, (work) => within(clock, deadlineMs, work)) ? 'APPLIED' : 'APPLIED_WITHOUT_ACK', seen);
  }
  const open = entry.state === 'pending' ? 'pending' : 'unknown';
  if (seen === null) return result('unknown', 'UNREADABLE');
  if (seen !== plan.beforeDigest) return result('unknown', 'DIVERGED');
  const settling = KINDS[plan.target.kind].settleMs + MAX_START_DELAY_MS + MARGIN_MS;
  const late = clock.now() - parseTime(entry.startedAt) >= (answered ? settling : Math.max(QUIET_MS, settling));
  // It stays open, so the target stays reserved until the change shows or a person settles it.
  if (answered) return result(late ? 'unknown' : open, late ? 'ACCEPTED_NOT_SEEN' : 'PROPAGATING');
  if (late) return settle('failed', 'NOT_APPLIED', seen);
  return result(open, open === 'pending' ? 'PROPAGATING' : 'NO_ACK');
}

/**
 * What a repeated call does with an open entry. One that was never started may belong to
 * a call that is still reading, so it is left alone until its plan can no longer start.
 */
export async function resume(entryRef: string, plan: ChangePlan, ports: Pick<EffectPorts, 'clock' | 'ledger' | 'observer' | 'host'>): Promise<EffectResult> {
  const entry = await ports.ledger.get(entryRef);
  if (entry?.state === 'reserved' && parseTime(plan.expiry) > ports.clock.now()) return { status: 'pending', code: 'NOT_STARTED', auditId: null, entryRef, receipt: null, attempts: [] };
  return observe(entryRef, plan, ports);
}
