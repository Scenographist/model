// One case for each finding of the second independent review.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { look, openCase, type RecoveryCase } from '../../../../src/cloudflare/changes/recovery/index.ts';
import { commitOf, LIMITS, PROVIDER_BINDINGS, RecoveryWorld, TARGETS, type Version } from '../../../../src/cloudflare/changes/recovery/testing.ts';
import { D1, DURABLE_OBJECTS } from '../../../../src/cloudflare/changes/dev-release/testing.ts';
import { iso } from '../../../../src/cloudflare/changes/planner/index.ts';
import { again, baseline, codes, MINUTE, percentages, promote, release, rollback, run } from './helpers.ts';

const DAY = 86_400_000;
/** Release 2 with its first share seen and healthy. */
async function shared(): Promise<{ w: RecoveryWorld; good: string; c: RecoveryCase; version: string }> {
  const w = new RecoveryWorld();
  const good = await baseline(w);
  const { version } = w.upload({ n: 2 });
  let c = await promote(w, 2, good);
  await run(w, c);
  c = await again(w, c);
  c = await again(w, c, 6);
  assert.deepEqual([c.code, c.passed], ['READY', 1]);
  return { w, good, c, version };
}
const history = (c: RecoveryCase): string[] => c.history.map((h) => h.code);

test('1. a share that turned bad after it passed gets no more traffic', async () => {
  const { w, c } = await shared();
  w.clock.advance(3 * DAY);
  w.service.errors = 900;
  assert.equal((await run(w, c)).status, 'denied');
  assert.equal(w.lab.writes.length, 1);
  assert.deepEqual([(await look(c.ref, w.ctx)).code, (await look(c.ref, w.ctx)).status], ['ERROR_RATE', 'failed']);
  // It turns bad between the first check and the write.
  const x = await shared();
  let asked = 0;
  x.w.onProbe = (p) => { asked += 1; return asked === 1 ? p : { ...p, window: { ...p.window, errors: 900 } }; };
  assert.notEqual((await run(x.w, x.c)).status, 'ok');
  assert.deepEqual([x.w.lab.writes.length, asked > 1], [1, true]);
  // Nobody answers: no write, and the case stays open for when somebody does.
  const y = await shared();
  y.w.clock.advance(DAY);
  y.w.service.silent = true;
  assert.deepEqual([(await run(y.w, y.c)).status, (await look(y.c.ref, y.w.ctx)).code, (await look(y.c.ref, y.w.ctx)).status], ['denied', 'HEALTH_MISSING', 'open']);
  y.w.service.silent = false;
  assert.equal((await look(y.c.ref, y.w.ctx)).code, 'READY');
  assert.equal((await run(y.w, y.c)).status, 'pending');
  // The same before a person deploys the frontend.
  const z = await again(y.w, await again(y.w, y.c), 6);
  assert.equal(z.code, 'PERSON_NEXT');
  y.w.clock.advance(DAY);
  y.w.service.errors = 900;
  assert.equal((await look(z.ref, y.w.ctx)).code, 'ERROR_RATE');
});

test('2. the version that was approved is the version that is judged', async () => {
  const w = new RecoveryWorld();
  const good = await baseline(w);
  w.upload({ n: 2 });
  const c = await promote(w, 2, good);
  w.upload({ n: 2 }, { by: 'secret' });
  assert.equal((await run(w, c)).status, 'failed');
  assert.deepEqual([w.lab.writes.length, (await again(w, c)).tries.at(-1)?.code], [0, 'SECRET_CHANGED']);
});

test('3. a way back that is gone is not promised', async () => {
  const changed: [string, (w: RecoveryWorld) => void][] = [
    ['a secret', (w) => { w.lab.versions = [...w.lab.versions.slice(0, 1), { ...w.lab.versions[1], id: 'someone', by: 'secret' } as Version, ...w.lab.versions.slice(1)]; }],
    ['another setting', (w) => { w.lab.versions = w.lab.versions.map((v) => (v.id === w.version1 ? { ...v, runtime: { ...v.runtime, compatibility_date: '2026-01-01' } } : v)); }],
  ];
  for (const [name, change] of changed) {
    const w = new RecoveryWorld();
    const good = await baseline(w);
    w.upload({ n: 2 });
    change(w);
    const c = await promote(w, 2, good);
    assert.deepEqual([c.packet.coverage, codes(c).includes('NO_WAY_BACK')], ['none', true], name);
  }
  const w = new RecoveryWorld();
  const good = await baseline(w);
  await release(w, { n: 2 }, good);
  w.upload({ n: 3 });
  w.lab.versions = w.lab.versions.filter((v) => v.id !== w.version1);
  const c = await openCase({ purpose: 'promote', workerTarget: TARGETS.worker, candidate: { api: commitOf(3), web: commitOf(3) }, knownGoodRef: good, incident: w.incident() }, w.ctx);
  assert.deepEqual([c.status, c.packet.coverage], ['open', 'none']);
});

