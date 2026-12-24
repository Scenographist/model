// The policy table. Everything that is not allowed here is denied.
import { type Approval, APPROVAL_FOR, type Catalog, type Environment, maxRisk, operationId, type OperationSpec, type Plan, type Risk, riskFloor, riskRank } from '../../architecture/catalog/index.ts';
import type { ResourceKind, Role, Slot } from '../profile/index.ts';

/** Writes to these always need a person, whatever the operation calls itself. */
const GUARDED_KINDS: ReadonlySet<string> = new Set<ResourceKind>(['account', 'zone', 'route', 'domain', 'dns-record', 'ruleset', 'access-app', 'access-policy', 'api-operation', 'gateway-rule']);

/** Which classes a role may ask for. Asking is not getting: S, D, H and X need a grant as well. */
export const ROLE_CEILING: Readonly<Record<Role, Risk | null>> = Object.freeze({ observer: 'S', developer: 'D', operator: 'X', approver: null });

export interface RiskPart { readonly from: 'operation' | 'floor' | 'target' | 'plan' | 'dependency'; readonly risk: Risk }

/** The highest risk of everything involved. A source can raise it, and none can lower it. */
export function riskOf(catalog: Pick<Catalog, 'operations'>, spec: OperationSpec, environment: Environment, kind: string, plan: Pick<Plan, 'risk' | 'action'> | null): { readonly risk: Risk; readonly parts: readonly RiskPart[] } {
  const used = usesOf(catalog, spec);
  const parts: RiskPart[] = [
    { from: 'operation', risk: spec.risk[environment] },
    { from: 'floor', risk: riskFloor(spec, environment) },
    { from: 'target', risk: changes(spec) && GUARDED_KINDS.has(kind) ? 'H' : 'L' },
  ];
  if (plan && changes(spec)) parts.push({ from: 'plan', risk: maxRisk(plan.risk, plan.action === 'delete' ? 'X' : 'L') });
  for (const o of used) {
    // It may touch any kind of target that it is registered for. One that nobody registered could do anything.
    const guarded = changes(o) && o?.scope.targets.some((k) => GUARDED_KINDS.has(k));
    parts.push({ from: 'dependency', risk: o ? maxRisk(o.risk[environment], riskFloor(o, environment), guarded ? 'H' : 'L') : 'X' });
  }
  return { risk: maxRisk(...parts.map((p) => p.risk)), parts };
}

/** Everything an operation uses, through every level. Null stands for a name that nobody registered. */
export function usesOf(catalog: Pick<Catalog, 'operations'>, spec: OperationSpec): readonly (OperationSpec | null)[] {
  const found = new Map<string, OperationSpec | null>();
  const follow = (names: readonly string[]): void => names.filter((n) => !found.has(n)).forEach((name) => {
    const o = catalog.operations.find((x) => operationId(x) === name) ?? null;
    found.set(name, o);
    if (o) follow(o.uses);
  });
  follow(spec.uses);
  return [...found.values()];
}
export const changes = (o: Pick<OperationSpec, 'effect'> | null): boolean => o === null || (o.effect !== 'read' && o.effect !== 'none');

export const approvalFor = (risk: Risk): Approval => APPROVAL_FOR[risk];
export const roleMay = (role: Role, risk: Risk): boolean => { const top = ROLE_CEILING[role]; return top !== null && riskRank(risk) <= riskRank(top); };

/** The one credential slot for a class. Null means that no credential is involved. */
export function slotFor(risk: Risk, environment: Environment): Slot | null {
  switch (risk) {
    case 'L': return null;
    case 'R': return 'read';
    case 'S': return 'sensitive-read';
    case 'D': return 'development';
    case 'H': return environment === 'development' ? 'development' : 'production';
    case 'X': return 'destructive';
  }
}

export const DENIALS = {
  UNKNOWN_OPERATION: ['DENIED', 'no such operation'],
  OPERATION_DISABLED: ['DENIED', 'this operation is switched off or was not reviewed'],
  EMERGENCY_STOP: ['DENIED', 'the emergency stop is engaged, or its state is unknown'],
  SESSION_NOT_LIVE: ['STALE', 'the session has ended or something it depends on has changed'],
  IDENTITY_UNAVAILABLE: ['UNAVAILABLE', 'identity facts cannot be read'],
  TARGET_NOT_AVAILABLE: ['DENIED', 'the target is not available to this session'],
  TARGET_KIND: ['DENIED', 'this operation does not apply to that kind of target'],
  NOT_IN_PROFILE: ['DENIED', 'the project profile does not allow this operation at this risk'],
  ROLE: ['DENIED', 'the role of this session may not ask for this class of operation'],
  ENTITLEMENT: ['DENIED', 'the session has no sensitive-read entitlement'],
  PLAN_REQUIRED: ['DENIED', 'a write needs a plan'],
  PLAN_INVALID: ['DENIED', 'the plan is missing, malformed, expired, or made for another target or policy'],
  PRECONDITION: ['STALE', 'a precondition of the plan does not hold or cannot be checked'],
  STATE_CHANGED: ['STALE', 'the target is not in the state the plan was made for'],
  COST_UNKNOWN: ['DENIED', 'the cost of this plan is unknown'],
  COST_OVER_BUDGET: ['DENIED', 'the plan costs more than the project may spend'],
  DESTRUCTIVE_DISABLED: ['DENIED', 'destructive operations are switched off for this subject'],
  RECOVERY_EVIDENCE: ['DENIED', 'there is no verified recovery evidence for this target and state'],
  APPROVAL_REJECTED: ['DENIED', 'an approver rejected this request'],
  APPROVAL_USED: ['DENIED', 'this approval was already used'],
  APPROVAL_REQUIRED: ['DENIED', 'this needs an approval that does not exist'],
  APPROVAL_UNAVAILABLE: ['UNAVAILABLE', 'approvals cannot be read or reserved now'],
  STATE_UNAVAILABLE: ['UNAVAILABLE', 'the state of the target cannot be read now'],
} as const satisfies Record<string, readonly ['DENIED' | 'STALE' | 'UNAVAILABLE', string]>;
export type DenialCode = keyof typeof DENIALS;
