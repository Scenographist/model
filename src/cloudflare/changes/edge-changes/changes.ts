// Plans, reviews and applies network, security and secret changes. Every one of
// them needs a person, and that person confirms what the change does to the
// things around it, not only the change itself.
import { digestJson } from '../../../core/digest.ts';
import { canonicalJson } from '../../../core/json-schema.ts';
import { Refusal } from '../../../core/refusal.ts';
import {
  execute, holds, isLoss, iso, KINDS, normalize, OPEN_STATES, parseTime, planChange, readDesired, refFor, type ApplyContext, type Change, type ChangePlan, type ChangeRequest, type Desired, type EffectResult, type Entry, type Guard, type Locks, type PlannerContext, type Value,
} from '../planner/index.ts';
import { isEdgeKind, variantProblems, type EdgeAdapter, type EdgeContext, type EdgeDirectory, type EdgeEntry } from './adapter.ts';
import { accessFindings, dnsFindings, lagSeconds, lostForGood, routeFindings, secretFindings, settingsFindings, tlsFindings, wafFindings, type Finding } from './rules.ts';

export const REVIEW_ID = 'sceno.cloudflare.edge-review/v1';
/** What a person looks at and confirms. Handles, digests and codes; no secret and no text of a TXT record. */
export interface EdgeReview {
  readonly schema: typeof REVIEW_ID;
  readonly evidence: 'simulated';
  readonly ref: string;
  readonly planRef: string;
  readonly planDigest: string;
  readonly targetRef: string;
  readonly kind: string;
  readonly action: string;
  readonly environment: string;
  readonly scope: { readonly permission: string | null; readonly boundaryRef: string };
  readonly before: Value | null;
  readonly after: Value;
  readonly changes: readonly Change[];
  readonly findings: readonly Finding[];
  /** Digest of everything around the target that was looked at. If it changes, the person saw something else. */
  readonly aroundDigest: string;
  /** How long the old state may still be seen after the write. */
  readonly lagSeconds: number;
  readonly recovery: { readonly method: 'new-plan' | 'person'; readonly needs: readonly string[] };
  readonly expiresAt: string;
  readonly digest: string;
}
/** One person's word that they saw the review and accept each of these effects. */
export interface Confirmation {
  readonly planRef: string;
  readonly reviewRef: string;
  readonly codes: readonly string[];
  readonly principalRef: string;
  readonly principalKind: 'human' | 'service' | 'model';
  readonly at: string;
}
/** Which of two states resolvers around the world answer with. */
export type Seen = 'before' | 'after' | 'other';
export interface DnsProbe { look(q: { readonly targetRef: string; readonly beforeDigest: string; readonly afterDigest: string }): Promise<readonly Seen[]> }

export interface EdgeWork extends PlannerContext, ApplyContext {
  readonly clock: ApplyContext['clock'];
  readonly catalogue: ApplyContext['catalogue'];
  readonly policy: ApplyContext['policy'];
  readonly prices: ApplyContext['prices'];
  readonly desired: ApplyContext['desired'];
  readonly ownership: ApplyContext['ownership'];
  readonly plans: ApplyContext['plans'] & { put(plan: ChangePlan): Promise<void> };
  readonly adapter: EdgeAdapter;
  readonly directory: EdgeDirectory;
  readonly reviews: { put(review: EdgeReview): Promise<void>; get(planRef: string): Promise<EdgeReview | null>; /** All reviews of one target. */ of(targetRef: string): Promise<readonly EdgeReview[]> };
  readonly confirmations: { get(planRef: string): Promise<Confirmation | null> };
  /** Whether a secret store has this version, switched on. It never gives the value. */
  readonly vault: { has(secretRef: string, version: number): Promise<boolean> };
  readonly probe: DnsProbe;
  /** Stores when a plan was first found applied, and gives that first time ever after. */
  readonly landed: { first(planRef: string, at: string): Promise<string> };
  readonly locks: Locks;
}

