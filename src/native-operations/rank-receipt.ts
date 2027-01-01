// What a ranking has to say about itself before anybody compares it: the scorer
// that ran, the edits it was offered and, for learned weights, where they come
// from and who allowed the comparison. `ml/src/scenographist_ml/planner/receipt.py` writes it.
import { digestJson, GIT_SHA, HEX64 } from '../core/digest.ts';
import { validate } from '../core/json-schema.ts';
import type { Reply } from '../native/worker.ts';

export const RANK_RECEIPT_SCHEMA = 'scenographist-model.rank-receipt/v1';
/** The scorer that `planner.rank` runs. Another one is another program, and needs a change here that somebody reads. */
export const PLANNER_SCORER = 'wishes/2';
export const SHADOW_PURPOSE = 'shadow-scoring';

const closed = (properties: Record<string, unknown>) => ({ type: 'object', additionalProperties: false, required: Object.keys(properties), properties });
const hex = { type: 'string', pattern: HEX64.source }, git = { type: 'string', pattern: GIT_SHA.source }, text = { type: 'string', minLength: 1, maxLength: 200 }, count = { type: 'integer', minimum: 0 }, nothing = { type: 'null' };
const common = {
  schema: { const: RANK_RECEIPT_SCHEMA }, scene: closed({ id: text, baseRevision: count, sha256: hex }), candidates: closed({ count, sha256: hex }), responseSha256: hex,
  runtime: closed({ name: text, version: text, python: text }),
};
const DETERMINISTIC = closed({ ...common, mode: { const: 'deterministic' }, evidence: { const: 'computed' }, scorer: closed({ id: { const: PLANNER_SCORER }, learned: { const: false } }),
  source: closed({ sha256: hex, revision: nothing }), model: nothing, features: nothing, scaler: nothing, lineage: nothing, grant: nothing });
const LEARNED = closed({ ...common, mode: { const: 'shadow' }, evidence: { enum: ['fixture', 'model'] }, scorer: closed({ id: text, learned: { const: true } }), source: closed({ sha256: hex, revision: git }),
  model: closed({ id: text, architecture: text, checkpointSha256: hex, weightsSha256: hex }), features: closed({ version: text, sha256: hex, vocabulary: text }), scaler: closed({ sha256: hex }),
  lineage: closed({ dataManifestSha256: hex, recipeSha256: hex, trainingGrant: text, trainedRevision: git, trainedSourceSha256: hex, calibrationSha256: hex }),
  grant: closed({ sha256: hex, purpose: { const: SHADOW_PURPOSE }, epoch: count, expiresAt: count, scope: closed({ accountId: text, projectId: { oneOf: [nothing, text] } }) }) });

export interface RankReceipt {
  readonly mode: 'deterministic' | 'shadow'; readonly evidence: 'computed' | 'fixture' | 'model'; readonly scorer: { readonly id: string; readonly learned: boolean };
  readonly scene: { readonly id: string; readonly baseRevision: number; readonly sha256: string }; readonly candidates: { readonly count: number; readonly sha256: string };
  readonly responseSha256: string; readonly runtime: { readonly name: string; readonly version: string }; readonly source: { readonly sha256: string; readonly revision: string | null };
  readonly model: { readonly id: string; readonly architecture: string; readonly checkpointSha256: string } | null;
}
export interface RankedSample { readonly candidates: readonly unknown[]; readonly sceneRevision: { readonly sceneId: string; readonly revision: number; readonly sha256: string } }

/** The receipt, if it has every field of its mode and is about this sample and this process. Throws otherwise. */
export function readRankReceipt(value: unknown, mode: RankReceipt['mode'], sample: RankedSample, reply: Reply): RankReceipt {
  const problem = validate(mode === 'shadow' ? LEARNED : DETERMINISTIC, value).errors[0];
  if (problem) throw new Error(`a receipt that does not say what ran: ${problem.path}`);
  const r = value as RankReceipt, { evidence } = reply.response, at = sample.sceneRevision;
  if (r.scene.id !== at.sceneId || r.scene.baseRevision !== at.revision || r.scene.sha256 !== at.sha256) throw new Error('a receipt about another scene');
  if (r.candidates.count !== sample.candidates.length || r.candidates.sha256 !== digestJson(sample.candidates)) throw new Error('a receipt about other edits');
  if (r.evidence !== evidence.kind || r.runtime.name !== evidence.runtime.name || r.runtime.version !== evidence.runtime.version || r.source.sha256 !== evidence.build) throw new Error('a receipt of another process');
  if (r.model && (r.model.id !== r.scorer.id || r.model.id !== `${r.model.architecture}:${r.model.checkpointSha256.slice(0, 12)}`)) {
    throw new Error('a receipt that does not name its checkpoint scorer');
  }
  return r;
}
