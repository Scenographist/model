// From single timings to a table. Everything is computed again from the samples
// each time it is read. What was not measured stays blocked, and is never zero.
import { digestJson, HEX64 } from '../../core/digest.ts';
import { validate } from '../../core/json-schema.ts';
import { available, map, type Observed, unavailable } from '../hardware/observation.ts';
import { type Summary, summarize } from '../hardware/receipt.ts';
import type { HostRecord } from '../hardware/host.ts';
import { checkManifest, type Need, type WorkClass, type Workload } from './manifest.ts';

export const RECEIPT_SCHEMA = 'scenographist-model.native-benchmark-receipt/v1';
export const FAILURES = ['wrong-answer', 'timeout', 'out-of-memory', 'crash', 'refused'] as const;
export type Failure = (typeof FAILURES)[number];
export interface Run { readonly ms: number | null; readonly failure: Failure | null }
export interface Measured {
  readonly workload: string;
  readonly status: 'ran';
  /** What answered: a fixture, a calculation or a model. A fixture shows that the harness works, and qualifies nothing. */
  readonly evidence: 'fixture' | 'computed' | 'model';
  readonly program: { readonly name: string; readonly sha256: string; readonly version: string };
  readonly device: { readonly kind: 'cpu' | 'software-gpu' | 'gpu'; readonly name: string };
  readonly inputSha256: string;
  readonly expectedSha256: string;
  /** Each attempt after the warm-up, in order, also the ones that failed. */
  readonly runs: readonly Run[];
  readonly baseline: readonly Run[] | null;
  readonly peakBytes: number | null;
  /** Time inside the process, as it says itself. The rest of a run is packing, copying and checking. */
  readonly insideMs: readonly number[] | null;
  /** From the start of the process to its first answer, on a machine that has read the files before. */
  readonly coldMs?: number;
  /** The largest error of all attempts, where a computer has to round. */
  readonly error?: number;
}
/** `unsupported`: this kind of machine can never run it. */
export interface Blocked { readonly workload: string; readonly status: 'blocked' | 'unsupported'; readonly missing: readonly string[] }
export interface Receipt {
  readonly schema: typeof RECEIPT_SCHEMA;
  readonly manifestSha256: string;
  readonly commit: string;
  /** False when files differed from the commit. Then nobody can repeat it. */
  readonly clean: boolean;
  readonly at: string;
  readonly host: HostRecord;
  readonly toolchain: Readonly<Record<string, string>>;
  readonly results: readonly (Measured | Blocked)[];
}
export interface Row {
  readonly workload: string; readonly class: WorkClass; readonly verdict: 'met' | 'not met' | 'failed' | 'fixture only' | 'software only' | 'blocked' | 'unsupported' | 'invalid'; readonly reasons: readonly string[];
  readonly attempts: number; readonly failures: number; readonly time: Summary; readonly baseline: Summary; readonly speedup: Observed; readonly perSecond: Observed; readonly outsideMs: Observed; readonly cold: Observed; readonly error: Observed; readonly peakBytes: Observed;
}
const closed = (properties: Record<string, unknown>, optional: readonly string[] = []) => ({ type: 'object', additionalProperties: false, required: Object.keys(properties).filter((k) => !optional.includes(k)), properties });
const orNull = (s: unknown) => ({ oneOf: [{ type: 'null' }, s] }), text = { type: 'string', minLength: 1, maxLength: 400 }, hex = { type: 'string', pattern: HEX64.source };
const RUNS = { type: 'array', maxItems: 10_000, items: closed({ ms: orNull({ type: 'number' }), failure: orNull({ enum: [...FAILURES] }) }) };
const RAN = closed({
  coldMs: { type: 'number', minimum: 0 }, error: { type: 'number', minimum: 0 },
  workload: text, status: { const: 'ran' }, evidence: { enum: ['fixture', 'computed', 'model'] }, program: closed({ name: text, sha256: hex, version: text }), device: closed({ kind: { enum: ['cpu', 'software-gpu', 'gpu'] }, name: text }),
  inputSha256: hex, expectedSha256: hex, runs: RUNS, baseline: orNull(RUNS), peakBytes: orNull({ type: 'integer', minimum: 1 }), insideMs: orNull({ type: 'array', maxItems: 10_000, items: { type: 'number', minimum: 0 } }),
}, ['coldMs', 'error']);

export const expectedDigest = (w: Workload): string => digestJson(w.expected);

