// Checks a plan without the planner: whoever is about to act on a plan calls
// this, because the plan may have come from anywhere.
import { digestJson } from '../../../core/digest.ts';
import { canonicalJson, validate } from '../../../core/json-schema.ts';
import { covers, diffDigest } from './diff.ts';
import { KINDS, effectsOf, operationOf, riskOf } from './kinds.ts';
import { approvalFor, changeIdentity, preconditionsOf, strategyFor, verificationFor, MAX_PLAN_TTL_MS, PLAN_SCHEMA, setRefOf, type ChangePlan, type PlanSet } from './plan.ts';
import { ABSENT, handle, parseTime, riskRank } from './primitives.ts';

const canonicalText = (t: string | null): boolean => { if (t === null) return true; try { return canonicalJson(JSON.parse(t)) === t; } catch { return false; } };

/** What is wrong with a plan, as codes. An empty list means it is whole. */
export function planProblems(input: unknown): string[] {
  const { valid, errors } = validate(PLAN_SCHEMA, input);
  if (!valid) return [...new Set(errors.map((e) => `SCHEMA ${e.path || '/'}: ${e.keyword}`))];
  const p = input as ChangePlan;
  const { ref, digest, ...body } = p;
  const spec = KINDS[p.target.kind];
  const problems: string[] = [];
  const need = (ok: boolean, code: string): void => { if (!ok) problems.push(code); };
  const noop = p.status === 'no-op';

  need(digestJson(body) === digest && ref === handle('plan', digest), 'DIGEST');
  need(diffDigest(p.diff) === p.diffDigest, 'DIFF_DIGEST');
  // Canonical JSON has no line breaks, so a value cannot pass for another line of the approval text.
  // The checks below read these texts, so nothing else is looked at when they are wrong.
  if (!(p.diff.every((c) => canonicalText(c.before) && canonicalText(c.after) && (c.change === 'add') === (c.before === null) && (c.change === 'remove') === (c.after === null)))) return ['DIFF_TEXT'];
  need(changeIdentity(p) === p.changeDigest, 'CHANGE_DIGEST');
  need(noop === (p.beforeDigest === p.afterDigest) && noop === (p.diff.length === 0), 'NO_OP');
  need((p.action === 'create') === (p.beforeDigest === ABSENT) && (p.action === 'delete') === (p.afterDigest === ABSENT), 'ACTION_STATE');

  const floor = riskOf({ kind: p.target.kind, action: p.action, environment: p.target.environment, isolated: p.target.isolated, changes: p.diff });
  need(riskRank(p.risk) >= riskRank(floor.risk), 'RISK_TOO_LOW');
  need(floor.reasons.every((r) => p.riskReasons.includes(r)), 'RISK_REASONS');
  need(digestJson(p.approval) === digestJson(approvalFor(p.risk, noop)), 'APPROVAL');
  need(noop || p.approval.humans > 0, 'APPROVAL');

  const operation = operationOf(p.target.kind, p.action, p.target.environment);
  need(noop ? p.operation === null : (p.operation?.id ?? null) === (operation?.id ?? null) && (p.operation?.permission ?? null) === (operation?.permission ?? null), 'OPERATION');
  need(p.dispatch === (noop ? 'none' : operation && spec.executors.includes(p.owner.manager) ? 'executor' : 'review-only'), 'DISPATCH');

  need(['create', 'delete'].includes(p.action) || !p.diff.some((c) => spec.immutable.some((f) => covers(f, c.path))), 'REPLACEMENT');

  need(digestJson(p.verification) === digestJson(verificationFor(p.target.kind, p.afterDigest)), 'VERIFICATION');
  const created = parseTime(p.createdAt);
  const expiry = parseTime(p.expiry);
  need(expiry > created && expiry - created <= MAX_PLAN_TTL_MS, 'EXPIRY');
  const price = p.preconditions.find((c) => c.code === 'PRICE_REVISION')?.expected ?? '';
  const wanted = preconditionsOf({
    action: p.action, targetRef: p.target.ref, scopeRef: p.scopeRef, before: p.beforeDigest, owner: p.owner, policyRevision: p.policyRevision, evidenceRef: p.recovery.evidenceRef, dependencies: p.dependencies,
  }, price);
  need(/^[0-9a-f]{64}$/.test(price) && digestJson(p.preconditions) === digestJson(wanted), 'PRECONDITIONS');
  need(digestJson(p.expectedEffects) === digestJson(effectsOf(p.target.kind, p.action, p.diff)), 'EFFECTS');
  need(noop || p.recovery.evidenceRef !== null || !(spec.needsRecovery || p.risk === 'X' || p.action === 'delete' || p.action === 'rollback'), 'RECOVERY');
  need(p.recovery.strategy === strategyFor(p.action, noop, p.recovery.evidenceRef) && (p.recovery.evidenceRef === null || p.rollbackRef === p.recovery.evidenceRef), 'RECOVERY');
  return [...new Set(problems)];
}

/** What is wrong with a set: a member that is not whole, is not of this set, or is missing. */
export function setProblems(set: PlanSet): string[] {
  const bad = set.plans.flatMap((p) => planProblems(p));
  if (bad.length) return [...new Set(bad)];
  const same = set.ref === setRefOf(set.plans.map((p) => ({ target: p.target.ref, action: p.action, before: p.beforeDigest, after: p.afterDigest })));
  return same && set.plans.every((p) => p.setRef === set.ref && p.risk === set.risk) ? [] : ['SET_MEMBERS'];
}
