// Turns one typed intent into one reviewable plan, or refuses.
import type { Clock } from '../../../core/clock.ts';
import { digestJson } from '../../../core/digest.ts';
import { Refusal } from '../../../core/refusal.ts';
import { validate } from '../../../core/json-schema.ts';
import { covers, diffDigest, type Change } from './diff.ts';
import { KINDS, KIND_NAMES, changesOf, effectsOf, isKind, isLoss, normalize, operationOf, riskOf, valueProblems, type Kind } from './kinds.ts';
import { claimDigest, resolveOwner, type OwnerClaim } from './ownership.ts';
import type { Catalogue, ChangePolicy, Desired, DesiredStore, OwnershipSource, PolicySource, PriceBook, PriceSource, Snapshot, SnapshotStore } from './ports.ts';
import {
  ABSENT, ACTIONS, CODE, ENVIRONMENTS, MANAGERS, POINTER, POINTER_MAX, RISKS, type Action, type Environment, type Manager, type Risk,
  bool, constant, handle, hex64, int, iso, list, maxRisk, nullable, obj, oneOf, parseTime, ref, refFor, set, str, time,
} from './primitives.ts';
import { scan } from './scan.ts';

export const PLAN_SCHEMA_ID = 'sceno.cloudflare.change-plan/v2';
/** No plan lives longer than this, whatever the policy says. */
export const MAX_PLAN_TTL_MS = 24 * 3_600_000;

export interface ChangeRequest {
  readonly action: Action;
  readonly kind: Kind;
  readonly targetRef: string;
  readonly desiredRef: string;
  readonly snapshotRef: string;
  readonly ownerRef: string;
}

export type Cost =
  | { readonly status: 'known'; readonly currency: string; readonly monthlyMinor: number; readonly basis: string }
  | { readonly status: 'unknown'; readonly reason: 'NO_PRICE' };

export interface Precondition { readonly code: string; readonly subjectRef: string; readonly expected: string }

export interface ChangePlan {
  readonly schema: typeof PLAN_SCHEMA_ID;
  /** From the digest, so a changed plan is another plan. */
  readonly ref: string;
  readonly digest: string;
  /** The same for equivalent intents at any time: no times or handles of inputs in it. */
  readonly changeDigest: string;
  readonly status: 'change' | 'no-op';
  readonly action: Action;
  /** The project this plan was made for. Nobody can carry it out for another one. */
  readonly projectRef: string;
  readonly scopeRef: string;
  readonly target: { readonly ref: string; readonly kind: Kind; readonly environment: Environment; readonly alias: string; readonly isolated: boolean };
  readonly desiredRef: string;
  readonly beforeDigest: string;
  readonly afterDigest: string;
  readonly artifactDigest: string | null;
  readonly diff: readonly Change[];
  readonly diffDigest: string;
  readonly owner: { readonly ref: string; readonly manager: Manager; readonly stateRef: string; readonly stateVersion: number; readonly claimDigest: string };
  readonly dependencies: readonly { readonly ref: string; readonly kind: Kind; readonly path: string; readonly state: 'present' | 'planned' }[];
  readonly preconditions: readonly Precondition[];
  readonly risk: Risk;
  readonly riskReasons: readonly string[];
  readonly expectedEffects: readonly string[];
  readonly estimatedCost: Cost;
  readonly approval: { readonly risk: Risk; readonly humans: number; readonly independentConfirmation: boolean; readonly recoveryEvidence: boolean; readonly singleUse: true };
  /** Null for a no-op and for work that only a person can do. */
  readonly operation: { readonly id: string; readonly permission: string; readonly digest: string } | null;
  readonly dispatch: 'none' | 'executor' | 'review-only';
  readonly createdAt: string;
  readonly expiry: string;
  /** What recovery would aim at. Recovery is a new change with its own approval. */
  readonly rollbackRef: string;
  /** How the outcome is judged once the change was sent. The state that has to be seen is `expectedDigest`. */
  readonly verification: Verification;
  readonly recovery: { readonly strategy: RecoveryStrategy; readonly evidenceRef: string | null; readonly freshApproval: true };
  readonly policyRevision: string;
  /** Set for a member of a larger change. Its risk covers the whole set. */
  readonly setRef: string | null;
}

