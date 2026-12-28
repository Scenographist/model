// A learned ranker beside the present scorer (#339). The answer is that of `planner.rank`, and the receipt about the
// learned one goes to whoever keeps receipts. An order that a ranker gave never becomes an answer here.
import { join } from 'node:path';
import { digestJson, HEX64 } from '../core/digest.ts';
import type { Operation } from '../native/route.ts';
import type { WorkerSpec } from '../native/worker.ts';
import { type PlanAnswer, type PlanAsk, plannerRank } from './planner.ts';

/** Everything that made the numbers. */
const IDENTITY = ['manifestSha256', 'weightsSha256', 'scalerSha256', 'featuresSha256', 'recipeSha256', 'dataManifestSha256', 'trainingCodeSha256', 'runtimeBuildSha256', 'grantSha256'] as const;
export interface ShadowReceipt {
  readonly schema: 'scenographist-model.shadow-score/v1'; readonly servedBy: string; readonly releases: false;
  readonly scene: { readonly id: string; readonly baseRevision: number; readonly sha256: string };
  /** Digest of the edits that passed the hard checks. Both scorers got exactly these. */
  readonly candidatesSha256: string | null; readonly candidates: number;
  readonly present: { readonly scorer: string; readonly order: readonly string[]; readonly margin: number | null; readonly wallMs: number };
  readonly learned: {
    /** Only `scored` has an order. Everything else has a code that says why there is none. */
    readonly status: 'scored' | 'refused' | 'failed' | 'not-asked'; readonly code: string | null; readonly evidence: 'model' | 'arithmetic-fixture' | null;
    readonly identity: (Readonly<Record<(typeof IDENTITY)[number], string>> & { readonly modelId: string; readonly trainingGrant: string; readonly grantEpoch: number }) | null;
    readonly order: readonly string[] | null; readonly margin: number | null; readonly wallMs: number | null;
  };
  readonly sameFirst: boolean | null; readonly sha256: string;
}

const sorted = (ids: readonly string[]): string => JSON.stringify([...ids].sort());
/** Throws unless the receipt belongs to this answer and tells the whole story. */
export function checkReceipt(value: unknown, q: PlanAsk, answer: PlanAnswer, scorer: string): ShadowReceipt {
  const r = value as ShadowReceipt, { sha256, ...body } = r, at = q.sample.sceneRevision, no = (why: string): never => { throw new Error(why); };
  if (r.schema !== 'scenographist-model.shadow-score/v1' || digestJson(body) !== sha256) no('a receipt that was changed');
  if (r.releases !== false || r.servedBy !== scorer || r.present.scorer !== scorer || JSON.stringify(r.present.order) !== JSON.stringify(answer.order)) no('a receipt about another answer');
  if (r.scene.id !== at.sceneId || r.scene.baseRevision !== at.revision || r.scene.sha256 !== at.sha256) no('a receipt about another scene');
  const passed = q.sample.candidates.filter((c) => answer.order.includes(c.id));
  if (r.candidates !== passed.length || r.candidatesSha256 !== (passed.length ? digestJson(passed) : null)) no('a receipt about other edits');
  const { status, code, evidence, identity, order } = r.learned;
  if (status !== 'scored') {
    if (order !== null || identity !== null || r.sameFirst !== null || (status !== 'not-asked' && !code)) no('an order without a score');
    return r;
  }
  // A formula that stands in for a network belongs to tests, and a test reads its own receipts.
  if (evidence !== 'model') no('this path takes no stand-in for a ranker');
  if (!identity || !identity.modelId || !identity.trainingGrant || !Number.isSafeInteger(identity.grantEpoch) || IDENTITY.some((k) => !HEX64.test(identity[k]))) no('a ranker without a name');
  if (!order || sorted(order) !== sorted(answer.order) || r.sameFirst !== (order[0] === answer.order[0])) no('an order of other edits');
  return r;
}

export const shadowRank = (keep: (receipt: ShadowReceipt) => void): Operation<PlanAsk, PlanAnswer> => ({
  ...plannerRank,
  capability: { name: 'planner.rank.shadow', version: 1 },
  read: (reply, q) => {
    // This refuses an answer that is called learned, and evidence other than `computed`.
    const answer = plannerRank.read(reply, q), said = JSON.parse(reply.response.output!.text) as { response: { scorer: { id: string } }; shadow: unknown };
    keep(checkReceipt(said.shadow, q, answer, said.response.scorer.id));
    return answer;
  },
});

export interface RankerFiles { readonly modelId: string; readonly checkpoint: string; readonly grant: string }
/** One process for one project. Without `ranker` its answers are the same, and its receipts say that nobody named one. */
export const shadowSpec = (interpreter: string, root: string, scope: { readonly accountId: string; readonly projectId: string }, ranker?: RankerFiles): WorkerSpec => ({
  command: interpreter,
  args: ['-s', '-B', '-m', 'scenographist_ml.ranker.serving_worker', '--account', scope.accountId, '--project', scope.projectId,
    ...(ranker ? ['--model', ranker.modelId, '--checkpoint', ranker.checkpoint, '--grant', ranker.grant] : [])],
  cwd: root, env: { PYTHONPATH: join(root, 'ml/src') }, runtime: { name: 'scenographist-shadow-ranker', version: '1' }, capabilities: [{ name: 'planner.rank.shadow', version: 1 }], evidence: ['computed'],
});
