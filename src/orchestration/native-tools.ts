import { z } from 'zod';
import type { Clock } from '../core/clock.ts';
import { Refusal } from '../core/refusal.ts';
import { deepFreeze, HEX40, HEX64, recordDigest } from '../policy/index.ts';
import type { Tool } from './functions.ts';

export const TOOL_RECEIPT = 'sceno.model.native-tool-receipt/v1';

const path = z.string().min(1).max(512).refine((p) => !p.startsWith('/') && p.split('/').every((x) => x && x !== '.' && x !== '..'));
const name = z.string().min(1).max(200), count = z.number().int().nonnegative(), whole = z.number().finite();
const place = z.strictObject({ path, line: z.number().int().positive(), kind: z.string().max(40) });
const lines = z.tuple([z.number().int().positive(), z.number().int().positive()]);
const xyz = z.tuple([whole, whole, whole]), ids = z.array(name).max(5_000);
const FACT = z.discriminatedUnion('is', [
  z.strictObject({ is: z.literal('refused'), code: z.string().max(40), detail: z.string().max(300) }), z.strictObject({ is: z.literal('transform'), linear: z.tuple([xyz, xyz, xyz]), origin: xyz }),
  z.strictObject({ is: z.literal('box'), min: xyz, max: xyz }), z.strictObject({ is: z.literal('objects'), ids }), z.strictObject({ is: z.literal('metres'), metres: whole }), z.strictObject({ is: z.literal('contact'), overlapping: z.boolean() }),
  z.strictObject({ is: z.literal('relation'), boxes: z.enum(['disjoint', 'touching', 'overlapping']), offset: xyz }),
  z.strictObject({ is: z.literal('lights'), lights: z.array(z.strictObject({ id: name, inside: z.union([z.boolean(), z.literal('undecided')]), degrees: whole.nullable() })).max(5_000) }),
  z.strictObject({ is: z.literal('cues'), cues: z.array(z.strictObject({ id: name, tick: whole.nullable() })).max(5_000) }),
]);
const QUESTION = z.strictObject({ ask: z.enum(['world', 'local', 'relative', 'bounds', 'ancestors', 'children', 'centre-distance', 'clear-gap', 'relation', 'lit-by', 'cues']), of: name, to: name.optional() });

export interface NativeTool {
  readonly id: string;
  /** Permission of the function behind the specialist. The supervisor grants it or does not. A kernel that only computes on what it is given needs no more than reading. */
  readonly needs: Tool;
  /** Null: any specialist. */
  readonly specialists: readonly string[] | null;
  readonly input: z.ZodType;
  readonly output: z.ZodType;
  /** What a result shows, in words that a plan may repeat, and nothing beyond it. */
  readonly establishes: string;
  /** Only a tool that measures the running thing may stand as a `receipt` for a route. Reading code never does. */
  readonly measures: boolean;
  /** Issue that owns the program. */
  readonly issue: number;
  /** Why it can't be called today, or null. */
  readonly absent: string | null;
}
const tool = (t: Omit<NativeTool, 'measures' | 'absent'> & Partial<NativeTool>): NativeTool => Object.freeze({ measures: false, absent: null, ...t, specialists: t.specialists && Object.freeze([...t.specialists]) });
const absent = (id: string, issue: number, specialists: readonly string[], why: string): NativeTool => tool({ id, needs: 'run_tests', specialists, input: z.never(), output: z.never(), establishes: 'nothing yet', issue, absent: why });

/**
 * Every native tool an engineering agent can name (#245). The list is closed:
 * an agent can't bring a program, a path to one, or arguments for one. All of
 * them read. A change is still a patch that `Engineering` tests and a person takes.
 */
