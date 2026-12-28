import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NativeAdmission } from '../../../src/admission/native-grant.ts';
import { ManualClock } from '../../../src/core/clock.ts';
import { HOST, jobDemand, modelRoom, type ModelRoom } from '../../../src/runtime/capacity/demand.ts';
import { type Ask, CapacityGovernor, type Limits, type Receipt } from '../../../src/runtime/capacity/governor.ts';
import { generateWithin, type JobEnd, jobWithin, type Request } from '../../../src/runtime/capacity/within.ts';
import { Gateway } from '../../../src/runtime/gateway.ts';
import { WarmPool } from '../../../src/runtime/scheduler/pool.ts';
import type { RuntimeOption } from '../../../src/runtime/scheduler/select.ts';
import { type FixtureBackend, fixtureBackend, type FixtureBackendOptions, fixtureProfile } from '../../../src/testing/fixture-backend.ts';
import { MACHINE, nativeGrant, SCOPE, syntheticAuthority } from '../../../src/testing/synthetic-authority.ts';
import { refusal } from '../supervisor/helpers.ts';

const MODEL = 4096;
function rig(options: FixtureBackendOptions = {}, limits: Partial<Limits> = {}) {
  const clock = new ManualClock(), receipts: Receipt[] = [], backends: FixtureBackend[] = [], profile = fixtureProfile(), authority = syntheticAuthority();
  const admission = new NativeAdmission({ signed: authority.issue(nativeGrant(profile)), authority, scope: SCOPE, purpose: 'evaluation', machine: MACHINE, clock });
  const option: RuntimeOption = { id: 'a', candidate: 'a', build: 'a', runtime: 'fixture-runtime', platform: 'cpu', profile, admission, lanes: 1, structured: 'checked', open: () => { const b = fixtureBackend(profile, { clock, ...options }); backends.push(b); return [new Gateway({ profile, shared: true, backend: b, grant: admission, epoch: () => 1, deviceBytes: 2 ** 30, clock })]; } };
  const pool = new WarmPool({ clock, budgetBytes: () => 2 * MODEL, maxWaiting: 0, idleMs: 1_000_000 });
  const governor = new CapacityGovernor({ limits: { bytes: { host: 100, cpu: 2 * MODEL }, cpus: 4, running: 4, runningPerProject: 4, waiting: 4, waitingPerProject: 4, patienceMs: { interactive: 1000, background: 1000 }, ...limits }, clock, log: (r) => receipts.push(r) });
  const room = modelRoom(admission.cacheKey(), 'cpu', profile, { weightsBytes: 1000, kvBytesPerToken: 8, workspaceBytes: 100 }, 1);
  let n = 0;
  const request = (more: Partial<Request> = {}): Request => ({ id: `r${n++}`, scope: SCOPE, work: 'interactive', expectedMs: 10, deadline: clock.now() + 1000, ...more });
  const job = (cpu: number, more: Partial<Ask> = {}): Ask => ({ ...request(), demand: jobDemand({ [HOST]: 1, cpu }, 1), denied: () => null, ...more });
  const say = (r = request(), more: object = {}, at: ModelRoom = room) => generateWithin(governor, pool, option, at, r, { prompt: 'a b', output: { kind: 'text' }, maxInputTokens: 8, ...more });
  return { clock, receipts, backends, authority, pool, governor, room, request, job, say, after: (ms: number, fn: () => void) => clock.after(ms, fn) };
}
const settle = async (): Promise<void> => { for (let i = 0; i < 50; i++) await new Promise((r) => setImmediate(r)); };
const started = (b: readonly FixtureBackend[]): number => b.reduce((n, x) => n + x.calls.filter((c) => c === 'generate').length, 0);

test('a request goes through the governor and the pool once, and gives everything back', async () => {
  const t = rig(), results = await Promise.all([t.say(), t.say(t.request({ lease: 'job-7' })), t.say()]);
  assert.ok(results.every((r) => r.ok));
  // The pool has one lane and no line: only the governor made the others wait.
  assert.deepEqual([started(t.backends), t.backends.length, t.governor.status()], [3, 1, { running: 0, waiting: 0, used: {} }]);
  assert.deepEqual(t.receipts.map((r) => [r.id, r.lease, r.state, r.reserved?.tokens]), [['r0', null, 'done', 24], ['r1', 'job-7', 'done', 24], ['r2', null, 'done', 24]]);
  await assert.rejects(t.say(t.request(), {}, { ...t.room, lanes: 2 }), RangeError);
  await assert.rejects(t.say(t.request(), {}, { ...t.room, key: 'another project' }), RangeError);
  await t.pool.close();
});

