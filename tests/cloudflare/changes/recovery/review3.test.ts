// One case for each finding of the third independent review.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clear, look, openCase, releasePromote, workerRollback, type RecoveryCase } from '../../../../src/cloudflare/changes/recovery/index.ts';
import { commitOf, LIMITS, RecoveryWorld, TARGETS } from '../../../../src/cloudflare/changes/recovery/testing.ts';
import { again, baseline, codes, MINUTE, percentages, promote, release, rollback, run } from './helpers.ts';

const DAY = 86_400_000;
const history = (c: RecoveryCase): string[] => c.history.map((h) => h.code);
const serve = (w: RecoveryWorld, id: string): void => w.lab.setTraffic([{ version_id: id, percentage: 100 }]);
/** Release 2 is uploaded and its case is open. */
async function open(): Promise<{ w: RecoveryWorld; good: string; c: RecoveryCase; version: string; other: string }> {
  const w = new RecoveryWorld();
  const good = await baseline(w);
  const other = w.upload({ n: 7 }).version;
  const { version } = w.upload({ n: 2 });
  return { w, good, version, other, c: await promote(w, 2, good) };
}
const passed = async (w: RecoveryWorld, c: RecoveryCase): Promise<RecoveryCase> => { await run(w, c); return again(w, await again(w, c), 6); };
/** Somebody else serves for a while and puts back what was there. */
function visit(w: RecoveryWorld, other: string, ms = MINUTE): void { const now = w.lab.traffic; serve(w, other); w.clock.advance(ms); w.lab.setTraffic(now); }

test('1. a crash does not turn an overwritten release into a healthy one', async () => {
  const { w, c, other } = await open();
  const a = await w.approved(c);
  w.lab.onWrite = () => serve(w, other);
  const save = w.cases.save.bind(w.cases);
  let broken = 0;
  w.cases.save = async (next) => { if (next.code === 'OTHER_RELEASE' && broken++ === 0) throw new Error('crash'); return save(next); };
  await releasePromote(w.input(c, a), w.ctx);
  const end = await again(w, c, 6);
  assert.deepEqual([broken, end.status, end.code, end.done, end.entries.length], [2, 'failed', 'OTHER_RELEASE', 1, 1]);
  assert.ok(history(end).includes('OVERWROTE_RELEASE'));
});

test('2. a call that died after it reserved the service does not block the rollback', async () => {
  for (const side of ['worker', 'web'] as const) {
    const w = new RecoveryWorld();
    const good = await baseline(w);
    if (side === 'worker') await release(w, { n: 2 }, good); else w.deploySite(w.register({ n: 2 }));
    const first = await rollback(w, good);
    const a = await w.approved(first);
    const entry = { projectRef: w.ctx.projectRef, environment: 'production', actorRef: w.ctx.actorRef, operation: a.plan.operation?.id ?? '', idempotencyDigest: 'a'.repeat(64), planRef: a.planRef, planDigest: a.plan.digest, targetRef: a.plan.target.ref, grantRef: a.grantRef } as const;
    // The case has noted the plan. The reservation comes only after another case took over, and then nothing.
    await w.cases.save({ ...first, revision: first.revision + 1, running: a.planRef });
    w.clock.advance(1_000);
    let next = await rollback(w, good, 'paired', { ...w.incident(), ref: 'ref_incident-000000002' });
    const dead = await w.ctx.ledger.reserve(entry);
    assert.equal(dead.status, 'reserved');
    assert.equal(await w.ctx.locks.take(`release:${TARGETS.worker}`, a.planRef, await w.ctx.locks.holder(`release:${TARGETS.worker}`)), a.planRef);
    assert.equal((await run(w, next)).status, 'pending');
    assert.equal((await w.ctx.ledger.find(a.planRef))?.code, 'NOT_STARTED');
    next = await again(w, next);
    assert.equal(next.done, 1);
  }
  // One that is still at work is left alone, until its plan has expired.
  const { w, c } = await open();
  const a = await w.approved(c);
  await w.cases.save({ ...c, revision: c.revision + 1, running: a.planRef });
  const r = await w.ctx.ledger.reserve({ projectRef: w.ctx.projectRef, environment: 'production', actorRef: w.ctx.actorRef, operation: a.plan.operation?.id ?? '', idempotencyDigest: 'a'.repeat(64), planRef: a.planRef, planDigest: a.plan.digest, targetRef: a.plan.target.ref, grantRef: a.grantRef });
  assert.ok(r.status === 'reserved');
  assert.equal(await clear(r.entry, TARGETS.worker, w.ctx), false);
  w.clock.advance(Date.parse(a.plan.expiry) - w.clock.now());
  assert.equal(await clear(r.entry, TARGETS.worker, w.ctx), true);
});

