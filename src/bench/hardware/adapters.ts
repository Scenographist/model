// Turns each runtime's own benchmark output into one common shape. An adapter
// never runs anything, and reports what a tool does not measure as unavailable.
//
// Formats were read from upstream on 24 December 2026:
//   llama.cpp 3eb48dc7: tools/llama-bench/README.md, tools/server/README.md, server-common.h
//   mlx-lm bd0c171d: mlx_lm/benchmark.py, generate.py
//   vLLM 3f73d282: vllm/benchmarks/serve.py (--save-result --save-detailed)
import { Refusal } from '../../core/refusal.ts';
import { available, map, measured, type Observed, unavailable } from './observation.ts';
import type { BenchCase, BenchPlan, RuntimeName } from './plan.ts';

export interface RequestSample {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly ttftMs: Observed;
  readonly prefillMs: Observed;
  /** Time spent on `decodedTokens`. Most tools start this clock after the first token, which then does not count. */
  readonly decodeMs: Observed;
  readonly decodedTokens: number;
}

export interface Repetition {
  /** `batch`: the tool timed all requests together, so their samples are one measurement. */
  readonly timing: 'per-request' | 'batch';
  readonly requests: readonly RequestSample[];
  readonly wallMs: Observed;
  readonly peakMemoryBytes: Observed;
}

export interface Adapter {
  readonly runtime: RuntimeName;
  readonly format: string;
  readonly maxConcurrency: number;
  parse(output: string, benchCase: BenchCase, plan: BenchPlan): Repetition[];
  /** The runtime build named in the output. None of these tools reports the digest of the model it ran. */
  build(output: string): Observed<string>;
}

const MAX_OUTPUT = 16 * 1024 * 1024;
const bad = (why: string): Refusal => new Refusal('UNUSABLE_BENCH_OUTPUT', why);

function json(text: string): unknown {
  if (text.length > MAX_OUTPUT) throw bad('the output is too large');
  try { return JSON.parse(text) as unknown; } catch { throw bad('the output is not JSON'); }
}
const record = (v: unknown): Record<string, unknown> => {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) throw bad('expected an object');
  return v as Record<string, unknown>;
};
const list = (v: unknown, what: string): unknown[] => {
  if (!Array.isArray(v)) throw bad(`${what} is not a list`);
  return v;
};
const tokens = (v: unknown, what: string): number => {
  if (!Number.isSafeInteger(v) || (v as number) < 0) throw bad(`${what} is not a token count`);
  return v as number;
};
const seconds = (v: unknown, reason: string): Observed => map(measured(v, reason), (s) => available(s * 1000));

const llamaBench: Adapter = {
  runtime: 'llama.cpp',
  format: 'llama-bench -o json: a -p test at depth 0 and a -n test at -d <context>',
  maxConcurrency: 1,
  parse(output, { contextTokens }, { outputTokens }) {
    const rows = list(json(output), 'llama-bench output').map(record);
    // Generating from an empty cache is faster than generating at the context under test.
    const samples = (nPrompt: number, nGen: number, nDepth: number): unknown[] => {
      const match = rows.filter((r) => r['n_prompt'] === nPrompt && r['n_gen'] === nGen && r['n_depth'] === nDepth);
      if (match.length !== 1) throw bad(`expected one test with ${nPrompt} prompt and ${nGen} generated tokens at depth ${nDepth}, found ${match.length}`);
      return list((match[0] as Record<string, unknown>)['samples_ns'], 'samples_ns');
    };
    const prefill = samples(contextTokens, 0, 0);
    const decode = samples(0, outputTokens, contextTokens);
    if (prefill.length !== decode.length) throw bad('the two tests have different sample counts');
    const ns = (v: unknown): Observed => map(measured(v, 'no duration was reported', 1), (n) => available(n / 1e6));
    return prefill.map((p, i) => ({
      timing: 'per-request',
      requests: [{
        inputTokens: contextTokens, outputTokens, prefillMs: ns(p), decodeMs: ns(decode[i]), decodedTokens: outputTokens,
        ttftMs: unavailable('llama-bench leaves out tokenization and sampling, so it has no first-token latency'),
      }],
      wallMs: unavailable('llama-bench times prompt and generation as separate tests'),
      peakMemoryBytes: unavailable('llama-bench does not report memory'),
    }));
  },
  build(output) {
    const builds = new Set(list(json(output), 'llama-bench output').map((r) => record(r)['build_commit']));
    const [only] = builds;
    return builds.size === 1 && typeof only === 'string' ? available(only) : unavailable('the output does not name one build');
  },
};

