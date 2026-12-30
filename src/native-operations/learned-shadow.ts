// Learned weights next to the present path (#339). The answer is compared and
// thrown away: `shadowOnly` keeps the route from ever showing it, whatever a
// stages file or a signed decision says. The process has no weights without a
// signed grant, and today nobody can give one, so it refuses every request.
import { digestJson } from '../core/digest.ts';
import type { Operation } from '../native/route.ts';
import type { WorkerSpec } from '../native/worker.ts';
import { type PlanAnswer, type PlanAsk, plannerRank, plannerSpec } from './planner.ts';
import { type RankReceipt, readRankReceipt } from './rank-receipt.ts';
import { textTensor } from './text.ts';

export interface ShadowAsk extends Pick<PlanAsk, 'sample'> {
  /** The scene as it is now, from whoever owns it. A sample of an older one has no learned answer. */
  readonly current: { readonly sceneId: string; readonly revision: number; readonly sha256: string };
}
interface Told {
  readonly receipt: unknown; readonly servesCaller: boolean;
  readonly learned: { readonly decision: 'rank' | 'abstain'; readonly reason: string | null; readonly ranked: readonly { readonly id: string; readonly score: number; readonly hardChecks: string }[]; readonly refused: readonly string[]; readonly unanswered: readonly string[] };
  readonly agreement: Agreement;
}
export interface Agreement { readonly sameFirst: boolean | null; readonly sameOrder: boolean | null }

/** `record` gets the receipt of every answer that was read. It gets no score and nothing of the scene. */
export const learnedShadow = (record: (receipt: RankReceipt, agreement: Agreement) => void): Operation<ShadowAsk, PlanAnswer> => ({
  capability: { name: 'planner.learned-shadow', version: 1 },
  shadowOnly: true,
  scene: ({ current: c }) => ({ sceneId: c.sceneId, baseRevision: c.revision, snapshotSha256: c.sha256 }),
  check: (q) => { plannerRank.check(q); },
  present: (q) => plannerRank.present({ sample: q.sample }),
  tensors: ({ sample }) => [textTensor('sample', JSON.stringify(sample)), textTensor('candidates_sha256', digestJson(sample.candidates))],
  read: (reply, q) => {
    const { receipt, servesCaller, learned: l, agreement } = JSON.parse(reply.response.output!.text) as Told, all = q.sample.candidates.map((c) => c.id), order = l.ranked.map((x) => x.id), said = [...order, ...l.refused, ...l.unanswered];
    if (servesCaller) throw new Error('an answer that wants to be shown');
    const own = readRankReceipt(receipt, 'shadow', q.sample, reply);
    if (new Set(said).size !== said.length || said.some((id) => !all.includes(id)) || (l.decision === 'rank') !== order.length > 0 || (l.reason === null) !== order.length > 0) throw new Error('an edit that nobody offered, or that is there twice');
    if (l.ranked.some((x, i) => x.hardChecks !== 'passed' || !Number.isFinite(x.score) || (i > 0 && x.score > l.ranked[i - 1]!.score))) throw new Error('an edit that did not pass, or a wrong order');
    record(own, agreement);
    return { decision: l.decision, reason: l.reason, order, refused: l.refused, unanswered: l.unanswered, contextDigest: null };
  },
  // Two scorers may like different edits. Here agreement means only: the same edits, and none lost.
  same: (a, b) => plannerRank.same(a, b),
});

/** `files` are named by whoever starts the process, and never by a request. The process still asks its own reviewed authority. */
export const learnedShadowSpec = (interpreter: string, root: string, files?: { readonly checkpoint: string; readonly grant: string }): WorkerSpec => ({
  ...plannerSpec(interpreter, root),
  args: ['-s', '-B', '-m', 'scenographist_ml.ranker.serving', ...(files ? ['--checkpoint', files.checkpoint, '--grant', files.grant] : [])],
  runtime: { name: 'scenographist-learned-shadow', version: '1' }, capabilities: [{ name: 'planner.learned-shadow', version: 1 }], evidence: ['model'],
});
