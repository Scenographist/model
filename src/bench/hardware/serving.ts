// Measures a runtime from outside, through the gateway that would serve it, so
// that every runtime is measured with the same clock and the same rules. Every
// planned cell ends in one of five states with its reason. It never makes room,
// changes a limit or takes another runtime when one refuses.
import { digestJson } from '../../core/digest.ts';
import { Refusal } from '../../core/refusal.ts';
import type { GenerateResult, Gateway } from '../../runtime/gateway.ts';
import { available, type Observed, unavailable } from './observation.ts';
import { type Summary, summarize } from './receipt.ts';

export const SERVING_SCHEMA = 'sceno.model.serving-receipt/v1';
/** `measured` is a real model on real hardware. Nothing that is a stand-in can get it. */
export type CellState = 'measured' | 'synthetic' | 'unsupported' | 'blocked' | 'failed';

export interface ServingPlan {
  readonly contexts: readonly number[];
  readonly concurrency: readonly number[];
  readonly outputTokens: number;
  readonly warmups: number;
  readonly repetitions: number;
  readonly cancellations: number;
  readonly seed: number;
}
export const SERVING_PLAN: ServingPlan = Object.freeze({ contexts: [4096, 16_384, 32_768], concurrency: [1, 2], outputTokens: 128, warmups: 1, repetitions: 20, cancellations: 3, seed: 42 });

export interface ServingSession {
  /** One for each request at once. */
  readonly gateways: readonly Gateway[];
  /** The most memory that the process held, or null when nobody looked. */
  readonly peakBytes: () => number | null;
  /** The start that was approved and used, with its batch, device and cache. Null when nothing was started. */
  readonly launchDigest: () => string | null;
  /** The admission used for every lane. */
  readonly grantDigest: string | null;
}
export interface ServingSubject {
  readonly id: string;
  readonly runtime: string;
  readonly device: string;
  /** Starts nothing: the driver loads. Or why there is nothing to start. */
  readonly open: (contextTokens: number, concurrency: number) => ServingSession | { readonly state: 'unsupported' | 'blocked'; readonly reason: string };
}

export interface ServingCell {
  readonly id: string;
  readonly subject: string;
  readonly runtime: string;
  readonly device: string;
  readonly contextTokens: number;
  readonly concurrency: number;
  /** Effective output cap after applying the profile limit. */
  readonly outputTokens: number | null;
  readonly state: CellState;
  /** A refusal code or a sentence. Null when it completed. */
  readonly reason: string | null;
  /** What exactly was served. Null when it was never known. */
  readonly profileDigest: string | null;
  /** How it was started. The same profile can be started with other batches. */
  readonly launchDigest: string | null;
  readonly grantDigest: string | null;
  readonly model: { readonly weights: string; readonly tokenizer: string; readonly template: string; readonly quantization: string } | null;
  readonly inputTokens: Observed;
  /** The first start. The files may still have been in the memory of the system, so this is at most as slow as a cold start. */
  readonly firstLoadMs: Observed;
  /** A second start right after. */
  readonly repeatLoadMs: Observed;
  readonly metrics: Readonly<Record<'firstTextMs' | 'inputTokensPerSecond' | 'decodeTokensPerSecond' | 'wallMs' | 'cancelMs', Summary>>;
  readonly peakBytes: Observed;
  readonly attempts: number;
  readonly failures: Readonly<Record<string, number>>;
}
export interface ServingReceipt {
  readonly schema: typeof SERVING_SCHEMA;
  readonly measuredAt: string;
  readonly hostFingerprint: string;
  readonly plan: ServingPlan;
  readonly cells: readonly ServingCell[];
  readonly counts: Readonly<Record<CellState, number>>;
  readonly digest: string;
}