function findingsOf(ref: string, before: Value | null, after: Value, around: EdgeContext): Finding[] {
  switch (around.kind) {
    case 'dns.record': return dnsFindings(before, after, around);
    case 'worker.route': return routeFindings(before, after, around.others, around.target);
    case 'zone.setting': return tlsFindings(before, after, around.other);
    case 'waf.rule': return wafFindings(ref, before, after, around.others, around.samples);
    case 'access.policy': return accessFindings(ref, after, around.apps, around.visitors, before);
    case 'worker.settings': return before ? settingsFindings(before, after, around.live) : [];
    case 'worker.secret': return before ? secretFindings(before, after, around.live) : [];
  }
}
const sorted = (list: readonly Finding[]): Finding[] => [...list].sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));

/** The credential has the one permission this change needs, for this one zone or account, and no other right to write. */
export function scopeProblem(entry: EdgeEntry, permission: string, scope: 'zone' | 'account'): string | null {
  const boundary = scope === 'zone' ? entry.zone?.ref : entry.scopeRef;
  if (!entry.scopes.some((s) => s.permission === permission && s.boundaryRef === boundary)) return 'SCOPE_ABSENT';
  return entry.scopes.some((s) => !(s.permission === permission && s.boundaryRef === boundary) && !/ Read$/.test(s.permission)) ? 'SCOPE_TOO_WIDE' : null;
}
async function scopeOf(plan: ChangePlan, ctx: Pick<EdgeWork, 'directory'>): Promise<string | null> {
  const entry = await ctx.directory.find(plan.target.ref);
  const own = KINDS[plan.target.kind].operations[plan.action];
  return entry && own ? scopeProblem(entry, own.permission, own.scope) : 'SCOPE_ABSENT';
}

const undo = (ref: string, kind: string, action: string, before: Value | null, after: Value, around: EdgeContext): EdgeReview['recovery'] => {
  if (action === 'create' || !before) return { method: 'person', needs: ['REMOVED_BY_HAND'] };
  // Some earlier states would be refused as a new plan, so nobody may count on one.
  const stops = ['zone.setting', 'waf.rule', 'access.policy'].includes(kind) ? findingsOf(ref, after, before, around).filter((f) => f.level === 'stop').map((f) => f.code) : [];
  if (stops.length) return { method: 'person', needs: [...new Set(stops)].sort() };
  if (kind === 'worker.settings' && lostForGood(before, after).length) return { method: 'person', needs: ['BINDING_SET_BY_HAND'] };
  const needs = { 'dns.record': ['OLD_TARGET_STILL_SERVES'], 'worker.secret': ['OLD_VERSION_KEPT', 'OLD_VALUE_STILL_VALID'], 'worker.settings': ['OLD_RESOURCES_KEPT'], 'access.policy': ['ANOTHER_WAY_IN'] }[kind] ?? [];
  return { method: 'new-plan', needs };
};

const SLACK_MS = 60_000;
const applied = (e: Entry | null): e is Entry & { startedAt: string } => e !== null && e.startedAt !== null && (e.state === 'succeeded' || (e.state === 'reconciled' && e.code !== 'NOT_APPLIED'));
/** From when the old answers run out. A change that was only found later may have landed just before that. */
const visibleSince = async (e: Entry & { startedAt: string }, ctx: Pick<EdgeWork, 'landed' | 'clock'>): Promise<number> =>
  parseTime(e.state === 'reconciled' ? await ctx.landed.first(e.planRef, iso(ctx.clock.now())) : e.startedAt);
/** Seconds in which resolvers may still have an answer from before an earlier change. A shorter TTL now does not shorten that. */
async function stillOld(targetRef: string, ctx: Pick<EdgeWork, 'ledger' | 'reviews' | 'clock' | 'landed'>): Promise<number> {
  const ends = await Promise.all((await ctx.reviews.of(targetRef)).map(async (r) => { const e = await ctx.ledger.find(r.planRef); return applied(e) ? await visibleSince(e, ctx) + r.lagSeconds * 1000 : 0; }));
  return Math.max(0, Math.ceil((Math.max(0, ...ends) - ctx.clock.now()) / 1000));
}

