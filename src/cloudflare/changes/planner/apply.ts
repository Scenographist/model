// What a write tool does with an approved plan: `{planRef, grantRef}` in, the
// result envelope of the catalogue out. The change issues share it.
import { digestJson, sha256 } from '../../../core/digest.ts';
import { type JsonObject, type Schema, validate } from '../../../core/json-schema.ts';
import { Refusal } from '../../../core/refusal.ts';
import { type BaseInput, type Evidence, object, operation, type OperationSpec, operationId, pair, REF, request, type Result, type ScopeValue } from '../../architecture/catalog/index.ts';
import { execute, resume, type EffectPorts, type EffectResult, type Guard } from './effect.ts';
import { type Action, handle, iso } from './primitives.ts';
import { KINDS, operationOf, type Kind } from './kinds.ts';
import type { ChangePlan } from './plan.ts';
import type { Entry, PlanStore } from './ports.ts';
import { word } from './tools.ts';

export const APPLIED_DATA: Schema = object({ planRef: REF, targetRef: REF, entryRef: REF });
export interface Applied { readonly planRef: string; readonly targetRef: string; readonly entryRef: string }
export interface ApplyContext extends EffectPorts { readonly plans: Pick<PlanStore, 'get'>; readonly projectRef: string; readonly actorRef: string }
interface ApplyInput extends BaseInput { readonly planRef: string; readonly grantRef: string }

/** A body that may be sent. Words in braces come from the approved state; everything else is fixed. */
export type Templates = Readonly<Record<string, JsonObject>>;
const example = (name: string): string => handle(name, sha256(`example ${name}`));

/** The catalogue entry of one planner operation. Method, path and permission are the planner's own. */
export function applySpec(o: { kind: Kind; action: Action; discriminator: string; description: string; template: JsonObject | null; params: Readonly<Record<string, ScopeValue>>; evidence: Evidence;
  /** The operation for shared environments, where the kind has its own. */
  released?: boolean;
  /** Further handles that the tool asks for, by name. */
  refs?: readonly string[];
}): OperationSpec {
  const own = operationOf(o.kind, o.action, o.released ? 'production' : 'development');
  if (!own) throw new Error('the planner has no such operation');
  const [tool = '', variant = ''] = own.id.split('/');
  const target = KINDS[o.kind].resource;
  return operation({
    // The same call is class D for a development deploy. A release or a rollback needs a person everywhere.
    ...(o.released || o.action === 'rollback' ? { atLeast: { development: 'H' as const } } : {}),
    tool, variant, discriminator: o.discriminator, description: o.description, input: { properties: { planRef: REF, grantRef: REF, ...Object.fromEntries((o.refs ?? []).map((r) => [r, REF])) } }, data: APPLIED_DATA,
    projection: { collection: null, fields: [], supplied: ['entryRef', 'planRef', 'targetRef'] },
    provider: {
      kind: 'rest', method: own.method, path: own.path, params: o.params, query: {},
      ...(o.template ? { body: { templateId: own.id.replace(/[./]/g, '-'), templateSha256: digestJson(o.template), values: { desired: 'plan.desired' } } } : {}),
    },
    permissions: { auth: 'account-token', candidates: [{ group: own.permission, scope: own.scope }], evidence: o.evidence },
    scope: { boundary: own.scope, targets: [target] }, effect: own.method === 'DELETE' ? 'delete' : 'write', paging: null,
    budget: { rateClass: `${tool.split('.')[0]}-write`, deadlineMs: 30_000, calls: 1, responseBytes: 65_536 }, feature: { state: 'offline', reason: null }, source: o.evidence,
    examples: pair(request(target, { [o.discriminator]: variant, planRef: example('plan'), grantRef: example('grant'), ...Object.fromEntries((o.refs ?? []).map((r) => [r, example(r.replace(/Ref$/, ''))])) }), { planRef: example('plan'), targetRef: example('target'), entryRef: example('entry') }),
  });
}

/**
 * Runs an approved plan for a tool. The same call again never sends anything: it looks at the open outcome.
 * `early` is a check of the caller's own that needs no provider call, and answers with a code to deny with.
 */