const NONE = unavailable('nothing ran'), EMPTY = summarize([]);
const NOTHING = { firstTextMs: EMPTY, inputTokensPerSecond: EMPTY, decodeTokensPerSecond: EMPTY, wallMs: EMPTY, cancelMs: EMPTY };
const UNSUPPORTED = new Set(['HARDWARE_UNSUPPORTED', 'INSUFFICIENT_MEMORY']);
/** The runtime was allowed to start and did not manage. Any other refusal is somebody's decision, or a missing one. */
const FAILED = /^(?:LOAD_|IDENTITY_|OUT_OF_MEMORY|RUNTIME_(?:UNAVAILABLE|UNREACHABLE|MISMATCH)|PROTOCOL_ERROR|REDIRECT_REFUSED|REQUEST_TOO_LARGE|RESPONSE_TOO_LARGE|UNLOADED|BACKEND_FAILED)/;
export const stateOf = (code: string): 'unsupported' | 'blocked' | 'failed' => (UNSUPPORTED.has(code) ? 'unsupported' : FAILED.test(code) ? 'failed' : 'blocked');

const WORDS = ['table', 'river', 'window', 'garden', 'paper', 'light', 'stone', 'music', 'bridge', 'winter', 'letter', 'forest', 'copper', 'morning', 'harbour', 'pencil'];
/** The prompt alone, or with room for the answer, is longer than the context. */
const tooLong = ({ result: r }: Sample): boolean => !r.ok && (r.code === 'CONTEXT_EXCEEDED' || r.code === 'INPUT_BUDGET_EXCEEDED');
/** A prompt is made shorter this often when it turned out too long. */
const TRIES = 6;
/** Words that are the same for the same seed, and different from the first word on for another one, so that no part of an answer can come from an earlier prompt. */
export function wordsFor(seed: number, count: number): string {
  let x = (Math.imul(seed + 1, 0x9e3779b1) ^ 0x5bd1e995) >>> 0 || 1;
  const next = (): number => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x; };
  return [`run${seed}`, ...Array.from({ length: Math.max(0, count - 1) }, () => WORDS[next() % WORDS.length])].slice(0, count).join(' ');
}

interface Sample { readonly words: number; readonly result: GenerateResult; readonly firstMs: number | null; readonly wallMs: number }
const now = (): number => performance.now();

async function ask(gateway: Gateway, seed: number, words: number, maxOutputTokens: number): Promise<Sample> {
  const prompt = wordsFor(seed, words), started = now();
  let first: number | null = null;
  const result = await gateway.generate({ prompt, output: { kind: 'text' }, maxOutputTokens, onFirstText: () => { first = now() - started; } });
  return { words, result, firstMs: first, wallMs: now() - started };
}

const rate = (count: number, ms: number): Observed => (count > 0 && ms > 0 ? available((count * 1000) / ms) : unavailable('too short to time'));
const codeOf = (error: unknown): string => { if (error instanceof Refusal) return error.code; throw error; };

async function load({ gateways }: ServingSession): Promise<number> {
  const started = now(), all = await Promise.allSettled(gateways.map((g) => g.load()));
  const bad = all.find((r) => r.status === 'rejected');
  if (bad) { await Promise.all(gateways.map((g) => g.unload())); throw bad.reason; }
  return now() - started;
}

