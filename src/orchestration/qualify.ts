import { Refusal } from '../core/refusal.ts';
import { deepFreeze } from '../policy/index.ts';
import { functionOf } from './functions.ts';
import type { Tool } from './functions.ts';
import type { Budget, Cited, EvaluationsDoc, ModelIdentity, Problem, RolesDoc, RouteDecision, RoutePolicy, TeamApi, TeamPlan } from './team-api.ts';

/** The product names its synthetic evaluations this way. Such results qualify nobody for real work. */
export const SYNTHETIC_MODEL = 'fixture-none';

/** Facts the control plane holds. None of them may come from an agent or from the documents being checked. */
export interface TeamAuthority {
  /** Digests of the roles documents a person accepted. */
  readonly roles: ReadonlySet<string>;
  /** Digests of the evaluation documents an independent scorer sealed. */
  readonly evaluations: ReadonlySet<string>;
  /** Whether this exact model may run. Admission v1 has no model subject, so today a real model is always refused. */
  authorizeModel(model: ModelIdentity): { readonly granted: boolean; readonly reason: string };
}

export interface Assignment {
  readonly subtaskId: string;
  readonly functionId: string;
  readonly outcome: 'assigned' | 'human';
  readonly roleId: string | null;
  readonly roleVersion: number | null;
  /** What the function and the role both allow. */
  readonly tools: readonly Tool[];
  readonly evidence: readonly Cited[];
  /** The lowest score that qualified the role. */
  readonly lowerBound: number | null;
  readonly reviewers: readonly string[];
  readonly reasons: readonly Problem[];
}

export interface PlanQualification {
  /** `rehearsal`: synthetic scores, for exercising the machinery. It qualifies nobody. */
  readonly mode: 'live' | 'rehearsal';
  readonly order: readonly string[];
  readonly planDigest: string;
  readonly rolesDigest: string;
  readonly evaluationsDigest: string;
  readonly policy: RoutePolicy;
  readonly budget: Budget;
  readonly model: ModelIdentity;
  readonly assignments: readonly Assignment[];
  /** The product's decisions, with the reviewers this repository adds. */
  readonly routes: readonly { readonly subtaskId: string; readonly decision: RouteDecision }[];
  readonly l3: { readonly met: boolean; readonly reasons: readonly Problem[] };
}

export interface QualifyInput {
  readonly plan: TeamPlan;
  /** Function for each subtask ID. */
  readonly functions: Readonly<Record<string, string>>;
  readonly roles: RolesDoc;
  readonly evaluations: EvaluationsDoc;
  readonly model: ModelIdentity;
  readonly budget: Budget;
  readonly mode: 'live' | 'rehearsal';
  /** May only be stricter than the product's policy. */
  readonly policy?: Partial<RoutePolicy>;
}

/** The product's policy with stricter numbers. A looser one is refused, not clamped. */
export function tighten(api: TeamApi, change: Partial<RoutePolicy> = {}): RoutePolicy {
  const base = api.DEFAULT_POLICY;
  const next: RoutePolicy = { ...base, ...change, classBars: { ...base.classBars, ...change.classBars } };
  const looser = [
    ...(['minTrials', 'minLowerBound', 'tieMargin', 'z'] as const).filter((k) => !(next[k] >= base[k])),
    ...Object.entries(base.classBars).filter(([k, bar]) => !(next.classBars[k]! >= bar)).map(([k]) => `classBars.${k}`),
    ...(base.maxInterventionRate !== null && !(next.maxInterventionRate !== null && next.maxInterventionRate <= base.maxInterventionRate) ? ['maxInterventionRate'] : []),
  ];
  if (looser.length) throw new Refusal('policy-loosened', looser);
  const bad = api.validatePolicy(next);
  if (bad.length) throw new Refusal('invalid-policy', bad.map((p) => p.detail));
  return next;
}

const sameModel = (a: ModelIdentity, b: ModelIdentity): boolean => a.id === b.id && a.digest === b.digest && a.generation === b.generation;
const sameBudget = (a: Budget, b: Budget): boolean => a.maxOutputTokens === b.maxOutputTokens && a.maxWallMs === b.maxWallMs && a.maxToolCalls === b.maxToolCalls;

/** Only the results of the model that will do the work. */
export const evaluationsOf = (doc: EvaluationsDoc, model: ModelIdentity): EvaluationsDoc => ({ ...doc, results: doc.results.filter((e) => sameModel(e.model, model)) });

/**
 * Decides who may do each subtask of a plan. The product checks the plan and
 * measures the roles. This adds what the product leaves to its caller: which
 * documents to believe, which model the scores belong to, the budget they were
 * earned under, and what the assigned function may do. Anything unsettled goes to a person.
 */
