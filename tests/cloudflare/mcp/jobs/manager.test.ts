import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canMove, STATES, type State } from '../../../../src/cloudflare/mcp/jobs/contract.ts';
import { jobGateway, jobSession, jobWorld, requestId, type JobWorld } from '../../../../src/cloudflare/mcp/jobs/fixtures.ts';
import type { Result } from '../../../../src/cloudflare/mcp/server/contract.ts';
import { TARGETS } from '../../../../src/cloudflare/mcp/server/fixtures.ts';

const flush = (): Promise<void> => new Promise((r) => setImmediate(r));
/** Moves the clock on until the work ends. */
async function drive<T>(w: JobWorld, p: Promise<T>, step = 1_000): Promise<T> {
  let done = false;
  p.then(() => { done = true; }, () => { done = true; });
  for (let i = 0; i < 1_000; i++) { await flush(); if (done) return p; w.clock.advance(step); }
  throw new Error('the work did not end');
}
const submit = (w: JobWorld, n = 1, target?: string, s = w.session): Promise<Result> => { const t = w.toggle(n, target); return w.manager.submit(t.envelope, t.action, s, t.auditId); };
const ref = (r: Result): string => (r.data as { ref: string }).ref;
const state = (r: Result): string => (r.data as { state: string }).state;
const get = (w: JobWorld, job: string, s = w.session, t: string = TARGETS.stageApi): Promise<Result> => w.manager.get(job, t, s, requestId(900), TARGETS.plan);
const runOne = async (w: JobWorld): Promise<State | null> => drive(w, w.manager.work((await w.manager.lease())!));
const target = (n: number): string => `ref_target-number-${String(n).padStart(4, '0')}`;
const openTargets = (w: JobWorld): void => { w.policy.override = () => ({ effect: 'allow', reason: 'test' }); };

test('a job is queued, sent once, checked by reading and given a receipt', async () => {
  const w = jobWorld(), r = await submit(w);
  assert.deepEqual([r.status, state(r)], ['pending', 'queued']);
  assert.equal(w.provider.sends.length, 0);
  assert.equal(await runOne(w), 'done');
  const end = await get(w, ref(r));
  assert.deepEqual([end.status, state(end), end.warnings], ['ok', 'done', ['job-done', 'change-observed']]);
  assert.match((end.data as { receiptRef: string }).receiptRef, /^ref_/);
  assert.equal(w.provider.effects.length, 1);
  assert.deepEqual([w.provider.sends[0]!.context.action.tool, w.provider.sends[0]!.context.action.variant], ['preview.toggle', 'default']);
  assert.equal(w.provider.lookups[0]!.dispatchAuditId, end.evidenceRefs[1], 'the adapter can check that the ledger still knows this decision');
  assert.equal(end.evidenceRefs.length, 2, 'the submission and the dispatch each have a record');
  assert.equal(w.audit.outcomes.get(end.evidenceRefs[1]!)?.status, 'ok');
  assert.equal(await w.manager.lease(), null);
  assert.equal(w.clock.pending, 0);
});

test('a job that is cancelled in the queue or during any wait before sending sends nothing', async () => {
  const a = jobWorld(), ra = await submit(a);
  const c = await a.manager.cancel(ref(ra), TARGETS.stageApi, a.session, requestId(2), TARGETS.plan);
  assert.deepEqual([c.status, state(c), c.warnings], ['ok', 'cancelled', ['job-cancelled-before-send', 'cancelled']]);
  assert.equal(await a.manager.lease(), null);
  // While the intent is stored: the last moment before sending.
  const b = jobWorld(), rb = await submit(b);
  b.ledger.during = async (step) => { if (step === 'start') { b.ledger.during = null; await b.manager.cancel(ref(rb), TARGETS.stageApi, b.session, requestId(2), TARGETS.plan); } };
  assert.equal(await runOne(b), 'cancelled-before-send');
  // While policy decides.
  const d = jobWorld(), rd = await submit(d), lease = (await d.manager.lease())!;
  d.policy.override = async () => { d.policy.override = null; await d.manager.cancel(ref(rd), TARGETS.stageApi, d.session, requestId(2), TARGETS.plan); return { effect: 'allow', reason: 'late' }; };
  assert.equal(await drive(d, d.manager.work(lease)), 'cancelled-before-send');
  for (const w of [a, b, d]) assert.equal(w.provider.sends.length, 0);
});

test('a cancel after sending changes nothing and says so', async () => {
  const w = jobWorld(), r = await submit(w);
  w.provider.lag = 3;
  let answer: Result | undefined;
  const work = w.manager.work((await w.manager.lease())!);
  await flush();
  answer = await w.manager.cancel(ref(r), TARGETS.stageApi, w.session, requestId(2), TARGETS.plan);
  assert.deepEqual([answer.status, state(answer)], ['pending', 'verifying']);
  assert.ok(answer.warnings.includes('cancel-too-late'));
  assert.equal(await drive(w, work), 'done', 'the change happened and is reported');
});

