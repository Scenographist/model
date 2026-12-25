import assert from 'node:assert/strict';
import { test } from 'node:test';
import { main } from '../../../src/cli/main.ts';
import { ManualClock } from '../../../src/core/clock.ts';
import { digestJson, sha256 } from '../../../src/core/digest.ts';
import { Refusal } from '../../../src/core/refusal.ts';
import { deniedTargets } from '../../../src/net/guard.ts';
import { DECISION_SCHEMA, type JobRequest, JOB_STATES, NEXT, type Recipe, sealRecipes, WORKLOADS } from '../../../src/production/compute/contract.ts';
import { LEASE_MS, QUEUE_CAPACITY, type WorkerFailure } from '../../../src/production/compute/fake.ts';
import { begin, fetchedFor, finish, fixtureCompute, fixtureDevice, fixtureJob, fixtureOutputs, fixtureRecipes } from '../../../src/testing/synthetic-compute.ts';

const code = (run: () => unknown): string => { try { run(); return 'OK'; } catch (e) { assert.ok(e instanceof Refusal, String(e)); return e.code; } };
const keyed = (n: number, o: Partial<JobRequest> = {}): JobRequest => fixtureJob({ idempotencyKey: `fixture-key-${n}`, ...o });
const FILE = Buffer.from('FIXT synthetic output');

test('the same request makes one job, before and after it finishes', () => {
  const { compute, digests } = fixtureCompute();
  const a = compute.submit(fixtureJob());
  assert.deepEqual(compute.submit(JSON.parse(JSON.stringify(fixtureJob()))), a);
  assert.equal(code(() => compute.submit(fixtureJob({ params: { quality: 'final', samples: 4, denoise: true } }))), 'IDEMPOTENCY_CONFLICT');
  assert.notEqual(compute.submit(fixtureJob({ submittedBy: 'other' })).jobId, a.jobId, 'a key belongs to its submitter');
  finish(compute, begin(compute), digests['fake-cuda']!);
  assert.equal(compute.submit(fixtureJob()).state, 'completed');
  assert.equal(compute.usage().jobs, 2);
});

test('a denied request leaves nothing behind', () => {
  const { compute } = fixtureCompute();
  const before = [compute.usage(), compute.capabilities()];
  const base = fixtureJob();
  const cases: [string, unknown][] = [
    ['MONEY_REFUSED', { ...base, maxCostCents: 1 }],
    ['INVALID_REQUEST', { ...base, maxCostCents: -1 }],
    ['INVALID_REQUEST', { ...base, command: 'rm -rf /' }],
    ['INVALID_REQUEST', { ...base, workload: 'interactive-preview' }],
    ['INVALID_REQUEST', { ...base, inputs: [{ name: 'scene', sha256: sha256('x'), bytes: 1, url: 'https://example.invalid/' }] }],
    ['INVALID_REQUEST', { ...base, inputs: [{ name: 'https://example.invalid/a', sha256: sha256('x'), bytes: 1 }] }],
    ['PARAMETER_REFUSED', { ...base, params: { ...base.params, quality: 'https://example.invalid/' } }],
    ['PARAMETER_REFUSED', { ...base, params: { ...base.params, script: 'x' } }],
    ['PARAMETER_REFUSED', { ...base, params: { ...base.params, samples: 65 } }],
    ['PARAMETER_REFUSED', { ...base, params: { ...base.params, samples: 1.5 } }],
    ['PARAMETER_REFUSED', { ...base, params: { ...base.params, samples: 0 } }],
    ['PARAMETER_REFUSED', { ...base, params: { ...base.params, denoise: 'yes' } }],
    ['BUDGET_REFUSED', { ...base, limits: { ...base.limits, deadlineMs: 600_001 } }],
    ['PARAMETER_REFUSED', { ...base, params: { quality: 'draft', samples: 1 } }],
    ['INVALID_REQUEST', { ...base, params: [] }],
    ['UNKNOWN_RECIPE', { ...base, recipe: { id: 'other', version: 1 } }],
    ['UNKNOWN_RECIPE', { ...base, recipe: { ...base.recipe, version: 2 } }],
    ['WORKLOAD_MISMATCH', { ...base, workload: 'inference' }],
    ['IMAGE_MISMATCH', { ...base, imageDigest: 'a'.repeat(64) }],
    ['INPUT_REFUSED', { ...base, inputs: [] }],
    ['BUDGET_REFUSED', { ...base, limits: { ...base.limits, wallMs: 60_001 } }],
    ['BUDGET_REFUSED', { ...base, limits: { ...base.limits, outputBytes: 4097 } }],
    ['BUDGET_REFUSED', { ...base, inputs: [{ ...base.inputs[0], bytes: 2 ** 30 }] }],
    ['CAPABILITY_REFUSED', { ...base, device: { ...base.device, class: 'metal' } }], // no such device here
    ['CAPABILITY_REFUSED', { ...base, device: { ...base.device, minMemoryBytes: 2 ** 39 } }],
    ['CAPABILITY_REFUSED', fixtureJob({ workload: 'simulation', device: { ...base.device, allowCpuFallback: true } })],
    ['CAPABILITY_REFUSED', fixtureJob({ workload: 'simulation', device: { ...base.device, class: 'metal' } })],
    ['INVALID_REQUEST', null], ['INVALID_REQUEST', new Proxy({ ...base }, {})], ['INVALID_REQUEST', { ...base, get workload() { return 'inference'; } }],
  ];
  for (const [i, [want, request]] of cases.entries()) assert.equal(code(() => compute.submit(request)), want, `case ${i}`);
  assert.deepEqual([compute.usage(), compute.capabilities()], before);
});

