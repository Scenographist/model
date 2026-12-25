/**
 * Fourteen incidents on a made-up service. Each starts from its own world, ends in a
 * written decision, and counts what was really sent.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sha256 } from '../../../../src/core/digest.ts';
import { isReceipt } from '../../../../src/cloudflare/changes/dev-release/index.ts';
import { D1, DURABLE_OBJECTS } from '../../../../src/cloudflare/changes/dev-release/testing.ts';
import { openCase, releasePromote, rollbackReceipt } from '../../../../src/cloudflare/changes/recovery/index.ts';
import { pack, RecoveryWorld, TARGETS } from '../../../../src/cloudflare/changes/recovery/testing.ts';
import { again, baseline, codes, MINUTE, percentages, promote, release, rollback, run } from './helpers.ts';

const D1_NEXT = [...D1, { name: '0003_third.sql', sha256: sha256('three') }];

test('0. a healthy release goes out in stages, frontend last, and becomes the next known good', async () => {
  const w = new RecoveryWorld();
  const good = await baseline(w);
  const c = await release(w, { n: 2 }, good);
  assert.deepEqual(c.history.map((h) => h.code), ['READY', 'CHECKING', 'READY', 'CHECKING', 'PERSON_NEXT', 'CHECKING', 'HEALTHY']);
  assert.deepEqual(w.lab.effects, ['traffic', 'traffic']);
  assert.equal(c.entries.length, 2);
  assert.ok(c.receipt && c.receipt.identity.api.commit === '2'.repeat(40) && isReceipt(c.receipt.health, 'health') && c.receipt.rollback === null && c.receipt.recovery === null);
  assert.deepEqual([c.packet.coverage, codes(c)], ['worker-only', ['OPEN_TABS_LOSE_ASSETS']]);
  assert.notEqual(c.receipt.knownGood.ref, good);
});

test('1. split traffic: the first tenth fails, and a separate approval takes all of it back', async () => {
  const w = new RecoveryWorld();
  const good = await baseline(w);
  w.upload({ n: 2 });
  let c = await promote(w, 2, good);
  await run(w, c);
  assert.deepEqual(percentages(w), [90, 10]);
  w.service.errors = 50;
  c = await again(w, c, 1);
  assert.deepEqual([c.status, c.code, c.needs], ['failed', 'ERROR_RATE', ['ROLL_BACK']]);
  assert.equal(w.lab.effects.length, 1, 'nothing goes back on its own');
  w.service.errors = 0;
  let back = await rollback(w, good);
  assert.deepEqual([back.status, back.packet.steps.map((s) => [s.side, s.by, s.action, s.gate])], ['open', [['worker', 'tool', 'rollback', 'release']]]);
  assert.equal((await run(w, back)).status, 'pending');
  back = await again(w, back, 6);
  assert.deepEqual([back.status, back.code, percentages(w)], ['verified', 'HEALTHY', [100]]);
  assert.deepEqual([back.receipt?.recovery?.inTime, back.receipt?.recovery?.tookMs], [true, 6 * MINUTE]);
  assert.deepEqual([back.receipt?.rollback?.verdict, w.lab.effects], ['code-only', ['traffic', 'traffic']]);
});

test('2. a full release turns out bad: frontend first, then the Worker, each with its own approval', async () => {
  const w = new RecoveryWorld();
  const good = await baseline(w);
  await release(w, { n: 2 }, good);
  w.clock.advance(30 * MINUTE);
  let back = await rollback(w, good);
  assert.deepEqual(back.packet.steps.map((s) => [s.side, s.gate]), [['web', 'none'], ['worker', 'release']]);
  assert.deepEqual(codes(back), ['OPEN_TABS_LOSE_ASSETS']);
  assert.equal((await run(w, back)).status, 'pending');
  back = await again(w, back);
  assert.deepEqual([back.code, back.done, w.lab.site?.pkg.commit], ['READY', 1, '1'.repeat(40)]);
  await run(w, back);
  back = await again(w, back, 6);
  assert.equal(back.status, 'verified', back.code);
  assert.deepEqual([w.lab.effects, back.entries.length], [['traffic', 'traffic', 'web', 'traffic'], 2]);
});

test('3. old browsers do not understand the new API, so the release never starts', async () => {
  const w = new RecoveryWorld();
  const good = await baseline(w);
  w.upload({ n: 2, contract: 'scenographist.api/v2' });
  const c = await promote(w, 2, good);
  assert.equal(c.status, 'halted');
  assert.ok(codes(c).includes('OLD_CLIENTS_BREAK') && c.needs.includes('FORWARD_FIX'));
  assert.deepEqual([c.packet.steps, w.lab.writes], [[], []]);
});

test('4. old browser tabs fail after the switch although new ones are fine', async () => {
  const w = new RecoveryWorld();
  const good = await baseline(w);
  w.upload({ n: 2 });
  let c = await promote(w, 2, good);
  await run(w, c);
  w.service.oldClientErrors = 5;
  c = await again(w, c, 6);
  assert.deepEqual([c.status, c.code, percentages(w)], ['failed', 'OLD_CLIENTS_FAIL', [90, 10]]);
});

test('5. the earlier frontend lost a file: a rollback of both sides halts, and names what is missing', async () => {
  const w = new RecoveryWorld();
  const good = await baseline(w);
  await release(w, { n: 2 }, good);
  w.missing.add('/assets/chunk-1.js');
  const calls = w.lab.writes.length;
  const back = await rollback(w, good);
  assert.deepEqual([back.status, back.code, back.needs], ['halted', 'ASSETS_MISSING', ['REDEPLOY_FRONTEND']]);
  assert.equal(w.lab.writes.length, calls);
  // The Worker alone can still go back, because the new frontend fits it. A person has to accept the untried pair.
  const alone = await rollback(w, good, 'worker-only');
  assert.deepEqual([alone.status, codes(alone)], ['open', ['UNTRIED_PAIR']]);
});

test('6. health is late: within the limit it counts, after it the release is not healthy', async () => {
  for (const [minutes, status, code] of [[20, 'verified', 'HEALTHY'], [31, 'failed', 'HEALTH_OVERDUE']] as const) {
    const w = new RecoveryWorld();
    w.service.silent = true;
    let c = await openCase({ purpose: 'verify', workerTarget: TARGETS.worker }, w.ctx);
    c = await again(w, c, 10);
    assert.deepEqual([c.status, c.code], ['open', 'HEALTH_MISSING']);
    if (status === 'verified') w.service.silent = false;
    c = await again(w, c, minutes - 10);
    assert.deepEqual([c.status, c.code], [status, code]);
    if (status === 'failed') { w.service.silent = false; assert.equal((await again(w, c, 1)).status, 'failed', 'good news after the end changes nothing'); }
  }
});

test('7. somebody else deploys at the same time: the change is not sent, or the case ends', async () => {
  const w = new RecoveryWorld();
  const good = await baseline(w);
  w.upload({ n: 2 });
  const other = w.upload({ n: 3 }).version;
  let c = await promote(w, 2, good);
  const a = await w.approved(c);
  w.lab.setTraffic([{ version_id: other, percentage: 100 }]);
    const r = await releasePromote(w.input(c, a), w.ctx);
  assert.deepEqual([r.status, w.lab.writes], ['failed', []]);
  c = await again(w, c);
  assert.deepEqual([c.status, c.code], ['open', 'UNEXPECTED_STATE'], 'one look could be an old answer');
  c = await again(w, c, 1);
  assert.deepEqual([c.status, c.code, c.needs], ['failed', 'OTHER_RELEASE', ['LOOK_AT_PROVIDER']]);

  const v = new RecoveryWorld();
  const base = await baseline(v);
  v.upload({ n: 2 });
  const third = v.upload({ n: 3 }).version;
  let d = await promote(v, 2, base);
  await run(v, d);
  v.lab.setTraffic([{ version_id: third, percentage: 100 }]);
  d = await again(v, await again(v, d, 6), 1);
  assert.deepEqual([d.status, d.code], ['failed', 'OTHER_RELEASE']);
});

test('8. the earlier version is gone, or cannot get traffic any more', async () => {
  const w = new RecoveryWorld();
  const good = await baseline(w);
  await release(w, { n: 2 }, good);
  const old = w.lab.versions;
  w.lab.versions = old.filter((v) => v.id !== w.version1);
  let back = await rollback(w, good);
  assert.deepEqual([back.status, back.needs], ['halted', ['REDEPLOY_WORKER']]);
  assert.deepEqual(back.packet.findings.filter((f) => f.level === 'stop').map((f) => f.code), ['VERSION_GONE']);
  w.lab.versions = old;
  const [newest] = old;
  for (let i = 0; i < 100; i++) w.lab.versions = [{ ...(newest as (typeof old)[number]), id: `filler-${i}` }, ...w.lab.versions];
  back = await rollback(w, good);
  assert.ok(codes(back).includes('VERSION_GONE'), 'more than a hundred versions ago');
});

test('9. the database moved on: no Worker rollback, and nothing pretends to restore data', async () => {
  const w = new RecoveryWorld();
  const good = await baseline(w);
  w.state = { d1: D1_NEXT, classes: DURABLE_OBJECTS };
  const out = await release(w, { n: 2, d1: D1_NEXT }, good);
  assert.deepEqual([out.packet.coverage, codes(out).includes('NO_WAY_BACK')], ['none', true]);
  const back = await rollback(w, good);
  assert.deepEqual([back.status, back.code, back.needs], ['halted', 'DATABASE_AHEAD', ['FORWARD_FIX', 'RESTORE_DATABASE']]);
  assert.deepEqual([back.packet.rollback?.verdict, back.packet.rollback?.reasons, back.packet.rollback?.d1Added], ['blocked', ['d1-migrations-added'], ['0003_third.sql']]);
  assert.deepEqual(back.packet.rollback, rollbackReceipt(pack({ n: 2, d1: D1_NEXT }), pack({ n: 1 })));
  assert.deepEqual(w.lab.effects, ['traffic', 'traffic']);
});

test('10. the database drifted: neither a release nor a rollback can be judged', async () => {
  const w = new RecoveryWorld();
  const good = await baseline(w);
  await release(w, { n: 2 }, good);
  w.state = { d1: [D1[0] as (typeof D1)[number], { name: '0002_second.sql', sha256: sha256('edited by hand') }], classes: DURABLE_OBJECTS };
  const back = await rollback(w, good);
  assert.equal(back.status, 'halted');
  assert.ok(codes(back).includes('HISTORY_DIVERGED') && codes(back).includes('MIGRATION_DRIFT') && back.needs.includes('RECONCILE_DATABASE'));
  w.state = null;
  assert.ok(codes(await rollback(w, good)).includes('STATE_UNKNOWN'));
});

test('11. the answer is lost: the outcome is looked up, and nothing is sent twice', async () => {
  for (const [fault, moved] of [['timeout-after', true], ['timeout-before', false]] as const) {
    const w = new RecoveryWorld();
    const good = await baseline(w);
    w.upload({ n: 2 });
    let c = await promote(w, 2, good);
    w.lab.faults.push({ on: 'traffic', fault });
    const a = await w.approved(c);
        const first = await releasePromote(w.input(c, a), w.ctx);
    const second = await releasePromote(w.input(c, a), w.ctx);
    assert.deepEqual([first.status, second.status, w.lab.writes.length], moved ? ['pending', 'pending', 1] : ['unknown', 'unknown', 1]);
    c = await again(w, c, 3);
    if (moved) { assert.deepEqual([c.done, w.lab.effects], [1, ['traffic']]); continue; }
    assert.deepEqual([c.code, c.tries.length, c.running], ['OUTCOME_UNKNOWN', 0, c.running]);
    assert.ok(c.running);
    const soon = await run(w, c);
    assert.deepEqual([soon.status, w.lab.writes.length], ['denied', 1], 'the first one could still land');
    c = await again(w, c, 15);
    assert.deepEqual([c.code, c.tries.length, c.running], ['NOT_APPLIED', 1, null]);
    assert.equal((await run(w, c)).status, 'pending');
    assert.deepEqual([w.lab.writes.length, w.lab.effects], [2, ['traffic']]);
  }
});

test('12. the restoration itself fails: it is said so, and nobody tries again unasked', async () => {
  const w = new RecoveryWorld();
  const good = await baseline(w);
  w.upload({ n: 2 });
  let c = await promote(w, 2, good);
  await run(w, c);
  w.service.errors = 100;
  c = await again(w, c, 1);
  let back = await rollback(w, good);
  // Cloudflare refuses the first time, for example because a secret has changed.
  w.lab.faults.push({ on: 'traffic', fault: { status: 400 } });
  assert.equal((await run(w, back)).status, 'failed');
  back = await again(w, back);
  assert.deepEqual([back.status, back.code, back.tries.length], ['open', 'PROVIDER_REJECTED', 1]);
  assert.equal((await run(w, back)).status, 'pending', 'a new plan with a new approval');
  // The old version is back, and it is sick as well.
  back = await again(w, back, 1);
  assert.deepEqual([back.status, back.code, back.history.at(-2)?.code, back.needs], ['failed', 'RESTORATION_FAILED', 'ERROR_RATE', ['FORWARD_FIX', 'LOOK_AT_PROVIDER']]);
  assert.equal(w.lab.writes.length, 3);
});

test('13. two releases at once: the second one has to wait, an incident does not', async () => {
  const w = new RecoveryWorld();
  const good = await baseline(w);
  w.upload({ n: 2 });
  w.upload({ n: 3 });
  const c = await promote(w, 2, good);
  await run(w, c);
  await assert.rejects(promote(w, 3, good), { code: 'CASE_OPEN' });
  const back = await rollback(w, good);
  assert.deepEqual([(await again(w, c)).code, back.status], ['SUPERSEDED', 'open']);
  await assert.rejects(promote(w, 3, good), { code: 'CASE_OPEN' }, 'a release does not push a waiting rollback aside');
  assert.equal((await rollback(w, good, 'worker-only')).status, 'open', 'but another rollback may');
});

test('14. a class migration cannot be crossed in either direction', async () => {
  const more = [...DURABLE_OBJECTS, { tag: 'v3', new_sqlite_classes: ['Room'] }];
  const w = new RecoveryWorld();
  const good = await baseline(w);
  w.upload({ n: 2, classes: more });
  const c = await promote(w, 2, good);
  assert.deepEqual([c.status, c.needs], ['halted', ['FULL_DEPLOY']]);
  w.state = { d1: D1, classes: more };
  w.lab.setTraffic([{ version_id: w.lab.versions[0]?.id ?? '', percentage: 100 }]);
  const back = await rollback(w, good);
  assert.deepEqual([back.status, back.needs, back.packet.rollback?.durableObjectsAdded], ['halted', ['FORWARD_FIX'], 1]);
});
