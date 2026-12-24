// Checks a plan without the planner: whoever is about to act on a plan calls
// this, because the plan may have come from anywhere.
import { digestJson } from '../../../core/digest.ts';
import { validate } from '../../../core/json-schema.ts';
import { diffDigest } from './diff.ts';
import { KINDS, riskOf } from './kinds.ts';
import { approvalFor, changeIdentity, MAX_PLAN_TTL_MS, PLAN_SCHEMA, type ChangePlan } from './plan.ts';
import { ABSENT, handle, parseTime, riskRank } from './primitives.ts';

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
  need(changeIdentity(p) === p.changeDigest, 'CHANGE_DIGEST');
  need(noop === (p.beforeDigest === p.afterDigest) && noop === (p.diff.length === 0), 'NO_OP');
  need((p.action === 'create') === (p.beforeDigest === ABSENT) && (p.action === 'delete') === (p.afterDigest === ABSENT), 'ACTION_STATE');

  const floor = riskOf({ kind: p.target.kind, action: p.action, environment: p.target.environment, isolated: p.target.isolated, changes: p.diff });
  need(riskRank(p.risk) >= riskRank(floor.risk), 'RISK_TOO_LOW');
  need(digestJson(p.approval) === digestJson(approvalFor(p.risk, noop)), 'APPROVAL');
  need(noop || p.approval.humans > 0, 'APPROVAL');

  const operation = spec.operations[p.action];
  need(noop ? p.operation === null : (p.operation?.id ?? null) === (operation?.id ?? null) && (p.operation?.permission ?? null) === (operation?.permission ?? null), 'OPERATION');
  need(p.dispatch === (noop ? 'none' : operation && spec.executors.includes(p.owner.manager) ? 'executor' : 'review-only'), 'DISPATCH');

  const created = parseTime(p.createdAt);
  const expiry = parseTime(p.expiry);
  need(expiry > created && expiry - created <= MAX_PLAN_TTL_MS, 'EXPIRY');
  const expects = (code: string, subjectRef: string, expected: string): boolean => p.preconditions.some((c) => c.code === code && c.subjectRef === subjectRef && c.expected === expected);
  need(expects('STATE_DIGEST', p.target.ref, p.beforeDigest) && expects('OWNER_CLAIM', p.owner.ref, p.owner.claimDigest) && expects('POLICY_REVISION', p.scopeRef, p.policyRevision), 'PRECONDITIONS');
  need(p.dependencies.every((d) => expects('DEPENDENCY_PRESENT', d.ref, 'true')), 'PRECONDITIONS');
  need(noop || p.recovery.evidenceRef !== null || !(spec.needsRecovery || p.action === 'delete' || p.action === 'rollback'), 'RECOVERY');
  return [...new Set(problems)];
}
