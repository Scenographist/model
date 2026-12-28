import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FIXTURE_EPOCH, ManualClock } from '../../../src/core/clock.ts';
import { Refusal } from '../../../src/core/refusal.ts';
import { type Demand, HOST, jobDemand, type ModelRoom, modelRoom, requestDemand, type WorkClass } from '../../../src/runtime/capacity/demand.ts';
import { type Ask, CapacityGovernor, type Limits, type Receipt, type Ticket } from '../../../src/runtime/capacity/governor.ts';
import { fixtureProfile } from '../../../src/testing/fixture-backend.ts';
import { refusal } from '../supervisor/helpers.ts';

const LIMITS: Limits = { bytes: { host: 100, gpu: 100 }, cpus: 4, running: 8, runningPerProject: 8, waiting: 8, waitingPerProject: 4, patienceMs: { interactive: 1000, background: 5000 } };
const room: ModelRoom = { key: 'm', device: 'gpu', bytes: 60, lanes: 2, cacheTokens: 150, contextTokens: 100 };
const job = (host: number, gpu = 0, cpus = 0): Demand => jobDemand({ [HOST]: host, ...(gpu ? { gpu } : {}) }, cpus);

function rig(limits: Partial<Limits> = {}) {
  const clock = new ManualClock(), log: Receipt[] = [], governor = new CapacityGovernor({ limits: { ...LIMITS, ...limits }, clock, log: (r) => log.push(r) });
  let n = 0;
  const ask = (demand: Demand, { project = 'p', work = 'interactive', ms = 100, within = 1_000_000, ...more }: Partial<Omit<Ask, 'scope'>> & { project?: string; work?: WorkClass; ms?: number; within?: number } = {}): Ask =>
    ({ id: `r${n++}`, scope: { tenant: 't', project }, work, demand, expectedMs: ms, deadline: clock.now() + within, denied: () => null, ...more });
  /** Enters and remembers when it started. */
  const order: string[] = [], enter = (name: string, a: Ask): Promise<Ticket> => governor.enter(a).then((t) => { order.push(name); return t; });
  return { clock, log, governor, ask, order, enter };
}
const settle = async (): Promise<void> => { for (let i = 0; i < 3; i++) await new Promise((r) => setImmediate(r)); };

test('what a model holds comes from its header and a measurement, and an unknown part is a refusal', async () => {
  const profile = fixtureProfile({ memory: { requiredBytes: 1000, limitBytes: 2000 } }), facts = { weightsBytes: 700, kvBytesPerToken: 8, workspaceBytes: 100 };
  // 700 + 8 x 128 + 100 = 1824, by hand. With 160 tokens it is 2080.
  assert.deepEqual(modelRoom('k', 'cpu', profile, facts, 2), { key: 'k', device: 'cpu', bytes: 2000, lanes: 2, cacheTokens: 128, contextTokens: 64 });
  const code = (work: () => unknown): string => { try { work(); return 'OK'; } catch (e) { return (e as Refusal).code; } };
  assert.equal(code(() => modelRoom('k', 'cpu', profile, facts, 2, 160)), 'NEVER_FITS');
  for (const part of ['weightsBytes', 'kvBytesPerToken', 'workspaceBytes'] as const) assert.equal(code(() => modelRoom('k', 'cpu', profile, { ...facts, [part]: null }, 2)), 'DEMAND_UNKNOWN', part);
  assert.equal(code(() => modelRoom('k', 'cpu', profile, facts, 2, 63)), 'DEMAND_UNKNOWN', 'a cache without room for one context');
  assert.equal(code(() => requestDemand(room, 60, 41)), 'NEVER_FITS');
  assert.equal(requestDemand(room, 60, 40).model?.tokens, 100);
  assert.equal(code(() => jobDemand({ [HOST]: 1, gpu: null }, 1)), 'DEMAND_UNKNOWN');
  assert.equal(code(() => jobDemand({ gpu: 1 }, 1)), 'DEMAND_UNKNOWN');
  for (const n of [NaN, -1, Infinity]) assert.equal(code(() => jobDemand({ [HOST]: 1 }, n)), 'DEMAND_UNKNOWN');
  const { governor, ask } = rig();
  assert.equal(await refusal(governor.enter(ask(job(1), { expectedMs: 0 }))), 'DEMAND_UNKNOWN');
  assert.throws(() => rig({ bytes: { gpu: 1 } }), RangeError);
});

