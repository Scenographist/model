// `state.create` and `state.configure`, with the request and result of the catalogue.
import type { Result } from '../../architecture/catalog/index.ts';
import { applyTool, type Applied } from '../planner/index.ts';
import { stateGuard, type StateContext } from './changes.ts';
import fragment from './fragment.ts';

const run = (tool: string, input: unknown, ctx: StateContext): Promise<Result<Applied>> => applyTool(tool, fragment.operations, input, ctx, (plan) => stateGuard(plan, ctx));
export const stateCreate = (input: unknown, ctx: StateContext): Promise<Result<Applied>> => run('state.create', input, ctx);
export const stateConfigure = (input: unknown, ctx: StateContext): Promise<Result<Applied>> => run('state.configure', input, ctx);
