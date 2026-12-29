// What is measured, on which input, and what counts as good enough. It is
// written down and committed before the measurement. A receipt names the digest
// of this document, so a later change of a limit makes old receipts invalid.
import { digestJson, HEX64 } from '../../core/digest.ts';
import { validate } from '../../core/json-schema.ts';
import { Refusal } from '../../core/refusal.ts';
import { MIN_TAIL_SAMPLES } from '../hardware/receipt.ts';

export const MANIFEST_SCHEMA = 'scenographist-model.native-benchmark/v1';
/** Never put together: a good number in one class says nothing about another one. */
export const CLASSES = ['channel', 'geometry', 'spatial', 'solver', 'tensor', 'planner', 'ranker', 'inference', 'retrieval', 'simulation', 'gpu', 'rendering'] as const;
export type WorkClass = (typeof CLASSES)[number];
/** What has to be there. Everything but `cpu` is looked for, never assumed. */
export const NEEDS = ['cpu', 'torch', 'software-gpu', 'nvidia-gpu', 'apple-gpu', 'blender', 'approved-weights', 'sealed-holdout'] as const;
export type Need = (typeof NEEDS)[number];

export interface Limit { readonly value: number; readonly why: string }
export interface Workload {
  readonly id: string;
  readonly class: WorkClass;
  /** Who runs it: a name that scripts/native-bench.ts knows, or null while nothing can. */
  readonly task: string | null;
  readonly question: string;
  readonly needs: readonly Need[];
  readonly input: { readonly make: string; readonly size: Readonly<Record<string, number>>; readonly sha256: string } | null;
  /** From a formula or a person, never from the code that is measured. */
  readonly expected: Readonly<Record<string, unknown>> | null;
  readonly baseline: string | null;
  readonly warmup: number;
  readonly samples: number;
  readonly concurrency: number;
  readonly timeoutMs: number;
  readonly limits: { readonly p95Ms?: Limit; readonly speedup?: Limit; readonly peakBytes?: Limit };
  /** `before`: nobody here had seen a number for it. */
  readonly limitsSet: 'before any measurement' | 'after a first look';
}
export interface Manifest { readonly schema: typeof MANIFEST_SCHEMA; readonly version: string; readonly about: string; readonly workloads: readonly Workload[] }

const closed = (properties: Record<string, unknown>, optional: readonly string[] = []) => ({ type: 'object', additionalProperties: false, required: Object.keys(properties).filter((k) => !optional.includes(k)), properties });
const text = { type: 'string', minLength: 1, maxLength: 400 }, whole = (minimum: number, maximum: number) => ({ type: 'integer', minimum, maximum });
const nullable = (s: unknown) => ({ oneOf: [{ type: 'null' }, s] }), limit = closed({ value: { type: 'number', exclusiveMinimum: 0 }, why: text });
const some = (properties: Record<string, unknown>) => closed(properties, Object.keys(properties));
const flag = { type: 'boolean' }, count = whole(0, 2 ** 31);
const ANSWER = { same: flag, code: text, then: text, solid: flag, volume: { type: 'number' }, faces: count, edges: count, vertices: count, components: count, genus: count, watertight: flag, status: text, hits: count, wrong: count, right: count, first: count, shown: count, within: { type: 'number', exclusiveMinimum: 0, maximum: 1 } };
/** Numbers that say how large an input is. Each kind of input has its own names. */
const SIZES = ['numbers', 'side', 'questions', 'pairs', 'budget', 'rows', 'length', 'width', 'declarations', 'withheld', 'lamps', 'triangles', 'rays'];
const SCHEMA = closed({
  schema: { const: MANIFEST_SCHEMA }, version: text, about: text,
  workloads: { type: 'array', minItems: 1, maxItems: 100, items: closed({
    id: { type: 'string', pattern: '^[a-z0-9]+(-[a-z0-9]+)*$' }, class: { enum: [...CLASSES] }, task: nullable(text), question: text, needs: { type: 'array', minItems: 1, items: { enum: [...NEEDS] } },
    input: nullable(closed({ make: text, size: some({ bytes: whole(0, 2 ** 30), outer: whole(3, 10_000), inner: whole(1, 10_000), ...Object.fromEntries(SIZES.map((s) => [s, whole(1, 2 ** 24)])) }), sha256: { type: 'string', pattern: HEX64.source } })),
    expected: nullable(some(ANSWER)), baseline: nullable(text), warmup: whole(0, 100), samples: whole(1, 10_000), concurrency: whole(1, 64), timeoutMs: whole(1, 3_600_000),
    limits: closed({ p95Ms: limit, speedup: limit, peakBytes: limit }, ['p95Ms', 'speedup', 'peakBytes']), limitsSet: { enum: ['before any measurement', 'after a first look'] },
  }) },
});

export function checkManifest(value: unknown): { manifest: Manifest; digest: string } {
  const refuse = (why: string): never => { throw new Refusal('BENCHMARK_MANIFEST', why); };
  const problem = validate(SCHEMA, value).errors[0];
  if (problem) refuse(JSON.stringify(problem));
  const manifest = value as Manifest;
  if (new Set(manifest.workloads.map((w) => w.id)).size !== manifest.workloads.length) refuse('an id is there twice');
  for (const w of manifest.workloads) {
    if (w.samples < MIN_TAIL_SAMPLES) refuse(`${w.id}: ${w.samples} samples give no 95th percentile`);
    if (!Object.keys(w.limits).length) refuse(`${w.id}: no limit is set`);
    if (w.limits.speedup && !w.baseline) refuse(`${w.id}: faster than what?`);
    if (w.task !== null && (!w.input || !w.expected)) refuse(`${w.id}: can run, but names no input or no expected answer`);
    if (w.class === 'gpu' && !w.needs.some((n) => n.endsWith('-gpu'))) refuse(`${w.id}: a GPU result needs a GPU`);
    if (['inference', 'ranker'].includes(w.class) && !w.needs.includes('approved-weights')) refuse(`${w.id}: a model needs approved weights`);
  }
  return { manifest, digest: digestJson(manifest) };
}