const METHODS = ['readback', 'acceptance-only'] as const;
/** `acceptance-only` is for a state that the provider never shows, such as a secret. `settleMs` is how long a missing change can still be propagation. */
export interface Verification { readonly method: (typeof METHODS)[number]; readonly expectedDigest: string; readonly settleMs: number }

const STRATEGIES = ['none', 'restore-previous-state', 'delete-created', 'known-good-release', 'restore-from-evidence'] as const;
export type RecoveryStrategy = (typeof STRATEGIES)[number];

const text = { type: 'string', maxLength: 100_000 };
const risk = oneOf(...RISKS);
const kind = oneOf(...KIND_NAMES);
export const PLAN_SCHEMA = obj({
  schema: constant(PLAN_SCHEMA_ID), ref, digest: hex64, changeDigest: hex64, status: oneOf('change', 'no-op'), action: oneOf(...ACTIONS), projectRef: ref, scopeRef: ref,
  target: obj({ ref, kind, environment: oneOf(...ENVIRONMENTS), alias: str('^[A-Za-z0-9*_][A-Za-z0-9._/*-]{0,459}$', 460), isolated: bool }),
  desiredRef: ref, beforeDigest: hex64, afterDigest: hex64, artifactDigest: nullable(hex64),
  diff: list(obj({ path: str(POINTER, POINTER_MAX), change: oneOf('add', 'remove', 'replace'), before: nullable(text), after: nullable(text) }), 5000), diffDigest: hex64,
  owner: obj({ ref, manager: oneOf(...MANAGERS), stateRef: ref, stateVersion: int(0, Number.MAX_SAFE_INTEGER), claimDigest: hex64 }),
  dependencies: list(obj({ ref, kind, path: str(POINTER, POINTER_MAX), state: oneOf('present', 'planned') }), 500),
  preconditions: list(obj({ code: str(CODE, 64), subjectRef: ref, expected: str('^[A-Za-z0-9_.:-]{1,128}$', 128) }), 600, 1),
  risk, riskReasons: set(str(CODE, 64), 20), expectedEffects: set(str(CODE, 64), 20),
  estimatedCost: { oneOf: [
    obj({ status: constant('known'), currency: str('^[A-Z]{3}$', 3), monthlyMinor: int(0, Number.MAX_SAFE_INTEGER), basis: hex64 }),
    obj({ status: constant('unknown'), reason: constant('NO_PRICE') }),
  ] },
  approval: obj({ risk, humans: int(0, 2), independentConfirmation: bool, recoveryEvidence: bool, singleUse: constant(true) }),
  operation: nullable(obj({ id: str('^[a-z][a-zA-Z0-9]*\\.[a-z][a-zA-Z0-9]*/[a-z][a-z0-9-]*$', 97), permission: str('^[A-Za-z0-9 :-]{3,80}$', 80), digest: hex64 })),
  dispatch: oneOf('none', 'executor', 'review-only'), createdAt: time, expiry: time, rollbackRef: ref,
  verification: obj({ method: oneOf(...METHODS), expectedDigest: hex64, settleMs: int(0, Number.MAX_SAFE_INTEGER) }),
  recovery: obj({ strategy: oneOf(...STRATEGIES), evidenceRef: nullable(ref), freshApproval: constant(true) }), policyRevision: hex64, setRef: nullable(ref),
});

export const DESIRED_SCHEMA = {
  oneOf: KIND_NAMES.flatMap((k) => ['present', 'absent'].map((state) => obj({
    ref, kind: constant(k), state: constant(state), value: state === 'present' ? KINDS[k].schema : constant(null), removes: set(str(POINTER, POINTER_MAX), 200), recoveryRef: nullable(ref),
  }))),
};
const DESIRED_FRAME = obj({ ref, kind, state: oneOf('present', 'absent'), removes: set(str(POINTER, POINTER_MAX), 200), recoveryRef: nullable(ref) });

