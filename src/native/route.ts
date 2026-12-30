// Which path answers a read-only question: the present TypeScript one or a
// native process. Each capability moves on its own. The present path is always
// there, so going back needs no deployment. One difference, or three failures in
// a row, switches the native path off until a person looks at it. Without a signed
// decision and a store for trips (./eligibility.ts) nothing answers natively.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { digestJson, HEX64 } from '../core/digest.ts';
import { validate } from '../core/json-schema.ts';
import { Refusal } from '../core/refusal.ts';
import type { Denial, Reason, SignedReset, StageCheck, TripStore } from './eligibility.ts';
import type { Tensor } from './frame.ts';
import type { Capability } from './protocol.ts';
import { type Ask, NativeWorker, type Reply, type WorkerSpec } from './worker.ts';

export const STAGES = ['off', 'shadow', 'canary', 'active'] as const;
export type Stage = (typeof STAGES)[number];
export interface Approval {
  /** A person, by the name the owner uses for them. */
  readonly by: string;
  readonly at: string;
  /** The program and the measurement that this person looked at. */
  readonly programSha256: string;
  readonly receiptSha256: string;
  /** Percent of the projects in the canary. */
  readonly percent: number;
}
export interface Setting { readonly capability: string; readonly version: number; readonly stage: Stage; readonly approval: Approval | null; readonly blockedBy: string | null }