test('a job on the device makes the pool unload an idle model, and none is loaded into its memory', async () => {
  const t = rig();
  assert.ok((await t.say()).ok);
  let end!: (e: JobEnd<string>) => void;
  const job = jobWithin<string>(t.governor, t.pool, t.job(MODEL + 1), () => new Promise((r) => { end = r; }), t.after);
  await settle();
  assert.deepEqual([t.pool.status(), t.backends[0]?.calls.at(-1)], [[], 'unload']);
  const waiting = t.say();
  await settle();
  assert.equal(t.backends.length, 1);
  await assert.rejects(t.pool.reserve('cpu', MODEL), { code: 'MEMORY_BUDGET' });
  end({ released: true, value: 'done' });
  assert.equal(await job, 'done');
  assert.ok((await waiting).ok);
  assert.equal(t.backends.length, 2);
  const give = await t.pool.reserve('cpu', MODEL);
  give(); give();
  (await t.pool.reserve('cpu', 2 * MODEL))();
  assert.throws(() => t.pool.reserve('cpu', -1), RangeError);
  await t.pool.close();
});

test('a job ends at its deadline, and one that did not confirm its end keeps its memory', async () => {
  const t = rig(), late = refusalOf(jobWithin(t.governor, t.pool, t.job(10), (signal) => new Promise((resolve) => { signal.addEventListener('abort', () => resolve({ released: true, error: signal.reason as Error })); }), t.after));
  await settle();
  t.clock.advance(1000);
  assert.equal(await late, 'TimeoutError');
  assert.deepEqual(t.governor.status().used, {});
  await assert.rejects(jobWithin(t.governor, t.pool, t.job(10), () => Promise.reject(new Error('gone')), t.after), /gone/);
  assert.deepEqual(t.governor.status().used, { 'bytes:cpu': 10, 'bytes:host': 1 });
  await assert.rejects(t.pool.reserve('cpu', 2 * MODEL - 9), { code: 'MEMORY_BUDGET' });
  assert.deepEqual([t.receipts.at(-1)?.code, t.clock.pending], ['MEMORY_KEPT', 0]);
});
const refusalOf = (p: Promise<unknown>): Promise<string> => p.then(() => 'OK', (e: Error) => e.name);

test('nothing is started for a request that is cancelled or whose grant is taken back while it waits', async () => {
  const t = rig({}, { running: 1 }), hold = await t.governor.enter(t.job(0)), stop = new AbortController();
  const cancelled = refusal(t.say(t.request(), { signal: stop.signal })), revoked = refusal(t.say());
  stop.abort();
  assert.equal(await cancelled, 'CANCELLED');
  t.authority.revoke();
  hold.release();
  assert.notEqual(await revoked, 'OK');
  assert.deepEqual([t.backends.length, t.governor.status()], [0, { running: 0, waiting: 0, used: {} }]);
  // The same between the ticket and the start of a job, while the pool makes room.
  let gone: string | null = null, ran = false;
  const job = refusal(jobWithin(t.governor, t.pool, t.job(5, { denied: () => gone }), async () => { ran = true; return { released: true, value: 1 }; }, t.after));
  gone = 'AUTHORITY_REVOKED';
  assert.equal(await job, 'AUTHORITY_REVOKED');
  assert.deepEqual([ran, t.governor.status().used], [false, {}]);
});

test('an answer that takes too long ends at the deadline of the request', async () => {
  const t = rig({ respond: () => [{ hang: 'polite' }] }), answer = t.say(t.request({ deadline: t.clock.now() + 300 }));
  await settle();
  t.clock.advance(300);
  const r = await answer;
  assert.equal(!r.ok && r.code, 'WALL_BUDGET_EXCEEDED');
  assert.deepEqual(t.governor.status().used, {});
});