export interface PlannerContext {
  readonly projectRef: string;
  readonly clock: Clock;
  readonly catalogue: Catalogue;
  readonly policy: PolicySource;
  readonly prices: PriceSource;
  readonly desired: DesiredStore;
  readonly snapshots: SnapshotStore;
  readonly ownership: OwnershipSource;
}

const issues = (errors: readonly { path: string; keyword: string }[]): string[] => [...new Set(errors.map((e) => `${e.path || '/'}: ${e.keyword}`))];

/** `omitted` lists the optional fields that were left out and got their default. */
export interface ReadDesired extends Desired { readonly omitted: readonly string[] }

/** Checks untrusted desired state. No message repeats any of its text. */
export function readDesired(input: unknown, kindWanted: Kind, refWanted: string): ReadDesired {
  const forbidden = scan(input);
  if (forbidden.length) throw new Refusal(forbidden[0] as string, forbidden.map((f) => `desired state holds ${f.slice(10).toLowerCase()} text`));
  if (typeof input !== 'object' || input === null || Array.isArray(input)) throw new Refusal('DESIRED_INVALID', '/: type');
  const { value, ...frame } = input as Record<string, unknown>;
  const checked = validate(DESIRED_FRAME, frame);
  if (!checked.valid) throw new Refusal('DESIRED_INVALID', issues(checked.errors));
  const d = frame as unknown as Omit<Desired, 'value'>;
  if (d.kind !== kindWanted || d.ref !== refWanted) throw new Refusal('DESIRED_MISMATCH', 'the desired state is for another kind or handle');
  if (d.state === 'absent') {
    if (value !== null) throw new Refusal('DESIRED_INVALID', '/value: an absent resource has no value');
    return { ...d, value: null, omitted: [] };
  }
  const problems = valueProblems(d.kind, value);
  if (problems.length) throw new Refusal('DESIRED_INVALID', problems.map((p) => `/value${p}`));
  const spec = KINDS[d.kind];
  const omitted = Object.keys(spec.defaults).filter((k) => !Object.hasOwn(value as object, k)).map((k) => `/${k}`);
  return { ...d, value: normalize(d.kind, value as Desired['value'] & object), omitted };
}

function checkSnapshot(s: Snapshot | null, request: ChangeRequest, now: number, maxAgeMs: number): Snapshot {
  if (!s || s.ref !== request.snapshotRef) throw new Refusal('SNAPSHOT_MISSING', 'no such snapshot');
  if (s.targetRef !== request.targetRef || s.kind !== request.kind) throw new Refusal('SNAPSHOT_MISMATCH', 'the snapshot is of another resource');
  if (s.state === 'inaccessible') throw new Refusal('SNAPSHOT_INACCESSIBLE', 'the resource could not be read, so nothing is known about it');
  if (!s.complete) throw new Refusal('SNAPSHOT_INCOMPLETE', 'part of the resource was not read');
  if (s.unknownFields.length) throw new Refusal('UNKNOWN_MANAGED_FIELD', [`${s.unknownFields.length} field(s) of the live resource are not in the schema and could be lost`]);
  const at = parseTime(s.observedAt);
  if (!(at <= now && now - at <= maxAgeMs)) throw new Refusal('SNAPSHOT_STALE', 'the snapshot is too old or from the future');
  if ((s.state === 'absent') !== (s.value === null)) throw new Refusal('SNAPSHOT_MISMATCH', 'the snapshot contradicts itself');
  if (s.value !== null && valueProblems(s.kind, s.value).length) throw new Refusal('UNKNOWN_MANAGED_FIELD', 'the live resource does not fit the schema');
  if (s.digest !== stateDigest(s.kind, s.value)) throw new Refusal('SNAPSHOT_MISMATCH', 'the snapshot digest is wrong');
  return s;
}

/** The digest of a resource state, the same for every equivalent way to write it. */
export const stateDigest = (k: Kind, value: Desired['value']): string => (value === null ? ABSENT : digestJson(normalize(k, value)));