test('a finished job has a receipt, and admission is a separate, independent decision', () => {
  const { clock, compute, digests } = fixtureCompute();
  const { jobId } = compute.submit(fixtureJob());
  assert.equal(code(() => compute.collect(jobId)), 'NO_RESULT');
  const a = begin(compute);
  clock.advance(1_500);
  finish(compute, a, digests['fake-cuda']!);
  const { receipt, files } = compute.collect(jobId);
  assert.deepEqual([receipt.executesOn, receipt.cpuFallback, receipt.deviceMs, receipt.costCents, receipt.evidence], ['cuda', false, 1_500, 0, 'synthetic']);
  assert.ok(!('admitted' in receipt));
  files.get('result.bin')![0] = 0;
  assert.deepEqual(Buffer.from(compute.collect(jobId).files.get('result.bin')!), FILE, 'a caller cannot change what is stored');
  const decide = (o = {}) => compute.recordDecision({ schema: DECISION_SCHEMA, jobId, receiptDigest: digestJson(receipt), decision: 'admit', reviewer: 'reviewer', ...o });
  assert.equal(code(() => decide({ reviewer: 'planner' })), 'NOT_INDEPENDENT');
  assert.equal(code(() => decide({ receiptDigest: 'a'.repeat(64) })), 'RECEIPT_MISMATCH');
  assert.equal(code(() => decide({ attachToScene: true })), 'INVALID_DECISION');
  assert.equal(compute.status(jobId).state, 'completed');
  const admitted = decide();
  assert.deepEqual([admitted.state, admitted.decision], ['admitted', { reviewer: 'reviewer', receiptDigest: digestJson(receipt) }]);
  assert.equal(code(() => decide({ decision: 'quarantine' })), 'WRONG_STATE');
  assert.equal(code(() => compute.cancel(jobId)), 'WRONG_STATE');
  assert.deepEqual(compute.status(jobId).history.map((h) => h.state), ['queued', 'leased', 'running', 'completed', 'admitted']);
});

test('a result the reviewer refuses cannot be collected', () => {
  const { compute, digests } = fixtureCompute();
  const { jobId } = compute.submit(fixtureJob());
  finish(compute, begin(compute), digests['fake-cuda']!);
  const receiptDigest = digestJson(compute.collect(jobId).receipt);
  assert.equal(compute.recordDecision({ schema: DECISION_SCHEMA, jobId, receiptDigest, decision: 'quarantine', reviewer: 'reviewer' }).state, 'quarantined');
  assert.equal(code(() => compute.collect(jobId)), 'NO_RESULT');
});

