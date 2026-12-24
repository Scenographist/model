// The two logical tools of issue 89, with the request and result of the catalogue (#73).
import { validate, type Schema } from '../../../core/json-schema.ts';
import { Refusal } from '../../../core/refusal.ts';
import {
  type BaseInput, CODE as WORD, type ErrorCode, inputSchema, list, object, oneOf, PLAN, type Plan, REF, type Result, text,
} from '../../architecture/catalog/index.ts';
import { KIND_NAMES, KINDS, type Kind } from './kinds.ts';
import { planChange, type ChangePlan, type ChangeRequest, type PlannerContext } from './plan.ts';
import type { Ledger, PlanStore } from './ports.ts';
import { ACTIONS, bool, constant, handle, hex64, int, iso, type Action } from './primitives.ts';

export interface ChangeInput extends BaseInput { readonly action: Action; readonly kind: Kind; readonly desiredRef: string; readonly snapshotRef: string; readonly ownerRef: string }

/** Kinds that have this action, whether an executor or a person does it. */
export const kindsWith = (action: Action): Kind[] => KIND_NAMES.filter((k) => KINDS[k].operations[action] !== undefined || KINDS[k].review.includes(action));
export const inputFor = (action: Action) => ({ properties: { kind: oneOf(...kindsWith(action)), desiredRef: REF, snapshotRef: REF, ownerRef: REF } });
const inputs = Object.fromEntries(ACTIONS.map((a) => [a, inputSchema({ ...inputFor(a), properties: { ...inputFor(a).properties, action: constant(a) } })])) as Record<Action, Schema>;

const MAX_CHANGES = 200;
/** A JSON pointer. The plan's own schema checks its form. */
const pointer = text('^[A-Za-z0-9_./-]{0,1400}$', 1400);
/** The shared Plan of issue 62, and what a caller needs to know next. Values stay in the stored plan. */
export const PLAN_DATA: Schema = object({
  ...PLAN['properties'] as Record<string, Schema>,
  kind: oneOf(...KIND_NAMES), status: oneOf('change', 'no-op'), planDigest: hex64, changeDigest: hex64, dispatch: oneOf('none', 'executor', 'review-only'),
  approvals: int(0, 2), reasons: list(WORD, 20, { uniqueItems: true }), changeCount: int(0, 5000),
  changes: list(object({ at: pointer, change: oneOf('add', 'remove', 'replace') }), MAX_CHANGES),
}, ['artifactDigest', 'estimatedCost']);
export const VALIDATE_DATA: Schema = object({ valid: bool, reason: WORD, problems: list(text('^[ -~]{1,1500}$', 1500), 50) }, ['reason']);

export interface PlanData extends Plan {
  readonly kind: Kind; readonly status: ChangePlan['status']; readonly planDigest: string; readonly changeDigest: string; readonly dispatch: ChangePlan['dispatch'];
  readonly approvals: number; readonly reasons: readonly string[]; readonly changeCount: number; readonly changes: readonly { readonly at: string; readonly change: 'add' | 'remove' | 'replace' }[];
}
export interface ValidateData { readonly valid: boolean; readonly reason?: string; readonly problems: readonly string[] }

/** A code in the spelling of the catalogue. */
export const word = (code: string): string => code.toLowerCase().replaceAll('_', '-');

export function planData(p: ChangePlan): PlanData {
  return {
    ref: p.ref, action: p.action, scopeRef: p.scopeRef, beforeDigest: p.beforeDigest, afterDigest: p.afterDigest, ...(p.artifactDigest === null ? {} : { artifactDigest: p.artifactDigest }),
    preconditions: [...new Set(p.preconditions.map((c) => word(c.code)))], risk: p.risk,
    ...(p.estimatedCost.status === 'known' ? { estimatedCost: { currency: p.estimatedCost.currency, amount: (p.estimatedCost.monthlyMinor / 100).toFixed(2) } } : {}),
    expiry: p.expiry, rollbackRef: p.rollbackRef, policyRevision: p.policyRevision,
    kind: p.target.kind, status: p.status, planDigest: p.digest, changeDigest: p.changeDigest, dispatch: p.dispatch, approvals: p.approval.humans, reasons: p.riskReasons.map(word),
    changeCount: p.diff.length, changes: p.diff.slice(0, MAX_CHANGES).map((c) => ({ at: c.path, change: c.change })),
  };
}

/** Refusals of the planner, in the shared error codes. Anything not listed is a plain denial. */
const ERROR: Readonly<Record<string, ErrorCode>> = {
  DESIRED_INVALID: 'INVALID', DESIRED_MISMATCH: 'INVALID', KIND_UNKNOWN: 'INVALID', ACTION_UNSUPPORTED: 'INVALID', OMITTED_FIELD: 'INVALID', REPLACEMENT_REFUSED: 'INVALID',
  FORBIDDEN_URL: 'INVALID', FORBIDDEN_SQL: 'INVALID', FORBIDDEN_COMMAND: 'INVALID', FORBIDDEN_SECRET: 'INVALID',
  SNAPSHOT_STALE: 'STALE', ALREADY_EXISTS: 'STALE', TARGET_ABSENT: 'STALE', OWNER_PENDING: 'STALE',
  SNAPSHOT_INACCESSIBLE: 'UNAVAILABLE', SNAPSHOT_INCOMPLETE: 'UNAVAILABLE', COST_UNKNOWN: 'UNAVAILABLE', AUDIT_UNAVAILABLE: 'UNAVAILABLE', SOURCE_UNAVAILABLE: 'UNAVAILABLE',
};
const RETRYABLE: ReadonlySet<string> = new Set(['SNAPSHOT_STALE', 'SNAPSHOT_INCOMPLETE', 'AUDIT_UNAVAILABLE', 'SOURCE_UNAVAILABLE']);
/** Failures of the service itself. They say nothing about the change. */
const OURS: ReadonlySet<string> = new Set(['SOURCE_UNAVAILABLE', 'AUDIT_UNAVAILABLE']);

