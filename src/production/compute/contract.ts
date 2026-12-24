// What may be asked of a compute provider, and what comes back. A job names a
// recipe from a fixed list. It cannot carry code, a command, a URL or free text.
import { digestJson, HEX64, sha256 } from '../../core/digest.ts';
import { validate } from '../../core/json-schema.ts';
import { Refusal } from '../../core/refusal.ts';

/** Each has its own queue. An interactive browser preview is not a job and has none. */
export const WORKLOADS = ['inference', 'offline-render', 'conversion', 'simulation', 'reconstruction'] as const;
export type Workload = (typeof WORKLOADS)[number];
export const DEVICE_CLASSES = ['cuda', 'metal', 'cpu'] as const;
export type DeviceClass = (typeof DEVICE_CLASSES)[number];

export type ParamSpec =
  | { readonly kind: 'choice'; readonly values: readonly string[] }
  | { readonly kind: 'integer' | 'number'; readonly min: number; readonly max: number }
  | { readonly kind: 'flag' };

/** Written by us, never by the caller. */
export interface Recipe {
  readonly id: string;
  readonly version: number;
  readonly workload: Workload;
  readonly imageDigest: string;
  readonly inputs: readonly string[];
  readonly params: Readonly<Record<string, ParamSpec>>;
  /** `magic` is the hex of the bytes every such file starts with. */
  readonly outputs: readonly { readonly name: string; readonly magic: string }[];
  /** Including `cpu` makes a CPU fallback possible; a job must still ask for it. */
  readonly deviceClasses: readonly DeviceClass[];
  readonly limits: JobLimits & { readonly inputBytes: number };
}

export interface JobLimits {
  /** Time on a device, over all attempts. */
  readonly wallMs: number;
  /** From submission until the job is given up, wherever it is. */
  readonly deadlineMs: number;
  readonly outputBytes: number;
}

export const JOB_REQUEST_SCHEMA = 'sceno.model.compute-request/v1';

export interface JobRequest {
  readonly schema: typeof JOB_REQUEST_SCHEMA;
  readonly idempotencyKey: string;
  readonly submittedBy: string;
  readonly workload: Workload;
  readonly recipe: { readonly id: string; readonly version: number };
  readonly imageDigest: string;
  readonly inputs: readonly { readonly name: string; readonly sha256: string; readonly bytes: number }[];
  readonly params: Readonly<Record<string, string | number | boolean>>;
  readonly device: { readonly class: DeviceClass; readonly minMemoryBytes: number; readonly allowCpuFallback: boolean };
  readonly limits: JobLimits;
  /** The most this job may cost. Nothing but zero is accepted. */
  readonly maxCostCents: 0;
}

const closed = (properties: Record<string, unknown>) => ({ type: 'object', additionalProperties: false, required: Object.keys(properties), properties });
const list = (items: unknown, minItems: number, maxItems: number) => ({ type: 'array', minItems, maxItems, items });
const count = (maximum: number) => ({ type: 'integer', minimum: 1, maximum });
const name = { type: 'string', pattern: '^[a-z0-9][a-z0-9_-]{0,63}$' };
const fileName = { type: 'string', pattern: '^[a-z0-9][a-z0-9_-]{0,59}(\\.[a-z0-9]{1,8})?$' };
const sha = { type: 'string', pattern: HEX64.source };
const MAX_BYTES = 2 ** 40;
const limits = { wallMs: count(3_600_000), deadlineMs: count(86_400_000), outputBytes: count(2 ** 30) };

const RECIPE_JSON_SCHEMA = closed({
  id: name, version: count(1_000_000), workload: { enum: [...WORKLOADS] }, imageDigest: sha, inputs: list(name, 0, 32),
  params: { type: 'array', maxItems: 32, items: { oneOf: [
    closed({ name, kind: { const: 'choice' }, values: list(name, 1, 32) }),
    closed({ name, kind: { enum: ['integer', 'number'] }, min: { type: 'number' }, max: { type: 'number' } }),
    closed({ name, kind: { const: 'flag' } }),
  ] } },
  outputs: list(closed({ name: fileName, magic: { type: 'string', pattern: '^([0-9a-f]{2}){1,16}$' } }), 1, 32),
  deviceClasses: { ...list({ enum: [...DEVICE_CLASSES] }, 1, 3), uniqueItems: true },
  limits: closed({ ...limits, inputBytes: count(MAX_BYTES) }),
});

