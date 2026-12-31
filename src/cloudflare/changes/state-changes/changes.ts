// Plans and applies changes of stateful resources, alone or as an ordered set.
import { digestJson } from '../../../core/digest.ts';
import { Refusal } from '../../../core/refusal.ts';
import {
  setProblems, execute, holds, iso, observe, planChange, planSet, readDesired, resume, stateDigest, type ApplyContext, type ChangePlan, type ChangeRequest, type Desired, type EffectResult, type Entry, type Guard, type Locks, type PlannerContext, type PlanSet,
} from '../planner/index.ts';
import { isStateKind, variantProblems, type Graph, type Identities, type StateAdapter, type StateDirectory } from './adapter.ts';

export interface StateContext extends PlannerContext, ApplyContext {
  readonly clock: ApplyContext['clock'];
  readonly catalogue: ApplyContext['catalogue'];
  readonly policy: ApplyContext['policy'];
  readonly prices: ApplyContext['prices'];
  readonly desired: ApplyContext['desired'];
  readonly ownership: ApplyContext['ownership'];
  readonly plans: ApplyContext['plans'] & { put(plan: ChangePlan): Promise<void> };
  readonly adapter: StateAdapter;
  readonly directory: StateDirectory;
  readonly identities: Identities;
  readonly graph: Graph;
  readonly locks: Locks;
}

async function checkVariant(r: ChangeRequest, ctx: StateContext): Promise<Desired> {
  const desired = readDesired(await ctx.desired.get(r.desiredRef), r.kind, r.desiredRef);
  const problems = variantProblems(r.kind, r.action, desired.value);
  if (problems.length) throw new Refusal(problems[0] as string, 'there is no recipe for this change');
  if (r.action === 'create' && await ctx.identities.get(r.targetRef)) throw new Refusal('HANDLE_USED', 'this handle already stood for a resource; a new one needs a new handle');
  if (r.kind === 'queue.consumer' && !await ctx.adapter.isolatedWorker(r.targetRef, desired.value?.['worker'])) throw new Refusal('WORKER_NOT_ISOLATED', 'the Worker is not one of the isolated development environment');
  return desired;
}
export async function planState(request: ChangeRequest, ctx: StateContext): Promise<ChangePlan> {
  await checkVariant(request, ctx);
  const plan = await planChange(request, ctx);
  await ctx.plans.put(plan);
  return plan;
}

/** Walk the known destinations under the same bound at planning and execution. */
async function deadLetterProblem(source: string | null | undefined, first: string | null, next: (queue: string) => Promise<string | null>): Promise<'DLQ_LOOP' | 'DLQ_CHAIN' | null> {
  const seen = new Set([source]);
  for (let queue = first; queue !== null; queue = await next(queue)) {
    if (seen.has(queue)) return 'DLQ_LOOP';
    seen.add(queue);
    if (seen.size > 10) return 'DLQ_CHAIN';
  }
  return null;
}

/** Several changes, such as two queues and the consumer between them. Deletions are always planned one at a time. */
export async function planStates(requests: readonly ChangeRequest[], ctx: StateContext): Promise<PlanSet> {
  if (requests.some((r) => r.action === 'delete')) throw new Refusal('BULK_DELETION', 'a deletion is never part of a set');
  for (const request of requests) await checkVariant(request, ctx);
  const set = await planSet(requests, ctx);
  const newQueues = new Set<string>();
  const destinations = new Map<string, string>();
  for (const plan of set.plans) {
    if (plan.target.kind === 'queue' && plan.action === 'create') newQueues.add(plan.target.ref);
    if (plan.target.kind !== 'queue.consumer') continue;
    const source = plan.dependencies.find((d) => d.path === '/queueRef')?.ref;
    const destination = plan.dependencies.find((d) => d.path === '/deadLetterQueueRef')?.ref;
    if (!source || !destination) throw new Refusal('DEPENDENCY_MISSING', 'a consumer needs both queues');
    if (destinations.has(source)) throw new Refusal('SET_OVERLAP', 'the set changes more than one consumer of the same queue');
    destinations.set(source, destination);
  }
  const next = async (queue: string): Promise<string | null> => destinations.get(queue) ?? (newQueues.has(queue) ? null : await ctx.adapter.deadLetters(queue));
  for (const [source, destination] of destinations) {
    const problem = await deadLetterProblem(source, destination, next).catch(() => 'UNREADABLE' as const);
    if (problem === 'DLQ_LOOP') throw new Refusal(problem, 'the dead letters of these queues would go in a circle');
    if (problem === 'DLQ_CHAIN') throw new Refusal(problem, 'the chain exceeds the limit of ten queues');
    if (problem === 'UNREADABLE') throw new Refusal(problem, 'the dead-letter chain could not be verified');
  }
  for (const p of set.plans) await ctx.plans.put(p);
  return set;
}