test('a lost answer gives one effect or unknown, and is never sent again', async () => {
  const lost = jobWorld(), a = await submit(lost);
  lost.provider.script = 'lost';
  assert.equal(await runOne(lost), 'done');
  const never = jobWorld(), b = await submit(never);
  never.provider.script = 'never';
  assert.equal(await runOne(never), 'unknown');
  const r = await get(never, ref(b));
  assert.deepEqual([r.status, r.error, r.warnings], ['unknown', { code: 'UNKNOWN', retryable: false }, ['job-unknown', 'change-not-observed']]);
  // Another change to this target waits until the outcome is known.
  assert.deepEqual((await submit(never, 2)).warnings, ['target-unresolved']);
  assert.equal(await never.manager.lease(), null);
  // The change shows up much later. Only a read finds it.
  never.provider.effects.push(ref(b));
  assert.equal(await drive(never, never.manager.work(never.manager.reconcileUnknown(ref(b))!)), 'done');
  for (const w of [lost, never]) assert.equal(w.provider.sends.length, 1);
  assert.equal((await get(lost, ref(a))).status, 'ok');
});

test('a hung provider is given up on, then looked up, and its late answer is ignored', async () => {
  const w = jobWorld(), r = await submit(w);
  w.provider.script = 'hang'; w.provider.readFault = 'hang';
  assert.equal(await runOne(w), 'unknown');
  assert.equal(w.provider.sends[0]!.context.signal.aborted, true);
  assert.equal((await get(w, ref(r))).warnings[1], 'no-clear-answer');
  assert.equal(w.clock.pending, 0);
});

test('a definite refusal is failed and frees the target', async () => {
  const w = jobWorld(), r = await submit(w);
  w.provider.script = 'rejected';
  assert.equal(await runOne(w), 'failed');
  assert.equal(w.provider.reads, 0);
  assert.deepEqual((await get(w, ref(r))).warnings, ['job-failed', 'provider-refused']);
  assert.equal((await submit(w, 2)).status, 'pending');
});

test('two workers cannot send one job, and a worker that lost its lease cannot send', async () => {
  const w = jobWorld();
  await submit(w);
  const [x, y] = await Promise.all([w.manager.lease(), w.manager.lease()]);
  assert.equal([x, y].filter(Boolean).length, 1);
  w.clock.advance(90_000);
  const second = (await w.manager.lease())!;
  assert.ok(second.fence > x!.fence);
  const ends = await drive(w, Promise.all([w.manager.work(x!), w.manager.work(second), w.manager.work(second)]));
  assert.deepEqual(ends, [null, 'done', null], 'a lease is good for one worker');
  assert.equal(w.provider.sends.length, 1);
});

test('a lease that ends after sending is taken over for reading only', async () => {
  const w = jobWorld({ leaseMs: 5_000 }), r = await submit(w);
  w.provider.script = 'hang';
  const first = w.manager.work((await w.manager.lease())!);
  await flush();
  w.clock.advance(5_000);
  const l = (await w.manager.lease())!;
  assert.equal(l.mode, 'reconcile');
  w.provider.effects.push(ref(r));
  assert.equal(await drive(w, w.manager.work(l)), 'done');
  await drive(w, first);
  assert.equal(state(await get(w, ref(r))), 'done', 'the first worker changes nothing any more');
  assert.equal(w.provider.sends.length, 1);
});

test('a job that keeps losing its lease ends without being sent', async () => {
  const w = jobWorld(), r = await submit(w);
  for (let i = 0; i < 3; i++) { assert.ok(await w.manager.lease()); w.clock.advance(90_000); }
  assert.equal(await w.manager.lease(), null);
  assert.deepEqual((await get(w, ref(r))).warnings, ['job-cancelled-before-send', 'too-many-attempts']);
});