test('2b. a reservation on the other side does not block it either', async () => {
  const w = new RecoveryWorld();
  const good = await baseline(w);
  await release(w, { n: 2 }, good);
  const first = await rollback(w, good);
  assert.equal(first.packet.steps[0]?.side, 'web');
  const a = await w.approved(first);
  await w.cases.save({ ...first, revision: first.revision + 1, running: a.planRef });
  w.clock.advance(1_000);
  const next = await rollback(w, good, 'worker-only', { ...w.incident(), ref: 'ref_incident-000000002' });
  await w.ctx.ledger.reserve({ projectRef: w.ctx.projectRef, environment: 'production', actorRef: w.ctx.actorRef, operation: a.plan.operation?.id ?? '', idempotencyDigest: 'a'.repeat(64), planRef: a.planRef, planDigest: a.plan.digest, targetRef: a.plan.target.ref, grantRef: a.grantRef });
  await w.ctx.locks.take(`release:${TARGETS.worker}`, a.planRef, await w.ctx.locks.holder(`release:${TARGETS.worker}`));
  assert.equal(next.packet.steps[0]?.side, 'worker');
  const b = await w.approved(next);
  assert.equal((await workerRollback(w.input(next, b), w.ctx)).status, 'pending');
  assert.equal((await again(w, next)).done, 1);
});

test('3. a version that serves but can get no more traffic is no way back', async () => {
  for (const stages of [[100], [10, 100]]) {
    const w = new RecoveryWorld();
    w.limitsNow = { ...LIMITS, stages };
    const good = await baseline(w);
    for (let i = 0; i < 100; i++) w.upload({ n: 7 });
    w.upload({ n: 2 });
    const c = await promote(w, 2, good);
    assert.deepEqual([c.packet.coverage, codes(c).includes('NO_WAY_BACK')], ['none', true]);
    // With a first share the old version would have to stay, and it cannot.
    assert.deepEqual([c.status, codes(c).includes('VERSION_GONE')], stages.length === 1 ? ['open', false] : ['halted', true]);
  }
  // It drops off the list after the approval.
  const { w, c } = await open();
  const a = await w.approved(c);
  const [keep] = w.lab.versions;
  for (let i = 0; i < 99; i++) w.upload({ n: 7 });
  if (keep) w.lab.versions = [keep, ...w.lab.versions.filter((v) => v !== keep)];
  assert.equal((await releasePromote(w.input(c, a), w.ctx)).status, 'failed');
  assert.deepEqual([w.lab.writes.length, (await look(c.ref, w.ctx)).tries.at(-1)?.code], [0, 'VERSION_GONE']);
});

test('3b. a secret that changed counts for a version that has left the list', async () => {
  const w = new RecoveryWorld();
  for (let i = 0; i < 99; i++) w.upload({ n: 7 });
  assert.deepEqual((await w.ctx.adapter.traffic(TARGETS.worker)).versions.map((v) => [v.reachable, v.facts.secretSince]), [[true, false]]);
  w.upload({ n: 7 }, { by: 'secret' });
  assert.deepEqual((await w.ctx.adapter.traffic(TARGETS.worker)).versions.map((v) => [v.reachable, v.facts.secretSince]), [[false, true]]);
});

test('4. a fix goes on from the share that its version already has', async () => {
  for (const [share, stages] of [[10, [100]], [25, [100]], [10, [10, 50, 100]]] as const) {
    const w = new RecoveryWorld();
    w.limitsNow = { ...LIMITS, stages: share === 10 && stages.length === 1 ? LIMITS.stages : stages };
    const good = await baseline(w);
    const { version } = w.upload({ n: 2 });
    w.lab.setTraffic([{ version_id: w.version1, percentage: 100 - share }, { version_id: version, percentage: share }]);
    let c = await openCase({ purpose: 'promote', workerTarget: TARGETS.worker, candidate: { api: commitOf(2), web: commitOf(2) }, knownGoodRef: good, incident: w.incident() }, w.ctx);
    assert.deepEqual([c.status, c.code, c.done, c.passed], ['open', 'CHECKING', 1, 0], 'that share has to prove itself first');
    assert.equal((await again(w, c)).code, 'SOAKING');
    c = await again(w, c, 6);
    assert.deepEqual([c.code, c.passed], ['READY', 1]);
    await run(w, c);
    assert.deepEqual(percentages(w), stages.length === 3 ? [50, 50] : [100]);
  }
});