/**
 * Makes a plan and its review. Something that no approval can allow is refused
 * here. A review is stored with every plan, so none can be applied without one.
 */
export async function planEdge(request: ChangeRequest, ctx: EdgeWork): Promise<{ plan: ChangePlan; review: EdgeReview | null }> {
  // What a failing source says could hold anything, so only a code leaves.
  try { return await make(request, ctx); } catch (error) { throw error instanceof Refusal ? error : new Refusal('SOURCE_UNAVAILABLE', 'something that the plan needs could not be read or stored'); }
}
async function make(request: ChangeRequest, ctx: EdgeWork): Promise<{ plan: ChangePlan; review: EdgeReview | null }> {
  if (!isEdgeKind(request.kind)) throw new Refusal('VARIANT_UNAVAILABLE', 'there is no recipe for this change');
  const wanted = readDesired(await ctx.desired.get(request.desiredRef), request.kind, request.desiredRef);
  const snapshot = await ctx.snapshots.get(request.snapshotRef);
  const before = snapshot?.targetRef === request.targetRef && snapshot.value ? normalize(request.kind, snapshot.value) : null;
  const problem = variantProblems(request.kind, request.action, before, wanted.value)[0];
  if (problem !== undefined || !wanted.value) throw new Refusal(problem ?? 'VARIANT_UNAVAILABLE', 'there is no recipe for this change');
  const plan = await planChange(request, ctx);
  // The adapter would refuse it too, but only after a person had signed for it.
  const about = await ctx.directory.find(request.targetRef), { zoneRef, rulesetRef } = wanted.value;
  if (!about || (zoneRef !== undefined && zoneRef !== about.zone?.ref) || (rulesetRef !== undefined && rulesetRef !== about.rulesetRef)) throw new Refusal('WRONG_PARENT', 'the change names another zone or ruleset than its target is in');
  if (plan.status === 'no-op') return { plan, review: null };
  if (plan.risk !== 'H') throw new Refusal('PLAN_MISMATCH', 'every change here needs a person');
  const scope = plan.operation ? await scopeOf(plan, ctx) : null;
  if (scope !== null) throw new Refusal(scope, 'the credential does not have exactly the permission that this change needs');
  const after = normalize(request.kind, wanted.value);
  if (request.kind === 'worker.secret' && !await ctx.vault.has(String(after['secretRef']), Number(after['secretVersion']))) throw new Refusal('SECRET_UNAVAILABLE', 'the secret store has no such version');
  const around = await ctx.adapter.context(request.targetRef, after);
  const findings = sorted(findingsOf(request.targetRef, before, after, around));
  const stops = findings.filter((f) => f.level === 'stop');
  if (stops[0]) throw new Refusal(stops[0].code, stops.map((f) => `${f.code}: ${f.refs.join(', ') || 'the change itself'}`));
  const own = KINDS[request.kind].operations[request.action];
  const entry = await ctx.directory.find(request.targetRef);
  const body = {
    schema: REVIEW_ID, evidence: 'simulated', planRef: plan.ref, planDigest: plan.digest, targetRef: request.targetRef, kind: request.kind, action: request.action, environment: plan.target.environment,
    scope: { permission: own?.permission ?? null, boundaryRef: (own?.scope === 'account' ? entry?.scopeRef : entry?.zone?.ref) ?? plan.scopeRef },
    before, after, changes: plan.diff, findings, aroundDigest: digestJson(around), lagSeconds: request.kind === 'dns.record' ? Math.max(around.kind === 'dns.record' ? lagSeconds(before, after, around) : 0, await stillOld(request.targetRef, ctx)) : 0, recovery: undo(request.targetRef, request.kind, request.action, before, after, around), expiresAt: plan.expiry,
  } as const;
  const digest = digestJson(body);
  const review: EdgeReview = { ...body, ref: refFor('review', digest), digest };
  await ctx.plans.put(plan);
  await ctx.reviews.put(review);
  return { plan, review };
}