/** Everything a plan is made from. Building the plan from it is pure. */
export interface Facts {
  readonly request: ChangeRequest;
  readonly desired: ReadDesired;
  readonly snapshot: Snapshot;
  readonly projectRef: string;
  readonly owner: OwnerClaim;
  readonly changes: readonly Change[];
  readonly dependencies: ChangePlan['dependencies'];
  readonly policy: ChangePolicy;
  readonly cost: Cost;
  readonly priceRevision: string;
  readonly operation: ChangePlan['operation'];
  readonly risk: Risk;
  readonly reasons: readonly string[];
  readonly now: number;
}

export const estimate = (prices: PriceBook, policy: ChangePolicy, k: Kind, action: Action): Cost => {
  const entry = prices.entries.find((e) => e.kind === k && e.action === action);
  return entry ? { status: 'known', currency: policy.currency, monthlyMinor: entry.monthlyMinor, basis: prices.revision } : { status: 'unknown', reason: 'NO_PRICE' };
};

export async function gather(request: ChangeRequest, ctx: PlannerContext, planned: ReadonlyMap<string, { kind: Kind; environment: Environment; scopeRef: string }> = new Map()): Promise<Facts> {
  const now = ctx.clock.now();
  if (!isKind(request.kind)) throw new Refusal('KIND_UNKNOWN', 'no such resource kind');
  const spec = KINDS[request.kind];
  const listed = spec.operations[request.action];
  if (!listed && !spec.review.includes(request.action)) throw new Refusal('ACTION_UNSUPPORTED', `${request.kind} has no ${request.action}`);
  const policy = await ctx.policy.current();
  if (request.action === 'delete' && !policy.destructive) throw new Refusal('DESTRUCTIVE_DISABLED', 'deletion is switched off');

  const desired = readDesired(await ctx.desired.get(request.desiredRef), request.kind, request.desiredRef);
  if ((request.action === 'delete') !== (desired.state === 'absent')) throw new Refusal('DESIRED_MISMATCH', 'only a deletion wants the resource absent');
  const snapshot = checkSnapshot(await ctx.snapshots.get(request.snapshotRef), request, now, policy.maxSnapshotAgeMs);
  const operation = operationOf(request.kind, request.action, snapshot.environment);
  if (request.action === 'create') {
    // Never adopt: a resource with the same name belongs to someone until ownership says otherwise.
    if (snapshot.state === 'present') throw new Refusal('ALREADY_EXISTS', 'the resource exists; it is not adopted');
    if (snapshot.aliasTaken) throw new Refusal('NAME_TAKEN', 'another resource has this name; it is not adopted');
  } else if (snapshot.state === 'absent') throw new Refusal('TARGET_ABSENT', 'there is no such resource');

  const named = spec.naming !== null && desired.value !== null ? desired.value[spec.naming] : snapshot.alias;
  if (request.action === 'create' && named !== snapshot.alias) throw new Refusal('NAME_MISMATCH', 'the snapshot looked for another name than the desired state gives');
  const changes = changesOf(request.kind, snapshot.value, desired.value);
  if (request.action !== 'create' && request.action !== 'delete') {
    const fixed = changes.filter((c) => spec.immutable.some((f) => covers(f, c.path)));
    if (fixed.length) throw new Refusal('REPLACEMENT_REFUSED', fixed.map((c) => `${c.path} cannot change without a new resource`));
    // A field that was left out falls back to its default. That is a loss too, when it held something else.
    const gone = changes.filter((c) => isLoss(request.kind, c) || desired.omitted.includes(c.path));
    const lost = gone.filter((c) => !desired.removes.includes(c.path));
    if (lost.length) throw new Refusal('OMITTED_FIELD', lost.map((c) => `${c.path} would be removed; list it in removes if that is intended`));
    const unused = desired.removes.flatMap((p, i) => (gone.some((c) => c.path === p) ? [] : [i]));
    if (unused.length) throw new Refusal('DESIRED_INVALID', unused.map((i) => `/removes/${i}: names something that is not removed`));
  }
  const owner = resolveOwner({
    set: await ctx.ownership.claims(request.targetRef), ownerRef: request.ownerRef, targetRef: request.targetRef, kind: request.kind,
    environment: snapshot.environment, changes, now, maxAgeMs: policy.maxOwnerAgeMs,
  });

  const dependencies: ChangePlan['dependencies'][number][] = [];
  for (const r of desired.value === null ? [] : spec.references(desired.value)) {
    const found = await ctx.snapshots.latest(r.ref);
    const inSet = planned.get(r.ref);
    const dep = found?.state === 'present' ? found : inSet;
    if (!dep || dep.kind !== r.kind) throw new Refusal('DEPENDENCY_MISSING', `${r.path} names no known ${r.kind}`);
    if (dep.environment !== snapshot.environment || dep.scopeRef !== snapshot.scopeRef) throw new Refusal('DEPENDENCY_ENVIRONMENT', `${r.path} belongs to another environment or account`);
    dependencies.push({ ref: r.ref, kind: r.kind, path: r.path, state: found?.state === 'present' ? 'present' : 'planned' });
  }
  if (request.action === 'delete' && snapshot.dependents.length) throw new Refusal('DEPENDENTS_EXIST', `${snapshot.dependents.length} resource(s) still use it`);
  if (changes.length && (spec.needsRecovery || request.action === 'delete' || request.action === 'rollback') && desired.recoveryRef === null) {
    throw new Refusal('RECOVERY_REQUIRED', 'this change needs evidence that the previous state can come back');
  }

  let known: ChangePlan['operation'] = null;
  if (operation) {
    const entry = ctx.catalogue.operation(operation.id, snapshot.environment);
    if (!entry?.active) throw new Refusal('OPERATION_BLOCKED', `the catalogue has no active ${operation.id}`);
    if (entry.permission !== operation.permission) throw new Refusal('OPERATION_CHANGED', `the catalogue asks another permission for ${operation.id}`);
    known = { id: operation.id, permission: operation.permission, digest: entry.digest };
  }
  const found = riskOf({ kind: request.kind, action: request.action, environment: snapshot.environment, isolated: snapshot.isolated, changes });
  const floor = operation ? ctx.catalogue.operation(operation.id, snapshot.environment)?.riskFloor ?? 'X' : 'H';
  const prices = await ctx.prices.current();
  const cost = estimate(prices, policy, request.kind, request.action);
  if (changes.length && cost.status === 'unknown' && policy.budgeted.includes(request.kind)) throw new Refusal('COST_UNKNOWN', `no price is known for ${request.kind} ${request.action}, and it needs a budget decision`);
  return {
    projectRef: ctx.projectRef, request, desired, snapshot, owner, changes, dependencies, policy, cost, priceRevision: prices.revision, operation: known,
    risk: maxRisk(found.risk, floor), reasons: found.reasons, now,
  };
}