test('nothing brings a cancelled job back', () => {
  for (const when of ['queued', 'leased', 'running'] as const) {
    const { clock, compute, digests } = fixtureCompute();
    const { jobId } = compute.submit(fixtureJob());
    const a = when === 'queued' ? null : when === 'leased' ? compute.lease('fake-cuda', 'offline-render')! : begin(compute);
    assert.equal(compute.cancel(jobId).state, 'cancelled');
    assert.equal(compute.cancel(jobId).state, 'cancelled', 'cancelling twice is harmless');
    if (a) {
      for (const act of [() => compute.start(a, fetchedFor(a)), () => compute.heartbeat(a), () => finish(compute, a, digests['fake-cuda']!), () => compute.fail(a, 'DEVICE_RESET')]) assert.equal(code(act), 'STALE_LEASE');
      assert.equal(compute.deviceState('fake-cuda'), 'draining', 'the old work may still be running');
      assert.equal(code(() => compute.lease('fake-cuda', 'offline-render')), 'DEVICE_UNAVAILABLE');
      compute.resetDevice('fake-cuda');
    }
    clock.advance(LEASE_MS);
    assert.equal(compute.submit(fixtureJob()).state, 'cancelled');
    assert.equal(compute.lease('fake-cuda', 'offline-render'), null);
    assert.equal(code(() => compute.collect(jobId)), 'NO_RESULT');
  }
});

test('a worker that lost its lease is fenced out while another finishes', () => {
  const { clock, compute, digests } = fixtureCompute(['cuda']);
  digests.other = compute.registerDevice(fixtureDevice('cuda', { deviceId: 'other' }));
  const { jobId } = compute.submit(fixtureJob());
  const stale = begin(compute);
  compute.write(stale, 'result.bin', FILE);
  clock.advance(LEASE_MS - 1);
  assert.equal(compute.status(jobId).state, 'running');
  clock.advance(1);
  assert.deepEqual([compute.status(jobId).state, compute.status(jobId).reason], ['queued', 'LEASE_LOST']);
  const fresh = begin(compute, 'other');
  assert.ok(fresh.epoch > stale.epoch);
  assert.equal(code(() => compute.write(stale, 'log.bin', FILE)), 'STALE_LEASE');
  assert.equal(code(() => compute.complete({ ...stale, epoch: fresh.epoch }, { deviceReportDigest: digests['fake-cuda']!, outputs: fixtureOutputs() })), 'STALE_LEASE');
  assert.equal(finish(compute, fresh, digests.other).state, 'completed');
  assert.deepEqual([compute.collect(jobId).receipt.attempts, compute.collect(jobId).receipt.deviceMs], [2, LEASE_MS]);
});

test('the epoch and the token fence out an old worker on the same device', () => {
  const { compute, digests } = fixtureCompute();
  const { jobId } = compute.submit(fixtureJob());
  const old = begin(compute);
  compute.resetDevice('fake-cuda');
  assert.equal(compute.status(jobId).executesOn, null, 'a waiting job runs nowhere');
  const fresh = begin(compute);
  assert.equal(code(() => compute.write({ ...fresh, epoch: old.epoch }, 'log.bin', FILE)), 'STALE_LEASE');
  assert.equal(code(() => compute.fail({ ...old, epoch: compute.status(jobId).epoch }, 'RECIPE_FAILED')), 'STALE_LEASE', 'the epoch is public, the token is not');
  assert.equal(code(() => compute.start(fresh, fetchedFor(fresh))), 'WRONG_STATE');
  assert.equal(finish(compute, fresh, digests['fake-cuda']!).state, 'completed');
});

test('a heartbeat keeps a lease while inputs load, but never past a budget', () => {
  const { clock, compute } = fixtureCompute();
  compute.submit(fixtureJob({ limits: { wallMs: 40_000, deadlineMs: 90_000, outputBytes: 4096 } }));
  const a = compute.lease('fake-cuda', 'offline-render')!;
  clock.advance(LEASE_MS - 1);
  assert.equal(compute.heartbeat(a).leaseExpiresAt, clock.now() + LEASE_MS);
  compute.start(a, fetchedFor(a));
  clock.advance(20_000);
  assert.equal(compute.heartbeat(a).leaseExpiresAt, clock.now() + 20_000, 'the wall budget');
  const late = fixtureCompute();
  late.compute.submit(fixtureJob({ limits: { wallMs: 60_000, deadlineMs: 40_000, outputBytes: 4096 } }));
  late.clock.advance(20_000);
  const b = late.compute.lease('fake-cuda', 'offline-render')!;
  assert.equal(b.leaseExpiresAt, late.clock.now() + 20_000, 'the deadline');
  assert.equal(late.compute.heartbeat(b).leaseExpiresAt, b.leaseExpiresAt);
});