test('queued work is authorized again right before sending', async () => {
  const cases: [string, (w: JobWorld) => void][] = [
    ['not-authorized', (w) => { w.policy.override = () => ({ effect: 'deny', reason: 'revoked' }); }],
    ['not-authorized', (w) => { w.policy.override = () => ({ effect: 'needs-approval', reason: 'human' }); }],
    ['policy-changed', (w) => { w.policy.set(w.policy.offered); }],
    ['policy-changed', (w) => { w.policy.offered.delete('preview.toggle'); }],
    ['session-ended', (w) => { w.live.clear(); }],
    ['audit-unavailable', (w) => { w.audit.fail = 'decide'; }],
    ['ledger-unavailable', (w) => { w.ledger.fail = 'start'; }],
    ['session-ended', (w) => { w.ledger.during = (s) => { if (s === 'start') w.live.clear(); }; }],
    ['policy-changed', (w) => { w.ledger.during = (s) => { if (s === 'start') w.policy.set(w.policy.offered); }; }],
    ['policy-changed', (w) => { w.policy.override = async () => { w.policy.override = null; w.policy.set(w.policy.offered); return { effect: 'allow', reason: 'old' }; }; }],
  ];
  for (const [reason, change] of cases) {
    const w = jobWorld(), r = await submit(w), lease = (await w.manager.lease())!;
    change(w);
    assert.equal(await drive(w, w.manager.work(lease)), 'cancelled-before-send', reason);
    assert.equal(w.provider.sends.length, 0);
    assert.equal(w.ledger.rows.get(ref(r))?.reason, reason);
  }
});

test('a queued job has a deadline', async () => {
  const w = jobWorld(), r = await submit(w);
  w.clock.advance(600_000);
  assert.equal(await w.manager.lease(), null);
  assert.deepEqual((await get(w, ref(r))).warnings, ['job-cancelled-before-send', 'deadline']);
});

test('the queue is bounded, for each agent and in all, and tells when to come back', async () => {
  const w = jobWorld({ queued: 3, queuedPerOwner: 2 });
  openTargets(w);
  const other = jobSession('fixture-gallery', w.clock);
  w.live.add(other);
  await submit(w, 1, target(1)); await submit(w, 2, target(2));
  assert.deepEqual([(await submit(w, 3, target(3))).error, (await submit(w, 3, target(3))).status], [{ code: 'THROTTLED', retryable: true, retryAfterMs: 5_000 }, 'unavailable']);
  assert.equal((await submit(w, 4, target(4), other)).status, 'pending');
  assert.equal((await submit(w, 5, target(5), other)).error?.code, 'THROTTLED');
  assert.equal(w.ledger.rows.size, 3);
});

test('settled jobs are forgotten after a while, open and unknown ones are not', async () => {
  const w = jobWorld({ held: 40, keepMs: 1_000 });
  openTargets(w);
  for (let n = 0; n < 200; n++) { await submit(w, n, target(n)); await runOne(w); w.clock.advance(1_000); }
  await w.manager.sweep();
  assert.equal(w.manager.held, 0);
  w.provider.script = 'never';
  const r = await submit(w, 500, target(500));
  await runOne(w);
  w.clock.advance(10_000_000);
  await w.manager.sweep();
  assert.equal(w.manager.held, 1);
  assert.equal(w.ledger.rows.get(ref(r))?.state, 'unknown');
});

test('the same request gives the same job, also at the same time and after a restart', async () => {
  const w = jobWorld(), [a, b] = await Promise.all([submit(w), submit(w)]);
  assert.equal(ref(a), ref(b));
  assert.deepEqual((await submit(w, 1, TARGETS.stage)).warnings, ['input-request-id-reused']);
  assert.equal(await runOne(w), 'done');
  assert.equal(ref(await submit(w)), ref(a));
  w.restart();
  const again = await submit(w);
  assert.deepEqual([again.error?.code, again.warnings], ['STALE', ['already-submitted']]);
  assert.equal(w.provider.sends.length, 1);
});

test('two jobs cannot change one target at the same time', async () => {
  const w = jobWorld();
  await submit(w, 1);
  assert.deepEqual((await submit(w, 2)).warnings, ['target-busy']);
});

test('a handle of someone else, an unknown one and a revoked one look the same', async () => {
  const w = jobWorld(), r = await submit(w), other = jobSession('fixture-gallery', w.clock), copy = structuredClone(w.session), stranger = { ...w.session, subject: 'another-agent' };
  w.live.add(other); w.live.add(stranger);
  const answers = [await get(w, ref(r), other), await get(w, ref(r), copy), await get(w, ref(r), stranger), await get(w, 'ref_0000000000000000')];
  w.policy.override = () => ({ effect: 'deny', reason: 'revoked' });
  answers.push(await get(w, ref(r)), await w.manager.cancel(ref(r), TARGETS.stageApi, w.session, requestId(900), TARGETS.plan));
  for (const a of answers) assert.deepEqual(a, answers[0]);
  assert.deepEqual([answers[0]!.status, answers[0]!.data, answers[0]!.warnings], ['denied', undefined, []]);
  w.policy.override = null;
  assert.equal(state(await get(w, ref(r))), 'queued', 'and nothing was cancelled');
});