/** Raises the class when this spending, with what is already approved, passes a limit. */
function budgetRisk(policy: ChangePolicy, committed: number, spend: number): { risk: Risk; reasons: string[] } {
  if (spend === 0) return { risk: 'L', reasons: [] };
  if (committed + spend > policy.capMinor) throw new Refusal('COST_OVER_CAP', 'the monthly cost would pass the cap');
  return committed + spend > policy.approvalAboveMinor ? { risk: 'H', reasons: ['BUDGET'] } : { risk: 'L', reasons: [] };
}

const spendOf = (f: Facts): number => (f.changes.length && f.cost.status === 'known' ? f.cost.monthlyMinor : 0);

/** The fields that say what changes, and nothing about when or how it was asked. */
export const changeIdentity = (p: Pick<ChangePlan, 'action' | 'projectRef' | 'scopeRef' | 'target' | 'beforeDigest' | 'afterDigest' | 'diffDigest' | 'policyRevision'>): string =>
  digestJson({ action: p.action, projectRef: p.projectRef, scopeRef: p.scopeRef, target: p.target, before: p.beforeDigest, after: p.afterDigest, diff: p.diffDigest, policy: p.policyRevision });

export const approvalFor = (r: Risk, noop: boolean): ChangePlan['approval'] =>
  ({ risk: r, humans: noop ? 0 : r === 'X' ? 2 : 1, independentConfirmation: !noop && r === 'X', recoveryEvidence: !noop && r === 'X', singleUse: true });

export const strategyFor = (action: Action, noop: boolean, evidenceRef: string | null): RecoveryStrategy =>
  (noop ? 'none' : action === 'create' ? 'delete-created' : action === 'rollback' ? 'known-good-release' : evidenceRef !== null ? 'restore-from-evidence' : 'restore-previous-state');