export interface ToolContext extends PlannerContext {
  readonly ledger: Pick<Ledger, 'recordDecision'>;
  readonly plans: Pick<PlanStore, 'put'>;
  readonly projectRef: string;
  readonly actorRef: string;
}

interface Outcome<T> { readonly data: T; readonly plan: ChangePlan | null; readonly code: string }

async function run<T>(operation: string, given: unknown, ctx: ToolContext, work: (request: ChangeRequest) => Promise<Outcome<T>>): Promise<Result<T>> {
  const action = (given as { action?: unknown } | null)?.action;
  const schema = ACTIONS.find((a) => a === action);
  const errors = schema ? validate(inputs[schema], given).errors.map((e) => `${e.path || '/'} ${e.keyword}`) : ['/action is not one of the variants'];
  const audit = async (request: ChangeInput | null, outcome: 'allowed' | 'denied', code: string, plan: ChangePlan | null): Promise<string> => ctx.ledger.recordDecision({
    requestId: request?.requestId ?? 'invalid', projectRef: ctx.projectRef, actorRef: ctx.actorRef, operation, environment: plan?.target.environment ?? null, targetRef: request?.target ?? null,
    planRef: plan?.ref ?? null, risk: plan?.risk ?? 'L', policyRevision: plan?.policyRevision ?? null, outcome, code, at: iso(ctx.clock.now()),
  });
  if (errors.length) {
    // Without a valid request there is no result to give, as in the catalogue's resolveCall.
    await audit(null, 'denied', 'INVALID', null).catch(() => undefined);
    throw new Refusal('INVALID', [...new Set(errors)].slice(0, 10));
  }
  const input = given as ChangeInput;
  let done: Outcome<T> | null = null;
  let refusal: Refusal | null = null;
  try {
    done = await work({ action: input.action, kind: input.kind, targetRef: input.target, desiredRef: input.desiredRef, snapshotRef: input.snapshotRef, ownerRef: input.ownerRef });
    if (done.plan) await ctx.plans.put(done.plan);
  } catch (error) {
    // A source that fails is an expected "cannot say", and its own message could hold anything.
    refusal = error instanceof Refusal ? error : new Refusal('SOURCE_UNAVAILABLE', 'a source of the planner failed');
    done = null;
  }
  let auditId = handle('audit-lost', '0'.repeat(20));
  try { auditId = await audit(input, refusal ? 'denied' : 'allowed', refusal?.code ?? done?.code ?? 'ALLOWED', done?.plan ?? null); } catch {
    refusal = new Refusal('AUDIT_UNAVAILABLE', 'the audit record could not be stored');
    done = null;
  }
  const base = { v: 1 as const, requestId: input.requestId, evidenceRefs: done ? [...new Set([input.snapshotRef, input.ownerRef])] : [], observedAt: iso(ctx.clock.now()), auditId };
  if (done) {
    const p = done.plan;
    return { ...base, status: 'ok', data: done.data, warnings: [...(p?.estimatedCost.status === 'unknown' ? ['cost-unknown'] : []), ...(p?.dispatch === 'review-only' ? ['review-only'] : []), ...(p && p.diff.length > MAX_CHANGES ? ['changes-cut'] : [])] };
  }
  const reason = refusal?.code ?? 'SOURCE_UNAVAILABLE';
  const code = ERROR[reason] ?? 'DENIED';
  return { ...base, status: code === 'UNAVAILABLE' ? 'unavailable' : 'denied', warnings: [word(reason)], error: { code, retryable: RETRYABLE.has(reason) } };
}

const printable = (s: string): string => s.replace(/[^ -~]/g, '?').slice(0, 1500);

/** Class L. Says whether `change.plan` would give a plan and, if not, every reason. It stores nothing. */
export const changeValidate = (input: unknown, ctx: ToolContext): Promise<Result<ValidateData>> =>
  run<ValidateData>('change.validate', input, ctx, async (r) => {
    try { await planChange(r, ctx); return { data: { valid: true, problems: [] }, plan: null, code: 'VALID' }; } catch (error) {
      if (!(error instanceof Refusal) || OURS.has(error.code)) throw error;
      return { data: { valid: false, reason: word(error.code), problems: error.problems.slice(0, 50).map(printable) }, plan: null, code: error.code };
    }
  });

/** Class L. Stores the plan and answers with a summary, or says why there is none. It calls no provider. */
export const changePlan = (input: unknown, ctx: ToolContext): Promise<Result<PlanData>> =>
  run('change.plan', input, ctx, async (r) => {
    const plan = await planChange(r, ctx);
    return { data: planData(plan), plan, code: 'ALLOWED' };
  });
