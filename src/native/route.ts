// Which path answers a read-only question: the present TypeScript one or a
// native process. Each capability moves on its own. The present path is always
// there, so going back needs no deployment. One difference, or three failures in
// a row, switches the native path off until a person looks at it.
import { createHash } from 'node:crypto';
import { digestJson, HEX64 } from '../core/digest.ts';
import { validate } from '../core/json-schema.ts';
import { Refusal } from '../core/refusal.ts';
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
  present(input: I): O;
  tensors(input: I): readonly Tensor[];
  read(reply: Reply): O;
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
  /** SHA-256 of the program file, computed by whoever starts it. An approval names one. */
  readonly programSha256: string;
  readonly log: (entry: Entry) => void;
  readonly budget?: Request['budget'];
  readonly start?: (spec: WorkerSpec) => Promise<NativeWorker>;
}
type Request = Ask;
type Native<O> = { readonly value: O; readonly ms: number } | { readonly code: string };
const NOTHING = '0'.repeat(64), FAILURES = 3, QUEUE = 8, BUDGET = { maxWallMs: 5000, maxMemoryBytes: 2 ** 30, maxOutputBytes: 2 ** 26 };
const inCanary = (o: Setting, c: Caller): boolean => createHash('sha256').update(`${o.capability}\0${c.accountId}\0${c.projectId ?? ''}`).digest().readUInt32BE(0) % 100 < (o.approval?.percent ?? 0);

export class NativeRoute {
  readonly #o: RouteOptions;
  readonly #off = new Map<string, string>();
  readonly #failures = new Map<string, number>();
  readonly #shadows = new Set<Promise<void>>();
  #worker: Promise<NativeWorker> | null = null;
  #last: Promise<void> = Promise.resolve();
  #busy = false;
  #closed = false;

  constructor(options: RouteOptions) { this.#o = options; }

  /** Why the native path of a capability was switched off here, or null. */
  tripped(capability: string): string | null { return this.#off.get(capability) ?? null; }
  /** The first step of going back: at once, for one capability, without a new process or program. */
  switchOff(capability: string, why: string): void { this.#off.set(capability, why); }

  #stage(capability: Capability): { stage: Stage; setting: Setting | null } {
    const setting = this.#o.settings.find((s) => s.capability === capability.name && s.version === capability.version) ?? null;
    if (!setting || this.#closed || this.#off.has(capability.name)) return { stage: 'off', setting };
    // Approved was one program. Another one may only run next to the present path.
    if ((setting.stage === 'canary' || setting.stage === 'active') && setting.approval?.programSha256 !== this.#o.programSha256) return { stage: 'shadow', setting };
    return { stage: setting.stage, setting };
  }

  async ask<I, O>(op: Operation<I, O>, input: I, caller: Caller, signal?: AbortSignal): Promise<O> {
    signal?.throwIfAborted();
    const { stage, setting } = this.#stage(op.capability), native = stage === 'active' || (stage === 'canary' && setting !== null && inCanary(setting, caller));
    const entry = { capability: op.capability.name, stage, programSha256: this.#o.programSha256 };
    const present = (): { value: O; presentMs: number } => { const from = performance.now(); return { value: op.present(input), presentMs: performance.now() - from }; };
    if (!native) {
      const { value, presentMs } = present();
      if (stage === 'shadow') {
        // The answer does not wait for this, and nothing that happens here reaches the caller.
        // Comparisons run one after the other, so that no capability is always the one left out.
        const before = this.#last, full = this.#shadows.size >= QUEUE;
        const run = async (): Promise<Native<O>> => { if (full) return { code: 'BUSY' }; await before; return this.#off.has(op.capability.name) ? { code: 'SWITCHED_OFF' } : this.#native(op, input, caller); };
        const shadow = run().then((n) => { this.#compare(op, value, n, { ...entry, answeredBy: 'present', presentMs }); }).catch(() => undefined);
        this.#shadows.add(shadow);
        if (!full) this.#last = shadow;
        void shadow.finally(() => this.#shadows.delete(shadow));
      }
      return value;
    }
    const answer = await this.#native(op, input, caller, signal);
    signal?.throwIfAborted();
    if (stage === 'active' && 'value' in answer) { this.#o.log({ ...entry, answeredBy: 'native', outcome: 'not compared', code: null, presentMs: null, nativeMs: answer.ms }); return answer.value; }
    const { value, presentMs } = present();
    return this.#compare(op, value, answer, { ...entry, answeredBy: 'native', presentMs }) ? (answer as { value: O }).value : value;
  }

  /** Waits for the comparisons that still run. */
  async idle(): Promise<void> { while (this.#shadows.size) await Promise.all(this.#shadows); }
  async close(): Promise<void> {
    this.#closed = true;
    await this.idle();
    await (await this.#worker?.catch(() => null))?.close();
  }

  #compare<O>(op: Operation<never, O> | Operation<unknown, O>, present: O, native: Native<O>, entry: Omit<Entry, 'outcome' | 'code' | 'nativeMs'>): boolean {
    if ('code' in native) { this.#o.log({ ...entry, answeredBy: 'present', outcome: ['BUSY', 'SWITCHED_OFF'].includes(native.code) ? 'skipped' : 'failed', code: native.code, nativeMs: null }); return false; }
    const same = op.same(present, native.value);
    if (!same) this.switchOff(op.capability.name, 'its answer differed from the present path');
    this.#o.log({ ...entry, answeredBy: same ? entry.answeredBy : 'present', outcome: same ? 'same' : 'different', code: null, nativeMs: native.ms });
    return same;
  }

  async #native<I, O>(op: Operation<I, O>, input: I, caller: Caller, signal?: AbortSignal): Promise<Native<O>> {
    // One process, one question. Whoever comes second takes the present path instead of waiting.
    if (this.#busy) return { code: 'BUSY' };
    this.#busy = true;
    const { name } = op.capability, from = performance.now();
    try {
      const worker = await this.#running(), tensors = op.tensors(input), schemaId = `${name}.v${op.capability.version}`;
      const reply = await worker.ask({
        caller: { accountId: caller.accountId, projectId: caller.projectId }, scene: null, capability: op.capability, profile: { id: 'kernel', revision: '1', sha256: NOTHING }, budget: this.#o.budget ?? BUDGET,
        input: { schemaId, schemaSha256: NOTHING, text: '{}' }, output: { schemaId, schemaSha256: NOTHING }, tensors, ...(signal ? { signal } : {}),
      });
      if (reply.response.status !== 'completed') return this.#failed(name, reply.response.error?.code ?? 'FAILED');
      const value = op.read(reply);
      this.#failures.delete(name);
      return { value, ms: performance.now() - from };
    } catch (error) {
      return this.#failed(name, error instanceof Refusal ? error.code : 'UNREADABLE');
    } finally { this.#busy = false; }
  }
  #failed(name: string, code: string): { code: string } {
    if (code === 'CANCELLED') return { code };
    const n = (this.#failures.get(name) ?? 0) + 1;
    this.#failures.set(name, n);
    if (n >= FAILURES) this.switchOff(name, `${n} failures in a row, the last one ${code}`);
    return { code };
  }
  async #running(): Promise<NativeWorker> {
    const old = await this.#worker?.catch(() => null);
    if (old && !old.problem) return old;
    await old?.close();
    this.#worker = (this.#o.start ?? NativeWorker.start)(this.#o.spec);
    return this.#worker;
  }
}
export const stagesDigest = (value: unknown): string => digestJson(readStages(value));
