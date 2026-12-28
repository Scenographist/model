// Asks one native process again about geometry that it already has (#326). The
// geometry goes over once; later questions name it. Rights are read before
// each use and again before an answer is given out.
// docs/native-migration/buffer-reuse.md has the rules.
import { createHash } from 'node:crypto';
import { Refusal } from '../core/refusal.ts';
import { type OperationName, type Section, sectionTensor } from './program.ts';
import type { Tensor } from './frame.ts';
import { digestBytes, type Request, type SchemaRef } from './protocol.ts';
import type { NativeWorker, Reply } from './worker.ts';

/** Who asks, about which revision, and what for. */
export interface Scope {
  readonly accountId: string; readonly projectId: string; readonly purpose: string;
  readonly scene: { readonly sceneId: string; readonly baseRevision: number; readonly snapshotSha256: string };
}
/** Asked again for every use. Whoever answers owns the rights; nothing here grants one. */
export interface Rights {
  /** A whole number that grows with every change of rights in this project. */
  epoch(scope: Scope): number;
  allows(scope: Scope, geometry: Geometry, operation: OperationName): boolean;
}
export type GeometryKind = 'mesh' | 'boxes';

/** A copy that cannot change. Changed geometry is a new `Geometry`. */
export class Geometry {
  readonly kind: GeometryKind;
  readonly bytes: number;
  /** One value for these numbers. The process works it out by itself, and the two have to agree. */
  readonly content: string;
  readonly #tensors: readonly Tensor[];
  constructor(kind: GeometryKind, sections: readonly Section[]) {
    this.kind = kind;
    this.#tensors = sections.map(sectionTensor).map((t) => ({ ...t, shape: [...t.shape], data: t.data.slice() }));
    this.bytes = this.#tensors.reduce((n, t) => n + t.data.length, 0);
    this.content = contentOf(kind, this.#tensors);
  }
  /** Only to be sent. */
  static tensors(g: Geometry): readonly Tensor[] { return g.#tensors; }
}

/** As `content` in native/crates/sceno-ffi/src/buffers/mod.rs: each text after its length, numbers in 64 bits. */
function contentOf(kind: GeometryKind, tensors: readonly Tensor[]): string {
  const h = createHash('sha256'), u64 = (n: number): void => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); h.update(b); }, text = (s: string): void => { u64(Buffer.byteLength(s)); h.update(s); };
  text(kind); u64(tensors.length);
  for (const t of [...tensors].sort((x, y) => (x.name < y.name ? -1 : 1))) { text(t.name); text(t.dtype); u64(t.data.length); text(digestBytes(t.data)); }
  return h.digest('hex');
}

/** What a process has of one geometry. A new process starts with nothing. */
interface Known { readonly worker: NativeWorker; there: boolean; readonly names: Map<string, string> }
export interface Asked { readonly scope: Scope; readonly geometry: Geometry; readonly op: OperationName; readonly questions?: readonly Section[]; readonly steps?: number; readonly signal?: AbortSignal }
/** `sentBytes` counts the geometry and the questions that went over for this answer. */
export interface Told { readonly reply: Reply; readonly sentBytes: number; readonly reused: boolean }
export interface SessionOptions {
  readonly start: () => Promise<NativeWorker>;
  readonly rights: Rights;
  readonly budget?: Partial<Request['budget']>;
}

const BUDGET = { maxWallMs: 120_000, maxMemoryBytes: 2 ** 32, maxOutputBytes: 2 ** 29 }, NAMES = 64, ENDED = 1024;
const NONE = '0'.repeat(64), ref = (schemaId: string): SchemaRef => ({ schemaId, schemaSha256: NONE });
const PROFILE = { id: 'kernel', revision: '1', sha256: NONE };
const keyOf = (s: Scope, epoch: number): string => JSON.stringify([s.accountId, s.projectId, s.purpose, s.scene.sceneId, s.scene.baseRevision, s.scene.snapshotSha256, epoch]);
const ownerOf = (s: Pick<Scope, 'accountId' | 'projectId'>): string => JSON.stringify([s.accountId, s.projectId]);
const code = (r: Reply): string | null => r.response.error?.code ?? null;