/** One `timings` object from llama-server for each request, grouped by repetition. */
const llamaServer: Adapter = {
  runtime: 'llama.cpp',
  format: 'sceno.model.llama-server-timings/v1: {"repetitions":[{"wallMs":n|null,"timings":[...]}]}',
  maxConcurrency: 2,
  build: () => unavailable('timings do not name the build'),
  parse(output) {
    return list(record(json(output))['repetitions'], 'repetitions').map(record).map((rep) => ({
      timing: 'per-request',
      requests: list(rep['timings'], 'timings').map(record).map((t) => {
        const reused = tokens(t['cache_n'], 'cache_n');
        const predicted = tokens(t['predicted_n'], 'predicted_n');
        const prompt = tokens(t['prompt_n'], 'prompt_n');
        return {
          inputTokens: prompt + reused, outputTokens: predicted,
          // The first token comes from the last prompt batch and is not in predicted_ms.
          decodedTokens: Math.max(0, predicted - 1),
          ttftMs: unavailable('the server reports processing time, not when the first token arrived'),
          // A cached prefix would make a long prompt look cheap.
          prefillMs: reused > 0 ? unavailable(`${reused} prompt tokens came from the cache`) : measured(t['prompt_ms'], 'prompt_ms is missing'),
          decodeMs: measured(t['predicted_ms'], 'predicted_ms is missing'),
        };
      }),
      wallMs: measured(rep['wallMs'], 'the client did not record wall time'),
      peakMemoryBytes: unavailable('llama-server timings do not report memory'),
    }));
  },
};

const mlx: Adapter = {
  runtime: 'mlx-lm',
  format: 'mlx_lm.benchmark text',
  maxConcurrency: 2,
  build: () => unavailable('mlx_lm.benchmark does not print its version'),
  parse(output, { contextTokens, concurrency }, { outputTokens }) {
    if (output.length > MAX_OUTPUT) throw bad('the output is too large');
    const head = /^Timing with prompt_tokens=(\d+), generation_tokens=(\d+), batch_size=(\d+)\.$/m.exec(output);
    if (!head) throw bad('the configuration line is missing');
    if (Number(head[1]) !== contextTokens || Number(head[2]) !== outputTokens || Number(head[3]) !== concurrency) throw bad('the run used another configuration');
    const n = String.raw`(\d+(?:\.\d+)?)`;
    const trial = new RegExp(`^Trial (\\d+):\\s+prompt_tps=${n}, generation_tps=${n}, peak_memory=${n}, total_time=${n}$`, 'gm');
    const rows = [...output.matchAll(trial)];
    if (rows.some((r, i) => Number(r[1]) !== i + 1)) throw bad('trials are missing or repeated');
    return rows.map((r) => {
      // Rates cover the whole batch, so each request spans the batch's time.
      const time = (count: number, tps: string | undefined): Observed => map(measured(Number(tps), 'no rate was reported', Number.MIN_VALUE), (v) => available((count * concurrency * 1000) / v));
      const request: RequestSample = {
        inputTokens: contextTokens, outputTokens,
        // For one request the clock starts after the first token, yet the printed rate counts it.
        decodedTokens: concurrency === 1 ? outputTokens - 1 : outputTokens,
        // prompt_tps is timed up to the first token (generate.py), but the text rounds it to three decimals.
        ttftMs: unavailable('mlx_lm.benchmark reports a prompt rate, not first-token latency'),
        prefillMs: time(contextTokens, r[2]), decodeMs: time(outputTokens, r[3]),
      };
      return {
        timing: concurrency === 1 ? 'per-request' as const : 'batch' as const,
        requests: Array.from({ length: concurrency }, () => request),
        wallMs: seconds(Number(r[5]), 'no total time'),
        // MLX divides by 1e9. This counts what MLX allocated, not the process.
        peakMemoryBytes: map(measured(Number(r[4]), 'no peak memory', Number.MIN_VALUE), (gb) => available(Math.round(gb * 1e9))),
      };
    });
  },
};

