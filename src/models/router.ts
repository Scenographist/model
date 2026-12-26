// Picks a model for a task, or says why none will do. Filters first: authority,
// rights, integrity, device, budget. Only then results, and only results measured
// here. Publisher scores never count, and hosted inference has no path at all.
import { digestJson, HEX64 } from '../core/digest.ts';
import { validate } from '../core/json-schema.ts';
import { Refusal } from '../core/refusal.ts';
import { withdrawnParts, type Withdrawals } from './dossier.ts';
import { type Build, buildDigest, type Candidate, DATA_CLASSES, type DataClass, type Fact, isGenerator, isSealed, type Modality, type Platform, type Role, ROLES, type SealedRegistry, valueOf, weightBytes } from './registry.ts';

/** The product's classes of work at the pin, with the observed pass rate each one needs. */
export const CLASS_BARS = Object.freeze({ routine: 0.9, 'isolated-feature': 0.85, ci: 0.85, numerical: 0.85, 'cross-file': 0.8, security: 1, provenance: 1 });
export type TaskClass = keyof typeof CLASS_BARS;

export interface Task {
  readonly role: Role;
  readonly data: DataClass;
  /** Input and output together. */
  readonly contextTokens: number;
  readonly input: readonly Modality[];
  readonly needsTools: boolean;
  readonly taskClass: TaskClass;
  /** The budget for one task. */
  readonly maxSeconds: number;
}

export interface Host {
  readonly platform: Platform;
  readonly runtime: string;
  /** Null when nobody measured it. */
  readonly memoryBytes: number | null;
}

export const RESULT_SCHEMA = 'sceno.model.role-result/v1';
interface Tally { readonly passes: number; readonly trials: number }

/** One measured comparison for one role. */
export interface RoleResult {
  readonly schema: typeof RESULT_SCHEMA;
  readonly role: Role;
  readonly buildDigest: string;
  /** `published-benchmark` can be recorded, and never qualifies. */
  readonly origin: 'sealed-evaluation' | 'published-benchmark';
  readonly suiteDigest: string;
  readonly taskClass: TaskClass;
  /** What it was measured on. A result holds for this runtime and platform only. */
  readonly runtime: string;
  readonly platform: Platform;
  /** The time limit each task had. Passing within a longer one says nothing about a shorter one. */
  readonly secondsPerTask: number;
  readonly runner: string;
  readonly scorer: string;
  readonly result: Tally;
  /** The same tasks with the simplest thing that could work. */
  readonly baseline: Tally & { readonly name: string };
  /** The same tasks with a stronger model, or why there is no such run. */
  readonly stronger: (Tally & { readonly name: string }) | { readonly unavailable: string };
}

