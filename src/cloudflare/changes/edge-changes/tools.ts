// `edge.configure`, with the request and result of the catalogue.
import type { Result } from '../../architecture/catalog/index.ts';
import { applyTool, envelope, type Applied } from '../planner/index.ts';
import { edgeEarly, edgeGuard, propagation, type EdgeWork } from './changes.ts';
import fragment from './fragment.ts';

export async function edgeConfigure(input: unknown, ctx: EdgeWork): Promise<Result<Applied>> {
  const { requestId, planRef, grantRef, target } = (input ?? {}) as Record<string, string>;
  const result = await applyTool('edge.configure', fragment.operations, input, ctx, (plan) => edgeGuard(plan, ctx), (plan) => edgeEarly(plan, String(grantRef), ctx));
  if (result.status !== 'ok') return result;
  const answer = (status: 'pending' | 'unknown', code: string, entryRef: string | null): Result<Applied> =>
    envelope({ requestId: String(requestId), planRef: String(planRef), target: String(target) }, { status, code, auditId: result.auditId, entryRef, receipt: null, attempts: [] }, ctx.clock.now());
  try {
    const plan = await ctx.plans.get(String(planRef));
    if (plan?.target.kind !== 'dns.record') return result;
    // Cloudflare has the record. That does not mean that anyone sees it yet.
    const p = await propagation(plan, ctx);
    if (p.status === 'settled') return result;
    return answer(p.status === 'pending' ? 'pending' : 'unknown', p.status === 'pending' ? 'DNS_PROPAGATING' : p.status === 'conflict' ? 'DNS_CONFLICT' : 'DNS_OVERDUE', (await ctx.ledger.find(plan.ref))?.ref ?? null);
  } catch {
    // The write is done and stored. Only the look afterwards failed, and its error could say anything.
    return answer('unknown', 'SOURCE_UNAVAILABLE', result.evidenceRefs[0] ?? null);
  }
}
