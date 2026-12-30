// A review-only second stage. The caller still owns authority and answerability.
import { readFileSync } from "node:fs";
import { canonicalJson, validate } from "../core/json-schema.ts";
import { Refusal } from "../core/refusal.ts";
import { tensor } from "../native/frame.ts";
import type { NativeWorker } from "../native/worker.ts";
import { digestOf } from "../research/canonical.ts";
import { requireThat } from "../research/ports.ts";
import { encodeProjection, type Projection, type ProjectionItem } from "../research/projection.ts";

export const RERANK_CAPABILITY = Object.freeze({ name: "retrieval.rerank", version: 1 });
const SCHEMA = JSON.parse(readFileSync(new URL("../../contracts/native-compute/capabilities/retrieval-rerank.v1.json", import.meta.url), "utf8")) as { request: unknown; reply: unknown };
const INPUT = { schemaId: "rerank.request.v1", schemaSha256: digestOf(SCHEMA.request) };
const OUTPUT = { schemaId: "rerank.reply.v1", schemaSha256: digestOf(SCHEMA.reply) };
const permutation = (order: readonly number[], count: number): boolean =>
  order.length === count && new Set(order).size === count && order.every(i => Number.isInteger(i) && i >= 0 && i < count);

type Worker = Pick<NativeWorker, "ask">;
export interface RerankScope {
  readonly account: string;
  readonly project: string;
  readonly profile: { readonly id: "sceno-overlap"; readonly revision: "1"; readonly sha256: string };
  readonly epoch: () => number;
  readonly now: () => number;
}
export interface RerankWork {
  readonly question: string;
  readonly allowed: (projection: string | null) => boolean;
  readonly allowedSource: (source: Pick<ProjectionItem, "id" | "subject" | "revision" | "textSha256">) => boolean;
  readonly read: () => Projection;
  /** Indices into the authorized projection in incumbent rank order. */
  readonly order?: readonly number[];
  readonly signal?: AbortSignal;
}
export interface RerankReply {
  readonly schema: string;
  readonly binding: string;
  readonly scorer: string;
  /** Request-local row numbers, indexed into the incumbent shortlist. */
  readonly order: readonly number[];
  readonly scores: readonly number[];
}

export function readRerankReply(raw: string, count: number, binding: string, identity: string): RerankReply {
  let result: RerankReply;
  try { result = JSON.parse(raw) as RerankReply; } catch { throw new Refusal("rerank-reply", "the reply is not JSON"); }
  requireThat(validate(SCHEMA.reply, result).valid && result.binding === binding && result.scorer === identity, "rerank-reply");
  const { order, scores } = result;
  requireThat(permutation(order, count) && scores.length <= count && scores.every(Number.isFinite), "rerank-rows");
  for (let i = 1; i < order.length; i++) {
    const left = scores[i - 1], right = scores[i];
    requireThat(right === undefined || (left !== undefined && left >= right), "rerank-order");
    if (i > scores.length || (right !== undefined && left === right)) requireThat(order[i - 1]! < order[i]!, "rerank-order");
  }
  return result;
}

export async function rerankInWorker(worker: Worker, scope: RerankScope, work: RerankWork): Promise<RerankReply> {
  const epoch = scope.epoch();
  let projection: Projection | null = null;
  const check = () => {
    work.signal?.throwIfAborted();
    requireThat(scope.epoch() === epoch && work.allowed(projection?.digest ?? null) === true, "access-withdrawn");
    const at = scope.now();
    requireThat(!projection || (projection.issuedAt <= at && at < projection.expiresAt), "rights-expired");
    requireThat(!projection || projection.items.every(({ id, subject, revision, textSha256, expiresAt }) =>
      at < expiresAt && work.allowedSource({ id, subject, revision, textSha256 }) === true), "access-withdrawn");
  };
  check();
  projection = work.read();
  const { items, digest } = projection, order = work.order ?? items.map((_, i) => i);
  requireThat(projection.fixture && projection.project === scope.project && projection.epoch === epoch && projection.use === "evaluate", "rerank-scope");
  requireThat(permutation(order, items.length) && work.question.isWellFormed() && work.question.trim().length > 0, "rerank-rows");
  const body = { schema: "sceno.model.rerank-request/v1", epoch, question: work.question, projection: digest, order };
  requireThat(validate(SCHEMA.request, body).valid, "rerank-request");
  check();
  const binding = digestOf([scope.account, scope.project, body]), bytes = encodeProjection(projection);
  requireThat(bytes.length <= 2 * 1024 ** 2, "rerank-bounds");
  check();
  const { response, tensors } = await worker.ask({
    caller: { accountId: scope.account, projectId: scope.project }, scene: null, profile: scope.profile, capability: RERANK_CAPABILITY,
    budget: { maxWallMs: 5000, maxMemoryBytes: 512 * 1024 ** 2, maxOutputBytes: 8192 },
    input: { ...INPUT, text: canonicalJson(body) }, output: OUTPUT, tensors: [tensor("projection", "u8", [bytes.length], bytes)],
    ...(work.signal ? { signal: work.signal } : {}),
  });
  check();
  if (response.status !== "completed" || !response.output) throw new Refusal(response.error?.code ?? "RERANK_REFUSED", "reranking refused");
  requireThat(tensors.length === 0 && response.evidence.kind === "computed", "rerank-reply");
  const result = readRerankReply(response.output.text, items.length, binding, scope.profile.sha256);
  check();
  return result;
}
