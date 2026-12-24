// A compute provider that exists only in this process. It schedules, fences and
// cleans up like a real one would have to, and runs nothing.
import { randomUUID } from 'node:crypto';
import { types } from 'node:util';
import type { Clock } from '../../core/clock.ts';
import { digestJson, sha256 } from '../../core/digest.ts';
import { isPlainObject, validate } from '../../core/json-schema.ts';
import { Refusal } from '../../core/refusal.ts';
import {
  type Assignment, type Capabilities, COMPLETION_JSON_SCHEMA, type ComputeProvider, type Decision, DECISION_JSON_SCHEMA, type DeviceClass, type DeviceReport, type JobState, type JobStatus,
  LEASE_JSON_SCHEMA, type LeaseRef, NEXT, type Receipt, RECEIPT_SCHEMA, type Recipe, sealDevice, type SealedRequest, sealRecipes, sealRequest, type Workload, WORKLOADS,
} from './contract.ts';

export const LEASE_MS = 30_000;
export const MAX_ATTEMPTS = 2;
export const QUEUE_CAPACITY = 16;

/** Why a worker may give up. Only a reset is worth another attempt. */
export const WORKER_FAILURES = ['OUT_OF_MEMORY', 'RECIPE_FAILED', 'DEVICE_RESET'] as const;
export type WorkerFailure = (typeof WORKER_FAILURES)[number];

export interface CompletionReport {
  /** Digest of the report the device registered with. */
  readonly deviceReportDigest: string;
  readonly outputs: readonly { readonly name: string; readonly sha256: string; readonly bytes: number }[];
}

export interface FakeComputeOptions {
  readonly clock: Clock;
  readonly recipes: readonly Recipe[];
  /** Empties an attempt's temporary storage. False or an error means that something may be left. */
  readonly cleanup?: (attempt: string) => boolean;
  /** Makes the secret that a worker needs besides the public job id and epoch. */
  readonly token?: () => string;
}

interface Job extends SealedRequest {
  state: JobState;
  epoch: number;
  attempts: number;
  reason: string | null;
  usedMs: number;
  readonly deadline: number;
  readonly history: { state: JobState; at: string }[];
  lease: { device: Device; token: string; expiresAt: number; startedAt: number | null; cpuFallback: boolean } | null;
  ran: { on: DeviceClass; cpuFallback: boolean } | null;
  decision: { reviewer: string; receiptDigest: string } | null;
  result: { receipt: Receipt; digest: string; files: Map<string, Uint8Array> } | null;
}

interface Device {
  readonly report: DeviceReport;
  readonly digest: string;
  freeBytes: number;
  /** `draining`: a job was taken away and nobody has confirmed that its work stopped. */
  state: 'idle' | 'busy' | 'draining' | 'quarantined';
  /** Temporary storage of one attempt. No other attempt or device can reach it. */
  workspace: { attempt: string; files: Map<string, Uint8Array>; bytes: number } | null;
}

const byteLength = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype) as object, 'byteLength')!.get!;
/** The real size and a private copy, whatever the caller did to the object's own properties. */
function copyBytes(bytes: Uint8Array, limit: number): Uint8Array | null {
  const size = byteLength.call(bytes) as number;
  if (size > limit) return null;
  const copy = new Uint8Array(size);
  copy.set(bytes);
  return copy;
}

export class FakeCompute implements ComputeProvider {
  readonly #clock: Clock;
  readonly #recipes: ReadonlyMap<string, Recipe>;
  readonly #cleanup: (attempt: string) => boolean;
  readonly #token: () => string;
  /** The time of the current call. Read once, so that every rule in a call sees the same moment. */
  #now = 0;
  #cleaning = false;
  readonly #jobs = new Map<string, Job>();
  readonly #devices = new Map<string, Device>();
  readonly #deviceMs: Record<DeviceClass, number> = { cuda: 0, metal: 0, cpu: 0 };

  constructor({ clock, recipes, cleanup = () => true, token = randomUUID }: FakeComputeOptions) {
    this.#clock = clock;
    this.#recipes = sealRecipes(recipes);
    this.#cleanup = cleanup;
    this.#token = token;
  }

  // Callers