export interface Impact { readonly complete: boolean; readonly levels: readonly (readonly string[])[] }
const MAX_IMPACT = 500;
/** Everything that uses a resource, directly and through others, one level at a time. */
export async function impactOf(ref: string, graph: Graph): Promise<Impact> {
  const seen = new Set([ref]);
  const levels: string[][] = [];
  let complete = true;
  for (let at = [ref]; at.length;) {
    const next: string[] = [];
    for (const r of at) {
      const d = await graph.dependents(r);
      complete &&= d.complete;
      for (const x of [...d.refs].sort()) if (!seen.has(x)) { seen.add(x); next.push(x); }
    }
    if (seen.size > MAX_IMPACT) return { complete: false, levels };
    if (next.length) levels.push(next);
    at = next;
  }
  return { complete, levels };
}

/** What must hold right before the write, beyond what the planner checks. */
export function stateGuard(plan: ChangePlan, ctx: Pick<StateContext, 'adapter' | 'directory' | 'graph' | 'desired' | 'locks' | 'ledger'>): Guard {
  const { ref, kind } = plan.target;
  return async () => {
    if (!isStateKind(kind)) return 'VARIANT_UNAVAILABLE';
    if (plan.action === 'delete') {
      if ((await ctx.directory.find(ref))?.disposable !== true) return 'NOT_DISPOSABLE';
      const impact = await impactOf(ref, ctx.graph);
      if (!impact.complete) return 'IMPACT_UNKNOWN';
      if (impact.levels.length) return 'DEPENDENTS_EXIST';
      const empty = await ctx.adapter.empty(ref);
      return empty === null ? 'CONTENTS_UNKNOWN' : empty ? null : 'NOT_EMPTY';
    }
    if (kind === 'queue.consumer') {
      // Dead letters must end somewhere. In a circle they would be retried forever.
      const entry = await ctx.directory.find(ref);
      const source = entry?.queueRef;
      if (!await ctx.adapter.isolatedWorker(ref, readDesired(await ctx.desired.get(plan.desiredRef), kind, plan.desiredRef).value?.['worker'])) return 'WORKER_NOT_ISOLATED';
      // Two consumers that are changed at once could close a circle that neither sees.
      if (!await holds(`consumers:${entry?.accountId ?? ''}`, plan.ref, ctx)) return 'NEIGHBOUR_OPEN';
      const first = plan.dependencies.find((d) => d.path === '/deadLetterQueueRef')?.ref ?? null;
      return deadLetterProblem(source, first, (queue) => ctx.adapter.deadLetters(queue));
    }
    return null;
  };
}

type Request = { readonly requestId: string; readonly deadlineMs?: number };
export const applyState = (plan: ChangePlan, grantRef: string, q: Request, ctx: StateContext): Promise<EffectResult> =>
  execute({ ...q, projectRef: ctx.projectRef, actorRef: ctx.actorRef, plan, grantRef }, ctx, stateGuard(plan, ctx));