test('the real size of an output counts, not the size it reports', () => {
  for (const length of [0, Number.NaN, -1e9]) {
    const { compute } = fixtureCompute();
    const { jobId } = compute.submit(fixtureJob());
    const a = begin(compute);
    const big = new Uint8Array(10_000);
    Object.defineProperty(big, 'length', { value: length });
    assert.equal(code(() => compute.write(a, 'log.bin', big)), 'OUTPUT_TOO_LARGE');
    assert.equal(compute.status(jobId).state, 'failed');
  }
  const { compute } = fixtureCompute();
  compute.submit(fixtureJob());
  assert.equal(code(() => compute.write(begin(compute), 'log.bin', Object.create(Uint8Array.prototype) as Uint8Array)), 'BAD_ARTIFACT');
});

test('cleanup cannot call back in, and its own duration does not change the result', () => {
  const clock = new ManualClock();
  const seen: string[] = [];
  let jobId = '';
  const { compute, digests } = fixtureCompute(['cuda'], { clock, cleanup: () => { clock.advance(100_000); seen.push(code(() => compute.cancel(jobId))); return true; } });
  jobId = compute.submit(fixtureJob()).jobId;
  const a = begin(compute);
  clock.advance(1_000);
  assert.equal(finish(compute, a, digests['fake-cuda']!).state, 'completed');
  assert.deepEqual([seen, compute.collect(jobId).receipt.deviceMs, compute.usage().deviceMs.cuda], [['BUSY'], 1_000, 1_000]);
});

test('what a worker or caller is given is a copy', () => {
  const { compute, digests } = fixtureCompute();
  const { jobId } = compute.submit(fixtureJob());
  const a = begin(compute);
  (a.request.limits as { outputBytes: number }).outputBytes = 1e9;
  (compute.status(jobId).history as unknown[]).length = 0;
  assert.equal(code(() => compute.write(a, 'log.bin', new Uint8Array(5_000))), 'OUTPUT_TOO_LARGE');
  assert.equal(compute.status(jobId).history.length, 4);
  const again = compute.submit(keyed(2)).jobId;
  finish(compute, begin(compute), digests['fake-cuda']!);
  (compute.collect(again).receipt as { executesOn: string }).executesOn = 'metal';
  assert.equal(compute.collect(again).receipt.executesOn, 'cuda');
});

test('a second lost lease, a passed deadline or a used-up wall budget ends the job at that time', () => {
  const lost = fixtureCompute();
  const a = lost.compute.submit(fixtureJob()).jobId;
  for (let i = 0; i < 2; i++) { lost.compute.lease('fake-cuda', 'offline-render'); lost.clock.advance(LEASE_MS); lost.compute.status(a); lost.compute.resetDevice('fake-cuda'); }
  assert.deepEqual([lost.compute.status(a).state, lost.compute.status(a).reason], ['expired', 'LEASE_LOST']);

  const queued = fixtureCompute();
  const b = queued.compute.submit(fixtureJob()).jobId;
  queued.clock.advance(10_000_000);
  const { state, reason, history } = queued.compute.status(b);
  assert.deepEqual([state, reason, history.at(-1)!.at], ['expired', 'DEADLINE_EXCEEDED', '2026-01-01T00:10:00.000Z']);

  const slow = fixtureCompute();
  const c = slow.compute.submit(fixtureJob({ limits: { wallMs: 40_000, deadlineMs: 600_000, outputBytes: 4096 } })).jobId;
  const first = begin(slow.compute);
  slow.clock.advance(20_000);
  slow.compute.fail(first, 'DEVICE_RESET');
  const second = begin(slow.compute);
  slow.clock.advance(19_999);
  assert.equal(slow.compute.heartbeat(second).leaseExpiresAt, slow.clock.now() + 1);
  slow.clock.advance(1);
  assert.equal(code(() => finish(slow.compute, second, slow.digests['fake-cuda']!)), 'STALE_LEASE');
  assert.deepEqual([slow.compute.status(c).state, slow.compute.status(c).reason, slow.compute.usage().deviceMs.cuda], ['failed', 'WALL_BUDGET_EXCEEDED', 40_000], 'the budget covers both attempts');
});