const sound = (r: EdgeReview | null, plan: ChangePlan): r is EdgeReview => {
  if (!r) return false;
  const { ref, digest, ...body } = r;
  return digest === digestJson(body) && ref === refFor('review', digest) && r.planRef === plan.ref && r.planDigest === plan.digest;
};
/** What can be known to be missing without a call to the provider. */
export async function edgeEarly(plan: ChangePlan, grantRef: string, ctx: EdgeWork): Promise<string | null> {
  // The planner has its own word for a plan that only a person can carry out.
  if (plan.dispatch !== 'executor') return null;
  const scope = await scopeOf(plan, ctx);
  if (scope !== null) return scope;
  const review = await ctx.reviews.get(plan.ref);
  if (!sound(review, plan)) return 'REVIEW_MISSING';
  const [c, grant] = [await ctx.confirmations.get(plan.ref), await ctx.approvals.get(grantRef)];
  if (!c || c.planRef !== plan.ref || c.reviewRef !== review.ref || c.principalKind !== 'human' || c.principalRef === ctx.actorRef) return 'NOT_CONFIRMED';
  // The one who approves is the one who looked.
  if (!grant?.approvals.some((a) => a.principalRef === c.principalRef && a.principalKind === 'human')) return 'NOT_CONFIRMED';
  if (!(parseTime(c.at) >= parseTime(plan.createdAt) && parseTime(c.at) <= ctx.clock.now())) return 'NOT_CONFIRMED';
  return canonicalJson([...new Set(c.codes)].sort()) === canonicalJson([...new Set(review.findings.map((f) => f.code))].sort()) ? null : 'EFFECT_NOT_CONFIRMED';
}

/** Changes with the same group can disturb each other, so an open one makes the others wait. */
const groupOf = (e: EdgeEntry): string => (e.kind === 'access.policy' ? `access:${e.scopeRef}` : e.script !== null ? `script:${e.scopeRef}:${e.script}` : `zone:${e.zone?.ref ?? ''}`);

export function edgeGuard(plan: ChangePlan, ctx: EdgeWork): Guard {
  return async () => {
    const [entry, review] = [await ctx.directory.find(plan.target.ref), await ctx.reviews.get(plan.ref)];
    if (!entry || !sound(review, plan)) return 'REVIEW_MISSING';
    if (!await holds(groupOf(entry), plan.ref, ctx)) return 'NEIGHBOUR_OPEN';
    if (entry.kind === 'worker.secret' && !await ctx.vault.has(String(review.after['secretRef']), Number(review.after['secretVersion']))) return 'SECRET_UNAVAILABLE';
    const around = await ctx.adapter.context(entry.ref, review.after);
    const now = sorted(findingsOf(entry.ref, review.before, review.after, around));
    const stop = now.find((f) => f.level === 'stop');
    if (stop) return stop.code;
    // Something around the target is different from what the person saw.
    return canonicalJson(now) === canonicalJson(review.findings) && digestJson(around) === review.aroundDigest ? null : 'IMPACT_CHANGED';
  };
}

export async function applyEdge(plan: ChangePlan, grantRef: string, q: { readonly requestId: string; readonly deadlineMs?: number }, ctx: EdgeWork): Promise<EffectResult> {
  const objection = await edgeEarly(plan, grantRef, ctx).catch(() => 'SOURCE_UNAVAILABLE');
  if (objection === null) return execute({ ...q, projectRef: ctx.projectRef, actorRef: ctx.actorRef, plan, grantRef }, ctx, edgeGuard(plan, ctx));
  const auditId = await ctx.ledger.recordDecision({
    requestId: q.requestId, projectRef: ctx.projectRef, actorRef: ctx.actorRef, operation: plan.operation?.id ?? 'edge.configure', environment: plan.target.environment, targetRef: plan.target.ref, planRef: plan.ref, risk: plan.risk, policyRevision: plan.policyRevision,
    outcome: 'denied', code: objection, at: iso(ctx.clock.now()),
  }).catch(() => null);
  return { status: 'denied', code: objection, auditId, entryRef: null, receipt: null, attempts: [] };
}

