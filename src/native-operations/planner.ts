// The order in which the Python planner would offer edits (#233), with the context of the scene (#242).
import { createHash } from 'node:crypto';
import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { digestJson, sha256 } from '../core/digest.ts';
import { Refusal } from '../core/refusal.ts';
import type { Operation } from '../native/route.ts';
import type { WorkerSpec } from '../native/worker.ts';
import type { SceneContext } from '../scene/context/index.ts';
import { readRankReceipt } from './rank-receipt.ts';
import { textTensor } from './text.ts';

export interface PlanAsk {
  /** One frozen sample, `scenographist-model.scene-cue-sample/v2`. */
  readonly sample: { readonly candidates: readonly { readonly id: string }[]; readonly sceneRevision: { readonly sceneId: string; readonly revision: number; readonly sha256: string } };
  /** What was found out about the scene, and what it has to belong to. The planner refuses one that does not. */
  readonly context?: { readonly bundle: SceneContext; readonly epoch: number; readonly nowMs: number };
}
export interface PlanAnswer {
  readonly decision: 'as given' | 'rank' | 'abstain';
  readonly reason: string | null;
  /** Edits that may be shown, best first. Only `as given` says nothing about the hard limits. */
  readonly order: readonly string[];
  readonly refused: readonly string[];
  readonly unanswered: readonly string[];
  readonly contextDigest: string | null;
}
interface Ranked { readonly response: { readonly proposalOnly: boolean; readonly decision: 'rank' | 'abstain'; readonly reason: string | null; readonly scene: { readonly id: string; readonly baseRevision: number; readonly sha256: string };
  readonly scorer: { readonly id: string; readonly learned: boolean }; readonly ranked: readonly { readonly id: string; readonly score: number; readonly hardChecks: string }[]; readonly refused: readonly { readonly id: string }[]; readonly questions: readonly { readonly id: string }[] };
  readonly context: { readonly digest: string } | null; readonly receipt: unknown }

const ids = (q: PlanAsk): string[] => q.sample.candidates.map((c) => c.id);
export const plannerRank: Operation<PlanAsk, PlanAnswer> = {
  capability: { name: 'planner.rank', version: 1 },
  check: (q) => { if (new Set(ids(q)).size !== q.sample.candidates.length) throw new Refusal('MALFORMED_INPUT', 'an edit is there twice'); },
  // There is no planner in TypeScript. Without the native one the edits stay in the order in which they came.
  present: (q) => ({ decision: 'as given', reason: null, order: ids(q), refused: [], unanswered: [], contextDigest: q.context?.bundle.digest ?? null }),
  tensors: ({ sample, context: c }) => [textTensor('sample', JSON.stringify(sample)), ...(c ? [
    textTensor('context', JSON.stringify(c.bundle)),
    textTensor('context_scope', JSON.stringify({ scene: c.bundle.scene.sceneId, revision: c.bundle.scene.revision, sha256: c.bundle.scene.sha256, epoch: c.epoch, nowMs: c.nowMs })),
  ] : [])],
  read: (reply, q) => {
    const { response: r, context, receipt } = JSON.parse(reply.response.output!.text) as Ranked, at = q.sample.sceneRevision, all = ids(q);
    const order = r.ranked.map((x) => x.id), refused = r.refused.map((x) => x.id), unanswered = r.questions.map((x) => x.id), said = [...order, ...refused, ...unanswered];
    if (!r.proposalOnly || r.scorer.learned || reply.response.evidence.kind !== 'computed') throw new Error('this path admits no learned ranker');
    // The label once said another scorer than the one that ran.
    const own = readRankReceipt(receipt, 'deterministic', q.sample, reply);
    if (own.scorer.id !== r.scorer.id || own.responseSha256 !== digestJson(r)) throw new Error('a receipt about another answer');
    if (r.scene.id !== at.sceneId || r.scene.baseRevision !== at.revision || r.scene.sha256 !== at.sha256 || (context?.digest ?? null) !== (q.context?.bundle.digest ?? null)) throw new Error('an answer to another question');
    if (new Set(said).size !== said.length || said.some((id) => !all.includes(id)) || (r.decision === 'rank') !== order.length > 0) throw new Error('an edit that nobody offered, or that is there twice');
    if (r.ranked.some((x, i) => x.hardChecks !== 'passed' || !Number.isFinite(x.score) || (i > 0 && x.score > r.ranked[i - 1]!.score))) throw new Error('an edit that did not pass, or a wrong order');
    return { decision: r.decision, reason: r.reason, order, refused, unanswered, contextDigest: context?.digest ?? null };
  },
  // Nothing on the present side says which edit is better, so agreement here means only: the same edits, and none lost.
  same: (a, b) => a.contextDigest === b.contextDigest && (b.decision === 'abstain' ? b.reason !== null : [...b.order, ...b.refused, ...b.unanswered].sort().join() === [...a.order].sort().join()),
};

/** The interpreter and every source file of the package. An approval of the interpreter alone would approve any planner. */
export function plannerDigest(interpreter: string, root: string): string {
  const files = globSync('ml/src/scenographist_ml/**/*.py', { cwd: root }).sort();
  if (!files.length) throw new Refusal('WORKER_NOT_STARTED', 'the planner is not there');
  const hash = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex');
  return sha256(JSON.stringify([['interpreter', hash(interpreter)], ...files.map((f) => [f, hash(join(root, f))])]));
}
/** `interpreter` is an absolute path to Python 3.13. `-B` keeps it from writing next to the files that were hashed. */
export const plannerSpec = (interpreter: string, root: string): WorkerSpec => ({
  command: interpreter, args: ['-s', '-B', '-m', 'scenographist_ml.planner.ranking_worker'], cwd: root, env: { PYTHONPATH: join(root, 'ml/src') },
  runtime: { name: 'scenographist-planner', version: '1' }, capabilities: [plannerRank.capability], evidence: ['computed'],
});