export const verificationFor = (k: Kind, afterDigest: string): Verification => ({ method: KINDS[k].hidden ? 'acceptance-only' : 'readback', expectedDigest: afterDigest, settleMs: KINDS[k].settleMs });

/** What must still hold when the change is sent. */
export const preconditionsOf = (p: {
  action: Action; targetRef: string; scopeRef: string; before: string; owner: { ref: string; claimDigest: string }; policyRevision: string; evidenceRef: string | null; dependencies: ChangePlan['dependencies'];
}, priceRevision: string): Precondition[] => [
  { code: 'STATE_DIGEST', subjectRef: p.targetRef, expected: p.before },
  { code: 'OWNER_CLAIM', subjectRef: p.owner.ref, expected: p.owner.claimDigest },
  { code: 'POLICY_REVISION', subjectRef: p.scopeRef, expected: p.policyRevision },
  { code: 'PRICE_REVISION', subjectRef: p.scopeRef, expected: priceRevision },
  ...(p.action === 'create' ? [{ code: 'NAME_FREE', subjectRef: p.targetRef, expected: 'true' }] : []),
  ...(p.action === 'delete' ? [{ code: 'NO_DEPENDENTS', subjectRef: p.targetRef, expected: '0' }] : []),
  ...(p.evidenceRef !== null ? [{ code: 'RECOVERY_EVIDENCE', subjectRef: p.evidenceRef, expected: 'verified' }] : []),
  ...p.dependencies.map((d) => ({ code: 'DEPENDENCY_PRESENT', subjectRef: d.ref, expected: 'true' })),
];

export function build(f: Facts, extra: { risk: Risk; reasons: readonly string[] }, setRef: string | null = null): ChangePlan {
  const { request, desired, snapshot, owner, policy } = f;
  const spec = KINDS[request.kind];
  const noop = f.changes.length === 0;
  const afterDigest = stateDigest(request.kind, desired.value);
  const total = maxRisk(f.risk, extra.risk);
  const artifact = spec.artifact && desired.value !== null ? desired.value[spec.artifact] : null;
  if (!noop && total === 'X') {
    // Also when another member of the set made it so.
    if (!policy.destructive) throw new Refusal('DESTRUCTIVE_DISABLED', 'changes of class X are switched off');
    if (desired.recoveryRef === null) throw new Refusal('RECOVERY_REQUIRED', 'a change of class X needs evidence that the previous state can come back');
  }
  const strategy = strategyFor(request.action, noop, desired.recoveryRef);
  const frame = {
    schema: PLAN_SCHEMA_ID, status: noop ? 'no-op' : 'change', action: request.action, projectRef: f.projectRef, scopeRef: snapshot.scopeRef,
    target: { ref: request.targetRef, kind: request.kind, environment: snapshot.environment, alias: snapshot.alias, isolated: snapshot.isolated },
    desiredRef: request.desiredRef, beforeDigest: snapshot.digest, afterDigest, artifactDigest: typeof artifact === 'string' ? artifact : null,
    diff: f.changes, diffDigest: diffDigest(f.changes),
    owner: { ref: owner.ref, manager: owner.manager, stateRef: owner.stateRef, stateVersion: owner.stateVersion as number, claimDigest: claimDigest(owner) },
    dependencies: f.dependencies,
    preconditions: preconditionsOf({ action: request.action, targetRef: request.targetRef, scopeRef: snapshot.scopeRef, before: snapshot.digest, owner: { ref: owner.ref, claimDigest: claimDigest(owner) }, policyRevision: policy.revision, evidenceRef: desired.recoveryRef, dependencies: f.dependencies }, f.priceRevision),
    risk: total, riskReasons: [...new Set([...f.reasons, ...extra.reasons])].sort(), expectedEffects: effectsOf(request.kind, request.action, f.changes),
    estimatedCost: f.cost, approval: approvalFor(total, noop), operation: noop ? null : f.operation,
    dispatch: noop ? 'none' : f.operation && spec.executors.includes(owner.manager) ? 'executor' : 'review-only',
    createdAt: iso(f.now), expiry: iso(f.now + Math.min(policy.planTtlMs, MAX_PLAN_TTL_MS)), rollbackRef: desired.recoveryRef ?? snapshot.ref,
    verification: verificationFor(request.kind, afterDigest), recovery: { strategy, evidenceRef: desired.recoveryRef, freshApproval: true }, policyRevision: policy.revision, setRef,
  } as const;
  return seal({ ...frame, changeDigest: changeIdentity(frame) });
}

