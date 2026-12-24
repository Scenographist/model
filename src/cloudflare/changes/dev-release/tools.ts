// `worker.build` and `worker.deploy`, with the request and result of the catalogue.
import { validate } from '../../../core/json-schema.ts';
import { Refusal } from '../../../core/refusal.ts';
import type { BaseInput, Job, Result } from '../../architecture/catalog/index.ts';
import { AUDIT_LOST, iso, refFor, word } from '../planner/index.ts';
import fragment from './fragment.ts';
import { advance, nextWrite, type Advance, type Phase, type Release, type ReleasePorts, type Status } from './release.ts';

interface ToolInput extends BaseInput { readonly step: string; readonly releaseRef: string; readonly planRef: string; readonly grantRef: string }
export interface ReleaseData { readonly releaseRef: string; readonly phase: Phase; readonly state: Status; readonly receiptRef?: string }
export interface ReleaseContext extends ReleasePorts { readonly projectRef: string; readonly actorRef: string }

const STEPS = { trigger: 'worker.build', 'version-upload': 'worker.version', traffic: 'worker.deployment' } as const;

const DONE_BY = { build: 'trigger', upload: 'version-upload', traffic: 'traffic' } as const;

async function run(tool: 'worker.build' | 'worker.deploy', given: unknown, ctx: ReleaseContext): Promise<Result<ReleaseData>> {
  const spec = fragment.operations.find((o) => o.tool === tool && o.variant === (given as { step?: unknown } | null)?.step);
  const errors = spec ? validate(spec.inputSchema, given).errors.map((e) => `${e.path || '/'} ${e.keyword}`) : ['/step is not one of the variants'];
  const record = async (q: ToolInput | null, code: string, outcome: 'allowed' | 'denied' = 'denied'): Promise<string | null> => ctx.ledger.recordDecision({
    requestId: q?.requestId ?? 'invalid', projectRef: ctx.projectRef, actorRef: ctx.actorRef, operation: spec ? `${tool}/${spec.variant}` : tool, environment: 'development', targetRef: q?.target ?? null, planRef: q?.planRef ?? null, risk: null, policyRevision: null,
    outcome, code, at: iso(ctx.clock.now()),
  }).catch(() => null);
  if (!spec || errors.length) { await record(null, 'INVALID'); throw new Refusal('INVALID', [...new Set(errors)].slice(0, 10)); }
  const q = given as ToolInput;
  const now = await ctx.releases.get(q.releaseRef).catch(() => null);
  const write = now ? nextWrite(now) : null;
  const open = now?.steps.find((s) => s.outcome === 'open');
  const kind = STEPS[spec.variant as keyof typeof STEPS];
  // The step, the target and, when the step already runs, the plan must be the ones of this release.
  let out: Advance;
  // The same call once more, after its step has ended: the answer is where the release stands. It sends nothing.
  const ended = now?.steps.find((s) => s.planRef === q.planRef && s.entryRef !== null && s.outcome !== 'open' && s.grantRef === q.grantRef && s.projectRef === ctx.projectRef && s.actorRef === ctx.actorRef);
  if (now && ended && DONE_BY[ended.step] === spec.variant && (await ctx.plans.get(q.planRef))?.target.ref === q.target) out = { status: ended.outcome === 'succeeded' ? 'ok' : 'failed', code: ended.code, release: now, effect: null };
  else if (!write || write.kind !== kind || write.target !== q.target || (open && open.planRef !== q.planRef)) out = { status: 'denied', code: now ? 'WRONG_STEP' : 'RELEASE_UNKNOWN', release: null, effect: null };
  // An opened step goes on under its own approval, and only for whoever opened it.
  else if (open && (open.grantRef !== q.grantRef || open.projectRef !== ctx.projectRef || open.actorRef !== ctx.actorRef)) out = { status: 'denied', code: 'OTHER_ACTOR', release: null, effect: null };
  else out = await advance(q.releaseRef, { requestId: q.requestId, projectRef: ctx.projectRef, actorRef: ctx.actorRef, planRef: q.planRef, grantRef: q.grantRef }, ctx);
  // The executor stored its own decision. What never reached it is stored here.
  const auditId = out.effect?.auditId ?? await record(q, out.code, out.status === 'denied' ? 'denied' : 'allowed') ?? AUDIT_LOST;
  const base = { v: 1 as const, requestId: q.requestId, evidenceRefs: out.effect?.entryRef ? [out.effect.entryRef] : [], observedAt: iso(ctx.clock.now()), warnings: out.status === 'ok' ? [] : [word(out.code)], auditId };
  const job = (state: Job['state']): Job => ({ ref: q.releaseRef, state, retryAfterMs: 30_000 });
  const data = (r: Release): ReleaseData => ({ releaseRef: r.ref, phase: r.phase, state: r.status, ...(r.receipt ? { receiptRef: refFor('receipt', r.receipt.digest) } : {}) });
  if (auditId === AUDIT_LOST && (out.status === 'denied' || ended)) return { ...base, status: 'unavailable', warnings: [...base.warnings, 'audit-unavailable'], error: { code: 'UNAVAILABLE', retryable: true } };
  switch (out.status) {
    case 'ok': return { ...base, status: 'ok', data: data(out.release as Release) };
    case 'pending': return { ...base, status: 'pending', data: job(out.code === 'OUTCOME_UNKNOWN' ? 'unknown' : 'verifying') as unknown as ReleaseData };
    case 'unknown': return { ...base, status: 'unknown', error: { code: 'UNKNOWN', retryable: false } };
    case 'failed': return { ...base, status: 'failed', error: { code: 'PROVIDER', retryable: false } };
    default: return { ...base, status: 'denied', error: { code: 'DENIED', retryable: false } };
  }
}

/** Starts the approved build of a release. */
export const workerBuild = (input: unknown, ctx: ReleaseContext): Promise<Result<ReleaseData>> => run('worker.build', input, ctx);
/** Uploads the approved version, or sends traffic to a verified one. */
export const workerDeploy = (input: unknown, ctx: ReleaseContext): Promise<Result<ReleaseData>> => run('worker.deploy', input, ctx);