test('a new connection of the same agent finds its job again', async () => {
  const w = jobWorld(), r = await submit(w), next = { ...w.session, expiresAt: w.session.expiresAt + 1 };
  w.live.clear(); w.live.add(next);
  for (let i = 0; i < 3; i++) assert.equal(state(await get(w, ref(r), next)), 'queued');
  assert.equal(await runOne(w), 'done');
  assert.equal(w.provider.sends.length, 1);
  assert.equal(w.provider.sends[0]!.context.session, next);
});

test('after a crash, unsent jobs end and sent jobs are only looked up', async () => {
  for (const crash of ['queued', 'before-send', 'sent'] as const) {
    const w = jobWorld(), r = await submit(w);
    if (crash !== 'queued') {
      if (crash === 'before-send') w.ledger.during = (s) => { if (s === 'start') w.manager.close(); };
      else w.provider.script = 'hang';
      const work = w.manager.work((await w.manager.lease())!);
      await flush();
      if (crash === 'sent') w.provider.effects.push(ref(r));
      w.manager.close();
      await drive(w, work);
      w.ledger.during = null;
    }
    w.restart();
    const l = await w.manager.lease();
    if (crash === 'queued') assert.equal(l, null);
    else { assert.equal(l?.mode, 'reconcile'); assert.equal(await drive(w, w.manager.work(l!)), crash === 'sent' ? 'done' : 'unknown'); }
    assert.equal(state(await get(w, ref(r))), { queued: 'cancelled', 'before-send': 'unknown', sent: 'done' }[crash]);
    assert.equal(w.provider.sends.length, crash === 'sent' ? 1 : 0);
  }
});

test('no receipt means unknown, whatever was seen', async () => {
  const w = jobWorld(), r = await submit(w);
  w.provider.during = () => { w.ledger.fail = 'settle'; };
  assert.equal(await runOne(w), 'unknown');
  assert.deepEqual((await get(w, ref(r))).warnings, ['job-unknown', 'receipt-missing']);
  assert.equal(w.ledger.open().length, 1, 'still open for recovery');
  const x = jobWorld();
  x.ledger.fail = 'reserve';
  assert.deepEqual([(await submit(x)).warnings, x.manager.held], [['ledger-unavailable'], 0]);
});

test('the ledger holds no input', async () => {
  const w = jobWorld();
  await submit(w);
  assert.ok(!JSON.stringify([...w.ledger.rows.values()]).includes(TARGETS.plan));
});

test('only the listed moves are possible', () => {
  const allowed = STATES.flatMap((a) => STATES.filter((b) => canMove(a, b)).map((b) => `${a} ${b}`));
  assert.deepEqual(allowed, ['queued reserved', 'queued cancelled-before-send', 'reserved queued', 'reserved sent', 'reserved cancelled-before-send', 'sent verifying', 'sent failed', 'sent unknown', 'verifying done', 'verifying failed', 'verifying unknown', 'unknown verifying']);
});

test('through the server: start, read, cancel, and no job for another project', async () => {
  const w = jobWorld(), { gateway, broker } = jobGateway(w), base = (n: number, o: object = {}): object => ({ v: 1, requestId: requestId(n), target: TARGETS.stageApi, ...o });
  const r = (await gateway.invoke('preview_toggle', base(1, { planRef: TARGETS.plan }))).result;
  assert.deepEqual([r.status, state(r)], ['pending', 'queued']);
  const seen = (await gateway.invoke('job_get', base(2, { jobRef: ref(r) }))).result;
  assert.deepEqual([seen.status, state(seen)], ['pending', 'queued']);
  const c = (await gateway.invoke('job_cancel', base(3, { jobRef: ref(r) }))).result;
  assert.deepEqual([c.status, state(c)], ['ok', 'cancelled']);
  assert.equal((await gateway.invoke('job_get', base(4, { jobRef: 'ref_0000000000000000' }))).result.status, 'denied');
  const other = jobSession('fixture-gallery', w.clock);
  w.live.add(other);
  const theirs = jobGateway(w, () => other).gateway;
  assert.deepEqual((await theirs.invoke('job_get', base(5, { target: TARGETS.galleryApi, jobRef: ref(r) }))).result.status, 'denied');
  assert.equal(broker.calls.length, 0);
});

/** Ends a hung wait by moving the clock once. */
const after = async <T>(w: JobWorld, p: Promise<T>, ms = 5_000): Promise<T> => { await flush(); w.clock.advance(ms); return p; };