export const NATIVE_TOOLS: readonly NativeTool[] = Object.freeze([
  tool({
    id: 'code.references', issue: 228, needs: 'search_repo', specialists: null, input: z.strictObject({ name, path: path.optional() }),
    output: z.strictObject({ symbols: z.array(z.strictObject({ name, kind: z.string().max(40), language: z.string().max(40), path, lines, partial: z.boolean(), dropped: z.boolean().nullable(), renamedTo: z.string().max(1_000).nullable() })).max(50), moreSymbols: z.boolean(), references: z.array(place).max(500), moreReferences: z.boolean(), complete: z.literal(false) }),
    establishes: 'where a name is declared, and lines that mention it. A line that is not listed may still use it',
  }),
  tool({
    id: 'code.search', issue: 240, needs: 'search_repo', specialists: null, input: z.strictObject({ text: z.string().min(1).max(1_000) }),
    output: z.strictObject({ support: z.enum(['sufficient', 'weak']), hits: z.array(z.strictObject({ path, lines: lines.nullable() })).max(20) }),
    establishes: 'places to read first. The search has not met its own rule (#240), so it proves nothing',
  }),
  tool({
    id: 'python.source-check', issue: 245, needs: 'read_repo', specialists: ['python-ml', 'security'], input: z.strictObject({ path: path.refine((p) => p.endsWith('.py')) }),
    output: z.strictObject({ parsed: z.boolean(), reason: z.string().max(40).nullable(), line: count.nullable(), functions: count, findings: z.array(z.strictObject({ line: count, rule: z.string().max(40) })).max(200), more: count, python: z.string().max(20) }),
    establishes: 'that the file parses, and lines with a pattern that needs a look. None listed is no proof of safety',
  }),
  tool({
    id: 'mesh.solid', issue: 221, needs: 'read_repo', specialists: ['computational-geometry', 'cad-bim', 'native-integration'],
    input: z.strictObject({ positions: z.array(whole).min(9).max(300_000).refine((a) => a.length % 3 === 0), triangles: z.array(count).min(3).max(300_000).refine((a) => a.length % 3 === 0) }),
    output: z.strictObject({ solid: z.boolean(), defect: z.string().max(60).nullable(), watertight: z.boolean(), faces: count, boundaryEdges: count, volume: z.strictObject({ cubicMetres: whole, error: whole }).nullable() }),
    establishes: 'whether this mesh closes a volume, computed exactly for these numbers. It says nothing about the code that made them',
  }),
  tool({
    id: 'scene.ask', issue: 224, needs: 'read_repo', specialists: ['computational-geometry', 'spatial-scene', 'cad-bim', 'graphics-rendering', 'audio-temporal'],
    input: z.strictObject({ questions: z.array(QUESTION).min(1).max(100) }),
    output: z.strictObject({ answers: z.array(z.strictObject({ fact: FACT, witnesses: ids, complete: z.boolean() })).max(100) }),
    establishes: 'facts about boxes, frames, light and cues in one revision of one fixture scene, with their witnesses',
  }),
  absent('gpu.ray-boxes', 237, ['webgl-gpu'], 'it needs a graphics card, and none has been admitted'),
  absent('render.still', 239, ['graphics-rendering'], 'it needs Blender with Cycles, which is not installed or approved here'),
  absent('simulation.run', 238, ['physics-simulation'], 'it is a library without a program to call'),
  absent('temporal.check', 241, ['audio-temporal'], 'it is a library without a program to call'),
  absent('model.embed', 229, ['python-ml'], 'no trained encoder has been admitted (#219)'),
]);
const BY_ID = new Map(NATIVE_TOOLS.map((t) => [t.id, t]));

/** How often a running call asks whether it is still allowed. */
export const LOOK_MS = 250;

/** A file or scene the result rests on. If it is withdrawn, so is the result. */
export interface Rests { readonly source: string; readonly digest: string }
export interface Adapter {
  /** `simulated` for a stand-in, whatever it answers. */
  readonly kind: 'native' | 'simulated';
  /** SHA-256 of the program that runs. */
  readonly build: string;
  readonly version: string;
  /** The files and the rights it was opened with. Null in a field that it doesn't know, and null for a program that only computes on its input. */
  readonly of: { readonly project: string | null; readonly principal: string | null; readonly commit: string } | null;
  run(input: unknown, signal: AbortSignal): Promise<{ readonly output: unknown; readonly rests: readonly Rests[] }>;
}
export interface ToolReceipt {
  readonly schema: typeof TOOL_RECEIPT; readonly digest: string;
  readonly tool: string; readonly kind: Adapter['kind']; readonly build: string; readonly version: string;
  readonly project: string; readonly baseSha: string; readonly agent: string; readonly specialist: string; readonly epoch: number;
  readonly input: string; readonly output: string; readonly rests: readonly Rests[]; readonly at: number; readonly ms: number;
}
export interface Checked { readonly receipt: ToolReceipt; readonly establishes: string; readonly measures: boolean; readonly output: unknown }
export type Called = { readonly granted: true; readonly result: Checked } | { readonly granted: false; readonly reason: string };