export async function applyTool(
  tool: string, specs: readonly OperationSpec[], given: unknown, ctx: ApplyContext, guardOf: (plan: ChangePlan) => Guard | null = () => null, early: (plan: ChangePlan) => Promise<string | null> = async () => null,
): Promise<Result<Applied>> {
  const spec = specs.find((s) => s.tool === tool && s.discriminator !== null && s.variant === (given as Record<string, unknown> | null)?.[s.discriminator]);
  const errors = spec ? validate(spec.inputSchema, given).errors.map((e) => `${e.path || '/'} ${e.keyword}`) : ['/ is not one of the variants'];
  const deny = async (q: ApplyInput | null, code: string): Promise<string | null> => ctx.ledger.recordDecision({
    requestId: q?.requestId ?? 'invalid', projectRef: ctx.projectRef, actorRef: ctx.actorRef, operation: spec ? operationId(spec) : tool, environment: null, targetRef: q?.target ?? null, planRef: q?.planRef ?? null, risk: null, policyRevision: null,
    outcome: 'denied', code, at: iso(ctx.clock.now()),
  }).catch(() => null);
  if (!spec || errors.length) { await deny(null, 'INVALID'); throw new Refusal('INVALID', [...new Set(errors)].slice(0, 10)); }
  const q = given as ApplyInput;
  let plan: ChangePlan | null = null;
  let entry: Entry | null = null;
  let code = 'PLAN_UNKNOWN';
  try {
    plan = await ctx.plans.get(q.planRef);
    if (plan && (plan.ref !== q.planRef || plan.target.ref !== q.target || plan.operation?.id !== operationId(spec))) { plan = null; code = 'PLAN_MISMATCH'; }
    // A plan that was already used has nothing left to approve. Its outcome can be asked for long after it expired.
    const used = plan ? await ctx.ledger.find(plan.ref) : null;
    if (plan && used?.planDigest === plan.digest && used.projectRef === ctx.projectRef) entry = used;
    const objection = plan && !entry ? await early(plan) : null;
    if (objection !== null) { plan = null; code = objection; }
  } catch { plan = null; entry = null; code = 'SOURCE_UNAVAILABLE'; }
  if (plan && entry) return envelope(q, await look(plan, entry, q, ctx), ctx.clock.now());
  let out: EffectResult = plan
    ? await execute({ requestId: q.requestId, projectRef: ctx.projectRef, actorRef: ctx.actorRef, plan, grantRef: q.grantRef, ...(q.deadlineMs === undefined ? {} : { deadlineMs: q.deadlineMs }) }, ctx, guardOf(plan))
    : { status: 'denied', code, auditId: await deny(q, code), entryRef: null, receipt: null, attempts: [] };
  if (plan && out.code === 'DUPLICATE' && out.entryRef && (out.status === 'pending' || out.status === 'unknown')) out = { ...await resume(out.entryRef, plan, ctx).catch(() => out), auditId: out.auditId };
  return envelope(q, out, ctx.clock.now());
}

/** The outcome of a plan that was used before. It reads at most, and is audited like every other call. */
async function look(plan: ChangePlan, entry: Entry, q: ApplyInput, ctx: ApplyContext): Promise<EffectResult> {
  const none: EffectResult = { status: 'denied', code: 'AUDIT_UNAVAILABLE', auditId: null, entryRef: entry.ref, receipt: null, attempts: [] };
  try {
    const auditId = await ctx.ledger.recordDecision({
      requestId: q.requestId, projectRef: ctx.projectRef, actorRef: ctx.actorRef, operation: plan.operation?.id ?? 'review', environment: plan.target.environment, targetRef: plan.target.ref, planRef: plan.ref, risk: plan.risk, policyRevision: plan.policyRevision,
      outcome: 'allowed', code: 'LOOKED', at: iso(ctx.clock.now()),
    });
    return { ...await resume(entry.ref, plan, ctx).catch((): EffectResult => ({ ...none, status: 'unknown', code: 'SOURCE_UNAVAILABLE' })), auditId };
  } catch { return none; }
}

/** Stands where the catalogue wants an audit handle and none could be stored. The status then says `unavailable`. */
export const AUDIT_LOST = handle('audit-lost', '0'.repeat(20));

/** The result of an effect in the form of the catalogue. */
export function envelope(q: Pick<ApplyInput, 'requestId' | 'planRef' | 'target'>, out: EffectResult, now: number): Result<Applied> {
  const base = { v: 1 as const, requestId: q.requestId, evidenceRefs: out.entryRef ? [out.entryRef] : [], observedAt: iso(now), warnings: out.status === 'ok' ? [] : [word(out.code)], auditId: out.auditId ?? AUDIT_LOST };
  // Without a record there is no decision to report. Nothing was sent either.
  if (out.auditId === null && out.status === 'denied') return { ...base, status: 'unavailable', warnings: [...new Set([...base.warnings, 'audit-unavailable'])], error: { code: 'UNAVAILABLE', retryable: true } };
  const job = { ref: out.entryRef ?? q.planRef, state: out.status === 'unknown' ? 'unknown' : 'verifying', retryAfterMs: 30_000 } as unknown as Applied;
  switch (out.status) {
    case 'ok': return { ...base, status: 'ok', data: { planRef: q.planRef, targetRef: q.target, entryRef: out.entryRef ?? q.planRef } };
    case 'pending': return { ...base, status: 'pending', data: job };
    case 'unknown': return { ...base, status: 'unknown', data: job, error: { code: 'UNKNOWN', retryable: false } };
    case 'failed': return { ...base, status: 'failed', error: { code: 'PROVIDER', retryable: false } };
    default: return { ...base, status: 'denied', error: { code: 'DENIED', retryable: false } };
  }
}
