// The consumer of `retrieval.embed` (#336): one Python process for one project.
// Off until somebody makes one. Rights are checked at enqueue and through release:
//
//   enqueue -> allowed? -> read the texts -> allowed? -> process -> allowed? -> give out
//
// What the process holds can't be called back one by one, so a withdrawal ends the
// process. The next request starts a new one, which knows nothing.
import { Refusal } from "../core/refusal.ts";
import type { NativeWorker } from "../native/worker.ts";
import { tensor } from "../native/frame.ts";
import { digestOf } from "../research/canonical.ts";
import { requireThat } from "../research/ports.ts";
import type { Projection } from "../research/projection.ts";
import { EMBED_SCHEMAS, embedRequest, readEmbedding, type Embedding, type VectorType } from "./embedding.ts";

export const EMBED_CAPABILITY = Object.freeze({ name: "retrieval.embed", version: 1 });
const INPUT = { schemaId: "embed.request.v1", schemaSha256: digestOf(EMBED_SCHEMAS.request) }, OUTPUT = { schemaId: "embed.reply.v1", schemaSha256: digestOf(EMBED_SCHEMAS.reply) };

export interface EmbedProcessOptions {
  /** Starts a confined process with the capability above. Called again after each withdrawal. */
  readonly start: () => Promise<Pick<NativeWorker, "ask" | "close" | "problem">>;
  readonly account: string;
  readonly project: string;
  /** The encoder that was admitted. `sha256` is the digest of its identity. */
  readonly profile: { readonly id: string; readonly revision: string; readonly sha256: string };
  /** Rises with every change of rights in this project. */
  readonly epoch: () => number;
  readonly now: () => number;
  /** The process and its vectors end after this long without work. */
  readonly idleMs?: number;
  readonly wallMs?: number;
  readonly outputBytes?: number;
}
export interface EmbedWork {
  /** Whether this may be done now. Only `true` counts. Gets the digest of the projection as soon as there is one. */
  readonly allowed: (projection: string | null) => boolean;
  /** Reads the texts. Not called before `allowed` has said yes. */
  readonly projection?: () => Projection;
  readonly question?: string | null;
  readonly dtype?: VectorType;
}

export class EmbedProcess {
  readonly #o: EmbedProcessOptions;
  #worker: ReturnType<EmbedProcessOptions["start"]> | null = null;
  #last: Promise<unknown> = Promise.resolve();
  /** Rises with each withdrawal. What began before one is not given out after it. */
  #age = 0;
  #end: NodeJS.Timeout | null = null;
  #until = Infinity;
  #ending: Promise<unknown> = Promise.resolve();

  constructor(options: EmbedProcessOptions) { this.#o = options; }

  /** One at a time, in the order of the calls. A queued request keeps its original authority. */
  async embed(work: EmbedWork): Promise<Embedding> {
    const age = this.#age, epoch = this.#o.epoch();
    requireThat(work.allowed(null) === true, "access-withdrawn");
    const next = this.#last.then(() => this.#embed(work, age, epoch));
    this.#last = next.catch(() => {});
    return next;
  }

  async #embed({ allowed, projection: read, question = null, dtype = "float32" }: EmbedWork, age: number, epoch: number): Promise<Embedding> {
    const { project, account, profile, now } = this.#o;
    let projection: Projection | null = null;
    const still = (): void => {
      requireThat(age === this.#age && this.#o.epoch() === epoch && allowed(projection?.digest ?? null) === true, "access-withdrawn");
      requireThat(projection === null || (now() >= projection.issuedAt && now() < projection.expiresAt), "rights-expired");
    };
    await this.#ending;
    still();
    projection = read?.() ?? null;
    const ask = { project, epoch, dtype, question, projection }, { text, buffers } = embedRequest(ask);
    if (this.#end) clearTimeout(this.#end);
    let refused = false;
    try {
      const worker = await this.#process();
      still();
      const { response, tensors } = await worker.ask({
        caller: { accountId: account, projectId: project }, scene: null, capability: EMBED_CAPABILITY, profile,
        budget: { maxWallMs: this.#o.wallMs ?? 30_000, maxMemoryBytes: 2 ** 31, maxOutputBytes: this.#o.outputBytes ?? 64 * 1024 ** 2 },
        input: { ...INPUT, text }, output: OUTPUT, tensors: Object.entries(buffers).map(([name, data]) => tensor(name, "u8", [data.length], data)),
      });
      still();
      refused = response.status !== "completed" || !response.output;
      if (!response.output) throw new Refusal(response.error?.code ?? "EMBED_FAILED", "the embedding worker refused");
      const wide = dtype === "float32" ? "f32" : "f16";
      requireThat(tensors.every((t) => t.dtype === wide && t.shape.length === 2), "embedding-shape");
      const made = readEmbedding(ask, profile.sha256, response.output.text, Object.fromEntries(tensors.map((t) => [t.name, t.data])));
      requireThat(tensors.every((t) => t.shape[1] === made.identity.dimension), "embedding-shape");
      still();
      return made;
    } catch (error) {
      // A refusal by the worker is an answer. After anything else nobody knows what it holds.
      if (!refused) await this.#stop();
      // It may be the withdrawal that broke it.
      requireThat(age === this.#age, "access-withdrawn");
      throw error;
    } finally { this.#rest(projection); }
  }

  #process(): ReturnType<EmbedProcessOptions["start"]> {
    if (this.#worker) return this.#worker;
    const started = this.#o.start();
    this.#worker = started;
    started.catch(() => { if (this.#worker === started) this.#worker = null; });
    return started;
  }

  /** Vectors stay no longer than the right to them, and not for ever without work. */
  #rest(projection: Projection | null): void {
    if (this.#end) clearTimeout(this.#end);
    this.#end = null;
    if (projection) this.#until = Math.min(this.#until, projection.expiresAt);
    if (!this.#worker) return;
    const wait = Math.max(0, Math.min(this.#o.idleMs ?? 300_000, this.#until - this.#o.now()));
    this.#end = setTimeout(() => { void this.#stop(); }, wait);
    this.#end.unref();
  }

  async #stop(): Promise<void> {
    const worker = this.#worker;
    this.#worker = null;
    this.#until = Infinity;
    // Whoever asks while an earlier end is under way waits for that one too.
    this.#ending = Promise.all([this.#ending, worker?.then((w) => w.close(), () => {})]);
    await this.#ending;
  }

  /** A right was taken back. Nothing that began before is given out, from now on. Resolves when the process is gone. */
  withdraw(): Promise<void> {
    this.#age++;
    return this.#stop();
  }
  close(): Promise<void> { return this.withdraw(); }
}