test('an outcome is shown, and the target free, only with its receipt', async () => {
  const w = jobWorld(), r = await submit(w);
  let release = (): void => {};
  w.ledger.during = (s) => (s === 'settle' ? new Promise<void>((f) => { release = f; }) : undefined);
  const work = w.manager.work((await w.manager.lease())!);
  await flush();
  assert.equal(state(await get(w, ref(r))), 'verifying');
  assert.deepEqual((await submit(w, 2)).warnings, ['target-busy']);
  assert.equal(await w.manager.lease(), null, 'and nobody else takes it over');
  w.ledger.during = null; release();
  assert.equal(await work, 'done');
  // A ledger that never answers.
  const x = jobWorld(), q = await submit(x);
  x.ledger.during = (s) => (s === 'settle' ? new Promise(() => {}) : undefined);
  const hung = x.manager.work((await x.manager.lease())!);
  await flush();
  assert.equal(await after(x, hung), 'unknown');
  assert.deepEqual((await get(x, ref(q))).warnings, ['job-unknown', 'receipt-missing']);
});

test('a hung ledger or audit store ends the submission or the worker', async () => {
  const w = jobWorld();
  w.ledger.during = () => new Promise(() => {});
  assert.deepEqual((await after(w, submit(w))).warnings, ['ledger-unavailable']);
  assert.equal(w.manager.held, 0);
  for (const what of ['start', 'decide'] as const) {
    const x = jobWorld();
    await submit(x);
    if (what === 'start') x.ledger.during = (s) => (s === 'start' ? new Promise(() => {}) : undefined); else Object.assign(x.audit, { decide: () => new Promise(() => {}) });
    assert.equal(await after(x, x.manager.work((await x.manager.lease())!)), 'cancelled-before-send', what);
    assert.deepEqual([x.provider.sends.length, x.clock.pending], [0, 0]);
  }
});

test('one agent cannot fill the manager for others', async () => {
  const w = jobWorld({ openPerOwner: 4, keptPerOwner: 5, held: 20 }), other = jobSession('fixture-gallery', w.clock);
  openTargets(w);
  w.live.add(other);
  const first = await submit(w, 1, target(1));
  for (let n = 1; n <= 100; n++) { const r = await submit(w, n, target(n)); await w.manager.cancel(ref(r), target(n), w.session, requestId(900), TARGETS.plan); }
  await w.manager.sweep();
  assert.equal(w.manager.held, 5);
  assert.equal((await get(w, ref(first), w.session, target(1))).status, 'denied', 'the oldest is forgotten');
  w.provider.script = 'never';
  for (let n = 200; n < 204; n++) { await submit(w, n, target(n)); await runOne(w); }
  assert.equal((await submit(w, 300, target(300))).error?.code, 'THROTTLED', 'unknown jobs count as open');
  assert.equal((await submit(w, 301, target(301), other)).status, 'pending');
});

test('waiting time tells nothing about the jobs of others', async () => {
  const w = jobWorld(), other = jobSession('fixture-gallery', w.clock);
  openTargets(w);
  w.live.add(other);
  for (let n = 1; n <= 5; n++) await submit(w, n, target(n));
  assert.equal(((await submit(w, 9, target(9), other)).data as { retryAfterMs: number }).retryAfterMs, 2_000);
});

test('every stored permission gets an outcome', async () => {
  // After a restart.
  const w = jobWorld(), r = await submit(w);
  w.provider.script = 'hang';
  const work = w.manager.work((await w.manager.lease())!);
  await flush();
  w.provider.effects.push(ref(r));
  w.manager.close();
  await work;
  w.restart();
  await runOne(w);
  assert.equal((await get(w, ref(r))).evidenceRefs.length, 2);
  assert.deepEqual([...w.audit.outcomes.values()].map((o) => o.status), ['ok']);
  // After a cancel while the decision or the intent is stored.
  for (const step of ['decide', 'start'] as const) {
    const x = jobWorld(), q = await submit(x), cancel = async (): Promise<void> => { await x.manager.cancel(ref(q), TARGETS.stageApi, x.session, requestId(2), TARGETS.plan); };
    if (step === 'start') x.ledger.during = async (s) => { if (s === 'start') await cancel(); };
    else { const decide = x.audit.decide.bind(x.audit); Object.assign(x.audit, { decide: async (d: Parameters<typeof decide>[0]) => { await cancel(); return decide(d); } }); }
    assert.equal(await runOne(x), 'cancelled-before-send');
    assert.deepEqual([[...x.audit.decisions.values()].map((d) => d.effect), [...x.audit.outcomes.values()].map((o) => o.status), x.provider.sends.length], [['allow'], ['denied'], 0], step);
  }
  const p = jobWorld();
  await submit(p);
  p.policy.override = () => ({ effect: 'needs-approval', reason: 'human' });
  await runOne(p);
  assert.deepEqual([...p.audit.decisions.values()].map((d) => d.effect), ['needs-approval']);
});

test('an audit store without a reference is no audit store', async () => {
  const w = jobWorld();
  await submit(w);
  Object.assign(w.audit, { decide: () => undefined });
  assert.equal(await runOne(w), 'cancelled-before-send');
  assert.equal(w.provider.sends.length, 0);
});

