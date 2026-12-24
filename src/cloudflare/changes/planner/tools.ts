// The two logical tools of issue 89 in the envelope of issue 62.
import { Refusal } from '../../../core/refusal.ts';
import { validate } from '../../../core/json-schema.ts';
import { KIND_NAMES } from './kinds.ts';
import { PLAN_SCHEMA, planChange, readDesired, type ChangePlan, type ChangeRequest, type PlannerContext } from './plan.ts';
import type { Ledger } from './ports.ts';
import { ACTIONS, bool, CODE, constant, int, iso, list, nullable, obj, oneOf, ref, str, time } from './primitives.ts';
import { reviewPacket, type ReviewPacket } from './render.ts';

const UUID = '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$';
export const TOOL_INPUT_SCHEMA = obj({
  v: constant(1), requestId: str(UUID, 36), target: ref, deadlineMs: int(100, 30_000),
  action: oneOf(...ACTIONS), kind: oneOf(...KIND_NAMES), targetRef: ref, desiredRef: ref, snapshotRef: ref, ownerRef: ref,
}, ['deadlineMs']);

export type ToolStatus = 'ok' | 'denied' | 'unavailable' | 'failed';
export type ToolErrorCode = 'INVALID' | 'DENIED' | 'UNAVAILABLE' | 'STALE';
export interface ToolOutput<T> {
  readonly v: 1;
  readonly requestId: string | null;
  readonly status: ToolStatus;
  readonly data: T | null;
  readonly evidenceRefs: readonly string[];
  readonly observedAt: string;
  readonly warnings: readonly string[];
  readonly auditId: string | null;
  readonly error: { readonly code: ToolErrorCode; readonly reason: string; readonly problems: readonly string[]; readonly retryable: boolean } | null;
}
export const outputSchema = (data: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> => obj({
  v: constant(1), requestId: nullable(str(UUID, 36)), status: oneOf('ok', 'denied', 'unavailable', 'failed'), data: nullable(data), evidenceRefs: list(ref, 10), observedAt: time,
  warnings: list(str(CODE, 64), 20), auditId: nullable(ref),
  error: nullable(obj({ code: oneOf('INVALID', 'DENIED', 'UNAVAILABLE', 'STALE'), reason: str(CODE, 64), problems: list({ type: 'string', maxLength: 2000 }, 5000), retryable: bool })),
});
export const VALIDATE_OUTPUT_SCHEMA = outputSchema(obj({ valid: constant(true), kind: oneOf(...KIND_NAMES) }));
export const PLAN_OUTPUT_SCHEMA = outputSchema(obj({
  plan: PLAN_SCHEMA,
  packet: nullable(obj({
    schema: constant('sceno.cloudflare.review-packet/v1'), planRef: ref, planDigest: str('^[0-9a-f]{64}$', 64), manager: oneOf('wrangler', 'api', 'terraform', 'pulumi'), stateRef: ref,
    instruction: oneOf('EDIT_WRANGLER_SOURCE', 'EDIT_IAC_SOURCE', 'APPLY_BY_HAND'), applied: constant(false), text: { type: 'string', maxLength: 2_000_000 },
  })),
}));

/** Refusals of the planner, in the shared error codes. Anything not listed is a plain denial. */
const CODES: Readonly<Record<string, ToolErrorCode>> = {
  INPUT_INVALID: 'INVALID', DESIRED_INVALID: 'INVALID', DESIRED_MISMATCH: 'INVALID', KIND_UNKNOWN: 'INVALID', ACTION_UNSUPPORTED: 'INVALID', OMITTED_FIELD: 'INVALID', REPLACEMENT_REFUSED: 'INVALID',
  SNAPSHOT_STALE: 'STALE', ALREADY_EXISTS: 'STALE', TARGET_ABSENT: 'STALE',
  SNAPSHOT_MISSING: 'UNAVAILABLE', SNAPSHOT_INACCESSIBLE: 'UNAVAILABLE', SNAPSHOT_INCOMPLETE: 'UNAVAILABLE', COST_UNKNOWN: 'UNAVAILABLE', AUDIT_UNAVAILABLE: 'UNAVAILABLE', SOURCE_UNAVAILABLE: 'UNAVAILABLE',
};
const RETRYABLE: ReadonlySet<string> = new Set(['SNAPSHOT_STALE', 'SNAPSHOT_INCOMPLETE', 'AUDIT_UNAVAILABLE', 'SOURCE_UNAVAILABLE']);

export interface ToolContext extends PlannerContext {
  readonly ledger: Pick<Ledger, 'recordDecision'>;
  readonly projectRef: string;
  readonly actorRef: string;
}

async function run<T>(operation: string, input: unknown, ctx: ToolContext, work: (request: ChangeRequest) => Promise<{ data: T; plan: ChangePlan | null }>): Promise<ToolOutput<T>> {
  const checked = validate(TOOL_INPUT_SCHEMA, input);
  const request = checked.valid ? input as ChangeRequest & { requestId: string; target: string } : null;
  let done: { data: T; plan: ChangePlan | null } | null = null;
  let refusal: Refusal | null = null;
  try {
    if (!request) throw new Refusal('INPUT_INVALID', [...new Set(checked.errors.map((e) => `${e.path || '/'}: ${e.keyword}`))]);
    if (request.target !== request.targetRef) throw new Refusal('INPUT_INVALID', '/target and /targetRef name different resources');
    done = await work(request);
  } catch (error) {
    // A source that fails is an expected "cannot say", and its own message could hold anything.
    refusal = error instanceof Refusal ? error : new Refusal('SOURCE_UNAVAILABLE', 'a source of the planner failed');
  }
  let auditId: string | null = null;
  try {
    auditId = await ctx.ledger.recordDecision({
      requestId: request?.requestId ?? 'invalid', projectRef: ctx.projectRef, actorRef: ctx.actorRef, operation, environment: done?.plan?.target.environment ?? null, targetRef: request?.targetRef ?? null,
      planRef: done?.plan?.ref ?? null, risk: done?.plan?.risk ?? 'L', policyRevision: done?.plan?.policyRevision ?? null, outcome: refusal ? 'denied' : 'allowed', code: refusal?.code ?? 'ALLOWED', at: iso(ctx.clock.now()),
    });
  } catch { refusal = new Refusal('AUDIT_UNAVAILABLE', 'the audit record could not be stored'); done = null; }
  const code = refusal ? CODES[refusal.code] ?? 'DENIED' : null;
  return {
    v: 1, requestId: request?.requestId ?? null, status: !refusal ? 'ok' : code === 'UNAVAILABLE' ? 'unavailable' : code === 'INVALID' ? 'failed' : 'denied', data: done?.data ?? null,
    evidenceRefs: request && done ? [...new Set([request.snapshotRef, request.ownerRef])] : [], observedAt: iso(ctx.clock.now()),
    warnings: done?.plan ? [...(done.plan.estimatedCost.status === 'unknown' ? ['COST_UNKNOWN'] : []), ...(done.plan.dispatch === 'review-only' ? ['REVIEW_ONLY'] : [])] : [], auditId,
    error: refusal && code ? { code, reason: refusal.code, problems: refusal.problems, retryable: RETRYABLE.has(refusal.code) } : null,
  };
}

/** Class L. Checks the desired state alone: no snapshot, owner or price is read. */
export const changeValidate = (input: unknown, ctx: ToolContext): Promise<ToolOutput<{ valid: true; kind: string }>> =>
  run('change.validate', input, ctx, async (r) => {
    const desired = readDesired(await ctx.desired.get(r.desiredRef), r.kind, r.desiredRef);
    if ((r.action === 'delete') !== (desired.state === 'absent')) throw new Refusal('DESIRED_MISMATCH', 'only a deletion wants the resource absent');
    return { data: { valid: true, kind: r.kind }, plan: null };
  });

/** Class L. A plan, or the reason there is none. It calls no provider. */
export const changePlan = (input: unknown, ctx: ToolContext): Promise<ToolOutput<{ plan: ChangePlan; packet: ReviewPacket | null }>> =>
  run('change.plan', input, ctx, async (r) => {
    const plan = await planChange({ action: r.action, kind: r.kind, targetRef: r.targetRef, desiredRef: r.desiredRef, snapshotRef: r.snapshotRef, ownerRef: r.ownerRef }, ctx);
    return { data: { plan, packet: plan.dispatch === 'review-only' ? reviewPacket(plan) : null }, plan };
  });