/** Looks at an open change. A creation that made nothing leaves its handle free again. */
export async function observeState(entryRef: string, plan: ChangePlan, ctx: StateContext): Promise<EffectResult> {
  const r = await resume(entryRef, plan, ctx);
  await release(plan, ctx);
  return r;
}
/** Frees the handle of a creation that the ledger closed as not applied, and of no other one. */
export async function release(plan: ChangePlan, ctx: Pick<StateContext, 'ledger' | 'identities'>): Promise<void> {
  if (plan.action !== 'create') return;
  const e = await ctx.ledger.find(plan.ref);
  if (e?.code === 'NOT_APPLIED' && e.targetRef === plan.target.ref) await ctx.identities.end(plan.target.ref, e.idempotencyDigest);
}

export const SET_RECEIPT_ID = 'sceno.cloudflare.state-set-receipt/v1';
export interface Member { readonly planRef: string; readonly targetRef: string; readonly kind: string; readonly outcome: 'done' | 'failed' | 'open' | 'not-started'; readonly code: string; readonly entryRef: string | null }
export interface SetReceipt {
  readonly schema: typeof SET_RECEIPT_ID;
  readonly evidence: 'simulated';
  readonly setRef: string;
  /** `partial`: some changes are made and stay. The rest needs new plans. */
  readonly status: 'complete' | 'partial' | 'open' | 'failed' | 'not-started';
  readonly members: readonly Member[];
  readonly at: string;
  readonly digest: string;
}

const memberOf = (plan: ChangePlan, e: Entry | null): Member => {
  const base = { planRef: plan.ref, targetRef: plan.target.ref, kind: plan.target.kind };
  if (!e) return { ...base, outcome: 'not-started', code: 'NOT_STARTED', entryRef: null };
  const outcome = e.state === 'succeeded' || (e.state === 'reconciled' && e.code !== 'NOT_APPLIED') ? 'done' : e.state === 'failed' || e.state === 'reconciled' ? 'failed' : 'open';
  return { ...base, outcome, code: e.code, entryRef: e.ref };
};
/** A member that needed no change has no ledger entry, so only a look says whether that still holds. */
async function lookAt(plan: ChangePlan, ctx: Pick<StateContext, 'ledger' | 'adapter'>): Promise<Member> {
  if (plan.status !== 'no-op') return memberOf(plan, await ctx.ledger.find(plan.ref));
  const { ref, kind } = plan.target;
  const now = isStateKind(kind) ? await ctx.adapter.read(ref, kind).catch(() => null) : null;
  const known = now !== null && now.complete && now.state !== 'inaccessible' && !now.unknownFields.length;
  const [outcome, code] = !known ? ['open', 'UNREADABLE'] as const : stateDigest(kind, now.value) === plan.afterDigest ? ['done', 'NO_CHANGE'] as const : ['failed', 'DRIFTED'] as const;
  return { planRef: plan.ref, targetRef: ref, kind, outcome, code, entryRef: null };
}
const whole = (set: PlanSet): void => { const problems = setProblems(set); if (problems.length) throw new Refusal('SET_INVALID', problems); };
/** Where a set stands: for every change the ledger, and for what needed none a look. So it is right after any crash. */
export async function setReceipt(set: PlanSet, ctx: Pick<StateContext, 'ledger' | 'clock' | 'adapter'>): Promise<SetReceipt> {
  whole(set);
  const members: Member[] = [];
  for (const p of set.plans) members.push(await lookAt(p, ctx));
  const has = (o: Member['outcome']): boolean => members.some((m) => m.outcome === o);
  const status = members.every((m) => m.outcome === 'done') ? 'complete' : has('open') ? 'open' : members.some((m) => m.outcome === 'done' && m.entryRef) ? 'partial' : has('failed') ? 'failed' : 'not-started';
  const body = { schema: SET_RECEIPT_ID, evidence: 'simulated', setRef: set.ref, status, members, at: iso(ctx.clock.now()) } as const;
  return { ...body, digest: digestJson(body) };
}

/**
 * Goes through a set in order and stops at the first change that is not done.
 * Calling it again looks at an open change, never sends one twice, and goes on
 * with the rest once that change is done. It undoes nothing: what was made stays, and the receipt says so.
 */