/** Adds the digest and the handle that follows from it. */
export function seal(body: Omit<ChangePlan, 'ref' | 'digest'>): ChangePlan {
  const digest = digestJson(body);
  return { ...body, digest, ref: handle('plan', digest) };
}

export async function planChange(request: ChangeRequest, ctx: PlannerContext): Promise<ChangePlan> {
  const f = await gather(request, ctx);
  return build(f, budgetRisk(f.policy, (await ctx.prices.current()).committedMinor(f.snapshot.environment, null), spendOf(f)));
}

/** The handle of a set covers every member and their order, so a set that lost one is another set. */
export const setRefOf = (members: readonly { readonly target: string; readonly action: string; readonly before: string; readonly after: string }[]): string => refFor('set', members);
export interface PlanSet { readonly ref: string; readonly risk: Risk; readonly plans: readonly ChangePlan[] }

/**
 * Plans several changes as one. Every member carries the highest class of the
 * set and the budget counts the sum. Order follows the dependencies.
 */
export async function planSet(requests: readonly ChangeRequest[], ctx: PlannerContext): Promise<PlanSet> {
  if (!requests.length || requests.length > 100) throw new Refusal('SET_SIZE', 'a set has 1 to 100 changes');
  if (new Set(requests.map((r) => r.targetRef)).size !== requests.length) throw new Refusal('SET_OVERLAP', 'two changes of the set have the same target');
  const planned = new Map<string, { kind: Kind; environment: Environment; scopeRef: string }>();
  for (const r of requests) {
    const s = r.action === 'create' ? await ctx.snapshots.get(r.snapshotRef) : null;
    if (s) planned.set(r.targetRef, { kind: r.kind, environment: s.environment, scopeRef: s.scopeRef });
  }
  const facts: Facts[] = [];
  for (const r of requests) facts.push(await gather(r, ctx, planned));
  const first = facts[0] as Facts;
  if (facts.some((f) => f.snapshot.environment !== first.snapshot.environment || f.snapshot.scopeRef !== first.snapshot.scopeRef)) throw new Refusal('SET_SCOPE', 'a set stays in one environment and one account');
  const deleted = new Set(facts.filter((f) => f.request.action === 'delete').map((f) => f.request.targetRef));
  if (facts.some((f) => f.dependencies.some((d) => deleted.has(d.ref)))) throw new Refusal('DEPENDENTS_EXIST', 'the set deletes something it still uses');

  const ordered: Facts[] = [];
  let left = [...facts].sort((a, b) => (a.request.targetRef < b.request.targetRef ? -1 : 1));
  while (left.length) {
    const waiting = new Set(left.map((f) => f.request.targetRef));
    const next = left.find((f) => !f.dependencies.some((d) => waiting.has(d.ref)));
    if (!next) throw new Refusal('SET_CYCLE', 'the changes depend on each other in a circle');
    ordered.push(next);
    left = left.filter((f) => f !== next);
  }
  const budget = budgetRisk(first.policy, (await ctx.prices.current()).committedMinor(first.snapshot.environment, null), facts.reduce((n, f) => n + spendOf(f), 0));
  const total = maxRisk(budget.risk, ...facts.map((f) => f.risk));
  const reasons = [...budget.reasons, ...(facts.some((f) => f.risk !== total) ? ['SET'] : [])];
  const setRef = setRefOf(ordered.map((f) => ({ target: f.request.targetRef, action: f.request.action, before: f.snapshot.digest, after: stateDigest(f.request.kind, f.desired.value) })));
  return { ref: setRef, risk: total, plans: ordered.map((f) => build(f, { risk: total, reasons }, setRef)) };
}
