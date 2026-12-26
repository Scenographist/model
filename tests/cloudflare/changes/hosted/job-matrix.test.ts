// The failures that #100 names, each with a real change behind the job, and the
// record in the audit ledger for every step that the queue has kept.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyState } from '../../../../src/cloudflare/changes/state-changes/index.ts';
import { retireBoth } from '../../../../src/cloudflare/mcp/jobs/retention.ts';
import { MINUTE, type Queues, ready, refOf, steps } from './serving.ts';
import type { HostedWorld } from './support.ts';

const DAY = 86_400_000;
type Ready = Awaited<ReturnType<typeof ready>>;
const cancel = (w: Ready, ref: string, n = 50) => w.call('job.cancel', { target: ref, jobRef: ref }, n);

test('a request id makes one job, whoever works on it at the same time', async () => {
  const w = await ready(), all = await Promise.all([w.ask(), w.ask(), w.ask()]);
  assert.equal(new Set(all.map(refOf)).size, 1);
  const other = await w.call('state.configure', { resource: 'queue', target: w.target, planRef: w.p.ref, grantRef: 'ref_no-approval-at-all-00' }, 1);
  assert.notEqual(other.status, 'pending', 'the same id with another input is another request');
  const leases = await Promise.all([w.x.manager.lease(), w.x.manager.lease()]);
  assert.equal(leases.filter(Boolean).length, 1);
  const l = leases.find(Boolean)!;
  assert.deepEqual((await w.x.drive(Promise.all([w.x.manager.work(l), w.x.manager.work(l)]))).filter(Boolean), ['done']);
  assert.deepEqual([w.lab.writes, steps(w.x.queue, w.h, refOf(all[0]!))], [1, ['queued', 'started', 'sending', 'done:change-observed']]);
  // The end names the write itself, not only the decision to send it.
  assert.equal(w.x.queue.trail(refOf(all[0]!)).at(-1)!.auditId, w.h.ledger.byPlan(w.p.ref)!.auditId);
});

test('a cancel before the reservation or after it sends nothing, and one after the effect changes nothing', async () => {
  const early = await ready(), a = refOf(await early.ask()), said = await cancel(early, a);
  assert.deepEqual([said.warnings, await early.x.runOne(), early.lab.writes], [['job-cancelled-before-send', 'cancelled'], null, 0]);
  assert.deepEqual(steps(early.x.queue, early.h, a), ['queued', 'cancelled-before-send:cancelled']);
  assert.equal(early.x.queue.trail(a).at(-1)!.auditId, said.auditId, 'the record of whoever cancelled it');

  const held = await ready(), b = refOf(await held.ask()), lease = (await held.x.manager.lease())!;
  await cancel(held, b);
  assert.deepEqual([await held.x.manager.work(lease), held.lab.writes, steps(held.x.queue, held.h, b)], [null, 0, ['queued', 'cancelled-before-send:cancelled']]);

  const late = await ready(), c = refOf(await late.ask());
  assert.equal(await late.x.runOne(), 'done');
  const after = await cancel(late, c);
  assert.ok(after.warnings.includes('job-done'), String(after.warnings));
  assert.deepEqual([late.lab.writes, steps(late.x.queue, late.h, c).at(-1)], [1, 'done:change-observed']);
});

test('nothing that an agent says settles an unknown outcome', async () => {
  const w = await ready(), ref = refOf(await w.ask());
  w.lab.faults.push({ fault: 'late', delayMs: 5 * MINUTE });
  assert.equal(await w.x.runOne(), 'unknown');
  const lines = w.store.lines.length;
  for (const n of [2, 3]) assert.equal((await w.call('job.get', { target: ref, jobRef: ref }, n)).status, 'unknown');
  assert.equal((await cancel(w, ref)).status, 'unknown');
  // The approval is used up, so asking again, with the same id or another one, is refused.
  for (const n of [1, 9]) { const again = await w.ask(n); assert.ok(again.status !== 'pending' && again.status !== 'ok', again.status); }
  assert.deepEqual([await w.x.runOne(), w.lab.writes, w.store.lines.length, w.h.ledger.unresolved().length], [null, 1, lines, 1]);
  assert.deepEqual(steps(w.x.queue, w.h, ref), ['queued', 'started', 'sending', 'unknown:no-clear-answer']);
});