const closed = (properties: Record<string, unknown>) => ({ type: 'object', additionalProperties: false, required: Object.keys(properties), properties });
const count = { type: 'integer', minimum: 0, maximum: 1_000_000 };
const name = { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$' };
const sha = { type: 'string', pattern: HEX64.source };
const RESULT_JSON_SCHEMA = closed({
  schema: { const: RESULT_SCHEMA }, role: { enum: [...ROLES] }, buildDigest: sha, origin: { enum: ['sealed-evaluation', 'published-benchmark'] }, suiteDigest: sha,
  taskClass: { enum: Object.keys(CLASS_BARS) }, runtime: name, platform: { enum: ['cuda', 'metal', 'cpu'] }, secondsPerTask: { type: 'integer', minimum: 1, maximum: 86_400 }, runner: name, scorer: name,
  result: closed({ passes: count, trials: count }), baseline: closed({ name, passes: count, trials: count }),
  stronger: { oneOf: [closed({ name, passes: count, trials: count }), closed({ unavailable: { type: 'string', minLength: 1, maxLength: 300 } })] },
});
const TASK_JSON_SCHEMA = closed({
  role: { enum: [...ROLES] }, data: { enum: [...DATA_CLASSES] }, contextTokens: { type: 'integer', minimum: 1 },
  input: { type: 'array', minItems: 1, maxItems: 4, uniqueItems: true, items: { enum: ['text', 'image', 'video', 'audio'] } }, needsTools: { type: 'boolean' },
  taskClass: { enum: Object.keys(CLASS_BARS) }, maxSeconds: { type: 'integer', minimum: 1, maximum: 86_400 },
});
const HOST_JSON_SCHEMA = closed({ platform: { enum: ['cuda', 'metal', 'cpu'] }, runtime: name, memoryBytes: { anyOf: [{ type: 'null' }, { type: 'integer', minimum: 1 }] } });

/** The product's defaults (specialists.mjs) at the pin, plus its memory reserve. An exact tie margin abstains here. */
export const POLICY = Object.freeze({ minTrials: 20, minLowerBound: 0.7, tieMargin: 0.02, z: 1.96, memoryReserve: 0.2 });

/** Lower end of the Wilson interval of a pass rate, as the product computes it. */
export function wilsonLower({ passes, trials }: Tally, z = POLICY.z): number {
  if (!trials) return 0;
  const p = passes / trials;
  const z2 = z * z;
  return (p + z2 / (2 * trials) - z * Math.sqrt((p * (1 - p) + z2 / (4 * trials)) / trials)) / (1 + z2 / trials);
}

export interface Rejection { readonly candidate: string; readonly build: string | null; readonly codes: readonly string[] }

/** The comparisons a decision rests on, kept apart. */
export interface Evidence extends Pick<RoleResult, 'suiteDigest' | 'result' | 'baseline' | 'stronger' | 'runner' | 'scorer'> { readonly resultDigest: string }

export type Decision = {
  readonly role: Role;
  readonly registryDigest: string;
  readonly taskDigest: string;
  readonly hostDigest: string;
  readonly rejected: readonly Rejection[];
} & (
  | { readonly outcome: 'routed'; readonly candidate: string; readonly build: string; readonly memoryBytes: number; readonly lowerBound: number; readonly evidence: Evidence }
  | { readonly outcome: 'abstain'; readonly reason: string }
);

/** Reasons that hold for the model whichever build is used. */
function candidateProblems(c: Candidate, task: Task, real: boolean): string[] {
  const out: string[] = [];
  if (real) out.push('REAL_ROUTING_DISABLED');
  if (task.role === 'hosted-comparison') out.push('HOSTED_DISABLED');
  if (c.admission.status !== 'approved') out.push('ADMISSION_PENDING');
  if (c.status === 'historical') out.push('SUPERSEDED');
  const kind = task.role === 'embedding' ? 'embedding' : task.role === 'reranking' ? 'reranker' : 'chat';
  if (isGenerator(c.kind)) out.push('GENERATOR_NOT_ADMITTED');
  else if (c.kind !== kind) out.push('WRONG_KIND');
  if (!c.permittedUses.some((u) => u.role === task.role && u.data === task.data)) out.push('USE_NOT_PERMITTED');
  const context = valueOf(c.contextTokens);
  if (context === null) out.push('CONTEXT_UNKNOWN');
  else if (task.contextTokens > context) out.push('CONTEXT_EXCEEDED');
  const input = valueOf(c.modalities);
  if (input === null) out.push('MODALITY_UNKNOWN');
  else if (!task.input.every((m) => input.includes(m))) out.push('MODALITY_UNSUPPORTED');
  if (task.needsTools && c.toolCallParser.status === 'unknown') out.push('TOOL_PARSER_UNKNOWN');
  return out;
}

function buildProblems(c: Candidate, b: Build, task: Task, host: Host): string[] {
  const out: string[] = [];
  // Integrity: a publisher's digest shows what should be there, not what is.
  if (b.revision.status === 'unknown') out.push('REVISION_UNKNOWN');
  if (b.files.status !== 'verified') out.push('FILES_UNVERIFIED');
  const unverified = (what: string, f: Fact<unknown>): void => { if (f.status !== 'verified') out.push(`${what}_${f.status === 'unknown' ? 'UNKNOWN' : 'UNVERIFIED'}`); };
  if (b.tokenizerSha256.status !== 'verified') out.push('TOKENIZER_UNVERIFIED');
  if (c.kind === 'chat' && b.chatTemplateSha256.status !== 'verified') out.push('CHAT_TEMPLATE_UNVERIFIED');
  if (c.processorSha256 !== null && b.processorSha256 !== null) {
    const [want, have] = [valueOf(c.processorSha256), valueOf(b.processorSha256)];
    if (want === null || have === null) out.push('PROCESSOR_UNKNOWN');
    else if (want !== have) out.push('PROCESSOR_CHANGED');
    else unverified('PROCESSOR', b.processorSha256);
  }
  // Rights: the license of a family says nothing about somebody's conversion of it.
  const license = valueOf(b.license);
  if (license === null) out.push('LICENSE_MISSING');
  else if (b.license.status !== 'verified' || license.textSha256 === null || license.reviewedBy === null) out.push('LICENSE_UNREVIEWED');
  // Device.
  const runtimes = valueOf(b.runtimes);
  const runtime = runtimes?.find((r) => r.name === host.runtime && r.platform === host.platform);
  if (!runtimes || b.runtimes.status !== 'verified') unverified('RUNTIME', b.runtimes);
  else if (!runtime) out.push('RUNTIME_UNSUPPORTED');
  else if (!task.input.every((m) => runtime.modalities.includes(m))) out.push('RUNTIME_MODALITY_UNSUPPORTED');
  const memory = valueOf(b.memoryBytes);
  if (memory === null || b.memoryBytes.status !== 'verified') unverified('MEMORY', b.memoryBytes);
  if (memory !== null) {
    const [total, bits, files] = [valueOf(c.totalParameters), valueOf(b.bitsPerWeight), valueOf(b.files)];
    // Catches an estimate made from the active parameters of a mixture of experts.
    const floor = Math.max(files?.reduce((s, f) => s + f.bytes, 0) ?? 0, total !== null && bits !== null ? weightBytes(total, bits) : 0);
    if (total === null || bits === null) out.push('SIZE_UNKNOWN');
    if (memory < floor) out.push('MEMORY_IMPLAUSIBLE');
    if (host.memoryBytes === null) out.push('HOST_MEMORY_UNKNOWN');
    else if (memory > host.memoryBytes * (1 - POLICY.memoryReserve)) out.push('INSUFFICIENT_MEMORY');
  }
  return out;
}

/** Results for this build and role, narrowed to this kind of work on this kind of host. */
const relevant = (results: readonly RoleResult[], task: Task, host: Host): RoleResult[] =>
  results.filter((r) => r.origin === 'sealed-evaluation' && r.taskClass === task.taskClass && r.runtime === host.runtime && r.platform === host.platform);

function resultProblems(results: readonly RoleResult[], task: Task, host: Host): string[] {
  const measured = relevant(results, task, host);
  if (!measured.length) return [!results.length ? 'NOT_EVALUATED' : results.some((r) => r.origin === 'sealed-evaluation') ? 'NOT_EVALUATED_HERE' : 'PUBLISHED_SCORE_ONLY'];
  if (measured.length > 1) return ['CONFLICTING_RESULTS']; // choosing one would be choosing the answer
  const [r] = measured as [RoleResult];
  const out: string[] = [];
  if (r.runner === r.scorer) out.push('SELF_SCORED');
  if (r.result.trials < POLICY.minTrials) out.push('TOO_FEW_TRIALS');
  if (r.secondsPerTask > task.maxSeconds) out.push('OVER_BUDGET');
  if (wilsonLower(r.result) < POLICY.minLowerBound || r.result.passes / r.result.trials < CLASS_BARS[task.taskClass]) out.push('BELOW_BAR');
  if (r.baseline.trials !== r.result.trials || ('trials' in r.stronger && r.stronger.trials !== r.result.trials)) out.push('COMPARISON_UNMATCHED');
  else if (r.result.passes <= r.baseline.passes) out.push('NO_BETTER_THAN_BASELINE');
  return out;
}

const checked = <T>(schema: unknown, value: unknown, what: string): T => {
  const { valid, errors } = validate(schema as Record<string, unknown>, value);
  if (!valid) throw new Refusal('INVALID_REQUEST', errors.map((e) => `${what}${e.path || '/'} ${e.message}`));
  return structuredClone(value) as T;
};

/** Deterministic: the same inputs always give the same decision. Whoever keeps a list of withdrawals has to pass it. */
export function route(sealed: SealedRegistry, givenTask: unknown, givenHost: unknown, givenResults: readonly unknown[] = [], withdrawals: Withdrawals | null = null): Decision {
  if (!isSealed(sealed)) throw new Refusal('INVALID_REGISTRY', 'the registry was not sealed here');
  const { registry, digest } = sealed;
  const task = checked<Task>(TASK_JSON_SCHEMA, givenTask, 'task');
  const host = checked<Host>(HOST_JSON_SCHEMA, givenHost, 'host');
  const results = givenResults.map((r) => checked<RoleResult>(RESULT_JSON_SCHEMA, r, 'result'));
  for (const r of results) for (const t of [r.result, r.baseline, ...('trials' in r.stronger ? [r.stronger] : [])]) if (t.passes > t.trials) throw new Refusal('INVALID_REQUEST', 'a result passes more trials than it had');

  const rejected: Rejection[] = [];
  const qualified: { candidate: string; build: string; memoryBytes: number; lowerBound: number; evidence: Evidence }[] = [];
  for (const candidateId of registry.roles[task.role]) {
    const c = registry.candidates.find((x) => x.id === candidateId)!;
    const shared = candidateProblems(c, task, registry.kind === 'real');
    if (!c.builds.length) rejected.push({ candidate: c.id, build: null, codes: [...shared, 'NO_BUILD'] });
    for (const b of c.builds) {
      const own = results.filter((r) => r.role === task.role && r.buildDigest === buildDigest(c, b));
      const codes = [...(withdrawals ? withdrawnParts(sealed, c.id, b.id, withdrawals) : []), ...shared, ...buildProblems(c, b, task, host), ...resultProblems(own, task, host)];
      if (codes.length) rejected.push({ candidate: c.id, build: b.id, codes });
      else {
        const [r] = relevant(own, task, host) as [RoleResult];
        const { suiteDigest, result, baseline, stronger, runner, scorer } = r;
        qualified.push({ candidate: c.id, build: b.id, memoryBytes: valueOf(b.memoryBytes)!, lowerBound: wilsonLower(result), evidence: { resultDigest: digestJson(r), suiteDigest, result, baseline, stronger, runner, scorer } });
      }
    }
  }
  const base = { role: task.role, registryDigest: digest, taskDigest: digestJson(task), hostDigest: digestJson(host), rejected };
  const abstain = (reason: string): Decision => ({ ...base, outcome: 'abstain', reason });
  if (!registry.roles[task.role].length) return abstain('NO_CANDIDATE');
  if (!qualified.length) return abstain('NONE_QUALIFIED');
  if (new Set(qualified.map((q) => q.evidence.suiteDigest)).size > 1) return abstain('DIFFERENT_SUITES');
  // The smallest that qualifies. Size is memory, so a sparse model is not small for being sparse.
  const least = Math.min(...qualified.map((q) => q.memoryBytes));
  const smallest = qualified.filter((q) => q.memoryBytes === least).sort((x, y) => y.lowerBound - x.lowerBound);
  const [best, second] = smallest;
  if (second && best!.lowerBound - second.lowerBound <= POLICY.tieMargin) return abstain('UNRESOLVED_TIE');
  const { candidate, build, memoryBytes, lowerBound, evidence } = best!;
  return { ...base, outcome: 'routed', candidate, build, memoryBytes, lowerBound, evidence };
}

/** A modest task for a role, to ask what the registry would do about it. */
export const probeTask = (role: Role): Task =>
  ({ role, data: 'public', contextTokens: role === 'long-context' ? 200_000 : 4_096, input: role === 'visual-reasoning' ? ['text', 'image'] : ['text'], needsTools: role === 'structured-tools', taskClass: 'cross-file', maxSeconds: 600 });