test('5. a late landing over somebody else is noticed', async () => {
  const { w, c, other } = await open();
  w.lab.faults.push({ on: 'traffic', fault: 'late', delayMs: 18 * MINUTE });
  await run(w, c);
  assert.equal((await again(w, c, 16)).code, 'NOT_APPLIED');
  serve(w, other);
  const end = await again(w, c, 3);
  assert.deepEqual([end.status, end.code, history(end).includes('OVERWROTE_RELEASE')], ['failed', 'OTHER_RELEASE', true]);
});

test('6. the same split by somebody else is not ours, also right after a lost change', async () => {
  const { w, c, version, other } = await open();
  w.lab.faults.push({ on: 'traffic', fault: 'timeout-before' });
  await run(w, c);
  serve(w, other);
  w.lab.setTraffic([{ version_id: w.version1, percentage: 90 }, { version_id: version, percentage: 10 }]);
  const end = await again(w, c, 2);
  assert.deepEqual([w.lab.effects, end.status, end.code], [[], 'failed', 'OTHER_HAND']);
});

test('7. other traffic before the step of a person ends the case', async () => {
  const { w, c: first, other } = await open();
  const c = await passed(w, await passed(w, first));
  assert.equal(c.code, 'PERSON_NEXT');
  visit(w, other, 20 * MINUTE);
  w.deploySite(w.packages.get(commitOf(2)) as never);
  const end = await again(w, c);
  assert.deepEqual([end.status, end.code, history(end).includes('OTHER_RELEASE_SEEN')], ['failed', 'OTHER_RELEASE', true]);
});

test('8. other traffic is found by the list, whatever the clocks say', async () => {
  const start = async (): Promise<{ w: RecoveryWorld; c: RecoveryCase; other: string }> => { const w = new RecoveryWorld(); const other = w.upload({ n: 7 }).version; return { w, other, c: await openCase({ purpose: 'verify', workerTarget: TARGETS.worker }, w.ctx) }; };
  const x = await start();
  visit(x.w, x.other, 0);
  assert.deepEqual([(await again(x.w, x.c, 6)).status, (await look(x.c.ref, x.w.ctx)).code], ['failed', 'OTHER_RELEASE']);
  // So many deployments that ours is no longer in the list.
  const y = await start();
  visit(y.w, y.other, 0);
  for (let i = 0; i < 10; i++) y.w.lab.setTraffic(y.w.lab.traffic);
  assert.equal((await look(y.c.ref, y.w.ctx)).code, 'UNEXPECTED_STATE');
  assert.equal((await again(y.w, y.c, 6)).code, 'OTHER_RELEASE');
});

test('8b. what came and went before the first change does not end a release, and what comes during the last look does', async () => {
  const { w, c, other } = await open();
  visit(w, other);
  assert.equal((await run(w, c)).status, 'pending');
  assert.deepEqual([(await again(w, c)).code, (await look(c.ref, w.ctx)).done], ['SOAKING', 1]);
  const v = new RecoveryWorld();
  const o = v.upload({ n: 7 }).version;
  const d = await openCase({ purpose: 'verify', workerTarget: TARGETS.worker }, v.ctx);
  v.onProbe = (p) => { visit(v, o, 0); return p; };
  assert.equal((await again(v, d, 6)).code, 'UNEXPECTED_STATE');
  v.onProbe = (p) => p;
  assert.equal((await again(v, d, 1)).code, 'OTHER_RELEASE');
});

test('9. a plan from before a share was judged is not used after it', async () => {
  const { w, c: first } = await open();
  await run(w, first);
  const soaking = await again(w, first);
  assert.deepEqual([soaking.done, soaking.passed], [1, 0]);
  const a = await w.approved(soaking);
  const c = await again(w, soaking, 6);
  assert.equal(c.code, 'READY');
  const r = await releasePromote(w.input(c, a), w.ctx);
  assert.deepEqual([r.status, r.warnings, w.lab.writes.length], ['denied', ['plan-too-old'], 1]);
  assert.equal((await run(w, c)).status, 'pending');
});

test('10. a version that is gone for good does not keep a case open', async () => {
  const { w, c, other } = await open();
  w.lab.onWrite = () => { serve(w, other); };
  await run(w, c);
  w.lab.versions = w.lab.versions.filter((v) => v.id !== other);
  w.clock.advance(5 * DAY);
  const end = await look(c.ref, w.ctx);
  assert.deepEqual([end.status, end.code], ['failed', 'OTHER_RELEASE']);
});