const REQUEST_JSON_SCHEMA = closed({
  schema: { const: JOB_REQUEST_SCHEMA }, idempotencyKey: { type: 'string', pattern: '^[A-Za-z0-9_-]{8,128}$' }, submittedBy: name,
  workload: { enum: [...WORKLOADS] }, recipe: closed({ id: name, version: count(1_000_000) }), imageDigest: sha,
  inputs: list(closed({ name, sha256: sha, bytes: count(MAX_BYTES) }), 0, 32),
  device: closed({ class: { enum: [...DEVICE_CLASSES] }, minMemoryBytes: count(MAX_BYTES), allowCpuFallback: { type: 'boolean' } }),
  limits: closed(limits), maxCostCents: { type: 'integer', minimum: 0 },
});

const distinct = (values: readonly string[]): boolean => new Set(values).size === values.length;

/** Checks and copies the fixed list of recipes. */
export function sealRecipes(recipes: readonly Recipe[]): ReadonlyMap<string, Recipe> {
  const out = new Map<string, Recipe>();
  for (const given of recipes) {
    const recipe = structuredClone(given);
    const params = Object.entries(recipe.params).map(([key, spec]) => ({ name: key, ...spec }));
    const { valid, errors } = validate(RECIPE_JSON_SCHEMA, { ...recipe, params });
    if (!valid) throw new Refusal('INVALID_RECIPE', errors.map((e) => `${e.path || '/'} ${e.message}`));
    if (!distinct(recipe.inputs) || !distinct(recipe.outputs.map((o) => o.name))) throw new Refusal('INVALID_RECIPE', 'a file is listed twice');
    const key = `${recipe.id}@${recipe.version}`;
    if (out.has(key)) throw new Refusal('INVALID_RECIPE', `${key} is listed twice`);
    out.set(key, recipe);
  }
  return out;
}

function paramProblem(spec: ParamSpec, value: unknown): boolean {
  if (spec.kind === 'choice') return !spec.values.includes(value as string);
  if (spec.kind === 'flag') return typeof value !== 'boolean';
  if (typeof value !== 'number' || !Number.isFinite(value) || value < spec.min || value > spec.max) return true;
  return spec.kind === 'integer' && !Number.isSafeInteger(value);
}

export interface SealedRequest { readonly request: JobRequest; readonly digest: string; readonly recipe: Recipe; readonly jobId: string }

