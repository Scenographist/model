// Geometry that is sent once and asked about many times (#326). The process keeps
// what it has checked and gives a handle for it. A handle opens nothing: before
// and after every question this asks whether the caller may still have the
// answer, and the process compares project, scene, revision, purpose, content and
// epoch as well. docs/native-migration/buffer-reuse.md explains it.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Refusal } from '../core/refusal.ts';
import type { Tensor } from './frame.ts';
import { LIMITS, type Request } from './protocol.ts';
import { type Ask, NativeWorker, type Reply, type WorkerSpec } from './worker.ts';

/** What can be held, and the operations that can then ask about it with version 2. */
export const HELD = { mesh: ['mesh.solid', 'mesh.topology'], boxes: ['boxes.ask'], scene: ['scene.ask'] } as const;
export type HeldKind = keyof typeof HELD;
export type HeldCapability = (typeof HELD)[HeldKind][number];

export interface Scope {
  readonly accountId: string; readonly projectId: string;
  readonly scene: { readonly sceneId: string; readonly baseRevision: number; readonly snapshotSha256: string };
  /** What the answers are for. Something that was sent for one purpose is not used for another one. */
  readonly purpose: string;
}
export interface SessionOptions {
  readonly spec: WorkerSpec;
  /** SHA-256 of the program file. Another file does not start. */
  readonly programSha256: string;
  /**
   * Asked before and after every question. The epoch goes up whenever rights change; null means that this caller may not have an answer.
   * A handle from before the change is of no use afterwards, and neither is an answer that was on its way.
   */
  readonly authorize: (scope: Scope, capability: HeldCapability) => number | null;
  /** Bytes of all geometry that this side keeps, so that it can be sent again to a new process. */
  readonly maxBytes?: number;
  /** Number of frozen inputs this session keeps, including empty inputs. */
  readonly maxBuffers?: number;
  /** Projects whose epoch is remembered. None is forgotten, so a new one is refused when there are this many. */
  readonly maxProjects?: number;
  /** Questions that may wait. One runs at a time. */
  readonly maxWaiting?: number;
  readonly budget?: Request['budget'];
  readonly digestOf?: (path: string) => string;
  readonly start?: (spec: WorkerSpec) => Promise<NativeWorker>;
}
export interface Counts { readonly sent: number; readonly sentAgain: number; readonly asked: number; readonly geometryBytes: number; readonly questionBytes: number }

type Whose = Pick<Scope, 'accountId' | 'projectId'> & { readonly scene: Scope['scene'] | null };
const NOTHING = '0'.repeat(64), BUDGET = { maxWallMs: 30_000, maxMemoryBytes: 2 ** 31, maxOutputBytes: 2 ** 28 };
export const MAX_SOURCE_BYTES = 2 ** 28;
const MAX_SOURCE_BUFFERS = 256;
/** As many as one process remembers. */
export const MAX_PROJECTS = 65_536;
const fileSha256 = (path: string): string => { try { return createHash('sha256').update(readFileSync(path)).digest('hex'); } catch { throw new Refusal('WORKER_NOT_STARTED', 'the program cannot be read'); } };
const projectKey = (s: Pick<Scope, 'accountId' | 'projectId'>): string => JSON.stringify([s.accountId, s.projectId]);
const size = (ts: readonly Tensor[]): number => ts.reduce((n, t) => n + t.data.byteLength, 0);

/** Geometry that nobody can change any more. It belongs to the session that made it. */
export class HeldBuffer {
  readonly scope: Scope;
  readonly kind: HeldKind;
  readonly capabilities: readonly HeldCapability[];
  readonly bytes: number;
  constructor(scope: Scope, kind: HeldKind, capabilities: readonly HeldCapability[], bytes: number) {
    this.scope = Object.freeze({ ...scope, scene: Object.freeze({ ...scope.scene }) });
    this.kind = kind; this.capabilities = Object.freeze([...capabilities]); this.bytes = bytes;
    Object.freeze(this);
  }
}
interface Kept { readonly tensors: readonly Tensor[]; sent: boolean; at: { readonly worker: NativeWorker; readonly epoch: number; readonly handle: string; readonly digest: string } | null }