export async function measureCell(subject: ServingSubject, contextTokens: number, concurrency: number, plan: ServingPlan): Promise<ServingCell> {
  const base = { id: `${subject.id}/${contextTokens}/c${concurrency}`, subject: subject.id, runtime: subject.runtime, device: subject.device, contextTokens, concurrency };
  const empty = (state: CellState, reason: string): ServingCell => ({ ...base, state, reason, profileDigest: null, launchDigest: null, grantDigest: null, outputTokens: null, model: null, inputTokens: NONE, firstLoadMs: NONE, repeatLoadMs: NONE, metrics: NOTHING, peakBytes: NONE, attempts: 0, failures: {} });
  const session = subject.open(contextTokens, concurrency);
  if ('state' in session) return empty(session.state, session.reason);
  const { gateways } = session, [head] = gateways;
  if (!head || gateways.length !== concurrency || gateways.some((g) => g.profileDigest !== head.profileDigest) || head.profile.identity.contextTokens !== contextTokens) return empty('failed', 'the session is not the one that was asked for');
  const output = Math.min(plan.outputTokens, head.profile.limits.maxOutputTokens);
  const { identity } = head.profile, known = { profileDigest: head.profileDigest, grantDigest: session.grantDigest, outputTokens: output, model: { weights: identity.modelDigest, tokenizer: identity.tokenizerDigest, template: identity.chatTemplateDigest, quantization: identity.quantization } };

  let firstLoad: number;
  try { firstLoad = await load(session); } catch (error) { const code = codeOf(error); return { ...empty(stateOf(code), code), ...known }; }

  const failures: Record<string, number> = {}, samples: Sample[] = [], cancels: number[] = [];
  let attempts = 0, next = plan.seed * 1000, synthetic = false, stopped: string | null = null;
  const usable = (): boolean => gateways.every((g) => g.state === 'ready');
  const target = contextTokens - output;
  /** Words for one prompt of the wanted size. Tokens and words differ by a factor that belongs to the tokenizer. */
  let words = Math.max(1, Math.floor(target / 2));
  /** Other words can have more tokens. A prompt that does not fit is refused before it is sent, so it says nothing about the runtime. */
  const fitted = async (g: Gateway): Promise<Sample> => {
    for (let i = 1, count = words; ; i++, count = Math.max(1, Math.floor(count * 0.985))) {
      const s = await ask(g, next++, count, output);
      if (!tooLong(s) || i === TRIES) return s;
    }
  };
  const round = async (keep: boolean): Promise<Sample[]> => {
    const got = await Promise.all(gateways.map(fitted));
    for (const s of got) {
      // Expected while the size is searched, and no failure of the runtime.
      if (!keep && tooLong(s)) continue;
      attempts++;
      synthetic ||= s.result.record.evidence !== 'model';
      if (!s.result.ok) failures[s.result.code] = (failures[s.result.code] ?? 0) + 1;
      else if (keep) samples.push(s);
    }
    if (!usable()) stopped = got.map((s) => (s.result.ok ? null : s.result.code)).find(Boolean) ?? 'UNLOADED';
    return got;
  };
  try {
    // Find the size first. These runs are not samples, and also warm it up.
    let size = 0;
    for (let i = 0; i < 8 && stopped === null; i++) {
      const [s] = await round(false);
      size = s!.result.ok ? s!.result.record.usage!.inputTokens : 0;
      if (s!.result.ok && size >= target * 0.98) { words = s!.words; break; }
      if (!s!.result.ok && !tooLong(s!)) { stopped = s!.result.code; break; }
      if (!s!.result.ok) words = Math.max(1, Math.floor(words * 0.8));
      else words = Math.max(1, Math.floor((s!.words * target * 0.995) / size));
    }
    if (stopped === null && size < target * 0.95) stopped = 'no prompt of the right size was found';
    for (let i = 0; i < plan.warmups && stopped === null; i++) await round(false);
    for (let i = 0; i < plan.repetitions && stopped === null; i++) await round(true);
    for (let i = 0; i < plan.cancellations && stopped === null; i++) {
      const stop = new AbortController();
      let at = 0;
      const r = await head.generate({ prompt: wordsFor(next++, Math.max(1, Math.floor(words * 0.9))), output: { kind: 'text' }, maxOutputTokens: output, signal: stop.signal, onFirstText: () => { at = now(); stop.abort(); } });
      // It may have finished first. That is not a cancellation.
      if (!r.ok && r.code === 'CANCELLED') cancels.push(now() - at);
      else if (!r.ok) { attempts++; failures[r.code] = (failures[r.code] ?? 0) + 1; }
      if (!usable()) stopped = r.ok ? 'UNLOADED' : r.code;
    }
  } catch (error) { stopped = codeOf(error); }
  const peak = session.peakBytes();
  await Promise.all(gateways.map((g) => g.unload()));
  if (stopped === null && gateways.some((g) => g.state !== 'closed')) stopped = 'the memory was not seen to be given back';

  let repeat: Observed = unavailable('the first run did not complete');
  if (stopped === null) {
    const again = subject.open(contextTokens, concurrency);
    if ('state' in again) repeat = unavailable(again.reason);
    else try { repeat = available(await load(again)); await Promise.all(again.gateways.map((g) => g.unload())); } catch (error) { repeat = unavailable(codeOf(error)); }
  }
  const usage = samples.map((s) => s.result.record.usage!), none = 'no text arrived';
  return {
    ...base, ...known, launchDigest: session.launchDigest(), state: stopped !== null ? 'failed' : synthetic ? 'synthetic' : 'measured', reason: stopped, attempts, failures,
    inputTokens: usage.length ? available(Math.min(...usage.map((u) => u.inputTokens))) : NONE, firstLoadMs: available(firstLoad), repeatLoadMs: repeat,
    peakBytes: peak === null || peak <= 0 ? unavailable('nobody looked') : available(peak),
    metrics: {
      firstTextMs: summarize(samples.map((s) => (s.firstMs === null ? unavailable(none) : available(s.firstMs)))),
      // Everything until the first text, so it is lower than the runtime's own figure for reading.
      inputTokensPerSecond: summarize(samples.map((s, i) => (s.firstMs === null ? unavailable(none) : rate(usage[i]!.inputTokens, s.firstMs)))),
      decodeTokensPerSecond: summarize(samples.map((s, i) => (s.firstMs === null ? unavailable(none) : rate(usage[i]!.outputTokens - 1, s.wallMs - s.firstMs)))),
      wallMs: summarize(samples.map((s) => available(s.wallMs))),
      cancelMs: cancels.length ? summarize(cancels.map(available)) : EMPTY,
    },
  };
}