test('an access that ends during the last check, and a stop with jobs in the queue, send nothing', async () => {
  for (const end of ['session', 'stop'] as const) {
    let q!: Queues, h!: HostedWorld;
    const w = await ready({ carry: (s, plan, grantRef, { requestId: id }) => { if (end === 'stop') h.p.stop = true; else h.p.t.authority.revokeSession(s); return applyState(plan, grantRef, { requestId: id }, q.over(h, s)); } });
    ({ q, h } = w);
    const ref = refOf(await w.ask()), state = await w.x.runOne();
    assert.ok(state === 'failed' || state === 'cancelled-before-send', `${end} ${state}`);
    assert.deepEqual([w.lab.writes, h.ledger.unresolved().length], [0, 0], end);
    assert.deepEqual(steps(w.x.queue, h, ref), ['queued', 'started', end === 'stop' ? 'failed:not-sent' : 'failed:change-did-not-happen']);
  }
  // Two jobs wait. Neither is sent during the stop, nor after it is over.
  const w = await ready(), first = refOf(await w.ask()), p = await w.q.plan(w.h, w.s, 'configure', w.q.refs.dead, { name: 'dead', deliveryDelaySeconds: 9, messageRetentionSeconds: 345_600 });
  const second = refOf(await w.call('state.configure', { resource: 'queue', target: w.h.p.t.authority.resolve(w.s, { kind: 'queue', alias: 'dead' }).ref, planRef: p.ref, grantRef: await w.h.approve(w.s, p) }, 2));
  w.h.p.stop = true;
  assert.deepEqual([await w.x.runOne(), await w.x.runOne()], ['cancelled-before-send', 'cancelled-before-send']);
  w.h.p.stop = false;
  assert.deepEqual([await w.x.runOne(), w.lab.writes], [null, 0]);
  for (const ref of [first, second]) assert.match(steps(w.x.queue, w.h, ref).join(' '), /^queued cancelled-before-send:/);
});

test('old records go from both journals together, and never what an open job or change needs', async () => {
  const w = await ready(), ref = refOf(await w.ask());
  w.lab.faults.push({ fault: 'late', delayMs: 5 * MINUTE });
  assert.equal(await w.x.runOne(), 'unknown');
  const both = { queue: w.x.queue, ledger: w.h.ledger, clock: w.clock }, before = (): number => w.clock.now() - 31 * DAY;
  await assert.rejects(retireBoth(both, w.clock.now()), { code: 'RETENTION' });
  w.clock.advance(100 * DAY);
  const kept = await retireBoth(both, before());
  assert.deepEqual([kept.jobs, kept.heldRecord], [{ dropped: 0, heldBy: ref }, w.x.queue.trail(ref)[0]!.auditId]);
  assert.deepEqual(steps(w.x.queue, w.h, ref), ['queued', 'started', 'sending', 'unknown:no-clear-answer'], 'every record of the open job is still there');
  // The queue says that the job is over, and the ledger does not know how its change ended. Then the job stays too.
  await w.x.queue.settle(ref, 'failed', 'not-sent', w.x.queue.trail(ref)[0]!.auditId!);
  w.clock.advance(100 * DAY);
  assert.deepEqual((await retireBoth(both, before())).jobs, { dropped: 0, heldBy: ref });
  // Settled by a look, it is old at some time and goes, with its records.
  const h = await w.h.restart(), later = { ...both, ledger: h.ledger };
  assert.equal(await h.hosted.settle(h.session(), h.ledger.byPlan(w.p.ref)!.auditId), 'applied');
  w.clock.advance(100 * DAY);
  const gone = await retireBoth(later, before());
  assert.deepEqual([gone.jobs, gone.heldRecord, gone.records > 0, w.x.queue.trail(ref), h.ledger.byPlan(w.p.ref)], [{ dropped: 1, heldBy: null }, null, true, [], null]);
  assert.equal((await h.restart()).ledger.retired, gone.records + kept.records);
});
