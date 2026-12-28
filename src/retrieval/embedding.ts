// The control side of `retrieval.embed` (#229): what is asked of the Python worker,
// and what its answer must look like before anybody uses a vector. The worker is
// not believed. An answer with one wrong row, digest or length is refused whole.
import { readFileSync } from "node:fs";
import { canonicalJson, validate } from "../core/json-schema.ts";
import { digestOf } from "../research/canonical.ts";
import { requireThat } from "../research/ports.ts";
import { encodeProjection, type Projection } from "../research/projection.ts";

const CONTRACT = JSON.parse(readFileSync(new URL("../../contracts/native-compute/capabilities/retrieval-embed.v1.json", import.meta.url), "utf8")) as { request: unknown; reply: unknown };
export const EMBED_SCHEMAS = Object.freeze(CONTRACT);

export interface EncoderIdentity {
  /** `computed` is arithmetic without a model, `fixture` a network with made-up weights. Neither says anything about a trained one. */
  readonly evidence: "computed" | "fixture" | "model";
  readonly name: string; readonly revision: string;
  readonly weights_sha256: string | null; readonly tokenizer_sha256: string | null; readonly config_sha256: string | null;
  readonly build: string; readonly dimension: number; readonly max_tokens: number; readonly pooling: string; readonly instruction: string;
}
export const identityDigest = (identity: EncoderIdentity): string => digestOf(identity);
export type VectorType = "float32" | "float16";
type Skipped = Readonly<Partial<Record<"empty" | "too-long" | "no-direction", number>>>;
interface Reply {
  readonly schema: string; readonly project: string; readonly epoch: number; readonly dtype: VectorType; readonly identity: EncoderIdentity;
  readonly records: { readonly projection: string; readonly subjects: readonly string[]; readonly skipped: Skipped; readonly computed: number; readonly reused: number } | null;
  readonly question: "embedded" | "empty" | "too-long" | "no-direction" | null;
}
export interface EmbedAsk { readonly project: string; readonly epoch: number; readonly dtype: VectorType; readonly projection: Projection | null; readonly question: string | null }
export interface Embedding {
  readonly identity: EncoderIdentity; readonly identityDigest: string; readonly epoch: number;
  /** One vector of length 1 for each subject that has one. */
  readonly vectors: ReadonlyMap<string, Float32Array>;
  readonly skipped: Skipped;
  /** Null when there was no question, or it has no vector. */
  readonly question: Float32Array | null;
}

export function embedRequest(ask: EmbedAsk): { text: string; buffers: Readonly<Record<string, Uint8Array>> } {
  requireThat(ask.projection !== null || ask.question !== null, "nothing-to-embed");
  const p = ask.projection;
  requireThat(p === null || (p.use === "embed" && p.project === ask.project && p.epoch === ask.epoch), "projection-of-another-scope");
  const request = { schema: "sceno.model.embed-request/v1", epoch: ask.epoch, dtype: ask.dtype, question: ask.question };
  requireThat(validate(CONTRACT.request, request).valid, "embed-request");
  return { text: canonicalJson(request), buffers: p === null ? {} : { projection: encodeProjection(p) } };
}

/** float16 as IEEE 754 has it. Node 22 has no Float16Array. */
function half(bits: number): number {
  const sign = bits & 0x8000 ? -1 : 1, exponent = (bits >> 10) & 31, fraction = bits & 1023;
  if (exponent === 31) return fraction ? NaN : sign * Infinity;
  return sign * (exponent ? 2 ** (exponent - 15) * (1 + fraction / 1024) : 2 ** -14 * (fraction / 1024));
}
function unitRows(bytes: Uint8Array | undefined, rows: number, dimension: number, dtype: VectorType): Float32Array[] {
  const size = dtype === "float32" ? 4 : 2;
  requireThat(bytes?.byteLength === rows * dimension * size, "embedding-shape");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return Array.from({ length: rows }, (_, r) => {
    const v = new Float32Array(dimension);
    let sum = 0;
    for (let i = 0; i < dimension; i++) {
      const at = (r * dimension + i) * size, x = size === 4 ? view.getFloat32(at, true) : half(view.getUint16(at, true));
      v[i] = x; sum += x * x;
    }
    // NaN fails this too.
    requireThat(Math.abs(Math.sqrt(sum) - 1) <= (size === 4 ? 1e-4 : 1e-2), "embedding-not-normal");
    return v;
  });
}

/** `identity` is the encoder that was admitted, by its digest. An answer of any other one is refused. */
export function readEmbedding(ask: EmbedAsk, identity: string, text: string, buffers: Readonly<Record<string, Uint8Array>>): Embedding {
  let reply: Reply;
  try { reply = JSON.parse(text) as Reply; } catch { return requireThat(false, "embed-reply") as never; }
  requireThat(validate(CONTRACT.reply, reply).valid, "embed-reply");
  requireThat(reply.project === ask.project && reply.epoch === ask.epoch && reply.dtype === ask.dtype, "embed-reply-scope");
  requireThat(identityDigest(reply.identity) === identity, "embedding-of-another-model");
  requireThat((reply.records === null) === (ask.projection === null) && (reply.question === null) === (ask.question === null), "embed-reply");
  const names = Object.keys(buffers).sort().join(), { dimension } = reply.identity;
  requireThat(names === [...(reply.question === null ? [] : ["question"]), ...(reply.records ? ["vectors"] : [])].join(), "embed-reply");
  const vectors = new Map<string, Float32Array>();
  if (reply.records && ask.projection) {
    const { subjects, skipped, projection, computed, reused } = reply.records, asked = ask.projection.items.map((i) => i.subject), held = new Set(subjects);
    requireThat(projection === ask.projection.digest && held.size === subjects.length, "embed-reply-scope");
    // In the order of the projection, with nothing in it that was not asked for and nothing missing without a word.
    requireThat(asked.filter((s) => held.has(s)).join() === subjects.join(), "embed-reply-scope");
    requireThat(subjects.length + Object.values(skipped).reduce((a, b) => a + b, 0) === asked.length && computed + reused === asked.length, "embed-reply-scope");
    unitRows(buffers["vectors"], subjects.length, dimension, ask.dtype).forEach((v, i) => vectors.set(subjects[i] as string, v));
  }
  const question = reply.question === null ? null : unitRows(buffers["question"], reply.question === "embedded" ? 1 : 0, dimension, ask.dtype)[0] ?? null;
  return { identity: reply.identity, identityDigest: identity, epoch: reply.epoch, vectors, skipped: reply.records?.skipped ?? {}, question };
}