test('bad, partial and oversized output is never returned', () => {
  type Act = (s: ReturnType<typeof fixtureCompute>, a: ReturnType<typeof begin>) => unknown;
  const complete = (outputs: unknown, digest?: string): Act => ({ compute, digests }, a) => compute.complete(a, { deviceReportDigest: digest ?? digests['fake-cuda']!, outputs } as never);
  const both: Act = ({ compute }, a) => { compute.write(a, 'result.bin', FILE); compute.write(a, 'log.bin', FILE); };
  const then = (...acts: Act[]): Act => (s, a) => acts.forEach((act) => act(s, a));
  const [one, two] = fixtureOutputs();
  const cases: [string, string, Act][] = [
    ['quarantined', 'PARTIAL_OUTPUT', then(({ compute }, a) => compute.write(a, 'result.bin', FILE), complete([one, two]))],
    ['quarantined', 'PARTIAL_OUTPUT', then(both, complete([one]))],
    ['quarantined', 'PARTIAL_OUTPUT', then(both, complete([one, one]))],
    ['quarantined', 'BAD_ARTIFACT', then(both, complete([one, { ...two, sha256: 'a'.repeat(64) }]))],
    ['quarantined', 'BAD_ARTIFACT', then(both, complete([one, { ...two, bytes: 1 }]))],
    ['quarantined', 'BAD_ARTIFACT', ({ compute, digests }, a) => {
      const wrong = Buffer.from('HTML');
      for (const n of ['result.bin', 'log.bin']) compute.write(a, n, wrong);
      compute.complete(a, { deviceReportDigest: digests['fake-cuda']!, outputs: ['result.bin', 'log.bin'].map((name) => ({ name, sha256: sha256(wrong), bytes: 4 })) });
    }],
    ['quarantined', 'BAD_ARTIFACT', ({ compute }, a) => code(() => compute.write(a, '../escape', FILE))],
    ['quarantined', 'BAD_ARTIFACT', ({ compute }, a) => { compute.write(a, 'log.bin', FILE); code(() => compute.write(a, 'log.bin', FILE)); }],
    ['quarantined', 'DEVICE_CLAIM_REFUSED', then(both, complete([one, two], 'a'.repeat(64)))],
    ['quarantined', 'MALFORMED_REPORT', then(both, complete(null))],
    ['failed', 'OUTPUT_TOO_LARGE', ({ compute }, a) => { compute.write(a, 'log.bin', FILE); code(() => compute.write(a, 'result.bin', new Uint8Array(4096))); }],
    ['failed', 'OUT_OF_MEMORY', ({ compute }, a) => compute.fail(a, 'OUT_OF_MEMORY')],
  ];
  for (const [i, [state, reason, act]] of cases.entries()) {
    const s = fixtureCompute();
    const { jobId } = s.compute.submit(fixtureJob());
    act(s, begin(s.compute));
    const status = s.compute.status(jobId);
    assert.deepEqual([status.state, status.reason, s.compute.deviceState('fake-cuda')], [state, reason, 'idle'], `case ${i}`);
    assert.equal(code(() => s.compute.collect(jobId)), 'NO_RESULT');
  }
});

test('a job does not start on other inputs or another image, or with a malformed lease', () => {
  const alter: ((f: ReturnType<typeof fetchedFor>) => unknown)[] = [
    (f) => ({ ...f, imageDigest: 'a'.repeat(64) }), (f) => ({ ...f, inputs: { scene: 'a'.repeat(64) } }), (f) => ({ ...f, inputs: { ...f.inputs, extra: 'x' } }), (f) => ({ ...f, inputs: {} }), () => null,
  ];
  for (const change of alter) {
    const { compute } = fixtureCompute();
    compute.submit(fixtureJob());
    const a = compute.lease('fake-cuda', 'offline-render')!;
    assert.equal(code(() => compute.start(null as never, fetchedFor(a))), 'STALE_LEASE');
    const s = compute.start(a, change(fetchedFor(a)) as never);
    assert.deepEqual([s.state, s.reason], ['failed', 'INPUT_MISMATCH']);
  }
});

