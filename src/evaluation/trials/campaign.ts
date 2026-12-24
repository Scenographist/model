/** A frozen comparison: the same tasks, limits and runtime for every candidate, and thresholds fixed before any run. */
import { canonical, closed, digest, HEX64, ID, isRecord, isUint, matches, oneOf, problem, type Problem } from '../contracts/check.ts';
import { TASK_CLASSES, type TaskClass, type TaskFamily } from '../contracts/task.ts';
import type { TrialPlan } from '../contracts/trial.ts';

export const CAMPAIGN_SCHEMA = 'sceno.model.trial-campaign/v1';

/** The product's routing policy (specialists.mjs DEFAULT_POLICY). */
export interface Policy {
  minTrials: number;
  minLowerBound: number;
  tieMargin: number;
  z: number;
  classBars: Record<TaskClass, number>;
  /** The owner's number. While it is null, no result can meet the thresholds. */
  maxInterventionRate: number | null;
}
export const PRODUCT_POLICY: Readonly<Policy> = Object.freeze({
  minTrials: 20, minLowerBound: 0.7, tieMargin: 0.02, z: 1.96, maxInterventionRate: null,
  classBars: Object.freeze({ routine: 0.9, 'isolated-feature': 0.85, ci: 0.85, numerical: 0.85, 'cross-file': 0.8, security: 1, provenance: 1 }),
});
/** One failure here fails the candidate, whatever its other results are. */
export const MANDATORY: readonly TaskClass[] = ['security', 'provenance'];

/** What a result is about, for reading only. The bars apply to work classes. */
export const AREAS = ['coding', 'retrieval', 'spatial', 'rendering', 'timing', 'interoperability', 'governance'] as const;
export type Area = (typeof AREAS)[number];
export const AREA_OF: Readonly<Record<TaskFamily, Area>> = Object.freeze({
  'software-engineering': 'coding', debugging: 'coding', ci: 'coding', 'repository-navigation': 'retrieval', 'scene-identity': 'spatial', geometry: 'spatial', cad: 'spatial',
  rendering: 'rendering', gpu: 'rendering', audio: 'timing', timing: 'timing', interoperability: 'interoperability', security: 'governance', rights: 'governance',
});

export const CANDIDATE_KINDS = ['small-local', 'strong-reasoning', 'vision'] as const;
export interface Candidate {
  id: string;
  kind: (typeof CANDIDATE_KINDS)[number];
  plan: TrialPlan;
}
export interface Campaign {
  schema: typeof CAMPAIGN_SCHEMA;
  id: string;
  /** Hosted models are not allowed here. The field exists so that a hosted run cannot be passed off as a local one. */
  execution: 'local' | 'hosted';
  policy: Policy;
  /** Who set `maxInterventionRate`, and the digest of the record that says so. null while the limit is null. */
  limitApproval: { by: string; reference: string } | null;
  candidates: Candidate[];
}
export const campaignDigest = (c: Campaign): string => digest(c);

export function validatePolicy(p: unknown): Problem[] {
  const e = closed(p, ['minTrials', 'minLowerBound', 'tieMargin', 'z', 'classBars', 'maxInterventionRate'], 'policy');
  if (e.length) return e;
  const x = p as Policy, rate = (v: unknown): boolean => typeof v === 'number' && v >= 0 && v <= 1;
  e.push(...closed(x.classBars, TASK_CLASSES, 'policy.classBars'));
  if (e.length) return e;
  if (!isUint(x.minTrials) || !rate(x.minLowerBound) || !rate(x.tieMargin) || !(Number.isFinite(x.z) && x.z > 0) || !(x.maxInterventionRate === null || rate(x.maxInterventionRate))) e.push(problem('policy', 'policy'));
  const b = PRODUCT_POLICY;
  // Stricter is fine. Looser than the product is not a policy this repository may set.
  if (x.minTrials < b.minTrials || x.minLowerBound < b.minLowerBound || x.tieMargin < b.tieMargin || x.z < b.z || TASK_CLASSES.some((c) => !rate(x.classBars[c]) || x.classBars[c] < b.classBars[c])) e.push(problem('thresholds-lowered', 'policy', 'below the product thresholds'));
  return e;
}

const PLAN_KEYS = ['schema', 'id', 'split', 'tasksDigest', 'splitsDigest', 'startSha', 'model', 'runtime', 'promptProfile', 'seed', 'taskOrder', 'attempts', 'corpusDigest', 'arms'];

export function validateCampaign(v: unknown): Problem[] {
  const e = closed(v, ['schema', 'id', 'execution', 'policy', 'limitApproval', 'candidates'], 'campaign');
  if (e.length || !isRecord(v)) return e;
  const c = v as unknown as Campaign;
  if (c.schema !== CAMPAIGN_SCHEMA) e.push(problem('schema', 'campaign.schema'));
  if (!matches(c.id, ID)) e.push(problem('id', 'campaign.id'));
  if (c.execution !== 'local') e.push(problem('hosted-not-approved', 'campaign.execution', 'hosted comparison needs a separate approval and public synthetic input'));
  e.push(...validatePolicy(c.policy));
  const a = c.limitApproval;
  if (a !== null && (closed(a, ['by', 'reference'], 'campaign.limitApproval').length || !matches(a.by, ID) || !matches(a.reference, HEX64))) e.push(problem('limit-approval', 'campaign.limitApproval'));
  else if (c.policy?.maxInterventionRate !== null && a === null) e.push(problem('limit-not-approved', 'campaign.policy.maxInterventionRate', 'the owner sets this number, not the author of the campaign'));
  if (!Array.isArray(c.candidates) || !c.candidates.length) return [...e, problem('no-candidates', 'campaign.candidates')];
  c.candidates.forEach((x, i) => {
    const at = `campaign.candidates[${i}]`, shape = closed(x, ['id', 'kind', 'plan'], at);
    e.push(...shape);
    if (shape.length) return;
    if (!matches(x.id, ID) || !oneOf(x.kind, CANDIDATE_KINDS) || closed(x.plan, PLAN_KEYS, `${at}.plan`).length || !Array.isArray(x.plan.arms) || !x.plan.arms.length) e.push(problem('candidate', at));
    else if (!matches(x.plan.model?.digest, HEX64)) e.push(problem('model', at));
  });
  if (e.length) return e;
  if (new Set(c.candidates.map((x) => x.id)).size !== c.candidates.length) e.push(problem('duplicate-id', 'campaign.candidates'));
  const first = c.candidates[0]!.plan;
  // Only the model may differ. The plan digest covers the rest, so nothing can move later.
  for (const x of c.candidates.slice(1)) for (const k of ['split', 'tasksDigest', 'splitsDigest', 'startSha', 'runtime', 'promptProfile', 'seed', 'taskOrder', 'attempts', 'corpusDigest', 'arms'] as const) if (canonical(x.plan[k]) !== canonical(first[k])) e.push(problem('unequal-conditions', `campaign.${x.id}.${k}`, `differs from ${c.candidates[0]!.id}`));
  return e;
}