type Grant = { readonly granted: true } | { readonly granted: false; readonly reason: string };
export interface DeskOptions {
  readonly clock: Clock;
  /** Anything but `false` stops. */
  readonly stopped: () => unknown;
  /** `Supervisor.use`: identity, tool, paths and budget of one lease. Counts as one call. */
  readonly use: (tool: Tool, paths: readonly string[]) => Grant;
  /** `Supervisor.fence`: whether the lease still holds. Asked again before a result counts. */
  readonly holds: () => Grant;
  readonly scope: { readonly project: string; readonly baseSha: string; readonly agent: string; readonly specialist: string };
  /** Rises with every change of rights. */
  readonly epoch: () => number;
  readonly withdrawn: (rests: Rests) => boolean;
  readonly adapters: Readonly<Record<string, Adapter>>;
  /** The signal of the lease. Aborting it ends the program at once. */
  readonly signal?: AbortSignal;
  readonly wallMs?: number;
  readonly outputBytes?: number;
}
export interface Attempt { readonly tool: string; readonly reason: string | null; readonly receipt: string | null }

/**
 * The only way from an agent to a native program, for one assignment. It decides
 * in this order: stop, tool, specialist, shape, permission, program. A result
 * counts only if stop, lease and rights are the same after the run.
 */
export class NativeDesk {
  readonly #o: DeskOptions;
  readonly #issued = new Map<string, Checked>();
  readonly #log: Attempt[] = [];
  #highestEpoch = -1;