/** One cell after the other, small ones first, so that nothing competes with what is measured. */
export async function runServing(subjects: readonly ServingSubject[], plan: ServingPlan, hostFingerprint: string, at: () => Date = () => new Date()): Promise<ServingReceipt> {
  const cells: ServingCell[] = [], measuredAt = at().toISOString();
  if (new Set(subjects.map((s) => s.id)).size !== subjects.length) throw new Refusal('INVALID_BENCH_PLAN', 'two subjects have the same name');
  for (const subject of subjects) {
    let full: number | null = null;
    for (const concurrency of [...plan.concurrency].sort((a, b) => a - b)) {
      for (const context of [...plan.contexts].sort((a, b) => a - b)) {
        const blocked: ServingSubject = { ...subject, open: () => ({ state: 'blocked', reason: `it ran out of memory with ${full} tokens` }) };
        const cell = await measureCell(full !== null && context >= full ? blocked : subject, context, concurrency, plan);
        if (cell.state === 'failed' && (cell.reason === 'OUT_OF_MEMORY' || cell.failures.OUT_OF_MEMORY)) full = Math.min(full ?? Infinity, context);
        cells.push(cell);
      }
    }
  }
  const counts = { measured: 0, synthetic: 0, unsupported: 0, blocked: 0, failed: 0 };
  for (const c of cells) counts[c.state]++;
  const body = { schema: SERVING_SCHEMA, measuredAt, hostFingerprint, plan, cells, counts } as const;
  return { ...body, digest: digestJson(body) };
}

export interface Comparison { readonly a: string; readonly b: string; readonly comparable: boolean; readonly differs: readonly string[]; /** Decode rate of a over b. */ readonly decodeRatio: Observed }

/** Pairs of runtimes for the same size and load. A ratio is given only when both served the same model in the same form. */
export function compareRuntimes({ cells }: Pick<ServingReceipt, 'cells'>): Comparison[] {
  const out: Comparison[] = [];
  cells.forEach((a, i) => {
    for (const b of cells.slice(i + 1)) {
      if (a.subject === b.subject || a.contextTokens !== b.contextTokens || a.concurrency !== b.concurrency) continue;
      const differs: string[] = [];
      if (!a.model || !b.model) differs.push('one of them never named its model');
      else for (const k of ['weights', 'tokenizer', 'template', 'quantization'] as const) if (a.model[k] !== b.model[k]) differs.push(k);
      if (a.state !== b.state || (a.state !== 'measured' && a.state !== 'synthetic')) differs.push('state');
      if (a.device !== b.device) differs.push('device');
      if (!Number.isSafeInteger(a.outputTokens) || a.outputTokens !== b.outputTokens) differs.push('output cap');
      const [x, y] = [a.metrics.decodeTokensPerSecond.p50, b.metrics.decodeTokensPerSecond.p50];
      out.push({ a: a.id, b: b.id, comparable: !differs.length, differs, decodeRatio: differs.length ? unavailable(`not the same: ${differs.join(', ')}`) : x.state === 'unavailable' ? x : y.state === 'unavailable' ? y : available(x.value / y.value) });
    }
  });
  return out;
}