test('4. what somebody else served in between is noticed, also when it is gone again', async () => {
  const w = new RecoveryWorld();
  const c = await openCase({ purpose: 'verify', workerTarget: TARGETS.worker }, w.ctx);
  const visit = (x: RecoveryWorld, minutes: number): void => {
    const now = x.lab.traffic;
    x.clock.advance(MINUTE);
    x.lab.setTraffic([{ version_id: x.upload({ n: 7 }).version, percentage: 100 }]);
    x.clock.advance(minutes * MINUTE);
    x.lab.setTraffic(now);
  };
  visit(w, 4);
  assert.deepEqual([(await again(w, c, 2)).status, (await look(c.ref, w.ctx)).code], ['failed', 'OTHER_RELEASE']);
  // The same traffic, set once more, changes nothing.
  const same = new RecoveryWorld();
  const d = await openCase({ purpose: 'verify', workerTarget: TARGETS.worker }, same.ctx);
  same.clock.advance(MINUTE);
  same.lab.setTraffic(same.lab.traffic);
  assert.equal((await again(same, d, 6)).status, 'verified');
  // After a share has passed.
  const y = await shared();
  visit(y.w, 1);
  assert.equal((await run(y.w, y.c)).status, 'failed');
  assert.deepEqual([y.w.lab.writes.length, (await look(y.c.ref, y.w.ctx)).status], [1, 'failed']);
  // Between the guard and the write.
  const z = new RecoveryWorld();
  const good = await baseline(z);
  z.upload({ n: 2 });
  let e = await promote(z, 2, good);
  z.lab.onWrite = () => { z.lab.setTraffic([{ version_id: z.upload({ n: 7 }).version, percentage: 100 }]); };
  await run(z, e);
  e = await again(z, e);
  assert.deepEqual([e.status, e.code, history(e).includes('OVERWROTE_RELEASE')], ['failed', 'OTHER_RELEASE', true]);
  // A rollback goes on, and says it.
  const r = new RecoveryWorld();
  const back = await baseline(r);
  await release(r, { n: 2 }, back);
  let f = await rollback(r, back);
  await run(r, f);
  f = await again(r, f);
  r.lab.onWrite = () => { r.lab.setTraffic([{ version_id: r.upload({ n: 7 }).version, percentage: 100 }]); };
  await run(r, f);
  f = await again(r, await again(r, f), 6);
  assert.deepEqual([f.status, history(f).includes('OVERWROTE_RELEASE')], ['verified', true]);
});

test('5. a health receipt counts for its time and its Worker version only', async () => {
  for (const change of [{ at: '2026-01-01T00:00:00.000Z' }, { versionRef: 'ref_version-another01' }, { digest: '0'.repeat(64) }, null]) {
    const w = new RecoveryWorld();
    w.clock.advance(DAY);
    const c = await openCase({ purpose: 'verify', workerTarget: TARGETS.worker }, w.ctx);
    w.onProbe = (p) => ({ ...p, receiptOf: change && p.receiptOf && { ...p.receiptOf, ...change } });
    assert.equal((await again(w, c, 6)).code, 'HEALTH_OF_ANOTHER_TIME', JSON.stringify(change));
  }
});

test('6. a rollback names the settings and stores that come back', async () => {
  const look2 = async (change: Partial<Version>): Promise<string[]> => {
    const w = new RecoveryWorld();
    const good = await baseline(w);
    const { pkg, version } = w.upload({ n: 2 }, change);
    w.lab.setTraffic([{ version_id: version, percentage: 100 }]);
    w.deploySite(pkg);
    return codes(await rollback(w, good)).filter((c) => c === 'SETTINGS_GO_BACK' || c === 'OLD_BINDING_RETURNS');
  };
  const runtime = { compatibility_date: '2026-08-01', compatibility_flags: ['nodejs_compat'], migration_tag: 'v2' };
  assert.deepEqual(await look2({}), []);
  assert.deepEqual(await look2({ runtime: { ...runtime, compatibility_date: '2026-09-01' } }), ['SETTINGS_GO_BACK']);
  assert.deepEqual(await look2({ runtime: { ...runtime, compatibility_flags: [] } }), ['SETTINGS_GO_BACK']);
  assert.deepEqual(await look2({ bindings: PROVIDER_BINDINGS.map((b) => (b['type'] === 'plain_text' ? { ...b, text: 'other' } : b)) }), ['SETTINGS_GO_BACK']);
  assert.deepEqual(await look2({ bindings: PROVIDER_BINDINGS.filter((b) => b['name'] !== 'BUCKET') }), ['OLD_BINDING_RETURNS']);
});