  constructor(options: DeskOptions) {
    const { scope, adapters } = options;
    if (!HEX40.test(scope.baseSha) || !scope.project || !scope.agent || !scope.specialist) throw new Refusal('invalid-scope', 'project, base, agent and specialist');
    for (const [id, a] of Object.entries(adapters)) if (!BY_ID.has(id) || BY_ID.get(id)!.absent || !HEX64.test(a.build) || !['native', 'simulated'].includes(a.kind)) throw new Refusal('invalid-adapter', 'only a tool of the list, with the digest of its program');
    // Else a receipt would name a commit that the program never looked at.
    for (const { of } of Object.values(adapters)) if (of && (of.commit !== scope.baseSha || (of.project ?? scope.project) !== scope.project || (of.principal ?? scope.agent) !== scope.agent)) throw new Refusal('adapter-of-another-scope', 'opened for another project, commit or agent');
    this.#o = { ...options, scope: { ...scope }, adapters: { ...adapters } };
  }
  #stopped(): boolean { try { return this.#o.stopped() !== false; } catch { return true; } }
  #epoch(): number | null {
    try {
      const epoch = this.#o.epoch();
      if (!Number.isSafeInteger(epoch) || epoch < 0 || epoch < this.#highestEpoch) return null;
      this.#highestEpoch = epoch;
      return epoch;
    } catch { return null; }
  }
  /** What was asked, granted or not. Refusals are what `gaps` reads. */
  get log(): readonly Attempt[] { return [...this.#log]; }

  async call(id: string, input: unknown, signal?: AbortSignal): Promise<Called> {
    // A port that throws has given no permission, and its words are not repeated.
    try { return await this.#call(id, input, [signal, this.#o.signal].filter((s) => s !== undefined)); } catch { return this.#say(id, 'desk-error'); }
  }
  #say(id: string, reason: string): Called { this.#log.push({ tool: BY_ID.has(id) ? id : 'unknown', reason, receipt: null }); return { granted: false, reason }; }
  async #call(id: string, input: unknown, signals: readonly AbortSignal[]): Promise<Called> {
    const say = (reason: string): Called => this.#say(id, reason);
    if (this.#stopped()) return say('emergency-stop');
    const { clock, scope, wallMs = 60_000, outputBytes = 256 * 1024 } = this.#o, t = BY_ID.get(id);
    if (!t) return say('unknown-tool');
    if (t.specialists && !t.specialists.includes(scope.specialist)) return say('not-for-this-specialist');
    if (t.absent) return say('tool-not-available');
    const read = t.input.safeParse(input);
    if (!read.success) return say('invalid-input');
    const adapter = this.#o.adapters[id];
    if (!adapter) return say('tool-not-connected');
    const epoch = this.#epoch();
    if (epoch === null) return say('epoch-rollback');
    const asked = read.data as { path?: string }, may = this.#o.use(t.needs, asked.path === undefined ? [] : [asked.path]);
    if (!may.granted) return say(may.reason);
    if (signals.some((s) => s.aborted)) return say('cancelled');

    const at = clock.now(), { build, kind, version } = adapter, stop = new AbortController();
    const undo: (() => void)[] = [];
    let raw: Awaited<ReturnType<Adapter['run']>>;
    try {
      const ended = new Promise<never>((_, reject) => {
        const end = (code: string) => () => { reject(new Refusal(code, 'the call was ended')); };
        for (const s of signals) { const f = end('cancelled'); s.addEventListener('abort', f, { once: true }); undo.push(() => { s.removeEventListener('abort', f); }); }
        undo.push(clock.after(wallMs, end('tool-timeout')));
        // A stop or a lost lease has no signal of its own in every process, so both are looked at while the program runs.
        let next = () => {};
        const look = (): void => { let held = false; try { held = !this.#stopped() && this.#o.holds().granted; } catch { /* not held */ } if (held) next = clock.after(LOOK_MS, look); else end('no-longer-allowed')(); };
        next = clock.after(LOOK_MS, look);
        undo.push(() => { next(); });
      });
      raw = await Promise.race([Promise.resolve().then(() => adapter.run(structuredClone(read.data), stop.signal)), ended]);
    } catch (error) {
      if (this.#stopped()) return say('emergency-stop');
      // The words of a failure can hold anything. Only a code of ours is repeated.
      return say(error instanceof Refusal ? `tool:${error.code}` : 'tool:error');
    } finally { for (const f of undo) f(); stop.abort(); }

    if (this.#stopped()) return say('emergency-stop');
    if (signals.some((s) => s.aborted)) return say('cancelled');
    const held = this.#o.holds();
    if (!held.granted) return say(held.reason);
    const out = t.output.safeParse(raw?.output), rests = z.array(z.strictObject({ source: z.string().min(1).max(600), digest: z.string().regex(/^[0-9a-f]{40,64}$/) })).min(1).max(1_000).safeParse(raw?.rests);
    if (!out.success || !rests.success || Buffer.byteLength(JSON.stringify(out.data)) > outputBytes) return say('invalid-output');
    if (rests.data.some((r) => r.source === 'commit' && r.digest !== scope.baseSha)) return say('other-commit');
    if (this.#epoch() !== epoch || rests.data.some((r) => this.#o.withdrawn(r))) return say('evidence-withdrawn');
    // The program of a later call can be another one. The receipt names the one that ran.
    if (adapter.build !== build) return say('tool-changed');
    const body = { schema: TOOL_RECEIPT, tool: id, kind, build, version, ...scope, epoch, input: recordDigest(read.data), output: recordDigest(out.data), rests: rests.data, at, ms: clock.now() - at } as const;
    const receipt = deepFreeze({ ...body, digest: recordDigest(body) }) as ToolReceipt;
    const result: Checked = deepFreeze({ receipt, establishes: t.establishes, measures: t.measures, output: out.data });
    this.#issued.set(receipt.digest, result);
    this.#log.push({ tool: id, reason: null, receipt: receipt.digest });
    return { granted: true, result };
  }

  /**
   * What this desk itself gave out under a digest, while everything behind it
   * still holds. Whoever is handed a result reads it here, so a copy with other
   * words under a real digest is worth nothing.
   */
  issued(digest: string): Checked | null {
    const c = this.#issued.get(digest);
    try {
      const epoch = this.#epoch();
      return c && epoch === c.receipt.epoch && !this.#stopped() && !this.#o.signal?.aborted && this.#o.holds().granted
        && !c.receipt.rests.some((x) => this.#o.withdrawn(x)) ? c : null;
    } catch { return null; }
  }
}

/** Refusals that point at a missing capability and not at the one who asked. Someone else has to confirm one before it is a finding for the queue of #39. */
export const gaps = (log: readonly Attempt[]): readonly { readonly mechanism: string; readonly issue: number; readonly kind: 'missing-tool' }[] =>
  [...new Set(log.filter((a) => a.reason === 'tool-not-available' || a.reason === 'tool-not-connected').map((a) => a.tool))].sort().map((id) => ({ kind: 'missing-tool', mechanism: `native-tool:${id}`, issue: BY_ID.get(id)!.issue }));
