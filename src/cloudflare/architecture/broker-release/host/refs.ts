// Names for the planner (#89) that stay the same over sessions and restarts.
// The handles of #75 end with their session, so a stored plan cannot use them.
import { Refusal } from '../../../../core/refusal.ts';
import { type HandleKind, ownerKind, type ProjectProfile } from '../../../identity/profile/index.ts';
import { type ChangePlan, type Kind, KINDS, refFor } from '../../../changes/planner/index.ts';

type Where = Pick<ProjectProfile, 'project' | 'environment'>;
const where = ({ project, environment }: Where) => ({ project, environment });

export const projectRef = (p: Where): string => refFor('project', where(p));
/** An agent or a person, by the subject of #75. */
export const subjectRef = (subject: string): string => refFor('subject', { subject });
/** An assigned resource, or a part of one. Two projects with the same alias get different ones. */
export const resourceRef = (p: Where, kind: HandleKind, alias: string): string => refFor('resource', { ...where(p), kind, alias });
export const accountRef = (p: Where, alias: string): string => refFor('account', { ...where(p), alias });

export interface Assigned { readonly kind: HandleKind; readonly alias: string; readonly scopeRef: string }
const accountOf = (p: ProjectProfile, parent: string): string => p.zoneAllowlist.find((z) => z.alias === parent)?.accountAlias ?? parent;

/** The entry of the signed profile that a reference stands for, or null. There is no other way to a resource. */
export function assigned(p: ProjectProfile, kind: Kind, ref: string): Assigned | null {
  const part = KINDS[kind].resource as HandleKind, owner = ownerKind(part);
  const found = [...p.resources, ...p.zoneAllowlist.map((z) => ({ kind: 'zone' as const, alias: z.alias, parentAlias: z.accountAlias }))].find((r) => r.kind === owner && resourceRef(p, part, r.alias) === ref);
  return found ? { kind: part, alias: found.alias, scopeRef: accountRef(p, accountOf(p, found.parentAlias)) } : null;
}

/** The target of a plan, if it is assigned to this project, in this environment and in the account that the plan names. */
export function targetOf(p: ProjectProfile, plan: ChangePlan): Assigned {
  const a = plan.target.environment === p.environment ? assigned(p, plan.target.kind, plan.target.ref) : null;
  if (!a || a.scopeRef !== plan.scopeRef) throw new Refusal('PLAN_INVALID', 'the plan is not for a resource of this project');
  return a;
}