export class BufferSession {
  readonly #o: SessionOptions;
  readonly #known = new WeakMap<Geometry, Known>();
  /** The newest epoch of each owner, and what `withdraw` ended in it. It holds from the call on, and also for the next process. */
  readonly #ended = new Map<string, { readonly epoch: number; all: boolean; readonly contents: Set<string> }>();
  #worker: NativeWorker | null = null;
  #running: { readonly owner: string; readonly stop: AbortController; readonly done: Promise<unknown> } | null = null;
  #closed = false;

  constructor(options: SessionOptions) { this.#o = options; }

  /** One question at a time, like the process itself. A refusal of the process is an answer, as in `NativeWorker.ask`. */
  async ask(asked: Asked): Promise<Told> {
    if (this.#closed) throw new Refusal('SESSION_CLOSED', 'the session was closed');
    if (this.#running) throw new Refusal('BUSY', 'one request at a time');
    asked.signal?.throwIfAborted();
    const epoch = this.#allowed(asked), stop = new AbortController(), signal = asked.signal ? AbortSignal.any([asked.signal, stop.signal]) : stop.signal;
    const work = this.#ask(asked, epoch, signal);
    this.#running = { owner: ownerOf(asked.scope), stop, done: work.catch(() => undefined) };
    try {
      const told = await work;
      // The rights may have changed while the process was at work. Then nobody gets to see the answer.
      if (this.#allowed(asked) !== epoch) throw new Refusal('STALE_RIGHTS', 'the rights changed while this was answered');
      return told;
    } finally { this.#running = null; }
  }

  /**
   * Ends the right to one content, or to everything of a project, for the rest of this epoch. It holds at once: a question
   * that is running is stopped and its answer is not given out. A process that does not confirm it is ended.
   */
  async withdraw(owner: Pick<Scope, 'accountId' | 'projectId'>, epoch: number, content: string | null): Promise<void> {
    const key = ownerOf(owner), ended = this.#since(key, epoch);
    if (content) ended.contents.add(content);
    if (!content || ended.contents.size > ENDED) ended.all = true;
    if (this.#running?.owner === key) this.#running.stop.abort(new Refusal('WITHDRAWN', 'the right was withdrawn'));
    while (this.#running) await this.#running.done;
    const worker = this.#worker;
    if (!worker || worker.problem) return;
    const input = { epoch: ended.epoch, ...(ended.all ? {} : { content }) };
    const work = worker.ask(this.#request('buffer.withdraw', { ...owner, scene: null }, input)).then((r) => r.response.status === 'completed', () => false);
    this.#running = { owner: '', stop: new AbortController(), done: work };
    try { if (!(await work)) await this.#end(worker); } finally { this.#running = null; }
  }

  async close(): Promise<void> {
    this.#closed = true;
    this.#running?.stop.abort(new Refusal('SESSION_CLOSED', 'the session was closed'));
    while (this.#running) await this.#running.done;
    if (this.#worker) await this.#end(this.#worker);
  }

  /** Whether this may be asked now, and the epoch in which that holds. */
  #allowed({ scope, geometry, op }: Asked): number {
    const epoch = this.#o.rights.epoch(scope);
    if (!Number.isSafeInteger(epoch) || epoch < 0) throw new Refusal('NOT_ALLOWED', 'there is no epoch of rights for this project');
    const ended = this.#since(ownerOf(scope), epoch);
    // The process refuses this too, but a new one would not know.
    if (ended.epoch > epoch) throw new Refusal('STALE_RIGHTS', 'this project has had a newer epoch of rights');
    if (ended.all || ended.contents.has(geometry.content)) throw new Refusal('WITHDRAWN', 'the right was withdrawn');
    if (!this.#o.rights.allows(scope, geometry, op)) throw new Refusal('NOT_ALLOWED', 'this may not be used here');
    return epoch;
  }

  /** What was ended in this epoch or a newer one. A newer epoch starts with nothing ended. */
  #since(owner: string, epoch: number): { readonly epoch: number; all: boolean; readonly contents: Set<string> } {
    let ended = this.#ended.get(owner);
    if (!ended || ended.epoch < epoch) this.#ended.set(owner, ended = { epoch, all: false, contents: new Set() });
    return ended;
  }

  async #ask(asked: Asked, epoch: number, signal: AbortSignal): Promise<Told> {
    const { scope, geometry, op, questions = [], steps = 0 } = asked, { content } = geometry, tensors = questions.map(sectionTensor), asks = tensors.reduce((n, t) => n + t.data.length, 0);
    let sentBytes = 0;
    for (let again = false; ; again = true) {
      const worker = await this.#started();
      signal.throwIfAborted();
      const known = this.#of(geometry, worker), key = keyOf(scope, epoch), keep = async (what: object, sent: readonly Tensor[]): Promise<Reply | string> => {
        const reply = await worker.ask({ ...this.#request('buffer.keep', scope, { ...what, epoch, purpose: scope.purpose }), tensors: sent, signal });
        if (reply.response.status !== 'completed') return reply;
        const kept = JSON.parse(reply.response.output!.text) as { readonly id: string; readonly content: string };
        if (kept.content !== content) throw new Refusal('CONTENT_MISMATCH', 'the process holds something else than what was sent');
        known.there = true;
        known.names.set(key, kept.id);
        if (known.names.size > NAMES) known.names.delete(known.names.keys().next().value!);
        return kept.id;
      };
      let name: Reply | string | undefined = known.names.get(key);
      // The process has it for another revision, or had it. Asking costs little next to sending it.
      if (!name && known.there) { name = await keep({ content }, []); if (typeof name !== 'string' && code(name) === 'NOT_FOUND') name = undefined; }
      const reused = name !== undefined;
      if (!name) { name = await keep({ kind: geometry.kind }, Geometry.tensors(geometry)); sentBytes += geometry.bytes; }
      if (typeof name !== 'string') return { reply: name, sentBytes, reused };
      signal.throwIfAborted();
      const reply = await worker.ask({ ...this.#request(op, scope, { steps, held: { id: name, content, epoch, purpose: scope.purpose } }), tensors, signal });
      sentBytes += asks;
      // It had to make room for something else. It goes over once more, and not a third time.
      if (code(reply) !== 'NOT_FOUND' || again) return { reply, sentBytes, reused };
      known.names.clear();
      known.there = false;
    }
  }

  #request(name: OperationName, s: { readonly accountId: string; readonly projectId: string; readonly scene: Scope['scene'] | null }, input: object) {
    return { caller: { accountId: s.accountId, projectId: s.projectId }, scene: s.scene, capability: { name, version: 1 }, profile: PROFILE, budget: { ...BUDGET, ...this.#o.budget }, input: { ...ref(`sceno-native.${name}`), text: JSON.stringify(input) }, output: ref(`sceno-native.${name}`) };
  }
  #of(geometry: Geometry, worker: NativeWorker): Known {
    let known = this.#known.get(geometry);
    if (known?.worker !== worker) this.#known.set(geometry, known = { worker, there: false, names: new Map() });
    return known;
  }
  async #started(): Promise<NativeWorker> {
    if (this.#worker?.problem) await this.#end(this.#worker);
    if (this.#closed) throw new Refusal('SESSION_CLOSED', 'the session was closed');
    return this.#worker ??= await this.#o.start();
  }
  async #end(worker: NativeWorker): Promise<void> { if (this.#worker === worker) this.#worker = null; await worker.close(); }
}