test('reading a job does not renew the policy it was accepted under', async () => {
  const w = jobWorld(), r = await submit(w);
  w.policy.set(w.policy.offered);
  assert.equal(state(await get(w, ref(r))), 'queued');
  await runOne(w);
  assert.deepEqual([w.provider.sends.length, (await get(w, ref(r))).warnings[1]], [0, 'policy-changed']);
});

test('an equal request waits for the first to be stored', async () => {
  const w = jobWorld();
  w.ledger.during = async () => { await flush(); };
  w.ledger.fail = 'reserve';
  assert.deepEqual((await Promise.all([submit(w), submit(w)])).map((r) => r.warnings), [['ledger-unavailable'], ['ledger-unavailable']]);
});

test('the target must be the one of the job, and a cancel carries the risk of the change', async () => {
  const w = jobWorld(), r = await submit(w);
  assert.equal((await get(w, ref(r), w.session, TARGETS.stage)).status, 'denied');
  w.policy.asked.length = 0;
  await get(w, ref(r));
  await w.manager.cancel(ref(r), TARGETS.stageApi, w.session, requestId(3), TARGETS.plan);
  assert.deepEqual(w.policy.asked.map((a) => [a.tool, a.risk]), [['job.get', 'R'], ['job.cancel', 'D']]);
});

test('access that ends while policy decides hides the job, and an ended session submits nothing', async () => {
  for (const end of [(w: JobWorld) => { w.live.clear(); }, (w: JobWorld) => { w.policy.set(w.policy.offered); }]) {
    const w = jobWorld(), r = await submit(w);
    w.policy.override = async () => { end(w); return { effect: 'allow', reason: 'late' }; };
    assert.equal((await get(w, ref(r))).status, 'denied');
  }
  const w = jobWorld();
  w.live.clear();
  assert.deepEqual([(await submit(w)).status, w.ledger.rows.size], ['denied', 0]);
});

test('a long check keeps its lease', async () => {
  const w = jobWorld({ leaseMs: 20_000 });
  await submit(w);
  w.provider.script = 'never';
  assert.equal(await runOne(w), 'unknown');
  assert.ok(w.provider.reads > 4);
});

test('a job that is still being stored is not given to a worker', async () => {
  const w = jobWorld();
  let lease: unknown = 'not asked';
  w.ledger.during = async (s) => { if (s === 'reserve') lease = await w.manager.lease(); };
  await submit(w);
  assert.equal(lease, null);
});

test('a new credential of the same agent neither repeats a change nor sends an old job', async () => {
  const w = jobWorld(), first = await submit(w);
  assert.equal(await runOne(w), 'done');
  const rotate = (): typeof w.session => { const next = { ...w.session, credentialGeneration: w.session.credentialGeneration + 1 }; w.live.clear(); w.live.add(next); return (w.session = next); };
  rotate();
  const again = await submit(w);
  assert.deepEqual([ref(again), state(again), w.provider.sends.length], [ref(first), 'done', 1]);
  // Accepted under the old credential, asked about under the new one: visible, but not sent.
  const waiting = await submit(w, 2, target(2));
  openTargets(w); rotate();
  assert.equal(state(await get(w, ref(waiting), w.session, target(2))), 'queued');
  assert.equal(await runOne(w), 'cancelled-before-send');
  assert.equal(w.provider.sends.length, 1);
});

test('a stop that keeps the revision still counts, up to the send', async () => {
  for (const when of ['decide', 'start'] as const) {
    const w = jobWorld(), r = await submit(w), stop = (): void => { w.policy.override = () => ({ effect: 'deny', reason: 'emergency-stop' }); };
    if (when === 'start') w.ledger.during = (step) => { if (step === 'start') stop(); };
    else { const decide = w.audit.decide.bind(w.audit); w.audit.decide = (d) => { stop(); return decide(d); }; }
    assert.equal(await runOne(w), 'cancelled-before-send', when);
    w.policy.override = null;
    assert.deepEqual([w.provider.sends.length, (await get(w, ref(r))).warnings], [0, ['job-cancelled-before-send', 'not-authorized']]);
  }
});

test('what was authorized is what is sent, whatever the caller changes later', async () => {
  const w = jobWorld(), t = w.toggle(1), action = { ...t.action }, input = { ...t.envelope.input }, asked = w.manager.submit({ ...t.envelope, input }, action, w.session, t.auditId);
  Object.assign(action, { target: TARGETS.galleryApi, inputDigest: 'x' }); Object.assign(input, { target: TARGETS.galleryApi });
  const job = ref(await asked);
  assert.equal(await runOne(w), 'done');
  assert.equal(w.provider.sends[0]!.envelope.input['target'], TARGETS.stageApi);
  assert.equal([...w.ledger.rows.values()].find((r) => r.record.jobRef === job)!.record.action.target, TARGETS.stageApi);
});