export interface Propagation { readonly status: 'settled' | 'pending' | 'overdue' | 'conflict' | 'not-applied'; readonly until: string | null }
/**
 * Whether the world sees a DNS change that Cloudflare has made. Old answers are
 * normal until the old TTL has run out. It only looks, and never sends anything.
 */
export async function propagation(plan: ChangePlan, ctx: Pick<EdgeWork, 'ledger' | 'reviews' | 'probe' | 'clock' | 'landed'>): Promise<Propagation> {
  const [entry, review] = [await ctx.ledger.find(plan.ref), await ctx.reviews.get(plan.ref)];
  if (!applied(entry) || !sound(review, plan)) return { status: 'not-applied', until: null };
  const until = await visibleSince(entry, ctx) + review.lagSeconds * 1000 + SLACK_MS;
  const seen = await ctx.probe.look({ targetRef: plan.target.ref, beforeDigest: plan.beforeDigest, afterDigest: plan.afterDigest }).catch((): Seen[] => []);
  if (seen.includes('other')) return { status: 'conflict', until: iso(until) };
  if (seen.length && seen.every((s) => s === 'after')) return { status: 'settled', until: null };
  return { status: ctx.clock.now() <= until ? 'pending' : 'overdue', until: iso(until) };
}

/**
 * The state that would take a change back, for a new plan with its own review
 * and approval. Nothing is taken back by itself, and not while an outcome is open.
 */
export async function compensation(plan: ChangePlan, ctx: Pick<EdgeWork, 'ledger' | 'reviews' | 'vault'>): Promise<Omit<Desired, 'ref'>> {
  const [entry, review] = [await ctx.ledger.find(plan.ref), await ctx.reviews.get(plan.ref)];
  if (!entry || !sound(review, plan)) throw new Refusal('NOTHING_TO_UNDO', 'this plan was never applied');
  if (OPEN_STATES.includes(entry.state)) throw new Refusal('OUTCOME_OPEN', 'nobody knows yet what this plan did; look at it first');
  if (!applied(entry)) throw new Refusal('NOTHING_TO_UNDO', 'this plan changed nothing');
  if (review.recovery.method === 'person' || !review.before) throw new Refusal('PERSON_ONLY', `only a person can take this back: ${review.recovery.needs.join(', ')}`);
  // Going back to before this plan would also undo, without a word, what came after it.
  for (const r of await ctx.reviews.of(plan.target.ref)) {
    const e = r.planRef === plan.ref ? null : await ctx.ledger.find(r.planRef);
    if (e && (OPEN_STATES.includes(e.state) || (applied(e) && parseTime(e.startedAt) >= parseTime(entry.startedAt)))) throw new Refusal('NEWER_CHANGE', 'the target was changed again after this plan; start from the newest change');
  }
  if (plan.target.kind === 'worker.secret' && !await ctx.vault.has(String(review.before['secretRef']), Number(review.before['secretVersion']))) throw new Refusal('SECRET_UNAVAILABLE', 'the earlier version is gone from the secret store');
  const back = (c: Change): Change => ({ path: c.path, change: c.change === 'add' ? 'remove' : c.change === 'remove' ? 'add' : 'replace', before: c.after, after: c.before });
  return { kind: plan.target.kind, state: 'present', value: review.before, removes: plan.diff.map(back).filter((c) => isLoss(plan.target.kind, c)).map((c) => c.path), recoveryRef: null };
}