const vllm: Adapter = {
  runtime: 'vllm',
  format: '{"repetitions":[<vllm bench serve --save-result --save-detailed file>, ...]}',
  maxConcurrency: 2,
  build: () => unavailable('the vLLM client does not name the server build'),
  parse(output, { concurrency }) {
    return list(record(json(output))['repetitions'], 'repetitions').map(record).map((r) => {
      const inputs = list(r['input_lens'], 'input_lens');
      const outputs = list(r['output_lens'], 'output_lens');
      const ttfts = list(r['ttfts'], 'ttfts');
      const itls = list(r['itls'], 'itls');
      const errors = list(r['errors'], 'errors');
      if ([outputs, ttfts, itls, errors].some((l) => l.length !== inputs.length)) throw bad('per-request lists have different lengths');
      if (r['max_concurrency'] !== concurrency) throw bad(`the run allowed ${String(r['max_concurrency'])} requests at once, not ${concurrency}`);
      if (inputs.length !== concurrency) throw bad(`expected ${concurrency} requests in a repetition, found ${inputs.length}`);
      const failed = errors.filter(Boolean).length;
      if (failed || r['failed'] !== 0) throw new Refusal('BENCH_REQUEST_FAILED', `${failed} of ${inputs.length} requests failed`);
      return {
        timing: 'per-request' as const,
        requests: inputs.map((input, i) => {
          const gaps = list(itls[i], 'itls entry');
          const outputTokens = tokens(outputs[i], 'output_lens entry');
          const sum = gaps.every((g) => typeof g === 'number' && g >= 0) ? (gaps as number[]).reduce((a, b) => a + b, 0) : null;
          return {
            inputTokens: tokens(input, 'input_lens entry'), outputTokens, decodedTokens: Math.max(0, outputTokens - 1),
            ttftMs: map(measured(ttfts[i], 'no first token was timed', Number.MIN_VALUE), (s) => available(s * 1000)),
            prefillMs: unavailable('vLLM client timings include queueing, so prefill alone is not known'),
            decodeMs: gaps.length ? seconds(sum, 'token gaps are not numbers') : unavailable('no gaps between tokens were timed'),
          };
        }),
        wallMs: seconds(r['duration'], 'no duration'),
        peakMemoryBytes: unavailable('the vLLM client does not see server memory'),
      };
    });
  },
};

/** Transformers has no benchmark tool of its own, so a harness must write this closed form. */
const transformers: Adapter = {
  runtime: 'transformers',
  format: 'sceno.model.transformers-timings/v1: {"repetitions":[{"wallMs","peakMemoryBytes","requests":[{"inputTokens","outputTokens","firstTokenMs","lastTokenMs"}]}]}',
  maxConcurrency: 2,
  build: () => unavailable('the form has no build field'),
  parse(output) {
    return list(record(json(output))['repetitions'], 'repetitions').map(record).map((rep) => ({
      timing: 'per-request',
      requests: list(rep['requests'], 'requests').map(record).map((q) => {
        const outputTokens = tokens(q['outputTokens'], 'outputTokens');
        const first = measured(q['firstTokenMs'], 'the first token was not timed', Number.MIN_VALUE);
        return {
          inputTokens: tokens(q['inputTokens'], 'inputTokens'), outputTokens, decodedTokens: Math.max(0, outputTokens - 1), ttftMs: first,
          prefillMs: unavailable('the harness times the first token, not prefill alone'),
          decodeMs: map(first, (f) => map(measured(q['lastTokenMs'], 'the last token was not timed', f), (l) => available(l - f))),
        };
      }),
      wallMs: measured(rep['wallMs'], 'no wall time'),
      peakMemoryBytes: measured(rep['peakMemoryBytes'], 'no peak memory', 1),
    }));
  },
};

export const ADAPTERS = Object.freeze({ 'llama-bench': llamaBench, 'llama-server': llamaServer, 'mlx-lm': mlx, transformers, vllm });
export type AdapterName = keyof typeof ADAPTERS;