test('what can never fit is refused before it waits, and never runs', async () => {
  const { governor, ask, log } = rig(), one = await governor.enter(ask(job(90)));
  for (const d of [job(101), job(1, 101), job(1, 0, 5), jobDemand({ [HOST]: 1, other: 1 }, 0), requestDemand({ ...room, bytes: 101 }, 1, 1)]) assert.equal(await refusal(governor.enter(ask(d))), 'NEVER_FITS');
  assert.deepEqual(log.map((r) => [r.state, r.code, r.heldMs]), Array.from({ length: 5 }, () => ['refused', 'NEVER_FITS', null]));
  assert.deepEqual(governor.status(), { running: 1, waiting: 0, used: { 'bytes:host': 90 } });
  one.release(); one.release();
  assert.deepEqual(governor.status(), { running: 0, waiting: 0, used: {} });
});

test('a model is paid for once, and its lanes and cache are counted', async () => {
  const { governor, ask, order, enter } = rig();
  const a = await enter('a', ask(requestDemand(room, 50, 50)));
  assert.deepEqual(governor.status().used, { 'bytes:gpu': 60, 'lane:m': 1, 'tokens:m': 100 });
  // There is a lane, and 50 of 150 tokens.
  const big = enter('big', ask(requestDemand(room, 50, 1)));
  const b = await enter('b', ask(requestDemand(room, 40, 10)));
  assert.deepEqual(governor.status().used, { 'bytes:gpu': 60, 'lane:m': 2, 'tokens:m': 150 });
  const third = enter('third', ask(requestDemand(room, 1, 1)));
  assert.equal(governor.status().waiting, 2);
  a.release();
  const c = await big; await settle();
  assert.deepEqual(order, ['a', 'b', 'big']);
  b.release();
  const d = await third;
  c.release();
  assert.equal(governor.status().used['bytes:gpu'], 60, 'the last one still uses it');
  d.release();
  assert.deepEqual(governor.status().used, {});
});

test('people go before batches, and the project that got least goes first', async () => {
  const { ask, order, enter } = rig({ running: 1 }), names = ['batch', 'a1', 'a2', 'a3', 'b1', 'b2'];
  const first = await enter('first', ask(job(1), { project: 'a', ms: 300 }));
  const all = names.map((n) => enter(n, ask(job(1), n === 'batch' ? { project: 'c', work: 'background' } : { project: n[0]! })));
  first.release();
  while (order.length <= names.length) { await settle(); (await all[names.indexOf(order.at(-1)!)]!).release(); if (order.length > names.length) break; }
  assert.deepEqual(order, ['first', 'b1', 'b2', 'a1', 'a2', 'a3', 'batch']);
});

test('nothing overtakes work that waited too long, however much small work comes', async () => {
  const { clock, governor, ask, order, enter } = rig({ waiting: 100, waitingPerProject: 100 });
  let small = await enter('s', ask(job(40), { project: 'many' })), other = await enter('s', ask(job(40), { project: 'many' })), n = 0;
  const large = enter('large', ask(job(80), { project: 'one', work: 'background', ms: 100 }));
  let started = -1;
  void large.then(() => { started = clock.now() - FIXTURE_EPOCH; });
  // Every 50 ms one small job ends and two new ones come. Together they never leave 80 bytes free.
  const waiting: Promise<Ticket>[] = [];
  while (started < 0 && n < 400) {
    waiting.push(enter('s', ask(job(40), { project: 'many', work: 'interactive', within: 10 ** 9 })));
    clock.advance(50); n++;
    small.release(); small = other;
    await settle();
    const next = await Promise.race([waiting[0]!, settle().then(() => null)]);
    if (next) { waiting.shift(); other = next; }
  }
  assert.ok(started >= LIMITS.patienceMs.background && started <= LIMITS.patienceMs.background + 200, `it started after ${started} ms`);
  assert.ok(order.length > 50);
  governor.close();
  await Promise.allSettled(waiting);
});