const none = unavailable('not measured'), nothing = summarize([]);
const times = (runs: readonly Run[]): Summary => summarize(runs.filter((r) => r.failure === null).map((r) => (r.ms === null ? unavailable('no time') : available(r.ms))));
const median = (xs: readonly number[]): Observed => summarize(xs.map(available)).p50;

function row(w: Workload, r: Measured | Blocked | undefined, wrong: readonly string[]): Row {
  const base = { workload: w.id, class: w.class, attempts: 0, failures: 0, time: nothing, baseline: nothing, speedup: none, perSecond: none, outsideMs: none, peakBytes: none, cold: none, error: none };
  if (wrong.length) return { ...base, verdict: 'invalid', reasons: wrong };
  if (!r) return { ...base, verdict: 'blocked', reasons: ['the receipt does not mention it'] };
  if (r.status !== 'ran') return { ...base, verdict: r.status === 'unsupported' ? 'unsupported' : 'blocked', reasons: r.missing.length ? r.missing : ['no reason was given'] };
  // Without these there is nothing to compare with, whatever a receipt says.
  if (w.task === null || !w.input || !w.expected) return { ...base, verdict: 'invalid', reasons: ['the manifest has no program, input or expected answer for it, so nobody can have measured it'] };
  const shape = validate(RAN, r).errors[0];
  if (shape) return { ...base, verdict: 'invalid', reasons: [`${shape.path}: ${shape.message}`] };
  const invalid: string[] = [];
  if (r.inputSha256 !== w.input.sha256) invalid.push('another input than the frozen one');
  if (r.expectedSha256 !== expectedDigest(w)) invalid.push('another expected answer than the frozen one');
  if (r.runs.length !== w.samples) invalid.push(`${r.runs.length} attempts, not ${w.samples}`);
  if (r.runs.concat(r.baseline ?? []).some((x) => (x.failure === null) !== (typeof x.ms === 'number' && Number.isFinite(x.ms) && x.ms >= 0))) invalid.push('an attempt has neither a time nor a failure, or both');
  if ((r.baseline === null) !== (w.baseline === null)) invalid.push('the baseline is missing, or nobody asked for one');
  if (r.baseline && r.baseline.length !== w.samples) invalid.push(`${r.baseline.length} attempts of the baseline, not ${w.samples}`);
  if (r.baseline?.some((x) => x.failure !== null)) invalid.push('the baseline failed, so there is nothing to compare with');
  const software = w.needs.includes('software-gpu');
  if (software && r.device.kind !== 'software-gpu') invalid.push(`${r.device.kind} is not the software driver`);
  if (!software && (w.class === 'gpu' || w.needs.includes('nvidia-gpu') || w.needs.includes('apple-gpu')) && r.device.kind !== 'gpu') invalid.push(`${r.device.kind} is not a GPU`);
  if (w.needs.includes('approved-weights') && r.evidence !== 'model') invalid.push(`${r.evidence} is no model`);
  if (invalid.length) return { ...base, verdict: 'invalid', reasons: invalid };

  const time = times(r.runs), baseline = r.baseline ? times(r.baseline) : nothing, failed = r.runs.filter((x) => x.failure !== null), reasons: string[] = [];
  const speedup = map(baseline.p50, (b) => map(time.p50, (t) => (t > 0 ? available(b / t) : unavailable('too fast to compare'))));
  const peakBytes = r.peakBytes === null ? unavailable('the process did not say') : available(r.peakBytes);
  if (failed.length) reasons.push(`${failed.length} of ${r.runs.length} attempts failed: ${[...new Set(failed.map((x) => x.failure))].join(', ')}`);
  let unknown = false, missed = false;
  const compare = (what: string, seen: Observed, limit: number | undefined, most: boolean): void => {
    if (limit === undefined) return;
    if (seen.state === 'unavailable') { unknown = true; reasons.push(`${what}: ${seen.reason}`); }
    else if (most ? seen.value > limit : seen.value < limit) { missed = true; reasons.push(`${what}: ${Number(seen.value.toPrecision(3))}, the limit is ${limit}`); }
  };
  compare('95th percentile in ms', failed.length ? unavailable('not every attempt worked') : time.p95, w.limits.p95Ms?.value, true);
  compare('times faster', speedup, w.limits.speedup?.value, false);
  compare('peak memory in bytes', peakBytes, w.limits.peakBytes?.value, true);
  const inside = r.insideMs && r.insideMs.length === r.runs.length ? median(r.insideMs) : unavailable('the process did not say');
  return {
    ...base, cold: r.coldMs === undefined ? none : available(r.coldMs), error: r.error === undefined ? none : available(r.error), attempts: r.runs.length, failures: failed.length, time, baseline, speedup, peakBytes,
    perSecond: map(time.p50, (t) => (t > 0 ? available((1000 * w.concurrency) / t) : unavailable('nothing was timed'))),
    outsideMs: map(time.p50, (t) => map(inside, (i) => available(Math.max(0, t - i)))),
    verdict: failed.length ? 'failed' : missed ? 'not met' : unknown ? 'blocked' : r.evidence === 'fixture' && w.class !== 'channel' ? 'fixture only' : software ? 'software only' : 'met', reasons,
  };
}