test('one plan is carried out once', async () => {
  const w = jobWorld(), plan = (n: number, of: number) => { const t = w.toggle(n), input = { ...t.envelope.input, planRef: w.toggle(of).envelope.input['planRef'] }; return w.manager.submit({ ...t.envelope, input }, t.action, w.session, t.auditId); };
  const used = (r: Result): unknown[] => [r.error?.code, r.warnings];
  const first = await plan(1, 1);
  // A job that sent nothing gives the plan back.
  await w.manager.cancel(ref(first), TARGETS.stageApi, w.session, requestId(9), TARGETS.plan);
  assert.equal(state(await plan(2, 1)), 'queued');
  assert.equal(await runOne(w), 'done');
  assert.deepEqual(used(await plan(3, 1)), ['STALE', ['plan-already-used']]);
  // The ledger remembers it when the manager does not.
  w.restart();
  assert.deepEqual(used(await plan(4, 1)), ['STALE', ['plan-already-used']]);
  assert.equal(w.provider.sends.length, 1);
  assert.equal(state(await plan(5, 5)), 'queued');
});

test('two sessions with their own handles still share one place for a resource', async () => {
  // As in #75: each session has its own handle for `api`, and none for what it was not given.
  const names = new Map<unknown, string>(), handleOf = (s: unknown): string | null => names.get(s) ?? null;
  const w = jobWorld({}, undefined, { name: (s, h) => (handleOf(s) === h ? 'worker/api' : null), handle: (s, n) => (n === 'worker/api' ? handleOf(s) : null) });
  openTargets(w);
  const again = { ...w.session }, stranger = { ...w.session };
  w.live.add(again); w.live.add(stranger);
  names.set(w.session, target(1)); names.set(again, target(2));
  const r = await submit(w, 1, target(1));
  assert.equal(r.status, 'pending');
  assert.deepEqual((await submit(w, 2, target(2), again)).warnings, ['target-busy']);
  assert.deepEqual([await submit(w, 3, target(1), again), await submit(w, 4, target(1), stranger)].map((x) => [x.status, x.warnings]), Array(2).fill(['denied', ['target-not-available']]));
  // After a reconnect: its own handle and the job itself will do, the handle of the old session will not.
  assert.deepEqual(await Promise.all([target(2), ref(r), target(1)].map(async (t) => (await get(w, ref(r), again, t)).status)), ['pending', 'pending', 'denied']);
  assert.equal((await get(w, ref(r), stranger, ref(r))).status, 'denied', 'no access to the resource any more');
});

test('what was never sent is not called a refusal of the provider', async () => {
  const w = jobWorld(), r = await submit(w);
  w.provider.script = 'not-sent';
  assert.equal(await runOne(w), 'failed');
  assert.deepEqual((await get(w, ref(r))).warnings, ['job-failed', 'not-sent']);
});

test('only proof that nothing happened turns a lost answer into a failure', async () => {
  const w = jobWorld(), r = await submit(w);
  w.provider.script = 'never';
  assert.equal(await runOne(w), 'unknown');
  assert.deepEqual((await submit(w, 2)).warnings, ['target-unresolved']);
  w.provider.proof = true;
  assert.equal(await drive(w, w.manager.work(w.manager.reconcileUnknown(ref(r))!)), 'failed');
  assert.deepEqual((await get(w, ref(r))).warnings, ['job-failed', 'change-did-not-happen']);
  assert.equal(w.provider.sends.length, 1);
  assert.equal((await submit(w, 3)).status, 'pending', 'the target is free again');
});

/** Makes one step of the ledger wait. The returned function lets it go on. */
const slow = (w: JobWorld, step: 'reserve' | 'settle'): (() => void) => {
  let go = (): void => {};
  w.ledger.during = (s) => (s === step ? new Promise<void>((f) => { go = f; }) : undefined);
  return () => { w.ledger.during = null; go(); };
};

test('a job that is stored too late gives its plan back', async () => {
  const w = jobWorld(), go = slow(w, 'reserve');
  assert.deepEqual((await after(w, submit(w))).warnings, ['ledger-unavailable']);
  go();
  await flush();
  assert.deepEqual([...w.ledger.rows.values()].map((r) => [r.state, r.reason]), [['cancelled-before-send', 'not-accepted']]);
  assert.equal((await submit(w)).warnings[0], 'already-submitted');
  const again = w.toggle(2), input = { ...again.envelope.input, planRef: w.toggle(1).envelope.input['planRef'] };
  assert.equal((await w.manager.submit({ ...again.envelope, input }, again.action, w.session, again.auditId)).status, 'pending');
  assert.equal(await runOne(w), 'done');
  assert.equal(w.provider.effects.length, 1);
});