export function qualify(api: TeamApi, authority: TeamAuthority, input: QualifyInput): PlanQualification {
  const invalid = [...api.validateRoles(input.roles), ...api.validateEvaluations(input.evaluations)];
  if (invalid.length) throw new Refusal('invalid-team-documents', invalid.map((p) => p.code));
  const rolesDigest = api.digest(input.roles);
  const evaluationsDigest = api.digest(input.evaluations);
  if (!authority.roles.has(rolesDigest)) throw new Refusal('untrusted-roles', 'nobody accepted this roles document');
  if (!authority.evaluations.has(evaluationsDigest)) throw new Refusal('untrusted-evaluations', 'nobody sealed this evaluations document');
  const synthetic = input.model.id === SYNTHETIC_MODEL;
  if (input.mode !== 'live' && input.mode !== 'rehearsal') throw new Refusal('invalid-mode', 'mode');
  if (synthetic !== (input.mode === 'rehearsal')) throw new Refusal('mode-mismatch', 'synthetic scores are for a rehearsal, and a rehearsal uses nothing else');

  const policy = tighten(api, input.policy);
  const evaluations = evaluationsOf(input.evaluations, input.model);
  const checked = api.checkPlan(input.plan, input.roles, evaluations, policy);
  if (!checked.ok || !checked.planDigest) throw new Refusal('invalid-plan', checked.problems.map((p) => p.code));

  const authorized = synthetic ? { granted: true, reason: 'rehearsal' } : authority.authorizeModel(input.model);
  const roleOf = new Map(input.roles.roles.map((r) => [r.id, r]));
  const settled = checked.routes.map(({ subtaskId, decision }) => {
    const functionId = Object.hasOwn(input.functions, subtaskId) ? input.functions[subtaskId]! : '';
    const f = functionOf(functionId);
    const subtask = input.plan.subtasks.find((s) => s.id === subtaskId)!;
    const role = decision.roleId === null ? undefined : roleOf.get(decision.roleId);
    const reasons: Problem[] = [...decision.reasons];
    const no = (code: string, detail: string): void => { reasons.push({ code, detail }); };
    if (authorized.granted !== true) no('model-not-authorized', authorized.reason);
    if (!f) no('unknown-function', subtaskId);
    else {
      if (subtask.actions.some((a) => !(f.tools as readonly string[]).includes(a))) no('outside-function', `${functionId} may not take every action`);
      if (role && !f.writes.includes(role.domain)) no('outside-function', `${functionId} has no work in ${role.domain}`);
    }
    const evidence = decision.evidence ?? [];
    if (evidence.some((e) => !sameBudget(e.budget, input.budget))) no('budget-not-measured', 'the scores were earned under another budget');
    const extra = f && role ? f.reviewedBy.map((d) => input.roles.roles.filter((r) => r.domain === d && r.id !== role.id).map((r) => r.id).sort()[0]) : [];
    if (extra.includes(undefined)) no('no-independent-reviewer', functionId);
    const reviewers = [...new Set([...decision.requiredReviewers, ...extra.filter((r) => r !== undefined)])].sort();
    const ok = decision.decision === 'route' && role !== undefined && f !== undefined && !reasons.length;
    const assignment: Assignment = {
      subtaskId, functionId, outcome: ok ? 'assigned' : 'human', roleId: ok ? role.id : null, roleVersion: ok ? role.version : null,
      tools: ok ? f.tools.filter((t) => role.tools[t] !== undefined) : [], evidence: ok ? evidence : [],
      lowerBound: ok ? Math.min(...evidence.map((e) => e.lowerBound)) : null, reviewers: ok ? reviewers : [], reasons,
    };
    return { assignment, route: { subtaskId, decision: { ...decision, requiredReviewers: reviewers } } };
  });

  const card = api.scorecard(input.roles, evaluations, policy);
  const l3 = card.roles.flatMap((r) => r.classes.flatMap((c) => c.reasons));
  if (synthetic) l3.unshift({ code: 'synthetic', detail: 'a rehearsal qualifies nobody' });
  // Said even when nothing is measured yet, so that nobody mistakes the gap for a missing score.
  if (policy.maxInterventionRate === null) l3.unshift({ code: 'intervention-limit-unset', detail: 'the owner has not set maxInterventionRate' });
  if (authorized.granted !== true) l3.unshift({ code: 'model-not-authorized', detail: authorized.reason });
  return deepFreeze(structuredClone({
    mode: input.mode, order: checked.order, planDigest: checked.planDigest, rolesDigest, evaluationsDigest, policy, budget: input.budget, model: input.model,
    assignments: settled.map((s) => s.assignment), routes: settled.map((s) => s.route), l3: { met: card.l3ThresholdsMet && l3.length === 0, reasons: l3 },
  }));
}