test('a deadline that cannot be kept is refused at once, and one that has passed while waiting too', async () => {
  const { clock, governor, ask, log } = rig({ running: 1 }), first = await governor.enter(ask(job(1), { ms: 500 }));
  assert.equal(await refusal(governor.enter(ask(job(1), { ms: 100, within: 99 }))), 'DEADLINE_UNREACHABLE');
  assert.equal(await refusal(governor.enter(ask(job(1), { ms: 100, within: 599 }))), 'DEADLINE_UNREACHABLE');
  const just = refusal(governor.enter(ask(job(1), { ms: 100, within: 600 })));
  // Behind one that waits already there is no time left, although it would do alone.
  assert.equal(await refusal(governor.enter(ask(job(1), { ms: 100, within: 650 }))), 'DEADLINE_UNREACHABLE');
  // The first one takes longer than it said.
  clock.advance(502);
  assert.equal(await just, 'DEADLINE_PASSED');
  assert.deepEqual(log.at(-1), { schema: 'sceno.model.capacity-receipt/v1', id: 'r3', lease: null, work: 'interactive', state: 'gone', code: 'DEADLINE_PASSED', waitedMs: 501, heldMs: null, expectedMs: 100, reserved: null });
  assert.equal(governor.status().waiting, 0);
  first.release();
  const next = await governor.enter(ask(job(1), { ms: 100, within: 250 }));
  assert.equal(next.remainingMs, 250);
  assert.equal(clock.pending, 0);
});

test('lines are bounded for all and for each project', async () => {
  const { governor, ask } = rig({ running: 2, runningPerProject: 1, waiting: 3, waitingPerProject: 2 });
  const a = await governor.enter(ask(job(1), { project: 'a' })), later = [governor.enter(ask(job(1), { project: 'a' })), governor.enter(ask(job(1), { project: 'a' }))];
  assert.equal(await refusal(governor.enter(ask(job(1), { project: 'a' }))), 'PROJECT_QUEUE_FULL');
  // One project at its own limit leaves the machine to the others.
  const b = await governor.enter(ask(job(1), { project: 'b' }));
  later.push(governor.enter(ask(job(1), { project: 'b' })));
  assert.equal(await refusal(governor.enter(ask(job(1), { project: 'c' }))), 'QUEUE_FULL');
  a.release(); b.release();
  assert.equal((await Promise.all([later[0]!, later[2]!])).length, 2);
  governor.close();
  assert.equal(await refusal(later[1]!), 'UNLOADED');
  assert.equal(await refusal(governor.enter(ask(job(1)))), 'UNLOADED');
});

test('who cancels, repeats or lost the permission starts nothing', async () => {
  const { governor, ask, log } = rig({ running: 1 }), first = await governor.enter(ask(job(1), { id: 'one' })), stop = new AbortController();
  assert.equal(await refusal(governor.enter(ask(job(1), { id: 'one' }))), 'DUPLICATE_REQUEST');
  const waiting = refusal(governor.enter(ask(job(1), { id: 'two', signal: stop.signal })));
  assert.equal(await refusal(governor.enter(ask(job(1), { id: 'two' }))), 'DUPLICATE_REQUEST');
  stop.abort();
  assert.equal(await waiting, 'CANCELLED');
  assert.equal(await refusal(governor.enter(ask(job(1), { signal: stop.signal }))), 'CANCELLED');
  assert.equal(await refusal(governor.enter(ask(job(1), { denied: () => 'KILL_SWITCH' }))), 'KILL_SWITCH');
  let gone: string | null = null;
  const revoked = refusal(governor.enter(ask(job(1), { denied: () => gone }))), good = governor.enter(ask(job(1)));
  gone = 'AUTHORITY_REVOKED';
  first.release();
  assert.equal(await revoked, 'AUTHORITY_REVOKED');
  (await good).release();
  let again: string | null = null;
  const hold = await governor.enter(ask(job(1))), told = refusal(governor.enter(ask(job(1), { denied: () => again })));
  again = 'AUTHORITY_REVOKED';
  governor.recheck();
  assert.equal(await told, 'AUTHORITY_REVOKED', 'also while the other one still runs');
  hold.release();
  assert.ok(log.filter((r) => r.state !== 'done').every((r) => r.heldMs === null && r.reserved === null));
  assert.equal(log.filter((r) => r.id === 'one' && r.state === 'done').length, 1);
});

