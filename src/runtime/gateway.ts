/// <reference lib="es2024.string" />
// The one way to reach a model runtime. It checks authority and memory before
// loading, trusts nothing the backend says, bounds time and size, and releases
// the backend on every path. There is no fallback to any other runtime.
import { digestJson, sha256 } from '../core/digest.ts';
import { type Clock, isoTime } from '../core/clock.ts';
import { canonicalJson, checkSchema, type Schema, SchemaError, validate } from '../core/json-schema.ts';
import { Refusal } from '../core/refusal.ts';
import { PRODUCT_SHA } from '../product/pin.ts';
import { NativeAdmission } from '../admission/native-grant.ts';
import { activationDenials } from './activation.ts';
import { type Backend, BACKEND_FAILURES, BackendError, type GenerateRequest, type StopReason, type StreamEvent } from './backend.ts';
import { type Output, outputSchema, type OutputSpec, parseOutput } from './output.ts';
import { freeze, IDENTITY_JSON_SCHEMA, type ModelIdentity, type RuntimeProfile, sealProfile } from './profile.ts';
import { type RunRecord, RUN_RECORD_SCHEMA } from './record.ts';

/**
 * idle -> loading -> ready <-> generating
 * Any of them ends in unloading -> closed. `quarantined` means the backend did
 * not confirm that it let go, or still had work running; that gateway can never
 * be used again.
 */
export type State = 'idle' | 'loading' | 'ready' | 'generating' | 'unloading' | 'closed' | 'quarantined';

const NEXT: Readonly<Record<State, readonly State[]>> = {
  idle: ['loading', 'closed'],
  loading: ['ready', 'unloading'],
  ready: ['generating', 'unloading'],
  generating: ['ready', 'unloading'],
  unloading: ['closed', 'quarantined'],
  closed: [],
  quarantined: [],
};

/** How long abandoned work gets to stop before the backend counts as out of control. */
const GRACE_MS = 1_000;

export interface GatewayOptions {
  readonly profile: unknown;
  readonly backend: Backend;
  readonly grant: unknown;
  /** The current revocation epoch, read again for every request. */
  readonly epoch: () => number;
  readonly deviceBytes: number | null;
  readonly clock: Clock;
  /** Other callers use the same model. A time limit below the one of the profile then ends only the request, and the model stays. Otherwise the runtime counts as hung. */
  readonly shared?: boolean;
}

export interface GenerateInput {
  readonly prompt: string;
  readonly output: OutputSpec;
  /** Checked against the backend's own count, before it generates. Without it, only the context limits the input, and the refusal is CONTEXT_EXCEEDED. */
  readonly maxInputTokens?: number;
  readonly maxOutputTokens?: number;
  readonly maxWallMs?: number;
  readonly signal?: AbortSignal;
  /** Called once, with nothing, when the first text arrives. It is for timing: the text itself is only given out when all of it was checked. */
  readonly onFirstText?: () => void;
}

export type GenerateResult =
  | { readonly ok: true; readonly output: Output; readonly stopReason: StopReason; readonly record: RunRecord }
  | { readonly ok: false; readonly code: string; readonly problems: readonly string[]; readonly record: RunRecord };

const EVENT_SCHEMA = {
  oneOf: [
    { type: 'object', additionalProperties: false, required: ['type', 'text'], properties: { type: { const: 'text' }, text: { type: 'string' } } },
    {
      type: 'object', additionalProperties: false, required: ['type', 'stopReason', 'usage'],
      properties: {
        type: { const: 'end' },
        stopReason: { enum: ['stop', 'length'] },
        usage: {
          type: 'object', additionalProperties: false, required: ['inputTokens', 'outputTokens'],
          properties: { inputTokens: { type: 'integer', minimum: 0 }, outputTokens: { type: 'integer', minimum: 0 } },
        },
      },
    },
  ],
};

/** After these the backend is still sound: only the answer was unusable. */
const RECOVERABLE = new Set(['MALFORMED_JSON', 'OUTPUT_SCHEMA', 'UNKNOWN_TOOL', 'INVALID_TOOL_ARGUMENTS', 'OUTPUT_TRUNCATED', 'CONTEXT_EXCEEDED', 'INPUT_BUDGET_EXCEEDED']);