/** One row for each workload of the manifest. There is no total: classes are never put together. */
export function readReceipt(manifestValue: unknown, receipt: Receipt): Row[] {
  const { manifest, digest } = checkManifest(manifestValue), wrong: string[] = [];
  if (receipt.schema !== RECEIPT_SCHEMA) wrong.push('another schema');
  if (receipt.manifestSha256 !== digest) wrong.push('made for another version of the manifest');
  if (!receipt.clean) wrong.push('the files differed from the commit');
  if (!/^[0-9a-f]{40}$/.test(receipt.commit)) wrong.push('no commit');
  const known = new Set(manifest.workloads.map((w) => w.id));
  for (const r of receipt.results) if (!known.has(r.workload)) wrong.push(`${r.workload} is not in the manifest`);
  if (new Set(receipt.results.map((r) => r.workload)).size !== receipt.results.length) wrong.push('a workload is there twice');
  return manifest.workloads.map((w) => row(w, receipt.results.find((r) => r.workload === w.id), wrong));
}

/** The manifest that a receipt was made for. Old receipts keep the old one. */
export function manifestOf(receipt: Receipt, manifests: readonly unknown[]): unknown {
  return manifests.find((m) => checkManifest(m).digest === receipt.manifestSha256) ?? manifests.at(-1);
}

/** Why a receipt cannot carry the approval of one program for one task, or null. An approval names a receipt by the digest of its file. */
export function approvalProblem(manifest: unknown, receipt: Receipt, task: string, programSha256: string): string | null {
  const rows = readReceipt(manifest, receipt), tasks = checkManifest(manifest).manifest.workloads.filter((w) => w.task === task);
  if (!tasks.length) return `no workload measures ${task}`;
  for (const w of tasks) {
    const row = rows.find((r) => r.workload === w.id), result = receipt.results.find((r) => r.workload === w.id);
    if (result?.status === 'ran' && result.evidence === 'fixture') return `${w.id} was measured with a fixture`;
    if (row?.verdict !== 'met') return `${w.id}: ${row?.verdict ?? 'blocked'}`;
    if (result?.status !== 'ran' || result.program.sha256 !== programSha256) return `${w.id} was measured with another program`;
  }
  return null;
}

const MISSING: Readonly<Record<Need, string>> = {
  cpu: 'a CPU', torch: 'the locked Python environment with PyTorch', 'software-gpu': 'a software driver for Vulkan', blender: 'the pinned Blender', 'nvidia-gpu': 'an NVIDIA GPU', 'apple-gpu': 'an Apple GPU',
  'approved-weights': 'weights that the owner approved', 'sealed-holdout': 'tasks that a person outside this team keeps sealed',
};
export const missing = (w: Workload, there: ReadonlySet<Need>): string[] => w.needs.filter((n) => !there.has(n)).map((n) => `needs ${MISSING[n]}`);

const show = (o: Observed, unit = ''): string => (o.state === 'available' ? `${Number(o.value.toPrecision(3))}${unit}` : '–');
export function table(rows: readonly Row[]): string {
  const line = (r: Row): string => `| ${r.workload} | ${r.verdict} | ${r.attempts ? `${r.attempts - r.failures} of ${r.attempts}` : '–'} | ${show(r.time.p50)} | ${show(r.time.p95)} | ${show(r.outsideMs)} | ${show(r.baseline.p50)} | ${show(r.speedup, '×')} | ${show(map(r.peakBytes, (b) => available(b / 2 ** 20)))} | ${show(r.cold)} | ${show(r.error)} | ${r.reasons.join('; ') || '–'} |`;
  return [...new Set(rows.map((r) => r.class))].map((c) => [`**${c}**`, '', '| Workload | Verdict | Worked | p50 ms | p95 ms | Outside the kernel, ms | Baseline p50 ms | Faster by | Peak MB | First answer, ms | Largest error | Why |', '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |', ...rows.filter((r) => r.class === c).map(line)].join('\n')).join('\n\n');
}