  capabilities(): Capabilities {
    this.#sweep();
    const queues = Object.fromEntries(WORKLOADS.map((w) => [w, {
      waiting: this.#waiting(w).length, capacity: QUEUE_CAPACITY,
      devices: [...this.#devices.values()].filter((d) => d.state !== 'quarantined' && d.report.workloads.includes(w)).length,
    }])) as Capabilities['queues'];
    return { evidence: 'synthetic', billing: 'none', maxAttempts: MAX_ATTEMPTS, recipes: [...this.#recipes.keys()], queues };
  }

  /** The same request again returns the same job, whatever has become of it. */
  submit(given: unknown): JobStatus {
    this.#sweep();
    const sealed = sealRequest(given, this.#recipes);
    const known = this.#jobs.get(sealed.jobId);
    if (known) {
      if (known.digest !== sealed.digest) throw new Refusal('IDEMPOTENCY_CONFLICT', 'the key was used for another request');
      return this.#status(known);
    }
    const { workload } = sealed.request;
    if (![...this.#devices.values()].some((d) => this.#suits(sealed, d, d.report.memoryBytes) !== null)) throw new Refusal('CAPABILITY_REFUSED', 'no device can run this job');
    if (this.#waiting(workload).length >= QUEUE_CAPACITY) throw new Refusal('QUEUE_FULL', `the ${workload} queue is full`);
    const now = this.#now;
    const job: Job = {
      ...sealed, state: 'queued', epoch: 0, attempts: 0, reason: null, usedMs: 0, deadline: now + sealed.request.limits.deadlineMs,
      history: [{ state: 'queued', at: new Date(now).toISOString() }], lease: null, ran: null, decision: null, result: null,
    };
    this.#jobs.set(job.jobId, job);
    return this.#status(job);
  }

  status(jobId: string): JobStatus {
    this.#sweep();
    return this.#status(this.#job(jobId));
  }

  /** Final at once. A worker that is still busy has lost its lease and its device drains. */
  cancel(jobId: string): JobStatus {
    this.#sweep();
    const job = this.#job(jobId);
    if (job.state === 'cancelled') return this.#status(job);
    if (!NEXT[job.state].includes('cancelled')) throw new Refusal('WRONG_STATE', `the job is ${job.state}`);
    this.#take(job, this.#now, 'cancelled', 'cancelled by the caller');
    return this.#status(job);
  }

  collect(jobId: string): { receipt: Receipt; files: Map<string, Uint8Array> } {
    this.#sweep();
    const job = this.#job(jobId);
    if (!job.result || (job.state !== 'completed' && job.state !== 'admitted')) throw new Refusal('NO_RESULT', `the job is ${job.state}`);
    return { receipt: structuredClone(job.result.receipt), files: new Map([...job.result.files].map(([n, b]) => [n, b.slice()])) };
  }

  /** Records what an independent reviewer decided. It attaches nothing and settles nothing. */
  recordDecision(given: unknown): JobStatus {
    this.#sweep();
    if (!validate(DECISION_JSON_SCHEMA, given).valid) throw new Refusal('INVALID_DECISION', 'not a closed compute-decision/v1 document');
    const decision = given as Decision;
    const job = this.#job(decision.jobId);
    if (job.state !== 'completed' || !job.result) throw new Refusal('WRONG_STATE', `the job is ${job.state}`);
    if (decision.receiptDigest !== job.result.digest) throw new Refusal('RECEIPT_MISMATCH', 'the decision is about another result');
    if (decision.reviewer === job.request.submittedBy) throw new Refusal('NOT_INDEPENDENT', 'the submitter cannot review the result');
    job.decision = { reviewer: decision.reviewer, receiptDigest: decision.receiptDigest };
    if (decision.decision === 'admit') this.#enter(job, 'admitted', this.#now);
    else { job.result = null; this.#enter(job, 'quarantined', this.#now, 'REVIEW_REFUSED'); }
    return this.#status(job);
  }

  /** Simulated device time per class. There is no money anywhere to count. */
  usage(): { readonly jobs: number; readonly costCents: 0; readonly deviceMs: Readonly<Record<DeviceClass, number>> } {
    this.#sweep();
    return { jobs: this.#jobs.size, costCents: 0, deviceMs: { ...this.#deviceMs } };
  }

  // Hosts

  registerDevice(given: unknown): string {
    this.#sweep();
    const { report, digest } = sealDevice(given);
    if (this.#devices.has(report.deviceId)) throw new Refusal('DEVICE_EXISTS', 'a device registers once');
    this.#devices.set(report.deviceId, { report, digest, freeBytes: report.memoryBytes, state: 'idle', workspace: null });
    return digest;
  }

  deviceState(deviceId: string): Device['state'] {
    this.#sweep();
    return this.#device(deviceId).state;
  }

  /** Other programs use memory too. */
  observeFreeMemory(deviceId: string, freeBytes: number): void {
    this.#sweep();
    const device = this.#device(deviceId);
    if (!Number.isSafeInteger(freeBytes) || freeBytes < 0 || freeBytes > device.report.memoryBytes) throw new Refusal('INVALID_DEVICE', 'not a possible amount of free memory');
    device.freeBytes = freeBytes;
  }

  /** The host reset the device: any job on it is lost, nothing runs any more, and its storage is emptied. */
  resetDevice(deviceId: string): void {
    this.#sweep();
    const device = this.#device(deviceId);
    const job = [...this.#jobs.values()].find((j) => j.lease?.device === device);
    if (job) this.#lose(job, this.#now, 'DEVICE_RESET');
    if (device.state !== 'quarantined') this.#wipe(device);
  }

  // Workers

  /** The oldest waiting job of one workload that suits the device, or null. */
  lease(deviceId: string, workload: Workload): Assignment | null {
    this.#sweep();
    const device = this.#device(deviceId);
    if (device.state !== 'idle') throw new Refusal('DEVICE_UNAVAILABLE', `the device is ${device.state}`);
    if (!device.report.workloads.includes(workload)) throw new Refusal('CAPABILITY_REFUSED', `the device does not take ${workload}`);
    for (const job of this.#waiting(workload)) {
      const how = this.#suits(job, device, device.freeBytes);
      if (how === null) continue;
      const cpuFallback = how === 'fallback';
      job.epoch++;
      job.attempts++;
      const token = this.#token();
      job.lease = { device, token, expiresAt: Math.min(this.#now + LEASE_MS, job.deadline), startedAt: null, cpuFallback };
      job.ran = { on: device.report.class, cpuFallback };
      device.state = 'busy';
      device.workspace = { attempt: `${job.jobId}-${job.epoch}`, files: new Map(), bytes: 0 };
      this.#enter(job, 'leased', this.#now, cpuFallback ? `CPU fallback: no ${job.request.device.class} device can run this` : null);
      return { jobId: job.jobId, epoch: job.epoch, deviceId, token, leaseExpiresAt: job.lease.expiresAt, request: structuredClone(job.request), executesOn: device.report.class, cpuFallback };
    }
    return null;
  }

  /** The worker names what it fetched, so that a job never starts on other bytes. */
  start(ref: LeaseRef, fetched: { readonly imageDigest: string; readonly inputs: Readonly<Record<string, string>> }): JobStatus {
    const { job, lease } = this.#held(ref, 'leased');
    const { imageDigest, inputs } = job.request;
    const same = isPlainObject(fetched) && isPlainObject(fetched.inputs) && fetched.imageDigest === imageDigest && Object.keys(fetched.inputs).length === inputs.length && inputs.every((i) => Object.hasOwn(fetched.inputs, i.name) && fetched.inputs[i.name] === i.sha256);
    if (!same) return this.#finish(job, 'failed', 'INPUT_MISMATCH');
    lease.startedAt = this.#now;
    this.#enter(job, 'running', lease.startedAt);
    return this.#status(job);
  }

  /** Also keeps the lease while inputs are being fetched. */
  heartbeat(ref: LeaseRef): { leaseExpiresAt: number } {
    const { job, lease } = this.#held(ref, 'leased', 'running');
    lease.expiresAt = Math.min(this.#now + LEASE_MS, job.deadline, this.#wallEnd(job));
    return { leaseExpiresAt: lease.expiresAt };
  }

  /** Puts one whole file in the attempt's temporary storage. */
  write(ref: LeaseRef, name: string, bytes: Uint8Array): void {
    const { job, lease } = this.#held(ref, 'running');
    const workspace = lease.device.workspace!;
    if (!job.recipe.outputs.some((o) => o.name === name) || workspace.files.has(name) || !types.isUint8Array(bytes)) {
      this.#finish(job, 'quarantined', 'BAD_ARTIFACT');
      throw new Refusal('BAD_ARTIFACT', 'the recipe has no such output, or it was already written');
    }
    const copy = copyBytes(bytes, job.request.limits.outputBytes - workspace.bytes);
    if (!copy) {
      this.#finish(job, 'failed', 'OUTPUT_TOO_LARGE');
      throw new Refusal('OUTPUT_TOO_LARGE', 'the output is over the job limit');
    }
    workspace.bytes += copy.length;
    workspace.files.set(name, copy);
  }

  /** Checks everything the worker claims against what is in storage. A bad result is quarantined, not returned. */
  complete(ref: LeaseRef, report: CompletionReport): JobStatus {
    const { job, lease } = this.#held(ref, 'running');
    const { device } = lease;
    const files = device.workspace!.files;
    if (!validate(COMPLETION_JSON_SCHEMA, report).valid) return this.#finish(job, 'quarantined', 'MALFORMED_REPORT');
    if (report.deviceReportDigest !== device.digest) return this.#finish(job, 'quarantined', 'DEVICE_CLAIM_REFUSED');
    const claimed = structuredClone(report.outputs);
    const wanted = job.recipe.outputs;
    if (claimed.length !== wanted.length || !wanted.every((o) => files.has(o.name) && claimed.some((c) => c.name === o.name))) return this.#finish(job, 'quarantined', 'PARTIAL_OUTPUT');
    const outputs = wanted.map(({ name }) => ({ name, sha256: sha256(files.get(name)!), bytes: files.get(name)!.length }));
    const sound = wanted.every(({ name, magic }, i) => {
      const claim = claimed.find((c) => c.name === name)!;
      return claim.sha256 === outputs[i]!.sha256 && claim.bytes === outputs[i]!.bytes && Buffer.from(files.get(name)!).subarray(0, magic.length / 2).toString('hex') === magic;
    });
    if (!sound) return this.#finish(job, 'quarantined', 'BAD_ARTIFACT');

    const receipt: Receipt = {
      schema: RECEIPT_SCHEMA, evidence: 'synthetic', jobId: job.jobId, requestDigest: job.digest, recipe: { ...job.request.recipe }, imageDigest: job.request.imageDigest,
      epoch: job.epoch, attempts: job.attempts, deviceReportDigest: device.digest, requestedClass: job.request.device.class, executesOn: device.report.class,
      cpuFallback: lease.cpuFallback, deviceMs: job.usedMs + this.#now - lease.startedAt!, costCents: 0, outputs,
    };
    job.result = { receipt, digest: digestJson(receipt), files: new Map(files) };
    return this.#finish(job, 'completed', null);
  }

  fail(ref: LeaseRef, reason: WorkerFailure): JobStatus {
    const { job } = this.#held(ref, 'leased', 'running');
    if (!WORKER_FAILURES.includes(reason)) throw new Refusal('INVALID_REQUEST', 'not a failure a worker may report');
    if (reason !== 'DEVICE_RESET') return this.#finish(job, 'failed', reason);
    const { device } = job.lease!;
    this.#lose(job, this.#now, reason);
    this.#wipe(device);
    return this.#status(job);
  }

  // Inside

  #job(jobId: string): Job {
    const job = this.#jobs.get(jobId);
    if (!job) throw new Refusal('UNKNOWN_JOB', 'there is no such job');
    return job;
  }

  #device(deviceId: string): Device {
    const device = this.#devices.get(deviceId);
    if (!device) throw new Refusal('UNKNOWN_DEVICE', 'there is no such device');
    return device;
  }

  /** The job, if this worker still holds this attempt. Everything late or repeated ends here. */
  #held(ref: LeaseRef, ...states: JobState[]): { job: Job; lease: NonNullable<Job['lease']> } {
    this.#sweep();
    const { jobId, epoch, deviceId, token } = ref ?? {};
    if (!validate(LEASE_JSON_SCHEMA, { jobId, epoch, deviceId, token }).valid) throw new Refusal('STALE_LEASE', 'not a lease');
    const job = this.#job(jobId!);
    if (!job.lease || job.epoch !== epoch || job.lease.device.report.deviceId !== deviceId || job.lease.token !== token) throw new Refusal('STALE_LEASE', `this lease has ended; the job is ${job.state}`);
    if (!states.includes(job.state)) throw new Refusal('WRONG_STATE', `the job is ${job.state}`);
    return { job, lease: job.lease };
  }

  #waiting(workload: Workload): Job[] {
    return [...this.#jobs.values()].filter((j) => j.state === 'queued' && j.request.workload === workload);
  }

  #wallEnd(job: Job): number {
    const started = job.lease?.startedAt ?? null;
    return started === null ? Infinity : started + job.request.limits.wallMs - job.usedMs;
  }

  /**
   * How a device could run a job. A CPU steps in only when no device of the
   * wanted class has the memory and is idle or busy. A drained or quarantined
   * one may never come back.
   */
  #suits({ request }: SealedRequest, device: Device, availableBytes: number): 'direct' | 'fallback' | null {
    const { workload, device: want } = request;
    const fits = (d: Device, bytes: number): boolean => (d.state === 'idle' || d.state === 'busy') && d.report.workloads.includes(workload) && bytes >= want.minMemoryBytes;
    if (!fits(device, availableBytes)) return null;
    if (device.report.class === want.class) return 'direct';
    if (device.report.class !== 'cpu' || !want.allowCpuFallback) return null;
    return [...this.#devices.values()].some((d) => d.report.class === want.class && fits(d, d.freeBytes)) ? null : 'fallback';
  }

  #enter(job: Job, state: JobState, at: number, reason: string | null = null): void {
    if (!NEXT[job.state].includes(state)) throw new Error(`illegal transition ${job.state} -> ${state}`);
    job.state = state;
    job.reason = reason;
    job.history.push({ state, at: new Date(at).toISOString() });
  }

  /** Moves a job off its device, if it has one, and ends the lease. */
  #take(job: Job, at: number, state: JobState, reason: string | null): void {
    const { lease } = job;
    if (lease) {
      if (lease.startedAt !== null) {
        job.usedMs += at - lease.startedAt;
        this.#deviceMs[lease.device.report.class] += at - lease.startedAt;
      }
      lease.device.state = 'draining';
      job.lease = null;
      job.epoch++; // whatever the old worker sends now is stale
    }
    if (state === 'queued') job.ran = null;
    this.#enter(job, state, at, reason);
  }

  /** The attempt is gone. The job waits for another, unless it had its last. */
  #lose(job: Job, at: number, reason: string): void {
    this.#take(job, at, job.attempts < MAX_ATTEMPTS ? 'queued' : 'expired', reason);
  }

  /** The worker itself ended the attempt, so its device can be cleaned at once. */
  #finish(job: Job, state: 'completed' | 'failed' | 'quarantined', reason: string | null): JobStatus {
    const { device } = job.lease!;
    const clean = this.#wipe(device);
    const spoiled = state === 'completed' && !clean;
    if (spoiled || state !== 'completed') job.result = null;
    this.#take(job, this.#now, spoiled ? 'quarantined' : state, spoiled ? 'CLEANUP_FAILED' : reason);
    if (clean) device.state = 'idle';
    else device.state = 'quarantined';
    return this.#status(job);
  }

  /** Empties a device's storage. A device that cannot be emptied gets no more work. */
  #wipe(device: Device): boolean {
    let clean = false;
    this.#cleaning = true;
    try { clean = device.workspace === null || this.#cleanup(device.workspace.attempt) === true; } catch { /* not clean */ } finally { this.#cleaning = false; }
    device.workspace = null;
    device.state = clean ? 'idle' : 'quarantined';
    return clean;
  }

  /** Starts every public call: fixes its time, then applies each deadline that has passed, at its own time and in order. */
  #sweep(): void {
    if (this.#cleaning) throw new Refusal('BUSY', 'storage is being emptied');
    const now = this.#now = Math.max(this.#now, this.#clock.now());
    for (const job of this.#jobs.values()) {
      while (job.state === 'queued' || job.state === 'leased' || job.state === 'running') {
        const { lease } = job;
        const wallEnd = this.#wallEnd(job);
        const at = Math.min(job.deadline, wallEnd, lease?.expiresAt ?? Infinity);
        if (now < at) break;
        if (at === job.deadline) this.#take(job, at, 'expired', 'DEADLINE_EXCEEDED');
        else if (at === wallEnd) this.#take(job, at, 'failed', 'WALL_BUDGET_EXCEEDED');
        else this.#lose(job, at, 'LEASE_LOST');
      }
    }
  }

  #status(job: Job): JobStatus {
    return {
      jobId: job.jobId, requestDigest: job.digest, workload: job.request.workload, state: job.state, epoch: job.epoch, attempts: job.attempts, reason: job.reason,
      requestedClass: job.request.device.class, executesOn: job.ran?.on ?? null, cpuFallback: job.ran?.cpuFallback ?? false, decision: job.decision && { ...job.decision }, history: job.history.map((h) => ({ ...h })),
    };
  }
}