export class Gateway {
  readonly profile: RuntimeProfile;
  readonly profileDigest: string;
  readonly #options: GatewayOptions;
  readonly #history: { state: State; at: string }[] = [];
  #state: State = 'idle';
  #identity: ModelIdentity | null = null;
  #runs = 0;
  /** Backend calls that have not settled, including ones nobody waits for any more. */
  readonly #pending = new Set<Promise<unknown>>();
  #loadAbort: AbortController | null = null;
  #runAbort: AbortController | null = null;
  #closing: Promise<void> | null = null;

  constructor(options: GatewayOptions) {
    const { profile, digest } = sealProfile(options.profile);
    this.profile = profile;
    this.profileDigest = digest;
    this.#options = options;
    this.#enter('idle', true);
  }

  get shared(): boolean { return this.#options.shared === true; }
  get state(): State { return this.#state; }
  get history(): readonly { readonly state: State; readonly at: string }[] { return this.#history.map((h) => ({ ...h })); }

  info(): { state: State; profileDigest: string; endpoint: string; identity: ModelIdentity | null; denials: ReturnType<typeof activationDenials> } {
    return { state: this.#state, profileDigest: this.profileDigest, endpoint: this.profile.endpoint, identity: this.#identity, denials: this.#denials() };
  }

  /** A call, so that the compiler does not assume the state survived an await. */
  #is(state: State): boolean { return this.#state === state; }

  #enter(state: State, first = false): void {
    if (!first && !NEXT[this.#state].includes(state)) throw new Error(`illegal transition ${this.#state} -> ${state}`);
    this.#state = state;
    this.#history.push({ state, at: isoTime(this.#options.clock) });
  }

  #denials(): ReturnType<typeof activationDenials> {
    const { backend, grant, epoch, clock, deviceBytes } = this.#options;
    return activationDenials({ profile: this.profile, profileDigest: this.profileDigest, backend, grant, deviceBytes, epoch: epoch(), now: clock.now() });
  }

  #requireAuthority(): void {
    const denials = this.#denials();
    if (denials[0]) throw new Refusal(denials[0].code, denials.map((d) => `${d.code}: ${d.reason}`));
  }

  /**
   * Why an answer that exists must not be given out: the permission ended while it was made or checked. The code, or
   * null. The budget is no reason, because this request was already taken from it.
   */
  withheld(): string | null { return this.#denials().find((d) => d.code !== 'BUDGET_EXHAUSTED')?.code ?? null; }

  /** The only way to call a backend. Its errors are replaced, because their text and type are not trusted. */
  async #call<T>(work: () => Promise<T>, failure: string): Promise<T> {
    const call = (async () => work())();
    this.#pending.add(call);
    const settled = (): void => { this.#pending.delete(call); };
    call.then(settled, settled);
    try {
      return await call;
    } catch (error) {
      const named = error instanceof BackendError ? error.failure : null;
      if (named !== null && Object.hasOwn(BACKEND_FAILURES, named)) throw new Refusal(named, BACKEND_FAILURES[named]);
      throw new Refusal(failure, 'the backend failed');
    }
  }

  /** Waits for abandoned backend calls. False when some are still running after the grace period. */
  async #drain(): Promise<boolean> {
    if (this.#pending.size) {
      await new Promise<void>((resolve) => {
        const cancelTimer = this.#options.clock.after(GRACE_MS, resolve);
        void Promise.allSettled([...this.#pending]).then(() => { cancelTimer(); resolve(); });
      });
    }
    return this.#pending.size === 0;
  }

  /**
   * Settles when `work` does, or rejects as soon as `ms` pass or the controller
   * aborts, even if `work` ignores both. Work that kept the thread busy past its
   * deadline is late too, although no timer could fire.
   */
  #bounded<T>(work: (signal: AbortSignal) => Promise<T>, ms: number, code: string, controller = new AbortController()): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const { clock } = this.#options;
      const started = clock.now();
      const expire = (): void => controller.abort(new Refusal(code, `no result within ${ms} ms`));
      const onAbort = (): void => finish(() => reject(controller.signal.reason));
      const cancelTimer = clock.after(ms, expire);
      const finish = (settle: () => void): void => {
        cancelTimer();
        controller.signal.removeEventListener('abort', onAbort);
        settle();
      };
      if (controller.signal.aborted) return onAbort();
      controller.signal.addEventListener('abort', onAbort);
      work(controller.signal).then((v) => {
        if (clock.now() - started >= ms) expire(); // rejects through onAbort
        finish(() => resolve(v));
      }, (e: unknown) => finish(() => reject(e)));
    });
  }

  async load(): Promise<ModelIdentity> {
    if (this.#state !== 'idle') throw new Refusal('WRONG_STATE', `cannot load while ${this.#state}`);
    const { backend } = this.#options;
    let info: ReturnType<Backend['info']>;
    try { info = structuredClone(backend.info()); } catch { throw new Refusal('RUNTIME_MISMATCH', 'the backend did not describe its runtime'); }
    const { runtime, endpoint, limits } = this.profile;
    if (info?.name !== runtime.name || info.version !== runtime.version || info.endpoint !== endpoint) throw new Refusal('RUNTIME_MISMATCH', 'the backend is not the runtime in the profile');
    this.#requireAuthority();

    this.#enter('loading');
    this.#loadAbort = new AbortController();
    try {
      const reported = await this.#bounded((signal) => this.#call(async () => structuredClone(await backend.load(this.profile, signal)), 'LOAD_FAILED'), limits.loadMs, 'LOAD_TIMEOUT', this.#loadAbort);
      if (!this.#is('loading')) throw new Refusal('UNLOADED', 'the gateway is unloading');
      if (!validate(IDENTITY_JSON_SCHEMA, reported).valid) throw new Refusal('IDENTITY_UNVERIFIED', 'the backend did not report a complete identity');
      const expected = this.profile.identity;
      const wrong = (Object.keys(expected) as (keyof ModelIdentity)[]).filter((k) => reported[k] !== expected[k]);
      if (wrong.length) throw new Refusal('IDENTITY_MISMATCH', wrong.map((k) => `${k} is not the one in the profile`));
      this.#identity = expected;
      this.#enter('ready');
      return expected;
    } catch (error) {
      await this.unload();
      throw error;
    } finally {
      this.#loadAbort = null;
    }
  }

  /** Throws if the grant does not let this model ask for one of these. A fixture grant is about no model, so it names none. */
  requireTools(tools: readonly string[]): void {
    const { grant } = this.#options, missing = grant instanceof NativeAdmission ? grant.ungranted(tools) : [];
    if (missing.length) throw new Refusal('TOOL_NOT_GRANTED', `the grant does not name ${missing.join(', ')}`);
  }

  async generate(input: GenerateInput): Promise<GenerateResult> {
    if (this.#state === 'generating') throw new Refusal('BUSY', 'one request at a time');
    if (this.#state !== 'ready') throw new Refusal('WRONG_STATE', `cannot generate while ${this.#state}`);
    const { limits, sampling, identity, runtime } = this.profile;
    const { backend, clock } = this.#options;
    // Read once: the caller still holds `input` and could change it while the request runs.
    const { prompt, signal: caller, onFirstText } = input;
    const maxOutputTokens = input.maxOutputTokens ?? limits.maxOutputTokens;
    const maxWallMs = input.maxWallMs ?? limits.maxWallMs;
    const { maxInputTokens } = input;
    const within = (n: number, max: number): boolean => Number.isSafeInteger(n) && n > 0 && n <= max;
    if (typeof prompt !== 'string' || !prompt.isWellFormed()) throw new Refusal('INVALID_REQUEST', 'the prompt must be well-formed text');
    if (caller !== undefined && !(caller instanceof AbortSignal)) throw new Refusal('INVALID_REQUEST', 'signal must be an AbortSignal');
    if ((maxInputTokens !== undefined && !within(maxInputTokens, Number.MAX_SAFE_INTEGER)) || !within(maxOutputTokens, limits.maxOutputTokens) || !within(maxWallMs, limits.maxWallMs)) throw new Refusal('BUDGET_REFUSED', 'a budget must be positive and within the profile');
    // A private copy: neither the caller nor the backend can change what is validated.
    let output: OutputSpec;
    let schema: Schema | null;
    let schemaDigest: string | null;
    try {
      output = freeze(JSON.parse(canonicalJson(input.output)) as OutputSpec);
      schema = outputSchema(output);
      if (schema) checkSchema(schema);
      schemaDigest = schema && digestJson(schema);
    } catch (error) {
      if (error instanceof Refusal) throw error;
      throw new Refusal('INVALID_REQUEST', error instanceof SchemaError ? `output schema: ${error.message}` : 'the output specification is not plain JSON');
    }
    if (output.kind === 'tool') this.requireTools(Object.keys(output.tools));
    // A grant can expire or be revoked while the model stays loaded.
    try { this.#requireAuthority(); } catch (error) { await this.unload(); throw error; }

    const request: GenerateRequest = { prompt, maxOutputTokens, seed: sampling.seed, temperature: 0, stop: sampling.stop, outputSchema: structuredClone(schema) };
    const started = clock.now();
    const startedAt = isoTime(clock);
    let outputText: string | null = null;
    let end: Extract<StreamEvent, { type: 'end' }> | null = null;
    const record = (outcome: string): RunRecord => ({
      schema: RUN_RECORD_SCHEMA, evidence: this.profile.format === 'fixture' ? 'synthetic' : 'model', run: ++this.#runs, profileDigest: this.profileDigest, productSha: PRODUCT_SHA, identity,
      runtime: { name: runtime.name, version: runtime.version }, seed: sampling.seed, startedAt, wallMs: clock.now() - started,
      budgets: { maxOutputTokens, maxWallMs }, promptDigest: sha256(prompt), promptBytes: Buffer.byteLength(prompt),
      outputSchemaDigest: schemaDigest, outputDigest: outputText === null ? null : sha256(outputText),
      outputBytes: outputText === null ? 0 : Buffer.byteLength(outputText), stopReason: end?.stopReason ?? null, usage: end?.usage ?? null, outcome,
    });

    this.#enter('generating');
    const controller = new AbortController();
    this.#runAbort = controller;
    const onCallerAbort = (): void => controller.abort(new Refusal('CANCELLED', 'the caller cancelled'));
    if (caller?.aborted) onCallerAbort();
    else caller?.addEventListener('abort', onCallerAbort);

    let iterator: AsyncIterator<StreamEvent> | null = null;
    try {
      await this.#bounded(async (signal) => {
        const inputTokens = await this.#call(() => backend.countTokens(prompt, signal), 'BACKEND_FAILED');
        if (!Number.isSafeInteger(inputTokens) || inputTokens < 0 || (inputTokens === 0 && prompt !== '')) throw new Refusal('PROTOCOL_ERROR', 'the backend returned an unusable token count');
        if (maxInputTokens !== undefined && inputTokens > maxInputTokens) throw new Refusal('INPUT_BUDGET_EXCEEDED', `${inputTokens} input tokens; the budget is ${maxInputTokens}`);
        if (inputTokens + maxOutputTokens > identity.contextTokens) throw new Refusal('CONTEXT_EXCEEDED', `${inputTokens} input and ${maxOutputTokens} output tokens exceed the ${identity.contextTokens} token context`);
        signal.throwIfAborted();
        this.#requireAuthority(); // counting took time, and the grant may have been revoked meanwhile
        if (this.#options.grant instanceof NativeAdmission) this.#options.grant.spend();
        const stream = await this.#call(async () => backend.generate(request, signal)[Symbol.asyncIterator](), 'BACKEND_FAILED');
        iterator = stream;
        // Room for several events per token. An endless run of empty ones must stop too.
        const maxEvents = 4 * maxOutputTokens + 16;
        let events = 0;
        let text = '';
        let bytes = 0;
        for (;;) {
          signal.throwIfAborted();
          if (clock.now() - started >= maxWallMs) throw new Refusal('WALL_BUDGET_EXCEEDED', `no result within ${maxWallMs} ms`);
          // A plain copy, so that what was checked is what is used and recorded.
          const step = await this.#call(async () => structuredClone(await stream.next()), 'BACKEND_FAILED');
          signal.throwIfAborted();
          if (step === null || typeof step !== 'object') throw new Refusal('PROTOCOL_ERROR', 'the backend stream is not an iterator');
          if (step.done) break;
          if (++events > maxEvents) throw new Refusal('PROTOCOL_ERROR', `more than ${maxEvents} events`);
          if (end) throw new Refusal('LATE_CHUNK', 'the backend sent data after the end event');
          if (!validate(EVENT_SCHEMA, step.value).valid) throw new Refusal('PROTOCOL_ERROR', 'the backend sent a malformed event');
          if (step.value.type === 'end') { end = step.value; continue; }
          if (bytes === 0 && step.value.text !== '') try { onFirstText?.(); } catch { /* the caller's own problem */ }
          bytes += Buffer.byteLength(step.value.text);
          if (bytes > limits.maxResponseBytes) throw new Refusal('RESPONSE_TOO_LARGE', `the output is over ${limits.maxResponseBytes} bytes`);
          text += step.value.text;
        }
        if (!end) throw new Refusal('PROTOCOL_ERROR', 'the stream stopped without an end event');
        const { usage } = end as Extract<StreamEvent, { type: 'end' }>;
        if (usage.outputTokens > maxOutputTokens) throw new Refusal('TOKEN_BUDGET_EXCEEDED', `${usage.outputTokens} output tokens; the budget is ${maxOutputTokens}`);
        if (usage.outputTokens === 0 && text !== '') throw new Refusal('PROTOCOL_ERROR', 'the backend reported no tokens for a non-empty output');
        if (usage.inputTokens === 0 && prompt !== '') throw new Refusal('PROTOCOL_ERROR', 'the backend reported no tokens for a non-empty prompt');
        if (sampling.stop.some((s) => text.includes(s))) throw new Refusal('PROTOCOL_ERROR', 'the backend ran past a stop string');
        if (usage.inputTokens + usage.outputTokens > identity.contextTokens) throw new Refusal('CONTEXT_EXCEEDED', 'the reported usage is over the context limit');
        outputText = text;
      }, maxWallMs, 'WALL_BUDGET_EXCEEDED', controller);

      const { stopReason } = end as unknown as Extract<StreamEvent, { type: 'end' }>;
      if (stopReason === 'length' && output.kind !== 'text') throw new Refusal('OUTPUT_TRUNCATED', 'a structured output was cut off by the token budget');
      const parsed = parseOutput(output, outputText as unknown as string);
      if (clock.now() - started >= maxWallMs) throw new Refusal('WALL_BUDGET_EXCEEDED', `no result within ${maxWallMs} ms`);
      controller.signal.throwIfAborted(); // cancelled after the last event
      const withheld = this.withheld(); // it took time to answer, and the grant may have ended meanwhile
      if (withheld) throw new Refusal(withheld, 'the permission ended before the answer was given out');
      const done = record('OK');
      if (this.#is('generating')) this.#enter('ready');
      return { ok: true, output: parsed, stopReason, record: done };
    } catch (error) {
      if (!(error instanceof Refusal)) { await this.unload(); throw error; } // a bug here, not an answer
      const refusal = error;
      const done = record(refusal.code);
      if (!controller.signal.aborted) controller.abort(refusal);
      const stopped = await this.#stop(iterator);
      // unload() may already have moved on while the stream was stopping.
      if (this.#is('generating')) {
        const chosen = refusal.code === 'CANCELLED' || (this.shared && refusal.code === 'WALL_BUDGET_EXCEEDED' && maxWallMs < limits.maxWallMs);
        if (stopped && (chosen || RECOVERABLE.has(refusal.code))) this.#enter('ready');
        else await this.unload();
      }
      return { ok: false, code: refusal.code, problems: refusal.problems, record: done };
    } finally {
      caller?.removeEventListener('abort', onCallerAbort);
      this.#runAbort = null;
    }
  }

  /** Asks the stream to end. Whether every backend call stopped within the grace period. */
  #stop(iterator: AsyncIterator<StreamEvent> | null): Promise<boolean> {
    if (iterator) this.#call(async () => iterator.return?.(), 'BACKEND_FAILED').catch(() => {});
    return this.#drain();
  }

  /** Stops the current request, if any. The request itself resolves with CANCELLED. */
  cancel(): boolean {
    if (this.#state !== 'generating' || !this.#runAbort) return false;
    this.#runAbort.abort(new Refusal('CANCELLED', 'the operator cancelled'));
    return true;
  }

  /** Safe to call at any time and more than once. Never throws: read `state` for the result. */
  unload(): Promise<void> {
    this.#closing ??= this.#unload();
    return this.#closing;
  }

  async #unload(): Promise<void> {
    if (this.#state === 'idle') return this.#enter('closed');
    this.#enter('unloading');
    const gone = new Refusal('UNLOADED', 'the gateway is unloading');
    this.#loadAbort?.abort(gone);
    this.#runAbort?.abort(gone);
    this.#identity = null;
    // A load that is still running could finish after the unload and undo it, so
    // no answer to that unload can count as a release.
    const settled = await this.#drain();
    let released = false;
    try {
      const answer = await this.#bounded((signal) => this.#call(() => this.#options.backend.unload(signal), 'UNLOAD_FAILED'), this.profile.limits.unloadMs, 'UNLOAD_TIMEOUT');
      released = answer?.released === true;
    } catch { /* not released */ }
    const idle = await this.#drain();
    this.#enter(settled && released && idle ? 'closed' : 'quarantined');
  }
}