export class BufferSession {
  readonly #o: SessionOptions;
  readonly #kept = new Map<HeldBuffer, Kept>();
  readonly #running = new Set<{ readonly scope: Scope; readonly stop: AbortController }>();
  /** The highest epoch of each project that was seen here. It outlives the process: a new one knows none. */
  readonly #epochs = new Map<string, number>();
  #bytes = 0;
  #worker: NativeWorker | null = null;
  #intake: HeldBuffer | null = null;
  #last: Promise<unknown> = Promise.resolve();
  #waiting = 0;
  #closed = false;
  #counts = { sent: 0, sentAgain: 0, asked: 0, geometryBytes: 0, questionBytes: 0 };

  constructor(options: SessionOptions) { this.#o = options; }
  get counts(): Counts { return { ...this.#counts }; }
  get bytes(): number { return this.#bytes; }
  get pid(): number | undefined { return this.#worker?.pid; }

  /**
   * Copies the geometry, so that a later change by the caller reaches no answer. With `take` the memory changes hands in place of a copy:
   * the arrays of the caller are empty afterwards. Nothing is sent before the first question.
   */
  freeze(scope: Scope, kind: HeldKind, tensors: readonly Tensor[], { capabilities = HELD[kind] as readonly HeldCapability[], take = false } = {}): HeldBuffer {
    if (this.#closed) throw new Refusal('SESSION_CLOSED', 'the session was closed');
    const known: readonly string[] = HELD[kind], own = [...new Set(capabilities)].sort();
    if (!own.length || own.some((c) => !known.includes(c))) throw new Refusal('CAPABILITY_MISSING', `${kind} can be asked with ${known.join(', ')}`);
    if (tensors.length > LIMITS.buffers || tensors.some((t) => t.name.length > 64 || t.shape.length !== 1)) {
      throw new Refusal('BUFFER_MISMATCH', 'held geometry requires bounded native columns');
    }
    const bytes = size(tensors);
    const maxBuffers = Math.min(this.#o.maxBuffers ?? MAX_SOURCE_BUFFERS, MAX_SOURCE_BUFFERS);
    const maxBytes = Math.min(this.#o.maxBytes ?? MAX_SOURCE_BYTES, MAX_SOURCE_BYTES);
    if (!(this.#kept.size < maxBuffers && this.#bytes + bytes <= maxBytes)) {
      throw new Refusal('LIMIT_EXCEEDED', 'the session keeps no more geometry; release some first');
    }
    const buffer = new HeldBuffer(scope, kind, own, bytes);
    // Memory changes hands only when a tensor has all of it for itself. Otherwise somebody else would lose theirs.
    const whole = (t: Tensor): boolean => take && t.data.buffer instanceof ArrayBuffer && t.data.byteLength === t.data.buffer.byteLength && tensors.every((o) => o === t || o.data.buffer !== t.data.buffer);
    const copy = tensors.map((t): Tensor => ({ name: t.name, dtype: t.dtype, shape: [...t.shape], data: whole(t) ? new Uint8Array(structuredClone(t.data.buffer as ArrayBuffer, { transfer: [t.data.buffer as ArrayBuffer] })) : new Uint8Array(t.data) }));
    this.#kept.set(buffer, { tensors: copy, sent: false, at: null });
    this.#bytes += bytes;
    return buffer;
  }

  /** One question. `question` has only what belongs to the question: for a mesh nothing at all. */
  async ask(buffer: HeldBuffer, capability: HeldCapability, question: readonly Tensor[] = [], signal?: AbortSignal): Promise<Reply> {
    signal?.throwIfAborted();
    if (this.#waiting >= (this.#o.maxWaiting ?? 8)) throw new Refusal('BUSY', 'too many questions wait already');
    this.#waiting += 1;
    const stop = new AbortController(), running = { scope: buffer.scope, stop }, before = this.#last;
    const on = (): void => stop.abort(signal?.reason);
    signal?.addEventListener('abort', on, { once: true });
    this.#running.add(running);
    const answer = before.catch(() => undefined).then(() => this.#one(buffer, capability, question, stop.signal));
    this.#last = answer.catch(() => undefined);
    try { return await answer; } finally { this.#running.delete(running); signal?.removeEventListener('abort', on); this.#waiting -= 1; }
  }

  /** Lets one geometry go, here and in the process. */
  async release(buffer: HeldBuffer): Promise<void> {
    const kept = this.#forget(buffer);
    if (!kept || (!kept.at && this.#intake !== buffer)) return;
    await this.#tell(buffer.scope, 'buffers.release', () => {
      const { at } = kept;
      return at && { worker: at.worker, input: { handle: at.handle } };
    });
  }
  /**
   * Ends everything of a project at once, also when its epoch did not change: what is kept here, what runs, and what the process holds.
   * The process is told as soon as it has stopped. Until then nothing here can ask it about the project any more.
   */
  async withdraw(accountId: string, projectId: string, epoch: number): Promise<void> {
    const its = (s: Scope): boolean => s.accountId === accountId && s.projectId === projectId;
    // What cannot be noted because there are too many projects is a project that gets no answer in any case.
    this.#note({ accountId, projectId }, epoch);
    for (const b of [...this.#kept.keys()]) if (its(b.scope)) this.#forget(b);
    for (const r of this.#running) if (its(r.scope)) r.stop.abort(new Refusal('NOT_AUTHORIZED', 'the right to this answer was withdrawn'));
    // Also when nothing is kept here: a question that was cancelled may have left something in the process.
    const worker = this.#worker;
    if (worker) await this.#tell({ accountId, projectId, scene: null }, 'buffers.withdraw', () => ({ worker, input: { epoch } }));
  }
  async close(): Promise<void> {
    this.#closed = true;
    for (const b of [...this.#kept.keys()]) this.#forget(b);
    for (const r of this.#running) r.stop.abort(new Refusal('SESSION_CLOSED', 'the session was closed'));
    await this.#last;
    await this.#worker?.close();
  }

  #forget(buffer: HeldBuffer): Kept | undefined {
    const kept = this.#kept.get(buffer);
    if (!kept) return;
    this.#kept.delete(buffer);
    this.#bytes -= buffer.bytes;
    return kept;
  }
  /** After whatever runs. A process that has ended holds nothing, so there is nobody to tell. */
  async #tell(scope: Whose, name: string, target: () => { worker: NativeWorker; input: unknown } | null): Promise<void> {
    const told = this.#last.then(async () => {
      const to = target();
      if (!to) return;
      const { worker, input } = to;
      if (worker.problem) return worker.close();
      try {
        const { response, tensors } = await worker.ask(this.#request(scope, { name, version: 1 }, input, []));
        const released: unknown = response.output && JSON.parse(response.output.text)?.released;
        if (response.status !== 'completed' || tensors.length || typeof released !== 'number' || !Number.isSafeInteger(released) || released < 0) {
          throw new Refusal('WORKER_PROTOCOL', 'the process did not confirm the release or withdrawal');
        }
      } catch { await worker.close(); }
    });
    // Later requests also wait for a worker that failed to confirm to end.
    this.#last = told.catch(() => undefined);
    await told;
  }
  #request(scope: Whose, capability: Ask['capability'], input: unknown, tensors: readonly Tensor[], signal?: AbortSignal): Ask {
    const schemaId = `${capability.name}.v${capability.version}`;
    return {
      caller: { accountId: scope.accountId, projectId: scope.projectId }, scene: scope.scene, capability, profile: { id: 'kernel', revision: '1', sha256: NOTHING }, budget: this.#o.budget ?? BUDGET,
      input: { schemaId, schemaSha256: NOTHING, text: JSON.stringify(input) }, output: { schemaId, schemaSha256: NOTHING }, tensors, ...(signal ? { signal } : {}),
    };
  }
  #epoch(buffer: HeldBuffer, capability: HeldCapability): number {
    const epoch = this.#kept.has(buffer) ? this.#o.authorize(buffer.scope, capability) : null;
    // The same words for something that was let go, that belongs to another session, and that is not allowed.
    if (epoch === null) throw new Refusal('NOT_AUTHORIZED', 'this caller may not have an answer about this');
    if (!Number.isSafeInteger(epoch) || epoch < 0) throw new Refusal('NOT_AUTHORIZED', 'an epoch is a whole number');
    if (!this.#note(buffer.scope, epoch)) throw new Refusal('LIMIT_EXCEEDED', 'the session knows as many projects as it can; start a new one');
    // Whoever says what may be seen can be behind, and must not bring back what was over.
    if (this.#epochs.get(projectKey(buffer.scope)) !== epoch) throw new Refusal('NOT_AUTHORIZED', 'this caller may not have an answer about this');
    return epoch;
  }
  /** Remembers the highest epoch of a project. False when there is no room to remember one more project. */
  #note(whose: Pick<Scope, 'accountId' | 'projectId'>, epoch: number): boolean {
    const key = projectKey(whose), known = this.#epochs.get(key);
    if (known === undefined && this.#epochs.size >= (this.#o.maxProjects ?? MAX_PROJECTS)) return false;
    if (known === undefined || epoch > known) this.#epochs.set(key, epoch);
    return true;
  }
  async #process(): Promise<NativeWorker> {
    if (this.#worker && !this.#worker.problem) return this.#worker;
    await this.#worker?.close();
    this.#worker = null;
    if (this.#closed) throw new Refusal('SESSION_CLOSED', 'the session was closed');
    const { spec, programSha256, digestOf = fileSha256, start = NativeWorker.start } = this.#o;
    if (digestOf(spec.command) !== programSha256) throw new Refusal('PROGRAM_CHANGED', 'the file is not the program that was named');
    const need = ['buffers.hold', 'buffers.release', 'buffers.withdraw'].map((name) => ({ name, version: 1 }));
    return (this.#worker = await start({ ...spec, capabilities: [...need, ...Object.values(HELD).flat().map((name) => ({ name, version: 2 }))] }));
  }
  async #one(buffer: HeldBuffer, capability: HeldCapability, question: readonly Tensor[], signal: AbortSignal): Promise<Reply> {
    if (!buffer.capabilities.includes(capability)) throw new Refusal('CAPABILITY_MISSING', `this was not sent for ${capability}`);
    signal.throwIfAborted();
    const epoch = this.#epoch(buffer, capability), worker = await this.#process();
    // The process may have thrown it out for something else. Then it is sent once more, and no third time.
    for (const last of [false, true]) {
      signal.throwIfAborted();
      const at = await this.#hold(buffer, epoch, worker, signal);
      signal.throwIfAborted();
      if (!this.#kept.has(buffer)) throw new Refusal('NOT_AUTHORIZED', 'this caller may not have an answer about this');
      const input = { digest: at.digest, epoch, handle: at.handle, purpose: buffer.scope.purpose, steps: 0 };
      this.#counts.asked += 1;
      this.#counts.questionBytes += size(question);
      const reply = await worker.ask(this.#request(buffer.scope, { name: capability, version: 2 }, input, question, signal));
      signal.throwIfAborted();
      // The rights may have changed while the process worked. Then nobody sees the answer.
      if (this.#epoch(buffer, capability) !== epoch) throw new Refusal('NOT_AUTHORIZED', 'the rights changed before the answer was there');
      if (reply.response.error?.code !== 'BUFFER_NOT_HELD' || last) return reply;
      const kept = this.#kept.get(buffer);
      if (kept) kept.at = null;
    }
    throw new Refusal('BUFFER_NOT_HELD', 'the process does not keep it');
  }
  async #hold(buffer: HeldBuffer, epoch: number, worker: NativeWorker, signal: AbortSignal): Promise<NonNullable<Kept['at']>> {
    const kept = this.#kept.get(buffer), { scope, kind, capabilities, bytes } = buffer;
    if (!kept) throw new Refusal('NOT_AUTHORIZED', 'this caller may not have an answer about this');
    if (kept.at?.worker === worker && kept.at.epoch === epoch) return kept.at;
    this.#counts[kept.sent ? 'sentAgain' : 'sent'] += 1;
    kept.sent = true;
    this.#counts.geometryBytes += bytes;
    this.#intake = buffer;
    try {
      const { response: r } = await worker.ask(this.#request(scope, { name: 'buffers.hold', version: 1 }, { capabilities, epoch, kind, purpose: scope.purpose, steps: 0 }, kept.tensors, signal));
      if (r.status !== 'completed' || !r.output) {
        signal.throwIfAborted();
        throw new Refusal(r.error?.code ?? 'FAILED', r.error?.message ?? 'the process did not keep it');
      }
      const said = JSON.parse(r.output.text) as { digest?: unknown; handle?: unknown };
      if (typeof said.digest !== 'string' || typeof said.handle !== 'string') throw new Refusal('WORKER_PROTOCOL', 'the process gave no handle');
      kept.at = { worker, epoch, handle: said.handle, digest: said.digest };
      return kept.at;
    } finally { this.#intake = null; }
  }
}
