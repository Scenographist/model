// The complete test matrix and its pass thresholds, fixed before anything runs.
import { digestJson, HEX64 } from '../../core/digest.ts';
import { validate } from '../../core/json-schema.ts';
import { Refusal } from '../../core/refusal.ts';

export const PLAN_SCHEMA = 'sceno.model.hardware-bench-plan/v1';
export const RUNTIMES = ['mlx-lm', 'llama.cpp', 'transformers', 'vllm'] as const;
export type RuntimeName = (typeof RUNTIMES)[number];
export const CONTEXTS = [4096, 16_384, 32_768] as const;
export const CONCURRENCY = [1, 2] as const;

export interface BenchSubject {
  readonly runtime: RuntimeName;
  readonly runtimeBuild: string;
  readonly modelId: string;
  readonly artifactDigest: string;
  readonly conversionDigest: string | null;
  readonly tokenizerDigest: string;
  readonly quantization: string;
  /** `reference` is the least-quantized compatible artifact that others are compared with. */
  readonly role: 'candidate' | 'reference';
}

export interface Thresholds {
  readonly maxTtftMsP50: number;
  readonly minDecodeTokensPerSecondP50: number;
  readonly maxPeakMemoryFraction: number;
  /** On a separately scored suite. This harness never measures quality itself. */
  readonly minQualityScore: number;
}

export interface BenchPlan {
  readonly schema: typeof PLAN_SCHEMA;
  readonly subjects: readonly BenchSubject[];
  readonly hostFingerprint: string;
  readonly promptsDigest: string;
  readonly contexts: readonly number[];
  readonly concurrency: readonly number[];
  readonly outputTokens: number;
  readonly warmups: number;
  readonly repetitions: number;
  readonly timeoutMs: number;
  /** Rendering at the same time would measure contention, so it is never mixed in. */
  readonly coLoad: 'none';
  readonly thresholds: Thresholds;
}

export interface BenchCase { readonly id: string; readonly subject: BenchSubject; readonly contextTokens: number; readonly concurrency: number }

const sha = { type: 'string', pattern: HEX64.source };
const id = { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$' };
const positive = { type: 'number', exclusiveMinimum: 0 };
const closed = (properties: Record<string, unknown>) => ({ type: 'object', additionalProperties: false, required: Object.keys(properties), properties });

const PLAN_JSON_SCHEMA = closed({
  schema: { const: PLAN_SCHEMA },
  subjects: {
    type: 'array', minItems: 1, maxItems: 32, uniqueItems: true,
    items: closed({
      runtime: { enum: [...RUNTIMES] }, runtimeBuild: id, modelId: id, artifactDigest: sha, conversionDigest: { type: ['string', 'null'], pattern: HEX64.source },
      tokenizerDigest: sha, quantization: id, role: { enum: ['candidate', 'reference'] },
    }),
  },
  hostFingerprint: sha,
  promptsDigest: sha,
  contexts: { type: 'array', minItems: 1, uniqueItems: true, items: { enum: [...CONTEXTS] } },
  concurrency: { type: 'array', minItems: 1, uniqueItems: true, items: { enum: [...CONCURRENCY] } },
  outputTokens: { type: 'integer', minimum: 2, maximum: 4096 },
  warmups: { type: 'integer', minimum: 1, maximum: 10 },
  repetitions: { type: 'integer', minimum: 5, maximum: 200 },
  timeoutMs: { type: 'integer', minimum: 1, maximum: 3_600_000 },
  coLoad: { const: 'none' },
  thresholds: closed({ maxTtftMsP50: positive, minDecodeTokensPerSecondP50: positive, maxPeakMemoryFraction: { ...positive, maximum: 1 }, minQualityScore: { type: 'number', minimum: 0, maximum: 1 } }),
});

export function checkPlan(value: unknown): { plan: BenchPlan; digest: string } {
  const { valid, errors } = validate(PLAN_JSON_SCHEMA, value);
  if (!valid) throw new Refusal('INVALID_BENCH_PLAN', errors.map((e) => `${e.path || '/'} ${e.message}`));
  const plan = structuredClone(value) as BenchPlan;
  return { plan, digest: digestJson(plan) };
}

/** Smallest context first and concurrency 1 before 2, so an unsafe step is reached last. */
export function expandCases(plan: BenchPlan): BenchCase[] {
  const cases: BenchCase[] = [];
  for (const subject of plan.subjects) {
    for (const concurrency of [...plan.concurrency].sort((a, b) => a - b)) {
      for (const contextTokens of [...plan.contexts].sort((a, b) => a - b)) {
        cases.push({ id: `${subject.runtime}/${subject.modelId}/${subject.quantization}/${contextTokens}/c${concurrency}`, subject, contextTokens, concurrency });
      }
    }
  }
  if (new Set(cases.map((c) => c.id)).size !== cases.length) throw new Refusal('INVALID_BENCH_PLAN', 'two subjects have the same runtime, model and quantization');
  return cases;
}
