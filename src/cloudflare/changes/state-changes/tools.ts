// `state.create` and `state.configure`, with the request and result of the catalogue.
import type { Result } from '../../architecture/catalog/index.ts';
import { applyTool, type Applied } from '../planner/index.ts';
import { release, stateGuard, type StateContext } from './changes.ts';
import fragment from './fragment.ts';

async function run(tool: string, input: unknown, ctx: StateContext): Promise<Result<Applied>> {
  const out = await applyTool(tool, fragment.operations, input, ctx, (plan) => stateGuard(plan, ctx));
  // When this fails the handle stays closed, and the next call tries again.
  if (out.status === 'failed') { const plan = await ctx.plans.get((input as { planRef: string }).planRef).catch(() => null); if (plan) await release(plan, ctx).catch(() => undefined); }
  return out;
}
export const stateCreate = (input: unknown, ctx: StateContext): Promise<Result<Applied>> => run('state.create', input, ctx);
export const stateConfigure = (input: unknown, ctx: StateContext): Promise<Result<Applied>> => run('state.configure', input, ctx);