test('a delivery that arrives twice is refused the second time and changes nothing', () => {
  const { compute, digests } = fixtureCompute();
  const { jobId } = compute.submit(fixtureJob());
  const a = begin(compute);
  finish(compute, a, digests['fake-cuda']!);
  const before = compute.collect(jobId);
  assert.equal(code(() => compute.complete(a, { deviceReportDigest: digests['fake-cuda']!, outputs: fixtureOutputs() })), 'STALE_LEASE');
  assert.deepEqual(compute.collect(jobId), before);
});

test('storage that cannot be emptied quarantines both the device and the result', () => {
  for (const cleanup of [() => false, () => { throw new Error('/secret/path'); }]) {
    const { compute, digests } = fixtureCompute(['cuda'], { cleanup });
    const { jobId } = compute.submit(fixtureJob());
    compute.submit(keyed(2));
    const s = finish(compute, begin(compute), digests['fake-cuda']!);
    assert.deepEqual([s.state, s.reason, compute.deviceState('fake-cuda')], ['quarantined', 'CLEANUP_FAILED', 'quarantined']);
    assert.equal(code(() => compute.collect(jobId)), 'NO_RESULT');
    compute.resetDevice('fake-cuda');
    assert.equal(code(() => compute.lease('fake-cuda', 'offline-render')), 'DEVICE_UNAVAILABLE');
    assert.equal(code(() => compute.submit(keyed(3))), 'CAPABILITY_REFUSED');
  }
});

test('each attempt gets its own storage, which is emptied by name', () => {
  const emptied: string[] = [];
  const { compute, digests } = fixtureCompute(['cuda'], { cleanup: (attempt) => { emptied.push(attempt); return true; } });
  const { jobId } = compute.submit(fixtureJob());
  const a = begin(compute);
  compute.write(a, 'result.bin', FILE);
  compute.resetDevice('fake-cuda');
  assert.deepEqual([compute.status(jobId).state, compute.status(jobId).reason], ['queued', 'DEVICE_RESET']);
  finish(compute, begin(compute), digests['fake-cuda']!); // would fail if result.bin were still there
  assert.equal(compute.status(jobId).state, 'completed');
  assert.equal(new Set(emptied).size, 2);
});

test('a CPU fallback happens only when asked for, only without a GPU, and says so', () => {
  const wanted = { class: 'cuda', minMemoryBytes: 8 * 2 ** 30, allowCpuFallback: true } as const;
  const only = fixtureCompute(['cpu']);
  assert.equal(code(() => only.compute.submit(fixtureJob())), 'CAPABILITY_REFUSED');
  const { jobId } = only.compute.submit(fixtureJob({ device: wanted }));
  const a = begin(only.compute, 'fake-cpu');
  assert.deepEqual([a.executesOn, a.cpuFallback], ['cpu', true]);
  finish(only.compute, a, only.digests['fake-cpu']!);
  const { receipt } = only.compute.collect(jobId);
  const status = only.compute.status(jobId);
  assert.deepEqual([receipt.requestedClass, receipt.executesOn, receipt.cpuFallback], ['cuda', 'cpu', true]);
  assert.deepEqual([status.requestedClass, status.executesOn, status.cpuFallback], ['cuda', 'cpu', true]);

  const both = fixtureCompute(['cpu', 'cuda']);
  const waiting = both.compute.submit(fixtureJob({ device: wanted })).jobId;
  assert.equal(both.compute.lease('fake-cpu', 'offline-render'), null, 'the GPU can do it');
  assert.equal(begin(both.compute).cpuFallback, false);
  both.compute.submit(keyed(2, { device: wanted }));
  assert.equal(both.compute.lease('fake-cpu', 'offline-render'), null, 'a busy GPU will be free again');
  both.compute.cancel(waiting);
  assert.equal(both.compute.lease('fake-cpu', 'offline-render')!.cpuFallback, true, 'a draining GPU may not come back');

  const short = fixtureCompute(['cpu', 'cuda']);
  short.compute.submit(fixtureJob({ device: wanted }));
  short.compute.observeFreeMemory('fake-cuda', 1024);
  assert.equal(short.compute.lease('fake-cpu', 'offline-render')!.cpuFallback, true, 'the GPU is out of memory');
});

