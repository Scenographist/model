import { ManualClock } from '../core/clock.ts';
import { sha256 } from '../core/digest.ts';
import {
  type Assignment, DEVICE_REPORT_SCHEMA, type DeviceClass, type DeviceReport, JOB_REQUEST_SCHEMA, type JobRequest, type JobStatus, type Recipe, type Workload, WORKLOADS,
} from '../production/compute/contract.ts';
import { FakeCompute, type FakeComputeOptions } from '../production/compute/fake.ts';

const image = sha256('fixture image');
const file = Buffer.from('FIXT synthetic output');

/** One made-up recipe per workload. Only the render one can fall back to a CPU. */
export const fixtureRecipes = (): Recipe[] => WORKLOADS.map((workload) => ({
  id: `fixture-${workload}`, version: 1, workload, imageDigest: image, inputs: ['scene'],
  params: { quality: { kind: 'choice', values: ['draft', 'final'] }, samples: { kind: 'integer', min: 1, max: 64 }, denoise: { kind: 'flag' } },
  outputs: [{ name: 'result.bin', magic: '46495854' }, { name: 'log.bin', magic: '46495854' }],
  deviceClasses: workload === 'offline-render' ? ['cuda', 'metal', 'cpu'] : ['cuda'],
  limits: { wallMs: 60_000, deadlineMs: 600_000, outputBytes: 4096, inputBytes: 1 << 20 },
}));

export const fixtureJob = (overrides: Partial<JobRequest> = {}): JobRequest => {
  const workload = overrides.workload ?? 'offline-render';
  return {
    schema: JOB_REQUEST_SCHEMA, idempotencyKey: 'fixture-key-1', submittedBy: 'planner', workload, recipe: { id: `fixture-${workload}`, version: 1 }, imageDigest: image,
    inputs: [{ name: 'scene', sha256: sha256('fixture scene'), bytes: 100 }], params: { quality: 'draft', samples: 4, denoise: true },
    device: { class: 'cuda', minMemoryBytes: 8 * 2 ** 30, allowCpuFallback: false }, limits: { wallMs: 60_000, deadlineMs: 600_000, outputBytes: 4096 }, maxCostCents: 0,
    ...overrides,
  };
};

export const fixtureDevice = (cls: DeviceClass, overrides: Partial<DeviceReport> = {}): DeviceReport => ({
  schema: DEVICE_REPORT_SCHEMA, evidence: 'synthetic', deviceId: `fake-${cls}`, class: cls, memoryBytes: 16 * 2 ** 30, api: cls === 'cpu' ? 'none' : cls, workloads: [...WORKLOADS], ...overrides,
});

export function fixtureCompute(classes: readonly DeviceClass[] = ['cuda'], options: Partial<Omit<FakeComputeOptions, 'clock'>> & { clock?: ManualClock } = {}): { clock: ManualClock; compute: FakeCompute; digests: Record<string, string> } {
  const clock = options.clock ?? new ManualClock();
  const compute = new FakeCompute({ recipes: fixtureRecipes(), ...options, clock });
  const digests = Object.fromEntries(classes.map((c) => [`fake-${c}`, compute.registerDevice(fixtureDevice(c))]));
  return { clock, compute, digests };
}

export const fetchedFor = (a: Assignment): { imageDigest: string; inputs: Record<string, string> } =>
  ({ imageDigest: a.request.imageDigest, inputs: Object.fromEntries(a.request.inputs.map((i) => [i.name, i.sha256])) });

export const fixtureOutputs = (): { name: string; sha256: string; bytes: number }[] => ['result.bin', 'log.bin'].map((name) => ({ name, sha256: sha256(file), bytes: file.length }));

/** Leases and starts the next job, or throws when there is none. */
export function begin(compute: FakeCompute, deviceId = 'fake-cuda', workload: Workload = 'offline-render'): Assignment {
  const a = compute.lease(deviceId, workload);
  if (!a) throw new Error('nothing to lease');
  compute.start(a, fetchedFor(a));
  return a;
}

export function finish(compute: FakeCompute, a: Assignment, deviceReportDigest: string): JobStatus {
  for (const { name } of fixtureOutputs()) compute.write(a, name, file);
  return compute.complete(a, { deviceReportDigest, outputs: fixtureOutputs() });
}
