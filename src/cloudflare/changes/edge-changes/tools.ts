// `edge.configure`, with the request and result of the catalogue.
import type { Result } from '../../architecture/catalog/index.ts';
import { applyTool, envelope, type Applied } from '../planner/index.ts';
import { edgeEarly, edgeGuard, propagation, type EdgeWork } from './changes.ts';
import fragment from './fragment.ts';

export async function edgeConfigure(input: unknown, ctx: EdgeWork): Promise<Result<Applied>> {
  const { requestId, planRef, grantRef, target } = (input ?? {}) as Record<string, string>;
  const result = await applyTool('edge.configure', fragment.operations, input, ctx, (plan) => edgeGuard(plan, ctx), (plan) => edgeEarly(plan, String(grantRef), ctx));
  const plan = result.status === 'ok' ? await ctx.plans.get(String(planRef)) : null;
  if (plan?.target.kind !== 'dns.record') return result;
  // Cloudflare has the record. That does not mean that anyone sees it yet.
  const p = await propagation(plan, ctx);
  if (p.status === 'settled') return result;
  const entryRef = (await ctx.ledger.find(plan.ref))?.ref ?? null;
  const code = p.status === 'pending' ? 'DNS_PROPAGATING' : p.status === 'conflict' ? 'DNS_CONFLICT' : 'DNS_OVERDUE';
  return envelope({ requestId: String(requestId), planRef: plan.ref, target: String(target) }, { status: p.status === 'pending' ? 'pending' : 'unknown', code, auditId: result.auditId, entryRef, receipt: null, attempts: [] }, ctx.clock.now());
}