test('a device cannot claim what it is not', () => {
  const { compute } = fixtureCompute();
  assert.equal(code(() => compute.registerDevice({ ...fixtureDevice('metal'), evidence: 'measured' })), 'DEVICE_EVIDENCE_REFUSED');
  assert.equal(code(() => compute.registerDevice(fixtureDevice('cuda', { deviceId: 'x', api: 'none' }))), 'DEVICE_EVIDENCE_REFUSED');
  assert.equal(code(() => compute.registerDevice(fixtureDevice('cpu', { api: 'metal' }))), 'DEVICE_EVIDENCE_REFUSED');
  assert.equal(code(() => compute.registerDevice({ ...fixtureDevice('metal'), provider: 'x' })), 'INVALID_DEVICE');
  assert.equal(code(() => compute.registerDevice(fixtureDevice('cuda'))), 'DEVICE_EXISTS');
  for (const bytes of [-1, 0.5, 2 ** 40]) assert.equal(code(() => compute.observeFreeMemory('fake-cuda', bytes)), 'INVALID_DEVICE');
  compute.registerDevice(fixtureDevice('cuda', { deviceId: 'renderer', workloads: ['offline-render'] }));
  assert.equal(code(() => compute.lease('renderer', 'inference')), 'CAPABILITY_REFUSED');
});

test('queues are separate and bounded, and a device takes one job that fits its free memory', () => {
  const { compute } = fixtureCompute();
  for (const [i, workload] of WORKLOADS.entries()) compute.submit(keyed(i, { workload }));
  for (let i = 0; i < QUEUE_CAPACITY - 1; i++) compute.submit(keyed(100 + i, { workload: 'inference' }));
  assert.equal(code(() => compute.submit(keyed(200, { workload: 'inference' }))), 'QUEUE_FULL');
  compute.submit(keyed(201, { workload: 'conversion', device: { class: 'cuda', minMemoryBytes: 1024, allowCpuFallback: false } }));
  assert.deepEqual(WORKLOADS.map((w) => compute.capabilities().queues[w].waiting), [QUEUE_CAPACITY, 1, 2, 1, 1]);
  compute.observeFreeMemory('fake-cuda', 2048);
  assert.equal(compute.lease('fake-cuda', 'simulation'), null, 'memory pressure');
  const a = compute.lease('fake-cuda', 'conversion')!;
  assert.equal(a.request.idempotencyKey, 'fixture-key-201', 'a job that does not fit does not block one that does');
  assert.equal(code(() => compute.lease('fake-cuda', 'conversion')), 'DEVICE_UNAVAILABLE');
});

test('a recipe list is checked before anything uses it, and a final state is final', () => {
  const [r] = fixtureRecipes() as [Recipe];
  for (const bad of [[{ ...r, params: { p: { kind: 'text' } } }], [r, r], [{ ...r, outputs: [{ name: '../x', magic: '00' }] }], [{ ...r, entrypoint: 'sh' }], [{ ...r, inputs: ['a', 'a'] }], [{ ...r, outputs: [r.outputs[0]!, r.outputs[0]!] }]]) {
    assert.equal(code(() => sealRecipes(bad as Recipe[])), 'INVALID_RECIPE');
  }
  assert.deepEqual(JOB_STATES.filter((s) => !NEXT[s].length), ['quarantined', 'admitted', 'cancelled', 'failed', 'expired']);
  const { compute } = fixtureCompute();
  compute.submit(fixtureJob());
  assert.equal(code(() => compute.fail(begin(compute), 'whatever' as WorkerFailure)), 'INVALID_REQUEST');
});

test('the CLI replay is repeatable and calls no provider', async () => {
  const run = async (argv: string[]) => { let text = ''; const exit = await main(argv, { print: (t) => { text = t; }, env: {} }); return { exit, text, result: JSON.parse(text) }; };
  const a = await run(['compute', '--offline', '--fixture']);
  assert.equal(a.text, (await run(['compute', '--offline', '--fixture'])).text);
  const { data } = a.result;
  assert.deepEqual([a.exit, data.sameRequestSameJob, data.admitted.state, data.cancelled.state, data.lateCompletion, data.cpuFallback.executesOn, data.paidJob, data.usage.costCents], [0, true, 'admitted', 'cancelled', 'STALE_LEASE', 'cpu', 'MONEY_REFUSED', 0]);
  assert.equal((await run(['compute', '--offline'])).result.code, 'PROVIDER_DISABLED');
  assert.deepEqual(deniedTargets(), []);
});