/** Refuses a request, or returns a private copy with its digest. Creates nothing. */
export function sealRequest(given: unknown, recipes: ReadonlyMap<string, Recipe>): SealedRequest {
  let request: JobRequest;
  let digest: string;
  try {
    digest = digestJson(given); // refuses proxies, getters and anything else JSON cannot hold
    request = structuredClone(given) as JobRequest;
  } catch { throw new Refusal('INVALID_REQUEST', 'not a plain JSON document'); }
  if (request === null || typeof request !== 'object' || Array.isArray(request)) throw new Refusal('INVALID_REQUEST', 'not an object');
  const { params, ...rest } = request;
  const { valid, errors } = validate(REQUEST_JSON_SCHEMA, rest);
  if (!valid) throw new Refusal('INVALID_REQUEST', errors.map((e) => `${e.path || '/'} ${e.message}`));
  if (params === null || typeof params !== 'object' || Array.isArray(params)) throw new Refusal('INVALID_REQUEST', '/params must be an object');
  if (request.maxCostCents !== 0) throw new Refusal('MONEY_REFUSED', 'the monetary ceiling must be zero');

  const recipe = recipes.get(`${request.recipe.id}@${request.recipe.version}`);
  if (!recipe) throw new Refusal('UNKNOWN_RECIPE', 'the recipe is not on the list');
  if (recipe.workload !== request.workload) throw new Refusal('WORKLOAD_MISMATCH', `the recipe belongs to ${recipe.workload}`);
  if (recipe.imageDigest !== request.imageDigest) throw new Refusal('IMAGE_MISMATCH', 'the image is not the one the recipe pins');
  const names = request.inputs.map((i) => i.name);
  if (!distinct(names) || names.length !== recipe.inputs.length || !names.every((n) => recipe.inputs.includes(n))) throw new Refusal('INPUT_REFUSED', `the recipe takes exactly: ${recipe.inputs.join(', ') || 'nothing'}`);
  const keys = Object.keys(params);
  const wrong = [...new Set([...keys, ...Object.keys(recipe.params)])].filter((k) => !Object.hasOwn(recipe.params, k) || !Object.hasOwn(params, k) || paramProblem(recipe.params[k]!, params[k]));
  if (wrong.length) throw new Refusal('PARAMETER_REFUSED', `${wrong.length} parameter(s) are missing, unknown or outside the recipe`);
  if (!recipe.deviceClasses.includes(request.device.class)) throw new Refusal('CAPABILITY_REFUSED', `the recipe does not run on ${request.device.class}`);
  if (request.device.allowCpuFallback && !recipe.deviceClasses.includes('cpu')) throw new Refusal('CAPABILITY_REFUSED', 'the recipe has no CPU fallback');
  const over = (['wallMs', 'deadlineMs', 'outputBytes'] as const).filter((k) => request.limits[k] > recipe.limits[k]);
  if (over.length) throw new Refusal('BUDGET_REFUSED', over.map((k) => `${k} is over the recipe's ${recipe.limits[k]}`));
  if (request.inputs.reduce((sum, i) => sum + i.bytes, 0) > recipe.limits.inputBytes) throw new Refusal('BUDGET_REFUSED', `the inputs are over the recipe's ${recipe.limits.inputBytes} bytes`);
  return { request, digest, recipe, jobId: `job-${sha256(`${request.submittedBy}\n${request.idempotencyKey}`).slice(0, 32)}` };
}

export const DEVICE_REPORT_SCHEMA = 'sceno.model.compute-device/v1';

/** What a device says it is. Nothing here can check a real one, so only synthetic reports are taken. */
export interface DeviceReport {
  readonly schema: typeof DEVICE_REPORT_SCHEMA;
  readonly evidence: 'synthetic';
  readonly deviceId: string;
  readonly class: DeviceClass;
  readonly memoryBytes: number;
  /** The API the device was opened with. It must be the one its class needs. */
  readonly api: 'cuda' | 'metal' | 'none';
  readonly workloads: readonly Workload[];
}

const DEVICE_JSON_SCHEMA = closed({
  schema: { const: DEVICE_REPORT_SCHEMA }, evidence: { type: 'string' }, deviceId: name, class: { enum: [...DEVICE_CLASSES] }, memoryBytes: count(MAX_BYTES),
  api: { enum: ['cuda', 'metal', 'none'] }, workloads: { ...list({ enum: [...WORKLOADS] }, 1, WORKLOADS.length), uniqueItems: true },
});

export function sealDevice(given: unknown): { report: DeviceReport; digest: string } {
  const { valid, errors } = validate(DEVICE_JSON_SCHEMA, given);
  if (!valid) throw new Refusal('INVALID_DEVICE', errors.map((e) => `${e.path || '/'} ${e.message}`));
  const report = structuredClone(given) as DeviceReport;
  if (report.evidence !== 'synthetic') throw new Refusal('DEVICE_EVIDENCE_REFUSED', 'nothing here can verify a real device');
  if (report.api !== (report.class === 'cpu' ? 'none' : report.class)) throw new Refusal('DEVICE_EVIDENCE_REFUSED', `a ${report.class} device cannot be opened with ${report.api}`);
  return { report, digest: digestJson(report) };
}

/**
 * queued -> leased -> running -> completed -> admitted
 * A lost lease goes back to `queued` while attempts remain.
 * `quarantined`: output exists but must not be used. `expired`: out of time or attempts.
 */
export const JOB_STATES = ['queued', 'leased', 'running', 'completed', 'quarantined', 'admitted', 'cancelled', 'failed', 'expired'] as const;
export type JobState = (typeof JOB_STATES)[number];