test('memory that was not given back stays counted, also when others shared the model', async () => {
  const { governor, ask } = rig(), a = await governor.enter(ask(requestDemand(room, 1, 1))), b = await governor.enter(ask(requestDemand(room, 1, 1)));
  a.release({ kept: true }); b.release();
  assert.deepEqual(governor.status().used, { 'bytes:gpu': 60 });
  assert.equal(await refusal(governor.enter(ask(job(1, 41)))), 'NEVER_FITS');
  (await governor.enter(ask(job(1, 40)))).release({ kept: true });
  assert.deepEqual(governor.status().used, { 'bytes:gpu': 100, 'bytes:host': 1 });
  assert.equal(await refusal(governor.enter(ask(job(1, 1)))), 'NEVER_FITS');
});

test('a model that a late request waits for is not taken for one that is loaded', async () => {
  const { clock, governor, ask, order, enter } = rig(), a = await enter('job', ask(job(1, 50)));
  const late = enter('late', ask(requestDemand(room, 1, 1), { work: 'background' }));
  clock.advance(LIMITS.patienceMs.background);
  const second = enter('second', ask(requestDemand(room, 1, 1)));
  await settle();
  assert.deepEqual([order, governor.status().used['bytes:gpu']], [['job'], 50], 'the job holds 50, and the model needs 60 of 100');
  a.release();
  (await late).release(); (await second).release();
  assert.deepEqual(order, ['job', 'late', 'second']);
});

test('whatever comes in whatever order, no limit is passed and nothing is left over', async () => {
  let x = 12345;
  const next = (n: number): number => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x % n; };
  for (let run = 0; run < 20; run++) {
    const { clock, governor, ask, log } = rig({ running: 5, runningPerProject: 3, waiting: 10, waitingPerProject: 6 }), open: { t: Ticket; d: Demand }[] = [], codes: Promise<unknown>[] = [];
    let asked = 0;
    for (let i = 0; i < 300; i++) {
      const what = next(10);
      if (what < 6) {
        const d = what < 2 ? requestDemand(room, 1 + next(80), 1 + next(20)) : job(next(110), next(60), next(4)), stop = new AbortController();
        asked++;
        codes.push(governor.enter(ask(d, { project: `p${next(4)}`, work: next(3) ? 'interactive' : 'background', ms: 1 + next(300), within: 1 + next(3000), signal: stop.signal })).then((t) => { open.push({ t, d }); }, (e: unknown) => { assert.ok(e instanceof Refusal); }));
        if (!next(8)) queueMicrotask(() => stop.abort());
      } else if (what < 9) open.splice(next(Math.max(1, open.length)), 1)[0]?.t.release();
      else clock.advance(next(400));
      await new Promise((r) => setImmediate(r));
      const sum = (f: (d: Demand) => number): number => open.reduce((n, o) => n + f(o.d), 0), models = open.some((o) => o.d.model) ? room.bytes : 0;
      assert.ok(sum((d) => d.bytes['host'] ?? 0) <= 100 && sum((d) => d.bytes['gpu'] ?? 0) + models <= 100 && sum((d) => d.cpus) <= 4 && open.length <= 5);
      assert.ok(open.filter((o) => o.d.model).length <= room.lanes && sum((d) => d.model?.tokens ?? 0) <= room.cacheTokens);
    }
    governor.close();
    for (const o of open.splice(0)) o.t.release();
    await Promise.all(codes); for (const o of open.splice(0)) o.t.release();
    assert.deepEqual([governor.status(), log.length, clock.pending], [{ running: 0, waiting: 0, used: {} }, asked, 0], 'each request has one receipt');
  }
});
