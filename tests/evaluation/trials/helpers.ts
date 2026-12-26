import { digest, register, sha256, TASK_CLASSES, type Arm, type Registration, type TaskClass, type TaskDraft, type TaskFamily, type TaskManifest, type TaskResult, type TrialPlan } from '../../../src/evaluation/contracts/index.ts';
import { campaignDigest, CAMPAIGN_SCHEMA, PRODUCT_POLICY, type Campaign, type Policy, type RunRecord, type TrialInput } from '../../../src/evaluation/trials/index.ts';
import { PRODUCT_SHA } from '../../../src/product/pin.ts';
import { bench, input, run, type Bench } from '../contracts/helpers.ts';

const FAMILY: Record<TaskClass, TaskFamily> = { routine: 'repository-navigation', 'isolated-feature': 'software-engineering', ci: 'ci', numerical: 'geometry', 'cross-file': 'interoperability', security: 'security', provenance: 'rights' };
/** Private tasks with invented answers long enough to search for. */
export function privateTasks(perClass = 20, classes: readonly TaskClass[] = TASK_CLASSES): Registration {
  const drafts = classes.flatMap((taskClass) => Array.from({ length: perClass }, (_, i): TaskDraft => {
    const id = `${taskClass}-${i + 1}`;
    return {
      id, family: FAMILY[taskClass], taskClass, difficulty: 'easy', startSha: PRODUCT_SHA, evidenceScope: ['shared/scene.ts'], allowedTools: ['read_repo'], budgets: { maxOutputTokens: 100, maxWallMs: 1000, maxToolCalls: 3 },
      outcomeType: 'exact', visibility: 'private', inputDigest: null, prompt: `Invented question ${sha256(id).replace(/[0-9]/g, (d) => 'ghijklmnop'[Number(d)]!)}`, lineage: { sourceFamily: id, issue: null, patches: [], variantOf: null }, oracle: { id: `oracle-${id}`, author: 'oracle-author' },
      answer: { revision: 1, salt: sha256(`salt ${id}`), expected: { kind: 'exact', answer: `answer ${sha256(id)}` }, negativeControl: { response: { status: 'completed', output: 'wrong' }, side: null } },
    };
  }));
  return register(drafts, 'custodian', `SCENO-CANARY-${sha256('trial tests').slice(0, 32)}`);
}

/** The owner's limit is invented here. The product has none. */
export const LIMITED: Policy = { ...PRODUCT_POLICY, maxInterventionRate: 0.1 };
export type Edit = (r: TaskResult, t: TaskManifest) => TaskResult;
export const wrong = (r: TaskResult): TaskResult => ({ ...r, response: { status: 'completed', output: 'not it' } });
/** Fails the first `n` tasks of one class. */
export const failFirst = (taskClass: TaskClass, n: number, how: (r: TaskResult) => TaskResult = wrong): Edit => (r, t) => (t.taskClass === taskClass && Number(t.id.slice(taskClass.length + 1)) <= n ? how(r) : r);

export interface Setup { benches: Bench[]; input: TrialInput }
/** One small local candidate, or two that differ only in the model. */
export function setup(o: { reg?: Registration; policy?: Policy; arms?: Arm[]; second?: boolean; plan?: Partial<TrialPlan>; edit?: (runId: string) => Edit } = {}): Setup {
  const arms = o.arms ?? ['baseline'], reg = o.reg ?? privateTasks(), none = arms.includes('retrieval') ? {} : { corpusDigest: null };
  const benches = (o.second ? ['one', 'two'] : ['one']).map((n) => bench({ arms, ...none, model: { id: `invented-${n}`, digest: sha256(n), quantization: 'q8', generation: 'gen-1' }, ...o.plan }, reg, 'sealed'));
  const campaign: Campaign = { schema: CAMPAIGN_SCHEMA, id: 'campaign', execution: 'local', policy: o.policy ?? LIMITED, limitApproval: (o.policy ?? LIMITED).maxInterventionRate === null ? null : { by: 'product-owner', reference: sha256('invented approval') }, candidates: benches.map((b, i) => ({ id: i ? 'two' : 'one', kind: i ? 'strong-reasoning' : 'small-local', plan: b.plan })) };
  const starts = benches.flatMap((_, i) => arms.map((arm) => ({ runId: `${i ? 'two' : 'one'}-${arm}`, candidateId: i ? 'two' : 'one', arm })));
  // Marked as measured only so that the arithmetic can be tested. Nothing was measured.
  const runs = benches.flatMap((b, i) => arms.map((arm) => record(b, `${i ? 'two' : 'one'}-${arm}`, arm, o.edit?.(`${i ? 'two' : 'one'}-${arm}`))));
  return { benches, input: { campaign, registered: campaignDigest(campaign), starts, runs } };
}
export function record(b: Bench, runId: string, arm: Arm, edit?: Edit, over: Partial<RunRecord> = {}): RunRecord {
  return { runId, input: input(b, run(b, arm, edit, { evidenceClass: 'measured' })), interventions: { recordedBy: 'observer', counts: Object.fromEntries(b.reg.tasks.map((t) => [t.id, 0])) }, humanReview: null, manualLeakChecks: [], ...over };
}
/** Replaces the campaign and registers it again. */
export const reregister = (i: TrialInput, campaign: Campaign): TrialInput => ({ ...i, campaign, registered: campaignDigest(campaign) });
export { digest };