test('7. a rollback of the frontend alone does not mind a secret of the Worker', async () => {
  const w = new RecoveryWorld();
  const good = await baseline(w);
  w.deploySite(w.register({ n: 2 }));
  w.lab.addVersion(w.one, { by: 'secret' });
  const c = await rollback(w, good);
  assert.deepEqual([c.status, c.packet.steps.map((s) => s.side)], ['open', ['web']]);
});

test('8. a plan that was approved for one case does not run in another', async () => {
  const w = new RecoveryWorld();
  const good = await baseline(w);
  w.register({ n: 2, assets: ['/assets/chunk-1.js'] });
  const { version } = w.upload({ n: 2 });
  assert.ok(version);
  const first = await openCase({ purpose: 'promote', workerTarget: TARGETS.worker, candidate: { api: commitOf(2), web: commitOf(1) }, knownGoodRef: good }, w.ctx);
  assert.deepEqual([first.status, codes(first)], ['open', []], 'nothing to confirm');
  const a = await w.approved(first);
  w.limitsNow = { ...LIMITS, revision: 'b'.repeat(64), maxErrorPpm: 200_000 };
  w.clock.advance(MINUTE);
  const second = await openCase({ purpose: 'promote', workerTarget: TARGETS.worker, candidate: { api: commitOf(2), web: commitOf(1) }, knownGoodRef: good }, w.ctx);
  assert.notEqual(second.ref, first.ref);
  const { releasePromote } = await import('../../../../src/cloudflare/changes/recovery/index.ts');
  const r = await releasePromote(w.input(second, a), w.ctx);
  assert.deepEqual([r.status, r.warnings, w.lab.writes.length], ['denied', ['not-confirmed'], 0]);
});

test('9. an incident keeps its first start', async () => {
  const w = new RecoveryWorld();
  const good = await baseline(w);
  await release(w, { n: 2 }, good);
  const began = w.incident();
  await rollback(w, good, 'paired', began);
  w.clock.advance(50 * MINUTE);
  const c = await rollback(w, good, 'paired', { ...began, startedAt: iso(w.clock.now()) });
  assert.equal(c.packet.incident?.startedAt, began.startedAt);
  assert.equal((await rollback(w, good, 'paired', { ref: 'ref_incident-000000002', startedAt: iso(w.clock.now()) })).packet.incident?.startedAt, iso(w.clock.now()));
});

test('10. after a lost change, the same split by somebody else is not ours', async () => {
  for (const ours of [true, false]) {
    const w = new RecoveryWorld();
    const good = await baseline(w);
    const { version } = w.upload({ n: 2 });
    let c = await promote(w, 2, good);
    w.lab.faults.push(ours ? { on: 'traffic', fault: 'late', delayMs: 17 * MINUTE } : { on: 'traffic', fault: 'timeout-before' });
    await run(w, c);
    c = await again(w, c, 16);
    assert.equal(c.code, 'NOT_APPLIED');
    if (!ours) w.lab.setTraffic([{ version_id: w.version1, percentage: 90 }, { version_id: version, percentage: 10 }]);
    c = await again(w, c, 2);
    assert.deepEqual([c.status, c.code], ours ? ['open', 'CHECKING'] : ['failed', 'OTHER_HAND'], String(ours));
  }
});

test('11, 13. what nobody saw, and a newer database, leave a trace', async () => {
  const w = new RecoveryWorld();
  w.service.oldClientRequests = 0;
  const c = await openCase({ purpose: 'verify', workerTarget: TARGETS.worker }, w.ctx);
  w.state = { d1: [...D1, { name: '0009_later.sql', sha256: 'c'.repeat(64) }], classes: DURABLE_OBJECTS };
  const end = await again(w, c, 6);
  assert.deepEqual([end.status, history(end).filter((x) => x === 'OLD_CLIENTS_NOT_SEEN' || x === 'MIGRATED_AHEAD')], ['verified', ['OLD_CLIENTS_NOT_SEEN', 'MIGRATED_AHEAD']]);
  const plain = new RecoveryWorld();
  const d = await again(plain, await openCase({ purpose: 'verify', workerTarget: TARGETS.worker }, plain.ctx), 6);
  assert.ok(!history(d).some((x) => x === 'OLD_CLIENTS_NOT_SEEN' || x === 'MIGRATED_AHEAD'));
});

test('12. what is known here is checked before anybody is asked', async () => {
  const w = new RecoveryWorld();
  const good = await baseline(w);
  const from = w.lab.log.length;
  await assert.rejects(promote(w, 2, good), { code: 'PACKAGE_UNKNOWN' });
  w.upload({ n: 2 });
  w.clock.advance(8 * DAY);
  await assert.rejects(promote(w, 2, good), { code: 'NOT_KNOWN_GOOD' });
  await assert.rejects(rollback(w, good), { code: 'NOT_KNOWN_GOOD' });
  assert.equal(w.lab.log.length, from);
  assert.deepEqual(percentages(w), [100]);
});