export const NEXT: Readonly<Record<JobState, readonly JobState[]>> = {
  queued: ['leased', 'cancelled', 'expired'],
  leased: ['running', 'queued', 'cancelled', 'failed', 'expired'],
  running: ['completed', 'queued', 'quarantined', 'cancelled', 'failed', 'expired'],
  completed: ['admitted', 'quarantined'],
  quarantined: [],
  admitted: [],
  cancelled: [],
  failed: [],
  expired: [],
};

/** Proves which worker holds which attempt. A new lease always has a higher epoch. */
export interface LeaseRef { readonly jobId: string; readonly epoch: number; readonly deviceId: string; readonly token: string }

export interface Assignment extends LeaseRef {
  readonly leaseExpiresAt: number;
  readonly request: JobRequest;
  /** The class that does the work, which is `cpu` for a fallback whatever was asked for. */
  readonly executesOn: DeviceClass;
  readonly cpuFallback: boolean;
}

export interface JobStatus {
  readonly jobId: string;
  readonly requestDigest: string;
  readonly workload: Workload;
  readonly state: JobState;
  readonly epoch: number;
  readonly attempts: number;
  /** Why the job is not simply progressing, or null. */
  readonly reason: string | null;
  readonly requestedClass: DeviceClass;
  /** Where the current or last attempt ran. Null while queued. */
  readonly executesOn: DeviceClass | null;
  readonly cpuFallback: boolean;
  /** Who judged the result, and which one. */
  readonly decision: { readonly reviewer: string; readonly receiptDigest: string } | null;
  readonly history: readonly { readonly state: JobState; readonly at: string }[];
}

export const RECEIPT_SCHEMA = 'sceno.model.compute-receipt/v1';

/** A completed job. It is not an admission: nothing here attaches a result to a scene or settles a credit. */
export interface Receipt {
  readonly schema: typeof RECEIPT_SCHEMA;
  readonly evidence: 'synthetic';
  readonly jobId: string;
  readonly requestDigest: string;
  readonly recipe: { readonly id: string; readonly version: number };
  readonly imageDigest: string;
  readonly epoch: number;
  readonly attempts: number;
  readonly deviceReportDigest: string;
  readonly requestedClass: DeviceClass;
  readonly executesOn: DeviceClass;
  readonly cpuFallback: boolean;
  readonly deviceMs: number;
  readonly costCents: 0;
  readonly outputs: readonly { readonly name: string; readonly sha256: string; readonly bytes: number }[];
}

/** What a worker may send. Workers are not trusted to send anything well-formed. */
export const LEASE_JSON_SCHEMA = closed({ jobId: { type: 'string', maxLength: 64 }, epoch: count(Number.MAX_SAFE_INTEGER), deviceId: name, token: { type: 'string', minLength: 1, maxLength: 64 } });
export const COMPLETION_JSON_SCHEMA = closed({
  deviceReportDigest: sha, outputs: list(closed({ name: fileName, sha256: sha, bytes: { type: 'integer', minimum: 0, maximum: MAX_BYTES } }), 0, 32),
});

export const DECISION_SCHEMA = 'sceno.model.compute-decision/v1';

export interface Decision {
  readonly schema: typeof DECISION_SCHEMA;
  readonly jobId: string;
  readonly receiptDigest: string;
  readonly decision: 'admit' | 'quarantine';
  readonly reviewer: string;
}
export const DECISION_JSON_SCHEMA = closed({
  schema: { const: DECISION_SCHEMA }, jobId: { type: 'string', maxLength: 64 }, receiptDigest: sha, decision: { enum: ['admit', 'quarantine'] }, reviewer: name,
});

export interface Capabilities {
  readonly evidence: 'synthetic';
  readonly billing: 'none';
  readonly maxAttempts: number;
  readonly recipes: readonly string[];
  readonly queues: Readonly<Record<Workload, { readonly waiting: number; readonly capacity: number; readonly devices: number }>>;
}

/** The part a caller sees. No provider name, account, price or address appears in it. */
export interface ComputeProvider {
  capabilities(): Capabilities;
  submit(request: unknown): JobStatus;
  status(jobId: string): JobStatus;
  cancel(jobId: string): JobStatus;
  collect(jobId: string): { readonly receipt: Receipt; readonly files: ReadonlyMap<string, Uint8Array> };
}
