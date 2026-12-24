/** One test for each problem that the independent review found. The number is the review's. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Refusal } from '../../../../src/core/refusal.ts';
import { sha256 } from '../../../../src/core/digest.ts';
import { D1, DURABLE_OBJECTS } from '../../../../src/cloudflare/changes/dev-release/testing.ts';
import { iso } from '../../../../src/cloudflare/changes/planner/index.ts';
import { look, MAX_TRIES, openCase, releasePromote, settleCase, workerRollback, type RecoveryCase, type Settlement } from '../../../../src/cloudflare/changes/recovery/index.ts';
import { pack, commitOf, LIMITS, RecoveryWorld, TARGETS } from '../../../../src/cloudflare/changes/recovery/testing.ts';
import { again, baseline, codes, MINUTE, percentages, promote, release, rollback, run } from './helpers.ts';

const NEXT = [...D1, { name: '0003_third.sql', sha256: sha256('three') }];
const verify = (w: RecoveryWorld): Promise<RecoveryCase> => openCase({ purpose: 'verify', workerTarget: TARGETS.worker }, w.ctx);
const fix = (w: RecoveryWorld, n: number, knownGoodRef: string): Promise<RecoveryCase> => openCase({ purpose: 'promote', workerTarget: TARGETS.worker, candidate: { api: commitOf(n), web: commitOf(n) }, knownGoodRef, incident: w.incident() }, w.ctx);
async function ready(): Promise<{ w: RecoveryWorld; good: string; c: RecoveryCase }> {
  const w = new RecoveryWorld();
  const good = await baseline(w);
  w.upload({ n: 2 });
  return { w, good, c: await promote(w, 2, good) };
}

test('1. a rollback that is half done makes room when no plan could pass any more', async () => {
  for (const why of ['limits', 'expiry', 'another'] as const) {
    const w = new RecoveryWorld();
    const good = await baseline(w);
    await release(w, { n: 2 }, good);
    if (why === 'expiry') w.clock.advance(LIMITS.knownGoodMs - 40 * MINUTE);
    let back = await rollback(w, good);
    await run(w, back);
    back = await again(w, back);
    assert.deepEqual([back.done, back.code], [1, 'READY']);
    if (why === 'limits') w.limitsNow = { ...LIMITS, revision: 'a'.repeat(64) };
    if (why === 'expiry') w.clock.advance(60 * MINUTE);
    if (why !== 'another') {
      back = await again(w, back);
      assert.deepEqual([back.status, back.code, back.history.at(-2)?.code], ['failed', 'RESTORATION_FAILED', why === 'limits' ? 'LIMITS_CHANGED' : 'NOT_KNOWN_GOOD']);
    }
    if (why === 'expiry') { await assert.rejects(rollback(w, good), { code: 'NOT_KNOWN_GOOD' }); continue; }
    let next = await rollback(w, good);
    assert.deepEqual([next.status, next.packet.steps.map((s) => s.side)], ['open', ['worker']], 'only what is left');
    await run(w, next);
    next = await again(w, next, 6);
    assert.equal(next.status, 'verified');
  }
});

test('2. a person who looked can end a change that never became clear', async () => {
  const { w, good, c } = await ready();
  const other = w.upload({ n: 3 }).version;
  w.lab.faults.push({ on: 'traffic', fault: 'delayed', delayMs: MINUTE });
  await run(w, c);
  w.clock.advance(2 * MINUTE);
  w.lab.setTraffic([{ version_id: other, percentage: 100 }]);
  const open = await again(w, c, 1);
  assert.equal(open.code, 'CHANGE_OPEN');
  await assert.rejects(rollback(w, good), { code: 'OUTCOME_OPEN' });
  const planRef = open.running ?? '';
  const live = async (): Promise<Settlement['live']> => ({ worker: (await w.ctx.adapter.read(TARGETS.worker, 'worker.deployment')).digest, web: (await w.ctx.adapter.read(TARGETS.web, 'pages.deployment')).digest });
  const say = async (change: Partial<Settlement> = {}): Promise<void> => { w.settlements.set(planRef, { planRef, caseRef: c.ref, live: await live(), principalRef: 'ref_person-reviewer01', principalKind: 'human', at: iso(w.clock.now()), ...change }); };
  await assert.rejects(settleCase(c.ref, w.ctx), { code: 'NOT_SETTLED' });
  await say();
  await assert.rejects(settleCase(c.ref, w.ctx), { code: 'TOO_EARLY' });
  const early = iso(w.clock.now());
  w.clock.advance(15 * MINUTE);
  for (const [change, code] of [[{ at: early }, 'TOO_EARLY'], [{ at: iso(w.clock.now() + 1) }, 'TOO_EARLY'], [{ principalKind: 'model' }, 'NOT_SETTLED'], [{ principalRef: w.world.actorRef }, 'NOT_SETTLED'], [{ principalRef: 'me' }, 'NOT_SETTLED'], [{ caseRef: good }, 'NOT_SETTLED'], [{ planRef: good }, 'NOT_SETTLED'], [{ live: { ...await live(), worker: 'a'.repeat(64) } }, 'NOT_SETTLED'], [{ live: { ...await live(), web: 'a'.repeat(64) } }, 'NOT_SETTLED']] as [Partial<Settlement>, string][]) { await say(change); await assert.rejects(settleCase(c.ref, w.ctx), { code }, JSON.stringify(change)); }
  await say();
  const writes = w.lab.writes.length;
  await settleCase(c.ref, w.ctx);
  assert.deepEqual([w.lab.writes.length, w.world.ledger.decisions.at(-1)?.code, w.world.ledger.decisions.at(-1)?.actorRef], [writes, 'SETTLED_BY_PERSON', 'ref_person-reviewer01']);
  await assert.rejects(settleCase(c.ref, w.ctx), { code: 'NOTHING_TO_SETTLE' });
  const back = await rollback(w, good);
  assert.equal(back.status, 'open');
  assert.equal((await run(w, back)).status, 'pending', 'and the target is free as well');
});

test('3. a rollback of the Worker alone never touches the frontend', async () => {
  const w = new RecoveryWorld();
  const good = await baseline(w);
  const { pkg, version } = w.upload({ n: 2 });
  w.lab.setTraffic([{ version_id: version, percentage: 100 }]);
  w.lab.setSite(w.lab.addSite({ ...pkg, commit: commitOf(7) }));
  const c = await rollback(w, good, 'worker-only');
  assert.deepEqual([c.status, codes(c).includes('SERVING_UNKNOWN'), c.packet.steps], ['halted', true, []]);
});

test('4. an incident can be ended by a fix, from a split or from a bad release', async () => {
  for (const full of [false, true]) {
    const w = new RecoveryWorld();
    const good = await baseline(w);
    w.state = { d1: NEXT, classes: DURABLE_OBJECTS };
    w.upload({ n: 2, d1: NEXT });
    let bad = await promote(w, 2, good);
    await run(w, bad);
    if (full) { bad = await again(w, bad, 6); await run(w, bad); }
    w.service.errors = 100;
    bad = await again(w, bad, 1);
    assert.deepEqual([bad.status, bad.needs], ['failed', ['FORWARD_FIX']]);
    assert.equal((await rollback(w, good)).code, 'DATABASE_AHEAD');
    w.service.errors = 0;
    const { pkg, version } = w.upload({ n: 3, d1: NEXT });
    assert.equal((await promote(w, 3, good)).status, 'halted', 'an ordinary release still wants a healthy start');
    w.clock.advance(LIMITS.knownGoodMs);
    let c = await fix(w, 3, good);
    assert.deepEqual([c.status, codes(c)], ['open', ['FIXES_FORWARD', 'NO_WAY_BACK', 'OPEN_TABS_LOSE_ASSETS']]);
    await run(w, c);
    assert.deepEqual([percentages(w), w.lab.traffic.some((t) => t.version_id === (full ? w.version1 : w.lab.versions[1]?.id))], [[90, 10], false], 'two versions, never three');
    c = await again(w, c, 6);
    await run(w, c);
    c = await again(w, c, 6);
    assert.equal(c.code, 'PERSON_NEXT');
    w.deploySite(pkg);
    c = await again(w, await again(w, c), 6);
    assert.deepEqual([c.status, w.lab.traffic[0]?.version_id, c.receipt?.recovery?.inTime], ['verified', version, false], 'the incident began a week ago');
  }
});

test('5. nothing else is sent while a lost change could still land', async () => {
  for (const lands of [true, false]) {
    const { w, good, c } = await ready();
    await run(w, c);
    let d = await again(w, c, 6);
    w.lab.faults.push(lands ? { on: 'traffic', fault: 'late', delayMs: 14 * MINUTE } : { on: 'traffic', fault: 'timeout-before' });
    await run(w, d);
    d = await again(w, d, 3);
    assert.equal(d.code, 'OUTCOME_UNKNOWN');
    const sent = w.lab.writes.length;
    const early = await rollback(w, good).then(async (back) => (await run(w, back)).status, (e: unknown) => (e instanceof Refusal ? e.code : String(e)));
    assert.deepEqual([early, w.lab.writes.length], ['OUTCOME_OPEN', sent], 'the recovery waits as well');
    d = await again(w, d, 12);
    assert.deepEqual([d.code, d.done], lands ? ['CHECKING', 2] : ['NOT_APPLIED', 1]);
    let back = await rollback(w, good);
    assert.equal((await run(w, back)).status, 'pending');
    back = await again(w, back, 6);
    assert.deepEqual([back.status, percentages(w), w.lab.writes.length], ['verified', [100], sent + 1]);
  }
});

test('6. what the planner cannot name is not promised', async () => {
  const w = new RecoveryWorld();
  const good = await baseline(w);
  const { pkg } = w.upload({ n: 2 }, { note: 'made by hand' });
  w.lab.setTraffic([{ version_id: w.lab.versions[0]?.id ?? '', percentage: 100 }]);
  assert.ok(codes(await rollback(w, good)).includes('SERVING_UNKNOWN'));
  const v = new RecoveryWorld();
  const base = await baseline(v);
  v.lab.setSite(v.lab.addSite(pkg, { note: 'made by hand' }));
  assert.ok(codes(await rollback(v, base)).includes('SERVING_UNKNOWN'));
});

test('7. a look in the middle of a call does not take the change for a stranger\'s', async () => {
  const { w, c } = await ready();
  const a = await w.approved(c);
  // The look starts when the plan is noted and nothing is reserved, and reads the service after the write.
  let polled: Promise<RecoveryCase> | null = null;
  let release: () => void = () => {};
  const gate = new Promise<void>((r) => { release = r; });
  const adapter = Object.create(w.ctx.adapter, { read: { value: async (...q: Parameters<typeof w.ctx.adapter.read>) => { await gate; return w.ctx.adapter.read(...q); } } }) as typeof w.ctx.adapter;
  const reserve = w.world.ledger.reserve.bind(w.world.ledger);
  w.world.ledger.reserve = async (e) => { polled = look(c.ref, { ...w.ctx, adapter }); for (let i = 0; i < 20; i++) await Promise.resolve(); return reserve(e); };
  await releasePromote(w.input(c, a), { ...w.ctx, cases: { get: w.cases.get.bind(w.cases), open: w.cases.open.bind(w.cases), incidentStart: w.cases.incidentStart.bind(w.cases), save: w.cases.save.bind(w.cases), byPlan: async () => null } });
  release();
  await polled;
  const d = await look(c.ref, w.ctx);
  assert.deepEqual([d.status, d.done], ['open', 1]);
});

test('8. a stage of more than half does not make the rest the same release', async () => {
  for (const stages of [[10, 60, 100], [50, 100]]) {
    const w = new RecoveryWorld();
    w.limitsNow = { ...LIMITS, stages };
    const good = await baseline(w);
    w.upload({ n: 2 });
    let c = await promote(w, 2, good, 1);
    for (const _ of stages) { assert.equal((await run(w, c)).status, 'pending'); c = await again(w, c, 6); }
    assert.deepEqual([c.status, percentages(w)], ['verified', [100]]);
  }
});

test('9. only an incident pushes a waiting rollback aside', async () => {
  const { w, good, c } = await ready();
  await run(w, c);
  await rollback(w, good);
  await assert.rejects(verify(w), { code: 'CASE_OPEN' });
  await assert.rejects(promote(w, 2, good), { code: 'CASE_OPEN' });
  assert.equal((await rollback(w, good, 'worker-only')).status, 'open');
});

test('10. a reader that is down, or one old answer, is not a bad release', async () => {
  const w = new RecoveryWorld();
  const c = await verify(w);
  const state = w.state;
  w.state = null;
  assert.deepEqual([(await again(w, c, 6)).status, (await look(c.ref, w.ctx)).code], ['open', 'STATE_UNKNOWN']);
  w.state = state;
  const assets = { missing: async () => { throw new Error('down'); } };
  assert.equal((await look(c.ref, { ...w.ctx, assets })).code, 'ASSETS_UNKNOWN');
  const old = Object.create(w.ctx.adapter, { read: { value: async (...q: Parameters<typeof w.ctx.adapter.read>) => ({ ...await w.ctx.adapter.read(...q), digest: '0'.repeat(64) }) } }) as typeof w.ctx.adapter;
  assert.equal((await look(c.ref, { ...w.ctx, adapter: old })).code, 'UNEXPECTED_STATE');
  const end = await again(w, c, 1);
  assert.deepEqual([end.status, end.oddSince], ['verified', null]);
  const v = new RecoveryWorld();
  const d = await verify(v);
  v.state = null;
  assert.equal((await again(v, d, 31)).code, 'HEALTH_OVERDUE');
});

test('11. a case whose change is about to be sent is not replaced, or its change is not sent', async () => {
  for (const at of ['before', 'after'] as const) {
    const { w, good, c } = await ready();
    const a = await w.approved(c);
    const start = w.world.ledger.start.bind(w.world.ledger);
    const reserve = w.world.ledger.reserve.bind(w.world.ledger);
    let other = '';
    const push = async (): Promise<void> => { other = await rollback(w, good).then((x) => x.status, (e: { code: string }) => e.code); };
    if (at === 'before') w.world.ledger.reserve = async (e) => { await push(); return reserve(e); };
    else w.world.ledger.start = async (...q) => { await push(); return start(...q); };
    await releasePromote(w.input(c, a), w.ctx);
    assert.deepEqual([other, w.lab.writes.length], at === 'before' ? ['halted', 1] : ['OUTCOME_OPEN', 1], 'the same release serves, so this rollback halts and changes nothing');
  }
  const { w, good, c } = await ready();
  await run(w, c);
  const d = await again(w, c, 6);
  const a = await w.approved(d);
  const reserve = w.world.ledger.reserve.bind(w.world.ledger);
  w.world.ledger.reserve = async (e) => { await rollback(w, good); return reserve(e); };
  await releasePromote(w.input(d, a), w.ctx);
  assert.deepEqual([w.lab.writes.length, (await look(c.ref, w.ctx)).code], [1, 'SUPERSEDED']);
});

test('12. a baseline can be made after the migration, and a rollback over it still halts', async () => {
  const w = new RecoveryWorld();
  w.state = { d1: NEXT, classes: DURABLE_OBJECTS };
  let c = await verify(w);
  assert.deepEqual([c.status, codes(c)], ['open', ['MIGRATED_AHEAD']]);
  c = await again(w, c, 6);
  assert.equal(c.status, 'verified');
  const good = c.receipt?.knownGood.ref ?? '';
  await release(w, { n: 2, d1: NEXT }, good);
  assert.equal((await rollback(w, good)).code, 'DATABASE_AHEAD');
  for (const state of [{ d1: D1.slice(1), classes: DURABLE_OBJECTS }, { d1: D1, classes: [...DURABLE_OBJECTS, { tag: 'v3' }] }]) { const v = new RecoveryWorld(); v.state = state; assert.deepEqual(codes(await verify(v)), ['MIGRATION_DRIFT']); }
});

test('13. the document gives the command of the product', () => {
  const text = readFileSync(new URL('../../../../docs/cloudflare/changes/recovery.md', import.meta.url), 'utf8');
  assert.ok(text.includes('../node_modules/.bin/wrangler pages deploy ../dist/public --project-name scenographist --branch main --force --commit-hash'));
});

test('14. health that comes after its limit is late, also when nobody looked', async () => {
  const w = new RecoveryWorld();
  assert.deepEqual([(await again(w, await verify(w), 5 * 60)).code, (await again(w, await verify(w), 30)).code], ['HEALTH_OVERDUE', 'HEALTHY']);
});

test('15. a crash does not allow a fourth try', async () => {
  const { w, c } = await ready();
  for (let i = 0; i < MAX_TRIES - 1; i++) { w.lab.faults.push({ on: 'traffic', fault: { status: 400 } }); await run(w, await look(c.ref, w.ctx)); }
  const third = await w.approved(await look(c.ref, w.ctx));
  w.lab.faults.push({ on: 'traffic', fault: { status: 400 } });
  await releasePromote(w.input(c, third), w.ctx);
  const d = await look(c.ref, w.ctx);
  assert.deepEqual([d.status, d.code, d.tries.length, w.lab.writes.length], ['failed', 'TOO_MANY_TRIES', 3, 3]);
  assert.equal([...w.cases.docs.values()].some((x) => x.status === 'open' && x.tries.length >= MAX_TRIES), false);
  await assert.rejects(workerRollback(w.input(c, third), w.ctx), { code: 'INVALID' });
});

test('a version without a runtime does not hide the one of the release', async () => {
  const w = new RecoveryWorld();
  const good = await baseline(w);
  w.upload({ n: 2 });
  w.lab.addVersion(pack({ n: 1 }), { runtime: {} });
  const c = await promote(w, 2, good);
  assert.deepEqual([c.status, c.code], ['open', 'READY']);
});
