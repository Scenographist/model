import assert from 'node:assert/strict';
import { test } from 'node:test';
import { commitOf } from '../../../../src/cloudflare/changes/recovery/testing.ts';
import { MINUTE, openRecoveries } from './recoveries.ts';

test('a rollback of a known release runs under policy, and is healthy only after somebody looked', async () => {
  const { w, h, again, start, run, baseline } = await openRecoveries(), s = h.session(), good = await baseline(h, s);
  const { version, pkg } = w.upload({ n: 2 });
  w.lab.setTraffic([{ version_id: version, percentage: 100 }]);
  w.deploySite(pkg);
  let c = await start(h, s, { purpose: 'rollback', workerTarget: w.targets.worker, knownGoodRef: good, scope: 'paired', incident: w.incident() });
  assert.equal(c.status, 'open', c.code);
  for (let i = 0; i < 5 && c.status === 'open' && c.packet.steps[c.done]; i++) {
    const { result } = await run(h, s, c);
    assert.ok(['ok', 'pending'].includes(result.status), JSON.stringify(result));
    // Accepted by the provider is not healthy.
    assert.notEqual((await again(h, s, c)).status, 'verified');
    c = await again(h, s, c, 6);
  }
  assert.equal(c.status, 'verified', c.code);
  assert.deepEqual([...new Set(h.wire.lent)].sort(), ['read read', 'write production']);
  assert.equal(h.ledger.records.filter((r) => r.event === 'succeeded').length, c.packet.steps.length);
  assert.equal(w.world.ledger.entries.size, 0, 'the stand-in ledger was not used');
});

test('a promotion whose answer is lost is found again by a new process and never sent twice', async () => {
  const { w, h, restart, again, start, run, baseline } = await openRecoveries(), s = h.session(), good = await baseline(h, s);
  w.upload({ n: 2 });
  const c = await start(h, s, { purpose: 'promote', workerTarget: w.targets.worker, candidate: { api: commitOf(2), web: commitOf(2) }, knownGoodRef: good });
  assert.equal(c.status, 'open', c.code);
  w.lab.faults.push({ on: 'traffic', fault: 'late', delayMs: 2 * MINUTE });
  const { plan, result } = await run(h, s, c), writes = w.lab.log.filter((l) => l.method !== 'GET').length;
  assert.equal(result.status, 'unknown', JSON.stringify(result));
  w.clock.advance(3 * MINUTE);
  const next = await restart(), t = next.session(), after = await again(next, t, c);
  assert.equal(after.done, 1, after.code);
  assert.equal((await next.hosted.for(t).ledger.find(plan.ref))!.state, 'reconciled');
  assert.equal(w.lab.log.filter((l) => l.method !== 'GET').length, writes);
});

test('a deployment by somebody else after the approval stops the recovery at its last check', async () => {
  const { w, h, start, run, baseline } = await openRecoveries(), s = h.session(), good = await baseline(h, s);
  w.upload({ n: 2 });
  const { version } = w.upload({ n: 3 });
  const c = await start(h, s, { purpose: 'promote', workerTarget: w.targets.worker, candidate: { api: commitOf(2), web: commitOf(2) }, knownGoodRef: good });
  const approve = h.approve.bind(h);
  h.approve = async (...a) => { const ref = await approve(...a); w.lab.setTraffic([{ version_id: version, percentage: 100 }]); return ref; };
  const before = w.lab.log.filter((l) => l.method !== 'GET').length, { result } = await run(h, s, c);
  assert.notEqual(result.status, 'ok');
  assert.equal(w.lab.log.filter((l) => l.method !== 'GET').length, before);
});
