// Starts one native process, checks everything it says, and ends it when it does
// not keep its budget. The process gets a key for this one channel, an empty
// environment and no credentials. What it returns is a proposal: nothing here
// can write to a scene.
import { type ChildProcess, spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { Refusal } from '../core/refusal.ts';
import { describe, encodeFrame, type Frame, FrameReader, KEY_BYTES, type Tensor } from './frame.ts';
import { type Capability, LIMITS, PROTOCOL, type Ready, type Request, type Response, responseProblem } from './protocol.ts';

export interface WorkerSpec {
  /** Absolute path of the program, and its arguments. No shell. */
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  /** Everything the process may see of the environment. */
  readonly env?: Readonly<Record<string, string>>;
  /** What must be there after the start. */
  readonly runtime: { readonly name: string; readonly version: string };
  readonly capabilities: readonly Capability[];
  /** `model` must be allowed by an admission; this file does not grant it. */
  readonly evidence: readonly Response['evidence']['kind'][];
  readonly startMs?: number;
  /** How long the process may take to answer a cancel, or to answer after its deadline. */
  readonly graceMs?: number;
  readonly maxPayloadBytes?: number;
}
export type Ask = Omit<Request, 'protocol' | 'kind' | 'requestId' | 'cancellationId' | 'buffers'> & { readonly requestId?: string; readonly tensors?: readonly Tensor[]; readonly signal?: AbortSignal };
export interface Reply { readonly response: Response; readonly tensors: readonly Tensor[]; readonly requestSha256: string }

const ENVIRONMENT = { LANG: 'C.UTF-8', TZ: 'UTC', PATH: '/usr/bin:/bin' };
/** The last bytes of a process that has ended are there within this time. */
const AFTER_EXIT_MS = 200;
interface Waiting { readonly request: Request; readonly sha256: string; settle(result: Reply | Refusal): void }

export class NativeWorker {
  readonly #spec: WorkerSpec;
  readonly #child: ChildProcess;
  readonly #key = randomBytes(KEY_BYTES);
  readonly #waiting = new Map<string, Waiting>();
  readonly #closed: Promise<void>;
  #sequence = 0;
  #ready: Ready | null = null;
  #started: (() => void) | null = null;
  #problem: Refusal | null = null;
  #busy = false;

  private constructor(spec: WorkerSpec) {
    this.#spec = spec;
    this.#child = spawn(spec.command, spec.args, { cwd: spec.cwd, env: { ...ENVIRONMENT, ...spec.env }, stdio: ['pipe', 'pipe', 'ignore'], shell: false, windowsHide: true });
    const reader = new FrameReader(this.#key, spec.maxPayloadBytes ?? LIMITS.payloadBytes, (kind, control) => { if (kind !== 'ready') this.#expected(kind, control); });
    this.#closed = new Promise((resolve) => {
      this.#child.once('error', () => { this.#fail(new Refusal('WORKER_NOT_STARTED', 'the program could not be started')); resolve(); });
      const ended = (): void => { this.#fail(new Refusal('WORKER_ENDED', 'the process ended')); resolve(); };
      this.#child.once('close', ended);
      // 'close' waits for everybody who holds the output, also for a child that the process left behind.
      this.#child.once('exit', () => { setTimeout(() => { ended(); this.#child.stdout?.destroy(); this.#child.stdin?.destroy(); }, AFTER_EXIT_MS).unref(); });
    });
    this.#child.stdout?.on('data', (chunk: Buffer) => {
      if (this.#problem) return;
      try { for (const frame of reader.push(chunk)) this.#take(frame); } catch (error) {
        this.#fail(error instanceof Refusal ? error : new Refusal('WORKER_PROTOCOL', 'the process answered with something else'));
      }
    });
    // A process that has ended closes its input; that is reported once, by 'close'.
    this.#child.stdin?.on('error', () => undefined);
    this.#child.stdin?.write(this.#key);
  }

  /** Starts the process and waits until it says what it is. */
  static async start(spec: WorkerSpec): Promise<NativeWorker> {
    // A relative path could name one file for whoever checked it and another one in `cwd`.
    if (!isAbsolute(spec.command)) throw new Refusal('WORKER_NOT_STARTED', 'the program needs an absolute path');
    const worker = new NativeWorker(spec);
    let timer: NodeJS.Timeout | undefined;
    await new Promise<void>((resolve) => {
      worker.#started = resolve;
      timer = setTimeout(() => worker.#fail(new Refusal('WORKER_NOT_READY', 'the process did not report in time')), spec.startMs ?? 10_000);
      if (worker.#problem) resolve();
    });
    clearTimeout(timer);
    if (worker.#problem) { await worker.close(); throw worker.#problem; }
    return worker;
  }

  get ready(): Ready { return this.#ready as Ready; }
  /** Why the process can take no more work, or null. A new process has to be started then. */
  get problem(): Refusal | null { return this.#problem; }
  get pid(): number | undefined { return this.#child.pid; }

  /** One request, one answer. Every refusal by the process is an answer; a broken process is an error. */
  async ask(ask: Ask): Promise<Reply> {
    if (this.#problem) throw this.#problem;
    if (this.#busy) throw new Refusal('BUSY', 'one request at a time');
    const { tensors = [], signal, requestId = randomUUID(), ...rest } = ask;
    signal?.throwIfAborted();
    const cancellationId = randomUUID();
    const request: Request = { ...rest, protocol: PROTOCOL, kind: 'request', requestId, cancellationId, buffers: describe(tensors) };
    const payload = tensors.reduce((n, t) => n + t.data.length, 0);
    if (payload > this.ready.maxPayloadBytes) throw new Refusal('FRAME_TOO_LARGE', 'the process does not take that much');
    const { parts, controlSha256 } = encodeFrame(request, tensors, this.#key, this.#sequence + 1);
    this.#sequence += 1;
    this.#busy = true;
    const grace = this.#spec.graceMs ?? 1000;
    const timers: NodeJS.Timeout[] = [];
    const stop = (): void => {
      if (this.#problem) return;
      const { parts: cancel } = encodeFrame({ protocol: PROTOCOL, kind: 'cancel', cancellationId }, [], this.#key, this.#sequence + 1);
      this.#sequence += 1;
      for (const part of cancel) this.#child.stdin?.write(part);
      timers.push(setTimeout(() => this.#fail(new Refusal('WORKER_UNRESPONSIVE', 'the process did not stop when it was told to')), grace));
    };
    try {
      const reply = await new Promise<Reply>((resolve, reject) => {
        this.#waiting.set(requestId, { request, sha256: controlSha256, settle: (r) => (r instanceof Refusal ? reject(r) : resolve(r)) });
        for (const part of parts) this.#child.stdin?.write(part);
        // The process keeps the deadline itself. This one is for a process that does not.
        timers.push(setTimeout(stop, request.budget.maxWallMs + grace));
        signal?.addEventListener('abort', stop, { once: true });
      });
      // What came together with the answer can show that the process is broken.
      if (this.#problem) throw this.#problem;
      return reply;
    } finally {
      timers.forEach(clearTimeout);
      signal?.removeEventListener('abort', stop);
      this.#waiting.delete(requestId);
      this.#busy = false;
    }
  }

  /** Ends the process: first by closing its input, then by force. */
  async close(): Promise<void> {
    this.#problem ??= new Refusal('WORKER_CLOSED', 'the process was closed');
    this.#child.stdin?.end();
    const timer = setTimeout(() => this.#child.kill('SIGKILL'), this.#spec.graceMs ?? 1000);
    await this.#closed;
    clearTimeout(timer);
  }

  #take(frame: Frame): void {
    if (frame.kind === 'ready') {
      const ready = frame.control as Ready, { runtime, capabilities } = this.#spec;
      if (this.#ready) throw new Refusal('WORKER_PROTOCOL', 'the process reported twice');
      if (ready.runtime.name !== runtime.name || ready.runtime.version !== runtime.version) throw new Refusal('RUNTIME_MISMATCH', 'another runtime or version started');
      if (capabilities.some((c) => !ready.capabilities.some((r) => r.name === c.name && r.version === c.version))) throw new Refusal('CAPABILITY_MISSING', 'the process does not offer what is needed');
      this.#ready = ready;
      this.#started?.();
      return;
    }
    const waiting = this.#expected(frame.kind, frame.control);
    // Each question has one answer. A second one finds nobody, and ends the process.
    this.#waiting.delete(waiting.request.requestId);
    waiting.settle({ response: frame.control as Response, tensors: frame.tensors, requestSha256: waiting.sha256 });
  }

  /** The question that this document answers. Everything it says is checked here, before its buffers are read. */
  #expected(kind: Frame['kind'], control: Frame['control']): Waiting {
    if (kind !== 'response' || !this.#ready) throw new Refusal('WORKER_PROTOCOL', 'a frame came that nobody waits for');
    const response = control as Response, waiting = this.#waiting.get(response.requestId);
    if (!waiting) throw new Refusal('WORKER_PROTOCOL', 'an answer came that nobody waits for');
    const { evidence } = response;
    const problem = responseProblem(response, waiting.request, waiting.sha256)
      ?? (this.#spec.evidence.includes(evidence.kind) ? null : 'EVIDENCE_REFUSED')
      ?? (evidence.runtime.name === this.#ready.runtime.name && evidence.runtime.version === this.#ready.runtime.version && evidence.build === this.#ready.build ? null : 'RUNTIME_MISMATCH')
      ?? (this.#ready.devices.some((d) => d.available && d.kind === evidence.device.kind && d.name === evidence.device.name) ? null : 'DEVICE_MISMATCH');
    if (problem) throw new Refusal(problem, 'the answer does not fit the request');
    return waiting;
  }

  /** After this the process is of no use: what it would say next cannot be trusted. */
  #fail(problem: Refusal): void {
    if (this.#problem) { for (const w of this.#waiting.values()) w.settle(this.#problem); return; }
    this.#problem = problem;
    this.#started?.();
    for (const w of this.#waiting.values()) w.settle(problem);
    this.#child.kill('SIGKILL');
  }
}