export async function applyStates(set: PlanSet, grants: Readonly<Record<string, string>>, q: Request, ctx: StateContext): Promise<SetReceipt> {
  if (set.plans.some((p) => p.action === 'delete')) throw new Refusal('BULK_DELETION', 'a deletion is never part of a set');
  whole(set);
  for (const plan of set.plans) {
    let member = await lookAt(plan, ctx);
    if (member.outcome === 'open' && member.entryRef) { await observeState(member.entryRef, plan, ctx); member = memberOf(plan, await ctx.ledger.find(plan.ref)); } else if (member.outcome === 'not-started') {
      const grant = grants[plan.ref];
      if (grant === undefined) break;
      await applyState(plan, grant, q, ctx);
      member = memberOf(plan, await ctx.ledger.find(plan.ref));
    }
    if (member.outcome !== 'done') break;
  }
  return setReceipt(set, ctx);
}

/** One person's word that the resource with this name and identifier is the one that a change made. */
export interface Recognition {
  readonly targetRef: string;
  readonly entryRef: string;
  readonly resourceId: string;
  /** When Cloudflare says it was made. The identifier of a bucket is only its name. */
  readonly resourceCreatedAt: string | null;
  readonly principalRef: string;
  readonly principalKind: 'human' | 'service' | 'model';
  readonly at: string;
}
export interface Recognitions { get(ref: string): Promise<Recognition | null> }

/**
 * After a creation without an answer, a resource of that name may be ours or
 * someone else's. Nothing here guesses: a person names the identifier, and only
 * while that creation is still open.
 */
export async function recognize(recognitionRef: string, plan: ChangePlan, ctx: StateContext & { readonly recognitions: Recognitions }): Promise<EffectResult> {
  const r = await ctx.recognitions.get(recognitionRef);
  if (!r || r.principalKind !== 'human' || r.principalRef === ctx.actorRef) throw new Refusal('APPROVER_NOT_HUMAN', 'a person other than the actor has to recognize the resource');
  const entry = await ctx.ledger.get(r.entryRef);
  if (!entry || plan.action !== 'create' || entry.planRef !== plan.ref || r.targetRef !== plan.target.ref || !['pending', 'unknown'].includes(entry.state) || entry.startedAt === null || !(Date.parse(r.at) >= Date.parse(entry.startedAt) && Date.parse(r.at) <= ctx.clock.now())) {
    throw new Refusal('NOT_OPEN', 'there is no open creation that this belongs to');
  }
  // Cloudflare already told us which one is ours.
  if (await ctx.identities.get(plan.target.ref)) throw new Refusal('IDENTIFIED', 'this handle already stands for a resource');
  const { value } = readDesired(await ctx.desired.get(plan.desiredRef), plan.target.kind, plan.desiredRef);
  const fixed = { jurisdiction: (value?.['jurisdiction'] ?? null) as string | null, locationHint: (value?.['locationHint'] ?? null) as string | null };
  const there = await ctx.adapter.candidate(plan.target.ref, fixed);
  if (!there || there.id !== r.resourceId || there.createdAt === null || there.createdAt !== r.resourceCreatedAt) throw new Refusal('OTHER_RESOURCE', 'the resource with this name is another one');
  if (there.unknownFields.length || stateDigest(plan.target.kind, there.value) !== plan.afterDigest) throw new Refusal('OTHER_STATE', 'the resource is not what the plan would have made');
  await ctx.ledger.recordDecision({ requestId: 'recognition', projectRef: ctx.projectRef, actorRef: r.principalRef, operation: plan.operation?.id ?? 'create', environment: plan.target.environment, targetRef: plan.target.ref, planRef: plan.ref, risk: plan.risk, policyRevision: plan.policyRevision, outcome: 'allowed', code: 'RECOGNIZED', at: iso(ctx.clock.now()) });
  await ctx.identities.put(plan.target.ref, { id: there.id, by: 'person', createdAt: there.createdAt, fixed });
  return observe(entry.ref, plan, ctx);
}