test('a receipt that comes late is still taken', async () => {
  for (const [script, end, ok] of [['accepted', 'unknown', 'done'], ['rejected', 'unknown', 'failed'], ['never', 'unknown', 'unknown']] as const) {
    const w = jobWorld({ verifyMs: 0 }), r = await submit(w), go = slow(w, 'settle');
    w.provider.script = script;
    const work = w.manager.work((await w.manager.lease())!);
    await flush();
    assert.equal(await after(w, work), end);
    go();
    await flush();
    const seen = await get(w, ref(r));
    assert.deepEqual([state(seen), 'receiptRef' in (seen.data as object)], [ok, true], script);
    if (ok !== 'unknown') assert.equal((await submit(w, 2)).status, 'pending', 'the target is free');
  }
});

test('an outcome whose receipt got lost can be stored again', async () => {
  const w = jobWorld(), r = await submit(w), settle = w.ledger.settle.bind(w.ledger);
  // It is stored, but nobody hears of it.
  w.ledger.settle = async (...a) => { await settle(...a); throw new Error('connection reset'); };
  assert.equal(await runOne(w), 'unknown');
  w.ledger.settle = settle;
  assert.equal(await drive(w, w.manager.work(w.manager.reconcileUnknown(ref(r))!)), 'done');
});

test('a job that the audit ledger knows as sent is looked up, whatever the queue says', async () => {
  for (const fail of [null, 'start'] as const) {
    const w = jobWorld(), r = await submit(w);
    assert.equal(await runOne(w), 'done');
    // The queue comes back from an older copy.
    Object.assign(w.ledger.rows.get(ref(r))!, { started: null, state: 'open' });
    w.provider.started = (x) => (x.jobRef === ref(r) ? 'ref_the-write-0000000000' : null);
    w.ledger.fail = fail;
    w.restart();
    const l = await w.manager.lease();
    assert.equal(l?.mode, 'reconcile');
    assert.equal(await drive(w, w.manager.work(l!)), fail ? 'unknown' : 'done');
    w.ledger.fail = null;
    assert.deepEqual([w.provider.effects.length, w.ledger.rows.get(ref(r))!.started], [1, fail ? null : 'ref_the-write-0000000000']);
    if (fail) assert.equal(await drive(w, w.manager.work(w.manager.reconcileUnknown(ref(r))!)), 'done');
  }
});

test('who may no longer make a change may not stop it either', async () => {
  const w = jobWorld(), r = await submit(w);
  w.policy.hidden.add('preview.toggle/default');
  assert.equal((await w.manager.cancel(ref(r), TARGETS.stageApi, w.session, requestId(3), TARGETS.plan)).status, 'denied');
  assert.equal(state(await get(w, ref(r))), 'queued');
  assert.equal(await runOne(w), 'cancelled-before-send', 'and it is not sent');
  assert.equal(w.provider.sends.length, 0);
});

test('a job handle is known to its own agent only', async () => {
  const w = jobWorld(), r = await submit(w), other = jobSession('fixture-gallery', w.clock);
  w.live.add(other);
  assert.deepEqual([w.manager.knows(w.session, ref(r)), w.manager.knows(other, ref(r)), w.manager.knows(w.session, 'ref_0000000000000000')], [true, false, false]);
});

test('a late answer of the ledger touches no other job and no other worker', async () => {
  const w = jobWorld(), r = await submit(w), reserve = w.ledger.reserve.bind(w.ledger), again = w.toggle(2, TARGETS.stage), input = { ...again.envelope.input, planRef: w.toggle(1).envelope.input['planRef'] };
  let go = (): void => {};
  w.ledger.reserve = (x) => new Promise((f) => { go = () => { f(reserve(x)); }; });
  assert.deepEqual((await after(w, w.manager.submit({ ...again.envelope, input }, again.action, w.session, again.auditId))).warnings, ['ledger-unavailable']);
  go();
  await flush();
  assert.equal(w.ledger.rows.get(ref(r))!.state, 'open', 'the job that has the plan keeps it');
  // An operator looks again while the first receipt is still on its way.
  const settled = slow(w, 'settle'), work = w.manager.work((await w.manager.lease())!);
  await flush();
  assert.equal(await after(w, work), 'unknown');
  const l = w.manager.reconcileUnknown(ref(r))!;
  settled();
  await flush();
  assert.equal(state(await get(w, ref(r))), 'verifying');
  assert.equal(await drive(w, w.manager.work(l)), 'done');
});
