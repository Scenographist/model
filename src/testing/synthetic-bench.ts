// Invented timings in each tool's real output format, to exercise the harness.
// The arithmetic is deliberately simple so that tests can check it by hand.
import { sha256 } from '../core/digest.ts';
import type { AdapterName } from '../bench/hardware/adapters.ts';
import { describeHost, type HostRecord } from '../bench/hardware/host.ts';
import { available } from '../bench/hardware/observation.ts';
import { type BenchCase, type BenchPlan, type BenchSubject, expandCases, PLAN_SCHEMA } from '../bench/hardware/plan.ts';
import type { RawCase, Telemetry } from '../bench/hardware/receipt.ts';

const GiB = 1024 ** 3;
export const PREFILL_TPS = 1000;
export const DECODE_TPS = 50;

export const syntheticHost = (): HostRecord => describeHost({
  probe: {
    cpus: () => Array.from({ length: 8 }, () => ({ model: 'Synthetic CPU', speed: 0, times: { user: 0, nice: 0, sys: 0, idle: 0, irq: 0 } })),
    platform: () => 'linux', release: () => '0-synthetic', arch: () => 'arm64', totalmem: () => 64 * GiB,
  },
  accelerator: { name: 'Synthetic accelerator', driver: 'synthetic-1', memoryBytes: available(64 * GiB), unifiedMemory: true },
  storage: 'synthetic',
});

const subject = (runtime: BenchSubject['runtime'], quantization: string, role: BenchSubject['role'] = 'candidate'): BenchSubject => ({
  runtime, runtimeBuild: 'synthetic-1', modelId: 'synthetic-model', artifactDigest: sha256(`${runtime} ${quantization}`), conversionDigest: null,
  tokenizerDigest: sha256('tokenizer'), quantization, role,
});

export const syntheticPlan = (overrides: Partial<BenchPlan> = {}): BenchPlan => ({
  schema: PLAN_SCHEMA,
  subjects: [subject('mlx-lm', 'q4'), subject('llama.cpp', 'q4_0'), subject('llama.cpp', 'q8_0'), subject('transformers', 'bf16', 'reference'), subject('vllm', 'bf16')],
  hostFingerprint: syntheticHost().fingerprint, promptsDigest: sha256('prompts'),
  contexts: [4096, 16_384, 32_768], concurrency: [1, 2], outputTokens: 101, warmups: 1, repetitions: 5, timeoutMs: 600_000, coLoad: 'none',
  thresholds: { maxTtftMsP50: 20_000, minDecodeTokensPerSecondP50: 20, maxPeakMemoryFraction: 0.8, minQualityScore: 0.8 },
  ...overrides,
});

const times = <T>(n: number, fn: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => fn(i));

/**
 * Tool output for one case: prefill at 1000 tokens/s, decode at 50 tokens/s per
 * request. Tools that time the first token apart see 100 gaps for 101 tokens.
 */
export function syntheticOutput(c: BenchCase, plan: BenchPlan): { adapter: AdapterName; output: string } {
  const { contextTokens: context, concurrency } = c;
  const { outputTokens: out, repetitions } = plan;
  const prefillMs = (context * 1000) / PREFILL_TPS;
  const gapMs = 1000 / DECODE_TPS;
  switch (c.subject.runtime) {
    case 'llama.cpp':
      return concurrency === 1
        ? { adapter: 'llama-bench', output: JSON.stringify([
          { build_commit: c.subject.runtimeBuild, n_prompt: context, n_gen: 0, n_depth: 0, samples_ns: times(repetitions, () => prefillMs * 1e6) },
          { build_commit: c.subject.runtimeBuild, n_prompt: 0, n_gen: out, n_depth: context, samples_ns: times(repetitions, () => out * gapMs * 1e6) },
        ]) }
        : { adapter: 'llama-server', output: JSON.stringify({ repetitions: times(repetitions, () => ({
          wallMs: prefillMs + (out - 1) * gapMs, timings: times(concurrency, () => ({ cache_n: 0, prompt_n: context, prompt_ms: prefillMs, predicted_n: out, predicted_ms: (out - 1) * gapMs })),
        })) }) };
    case 'mlx-lm': {
      // As upstream prints it: for one request, 101 tokens over the time of 100 gaps.
      const decodeMs = (concurrency === 1 ? out - 1 : out) * gapMs;
      return { adapter: 'mlx-lm', output: [
        'Running warmup..', `Timing with prompt_tokens=${context}, generation_tokens=${out}, batch_size=${concurrency}.`,
        ...times(repetitions, (i) => `Trial ${i + 1}:  prompt_tps=${(PREFILL_TPS * concurrency).toFixed(3)}, generation_tps=${((out * concurrency * 1000) / decodeMs).toFixed(3)}, peak_memory=8.000, total_time=${((prefillMs + decodeMs) / 1000).toFixed(3)}`),
        'Averages: prompt_tps=0.000, generation_tps=0.000, peak_memory=0.000',
      ].join('\n') };
    }
    case 'vllm':
      return { adapter: 'vllm', output: JSON.stringify({ repetitions: times(repetitions, () => ({
        duration: (prefillMs + (out - 1) * gapMs) / 1000, failed: 0, max_concurrency: concurrency, input_lens: times(concurrency, () => context), output_lens: times(concurrency, () => out),
        ttfts: times(concurrency, () => prefillMs / 1000), itls: times(concurrency, () => times(out - 1, () => gapMs / 1000)), errors: times(concurrency, () => ''),
      })) }) };
    case 'transformers':
      return { adapter: 'transformers', output: JSON.stringify({ repetitions: times(repetitions, () => ({
        wallMs: prefillMs + (out - 1) * gapMs, peakMemoryBytes: 8 * GiB,
        requests: times(concurrency, () => ({ inputTokens: context, outputTokens: out, firstTokenMs: prefillMs, lastTokenMs: prefillMs + (out - 1) * gapMs })),
      })) }) };
  }
}

export const syntheticTelemetry = (): Telemetry[] => times(3, (i) => ({ atMs: i * 1000, residentBytes: (8 + i) * GiB, acceleratorBytes: 8 * GiB, swapOutBytes: 0, energyMillijoules: 1000 + i * 500 }));

/** A full matrix, with one failure and one skipped step so that receipts show both. */
export function syntheticResults(plan: BenchPlan): Map<string, RawCase> {
  return new Map(expandCases(plan).map((c): [string, RawCase] => {
    if (c.subject.role === 'reference' && c.contextTokens === 32_768) {
      return [c.id, c.concurrency === 1
        ? { status: 'failed', kind: 'out-of-memory', detail: 'synthetic allocation failure', completedRepetitions: 0 }
        : { status: 'untested', reason: 'one request already ran out of memory at this context' }];
    }
    return [c.id, { status: 'completed', ...syntheticOutput(c, plan), warmups: plan.warmups, coldLoadMs: available(3000), telemetry: syntheticTelemetry() }];
  }));
}