const closed = (properties: Record<string, unknown>) => ({ type: 'object', additionalProperties: false, required: Object.keys(properties), properties });
const text = { type: 'string', minLength: 1, maxLength: 400 }, hex = { type: 'string', pattern: HEX64.source }, orNull = (s: unknown) => ({ oneOf: [{ type: 'null' }, s] });
const SCHEMA = closed({ schema: { const: 'scenographist-model.native-stages/v1' }, about: text, operations: { type: 'array', maxItems: 100, items: closed({
  capability: text, version: { type: 'integer', minimum: 1, maximum: 1000 }, stage: { enum: [...STAGES] }, blockedBy: orNull(text),
  approval: orNull(closed({ by: text, at: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' }, programSha256: hex, receiptSha256: hex, percent: { type: 'integer', minimum: 1, maximum: 100 } })),
}) } });

export function readStages(value: unknown): readonly Setting[] {
  const problem = validate(SCHEMA, value).errors[0];
  if (problem) throw new Refusal('STAGES_INVALID', `${problem.path}: ${problem.message}`);
  const { operations } = value as { operations: readonly Setting[] };
  if (new Set(operations.map((o) => o.capability)).size !== operations.length) throw new Refusal('STAGES_INVALID', 'a capability is there twice');
  for (const o of operations) {
    if (o.stage !== 'canary' && o.stage !== 'active') continue;
    if (o.blockedBy) throw new Refusal('STAGE_BLOCKED', `${o.capability}: ${o.blockedBy}`);
    if (!o.approval) throw new Refusal('STAGE_UNAPPROVED', `${o.capability}: nobody approved ${o.stage}`);
    if (o.stage === 'active' && o.approval.percent !== 100) throw new Refusal('STAGE_UNAPPROVED', `${o.capability}: approved for a part only`);
  }
  return operations;
}

/** One question with two ways to an answer. The present one decides what is right as long as both run. */
export interface Operation<I, O> {
  readonly capability: Capability;
  /** Compared and never shown: `canary` and `active` are `shadow`, whoever approved them. */
  readonly shadowOnly?: true;
  /** The scene that the question is about, as it is now, where the native program has to check that. */
  scene?(input: I): Ask['scene'];
  /** Throws for an input that the present path refuses. Runs before a native answer may count, so both paths refuse the same. */
  check(input: I): void;
  present(input: I): O;
  tensors(input: I): readonly Tensor[];
  /** Throws unless the answer has exactly the right form and can belong to this input. */
  read(reply: Reply, input: I): O;
  /** What a refusal of the native program means, where it is an answer. Null, or no such function: the program failed. */
  refused?(code: string, input: I): O | null;
  same(present: O, native: O): boolean;
}
/** Who asks. A canary takes whole projects, so nobody sees two paths in turn. */
export interface Caller { readonly accountId: string; readonly projectId: string | null }
export interface Entry {
  readonly capability: string;
  readonly stage: Stage;
  readonly programSha256: string;
  readonly answeredBy: 'present' | 'native';
  readonly outcome: 'same' | 'different' | 'failed' | 'skipped' | 'not compared';
  readonly code: string | null;
  readonly presentMs: number | null;
  readonly nativeMs: number | null;
}
export interface RouteOptions {
  readonly settings: readonly Setting[];
  readonly spec: WorkerSpec;
  /** SHA-256 of the program file. An approval names one. Each start reads the file again, and another file does not start. */
  readonly programSha256: string;
  /** The digest of the file at this path. A program of several files gives the digest of all of them, and tests give their own. */
  readonly digestOf?: (path: string) => string;
  readonly log: (entry: Entry) => void;
  readonly budget?: Request['budget'];
  /** Without both, `canary` and `active` are only `shadow`. Whoever opened the store closes it, after this route. */
  readonly eligibility?: StageCheck;
  readonly trips?: TripStore;
  readonly start?: (spec: WorkerSpec) => Promise<NativeWorker>;
}
type Request = Ask;
interface Asked { readonly tensors: readonly Tensor[]; readonly scene: Ask['scene'] }
type Native<O> = { readonly value: O; readonly ms: number } | { readonly code: string };
/** What the caller got from the present path although nothing was wrong with the native one. */
const SKIPPED = ['BUSY', 'SWITCHED_OFF', 'NO_LONGER_APPROVED', 'TRIP_STORE_DOWN'];
const NOTHING = '0'.repeat(64), FAILURES = 3, QUEUE = 8, BUDGET = { maxWallMs: 5000, maxMemoryBytes: 2 ** 30, maxOutputBytes: 2 ** 26 };
const inCanary = (o: Setting, c: Caller): boolean => createHash('sha256').update(`${o.capability}\0${c.accountId}\0${c.projectId ?? ''}`).digest().readUInt32BE(0) % 100 < (o.approval?.percent ?? 0);

export class NativeRoute {
  readonly #o: RouteOptions;
  readonly #off = new Map<string, string>();
  readonly #failures = new Map<string, number>();
  /** How often it was switched off. An answer from before a trip stays out, also after a reset. */
  readonly #turns = new Map<string, number>();
  readonly #shadows = new Set<Promise<void>>();
  #worker: Promise<NativeWorker> | null = null;
  #last: Promise<void> = Promise.resolve();
  #busy = false;
  #closed = false;

  constructor(options: RouteOptions) { this.#o = options; }

  /** Why the native path of a capability was switched off here, or null. */
  tripped(capability: string): string | null { return this.#off.get(capability) ?? this.#o.trips?.get(capability)?.reason ?? null; }
  /** The first step of going back: at once, for one capability, without a new process or program. True when it will also hold after a restart. */
  async switchOff(capability: string, why: string, reason: Reason = 'switched-off'): Promise<boolean> {
    if (!this.#off.has(capability)) { this.#off.set(capability, why); this.#turns.set(capability, (this.#turns.get(capability) ?? 0) + 1); }
    const { trips, programSha256 } = this.#o;
    try { await trips?.trip(capability, reason, programSha256); } catch { return false; }
    return trips?.durable ?? false;
  }
  /** Ends one trip, if somebody signed exactly that. Nothing else does, and no newer program. */
  async reset(signed: SignedReset): Promise<void> {
    const { trips, eligibility } = this.#o;
    if (!trips || !eligibility) throw new Refusal('RESET_REFUSED', 'nothing here can check a reset');
    await trips.reset(signed, eligibility);
    this.#off.delete(signed.document.capability);
    this.#failures.delete(signed.document.capability);
  }
  /** What a capability may do now, and why it may not do more. For a person; nothing is changed. */
  standing(capability: Capability): { readonly stage: Stage; readonly why: readonly Denial[] } { const { stage, why } = this.#stage(capability); return { stage, why }; }

  #stage(capability: Capability): { stage: Stage; setting: Setting | null; why: readonly Denial[] } {
    const setting = this.#o.settings.find((s) => s.capability === capability.name && s.version === capability.version) ?? null;
    const at = (stage: Stage, code?: string, reason = ''): { stage: Stage; setting: Setting | null; why: readonly Denial[] } => ({ stage, setting, why: code ? [{ code, reason }] : [] });
    if (!setting) return at('off', 'NOT_LISTED', 'the stages file does not name it');
    if (this.#closed) return at('off', 'CLOSED', 'the route was closed');
    const off = this.tripped(capability.name);
    if (off !== null) return at('off', 'TRIPPED', off);
    if (setting.stage !== 'canary' && setting.stage !== 'active') return at(setting.stage);
    if (setting.blockedBy || !setting.approval) return at('shadow', setting.blockedBy ? 'STAGE_BLOCKED' : 'STAGE_UNAPPROVED', setting.blockedBy ?? 'nobody approved it');
    // Approved was one program. Another one may only run next to the present path.
    const { eligibility, trips, programSha256, spec } = this.#o;
    if (setting.approval.programSha256 !== programSha256) return at('shadow', 'PROGRAM_CHANGED', 'another program is installed');
    if (!eligibility) return at('shadow', 'DECISION_MISSING', 'nothing here can check a decision');
    if (!trips || trips.broken || (!trips.durable && eligibility.environment !== 'fixture')) return at('shadow', 'TRIP_STORE_DOWN', 'a trip would be forgotten');
    const why = eligibility.denials(setting, { sha256: programSha256, name: spec.runtime.name, version: spec.runtime.version });
    return why.length ? { stage: 'shadow', setting, why } : at(setting.stage);
  }

  /** The caller may change `input` as soon as this has returned its promise in `shadow`, and otherwise only after the answer. */
  async ask<I, O>(op: Operation<I, O>, input: I, caller: Caller, signal?: AbortSignal): Promise<O> {
    signal?.throwIfAborted();
    const found = this.#stage(op.capability), { setting } = found, stage: Stage = op.shadowOnly && found.stage !== 'off' ? 'shadow' : found.stage, native = stage === 'active' || (stage === 'canary' && setting !== null && inCanary(setting, caller)), { name } = op.capability;
    const entry = { capability: name, stage, programSha256: this.#o.programSha256 };
    const present = (): { value: O; presentMs: number } => {
      const from = performance.now();
      try { return { value: op.present(input), presentMs: performance.now() - from }; } catch (error) {
        // Without this line a mesh that is too large for the present path would look as if nobody had asked.
        if (stage !== 'off') this.#log({ ...entry, answeredBy: 'present', outcome: 'skipped', code: 'PRESENT_REFUSED', presentMs: null, nativeMs: null });
        throw error;
      }
    };
    if (!native) {
      const { value, presentMs } = present();
      if (stage === 'shadow') this.#shadow(op, input, caller, value, { ...entry, answeredBy: 'present', presentMs });
      return value;
    }
    op.check(input);
    // In a canary the present answer comes first, so a change of the input in between cannot look like a difference.
    const first = stage === 'canary' ? present() : null;
    const turn = this.#turns.get(name), answer = await orAborted((async (): Promise<Native<O>> => {
      try { await this.#o.trips!.serve(name, this.#o.programSha256); } catch { return { code: 'TRIP_STORE_DOWN' }; }
      return this.#native(op, input, caller, () => ({ tensors: op.tensors(input), scene: op.scene?.(input) ?? null }), signal);
    })(), signal);
    // What was switched off, revoked or reset meanwhile holds at once, also for an answer that was already on its way.
    const code = this.#turns.get(name) !== turn || this.tripped(name) !== null ? 'SWITCHED_OFF' : this.#stage(op.capability).stage !== stage && !this.#closed ? 'NO_LONGER_APPROVED' : null;
    const late: Native<O> = code && 'value' in answer ? { code } : answer;
    if (stage === 'active' && 'value' in late) { this.#log({ ...entry, answeredBy: 'native', outcome: 'not compared', code: null, presentMs: null, nativeMs: late.ms }); return late.value; }
    const { value, presentMs } = first ?? present();
    return await this.#compare(op, value, late, { ...entry, answeredBy: 'native', presentMs }) ? (late as { value: O }).value : value;
  }

  /** The answer does not wait for this, and nothing that happens here reaches the caller. */
  #shadow<I, O>(op: Operation<I, O>, input: I, caller: Caller, value: O, entry: Omit<Entry, 'outcome' | 'code' | 'nativeMs'>): void {
    // Comparisons run one after the other, so that no capability is always the one left out.
    const before = this.#last, full = this.#shadows.size >= QUEUE;
    let copy: Asked | null = null;
    // Copied now: the caller may change its input while this waits.
    if (!full) try { copy = { tensors: op.tensors(input).map((t) => ({ ...t, data: t.data.slice() })), scene: op.scene?.(input) ?? null }; } catch { /* counted as a failure below */ }
    const run = async (): Promise<Native<O>> => {
      if (full) return { code: 'BUSY' };
      await before;
      if (this.#closed || this.#off.has(op.capability.name)) return { code: 'SWITCHED_OFF' };
      return this.#native(op, input, caller, () => { if (!copy) throw new Error('the input cannot be written'); return copy; });
    };
    const shadow = run().then((n) => this.#compare(op, value, n, entry)).then(() => undefined).catch(() => undefined);
    this.#shadows.add(shadow);
    if (!full) this.#last = shadow;
    void shadow.finally(() => this.#shadows.delete(shadow));
  }

  /** Waits for the comparisons that still run. */
  async idle(): Promise<void> { while (this.#shadows.size) await Promise.all(this.#shadows); }
  /** Ends the process. Comparisons that wait are left out, and a live question gets the present answer. */
  async close(): Promise<void> {
    this.#closed = true;
    await this.idle();
    await (await this.#worker?.catch(() => null))?.close();
  }

  /** A log that breaks may not change an answer. */
  #log(entry: Entry): void { try { this.#o.log(entry); } catch { /* the answer is worth more */ } }

  async #compare<O>(op: Pick<Operation<never, O>, 'capability' | 'same'>, present: O, native: Native<O>, entry: Omit<Entry, 'outcome' | 'code' | 'nativeMs'>): Promise<boolean> {
    if ('code' in native) { this.#log({ ...entry, answeredBy: 'present', outcome: SKIPPED.includes(native.code) ? 'skipped' : 'failed', code: native.code, nativeMs: null }); return false; }
    let same = false;
    try { same = op.same(present, native.value); } catch { /* what cannot be compared is different */ }
    // Written down first: whoever reads that the present path took over can rely on it staying so.
    const kept = same || await this.switchOff(op.capability.name, 'its answer differed from the present path', 'different') || !this.#o.trips?.durable;
    this.#log({ ...entry, answeredBy: same ? entry.answeredBy : 'present', outcome: same ? 'same' : 'different', code: kept ? null : 'TRIP_NOT_RECORDED', nativeMs: native.ms });
    return same;
  }

  #native<I, O>(op: Operation<I, O>, input: I, caller: Caller, asked: () => Asked, signal?: AbortSignal): Promise<Native<O>> {
    // One process, one question. Whoever comes second takes the present path instead of waiting.
    if (this.#busy) return Promise.resolve({ code: 'BUSY' });
    this.#busy = true;
    return this.#asked(op, input, caller, asked, signal).finally(() => { this.#busy = false; });
  }
  async #asked<I, O>(op: Operation<I, O>, input: I, caller: Caller, asked: () => Asked, signal?: AbortSignal): Promise<Native<O>> {
    const { name } = op.capability, from = performance.now();
    try {
      const { tensors: data, scene } = asked(), worker = await this.#running(), schemaId = `${name}.v${op.capability.version}`;
      const reply = await worker.ask({
        caller: { accountId: caller.accountId, projectId: caller.projectId }, scene, capability: op.capability, profile: { id: 'kernel', revision: '1', sha256: NOTHING }, budget: this.#o.budget ?? BUDGET,
        input: { schemaId, schemaSha256: NOTHING, text: '{}' }, output: { schemaId, schemaSha256: NOTHING }, tensors: data, ...(signal ? { signal } : {}),
      });
      const { status, error } = reply.response, said = status === 'refused' && error ? op.refused?.(error.code, input) ?? null : null;
      if (status !== 'completed' && said === null) return this.#failed(name, error?.code ?? 'FAILED', signal);
      const value = said ?? op.read(reply, input);
      this.#failures.delete(name);
      return { value, ms: performance.now() - from };
    } catch (error) {
      return this.#failed(name, error instanceof Refusal ? error.code : 'UNREADABLE', signal);
    }
  }
  async #failed(name: string, code: string, signal?: AbortSignal): Promise<{ code: string }> {
    // Whoever stopped waiting says nothing about the process. A process that stops on its own does.
    if (signal?.aborted || this.#closed) return { code };
    const n = (this.#failures.get(name) ?? 0) + 1;
    this.#failures.set(name, n);
    if (n >= FAILURES) await this.switchOff(name, `${n} failures in a row, the last one ${code}`, 'failures');
    return { code };
  }
  async #running(): Promise<NativeWorker> {
    const old = await this.#worker?.catch(() => null);
    if (old && !old.problem) return old;
    await old?.close();
    if (this.#closed) throw new Refusal('ROUTE_CLOSED', 'the route was closed');
    const { spec, programSha256, digestOf = fileSha256 } = this.#o;
    // Somebody may have put another program in its place since the last start. Nobody approved or compared that one.
    if (digestOf(spec.command) !== programSha256) throw new Refusal('PROGRAM_CHANGED', 'the file is not the program that was named');
    this.#worker = (this.#o.start ?? NativeWorker.start)(spec);
    return this.#worker;
  }
}
const fileSha256 = (path: string): string => { try { return createHash('sha256').update(readFileSync(path)).digest('hex'); } catch { throw new Refusal('WORKER_NOT_STARTED', 'the program cannot be read'); } };
/** Whoever cancels does not wait for a process that starts, ends or is slow to stop. */
function orAborted<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work;
  return new Promise((resolve, reject) => {
    const stop = (): void => reject(signal.reason as Error);
    if (signal.aborted) { stop(); return; }
    signal.addEventListener('abort', stop, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop)).catch(() => undefined);
  });
}
export const stagesDigest = (value: unknown): string => digestJson(readStages(value));
