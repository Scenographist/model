import assert from 'node:assert/strict';
import { test } from 'node:test';
import { digestJson } from '../../../../src/core/digest.ts';
import { iso, stateDigest, type DispatchRequest, type Value } from '../../../../src/cloudflare/changes/planner/index.ts';
import { openCase, releasePromote, settleCase } from '../../../../src/cloudflare/changes/recovery/index.ts';
import { RecoveryWorld, TARGETS } from '../../../../src/cloudflare/changes/recovery/testing.ts';
import { again, baseline, call, MINUTE, promote, release, rollback, run } from './helpers.ts';

/** Two finished releases, and the values that go back to the first. */
async function world(): Promise<{ w: RecoveryWorld; good: string; worker: Value; web: Value }> {
  const w = new RecoveryWorld();
  const good = await baseline(w);
  await release(w, { n: 2 }, good);
  const steps = (await rollback(w, good)).packet.steps;
  return { w, good, worker: steps.find((s) => s.side === 'worker')?.value ?? {}, web: steps.find((s) => s.side === 'web')?.value ?? {} };
}

test('a write is prepared only for the exact target, state and environment', async () => {
  const { w, worker, web } = await world();
  const send = async (operationId: string, targetRef: string, value: Value | null, more: Partial<DispatchRequest> = {}): Promise<[string, number]> => {
    const n = w.lab.writes.length;
    const afterDigest = value === null ? 'a'.repeat(64) : stateDigest(targetRef === TARGETS.web ? 'pages.deployment' : 'worker.deployment', value);
    const r = await w.ctx.adapter.dispatch({ operationId, targetRef, value, environment: 'production', afterDigest, idempotencyDigest: digestJson(n), deadlineMs: 5_000, notAfter: iso(w.clock.now() + MINUTE), ...more }).catch(() => ({ kind: 'threw' }));
    return [r.kind, w.lab.writes.length - n];
  };
  const [back, forward, site] = ['worker.rollback/default', 'release.promote/traffic', 'release.promote/pages-rollback'];
  const split = { ...worker, versions: [{ versionRef: w.versionRef(w.version1), percentage: 50 }, { versionRef: w.versionRef(w.lab.versions[0]?.id ?? ''), percentage: 50 }] };
  for (const [why, q] of [
    ['no value', [back, TARGETS.worker, null]], ['another environment', [back, TARGETS.worker, worker, { environment: 'development' }]], ['a rollback to a split', [back, TARGETS.worker, split]], ['another Worker', [back, TARGETS.worker, { ...worker, worker: 'other' }]],
    ['a version that does not exist', [back, TARGETS.worker, { ...worker, versions: [{ versionRef: 'ref_version-unknown0001', percentage: 100 }] }]], ['another side', [site, TARGETS.worker, worker]], ['another side', [back, TARGETS.web, web]], ['another kind of call', ['worker.deploy/version-upload', TARGETS.worker, worker]],
    ['a frontend that is not stored', [site, TARGETS.web, { ...web, releaseRef: 'ref_release-unknown0001' }]], ['another build of it', [site, TARGETS.web, { ...web, buildId: 'another0' }]], ['an unknown handle', [back, 'ref_somebody-else-0001', worker]], ['too late', [back, TARGETS.worker, worker, { notAfter: iso(w.clock.now()) }]],
  ] as [string, Parameters<typeof send>][]) { const [kind, writes] = await send(...q); assert.ok(kind !== 'accepted' && writes === 0, `${why}: ${kind}`); }
  assert.deepEqual([await send(forward, TARGETS.worker, split), await send(back, TARGETS.worker, worker), await send(site, TARGETS.web, web)], [['accepted', 1], ['accepted', 1], ['accepted', 1]]);
});

test('an answer that does not fit gives no state', async () => {
  const w = new RecoveryWorld();
  await assert.rejects(w.ctx.adapter.read('ref_somebody-else-0001', 'worker.deployment'));
  await assert.rejects(w.ctx.adapter.read(TARGETS.worker, 'pages.deployment'));
  w.lab.setTraffic([]);
  await assert.rejects(w.ctx.adapter.traffic(TARGETS.worker));
  await assert.rejects(openCase({ purpose: 'verify', workerTarget: TARGETS.worker }, w.ctx), { code: 'UNREADABLE' });
  const v = new RecoveryWorld();
  // Someone made this frontend without a commit.
  v.lab.setSite(v.lab.addSite({ ...v.one, commit: 'main' }));
  assert.ok((await v.ctx.adapter.site(TARGETS.web)).unknownFields.length > 0);
});

test('an earlier frontend is found on a later page, and the search ends', async () => {
  const w = new RecoveryWorld();
  for (let i = 0; i < 60; i++) w.lab.addSite(w.one, { status: 'failure' });
  const ref = w.webRef(w.one);
  let from = w.lab.log.length;
  assert.equal((await w.ctx.adapter.release(TARGETS.web, ref))?.releaseRef, ref);
  assert.equal(w.lab.log.slice(from).filter((l) => l.path.endsWith('/deployments')).length, 3);
  from = w.lab.log.length;
  assert.equal(await w.ctx.adapter.release(TARGETS.web, 'ref_release-unknown0001'), null);
  assert.equal(w.lab.log.slice(from).filter((l) => l.path.endsWith('/deployments')).length, 3, 'the last page was not full');
  for (let i = 0; i < 60; i++) w.lab.addSite(w.one, { status: 'failure' });
  assert.equal(await w.ctx.adapter.release(TARGETS.web, ref), null, 'no more than a hundred');
});

test('both sides of a service share one lock', async () => {
  const { w, good } = await world();
  const c = await rollback(w, good, 'paired');
  const a = await w.approved(c);
  // Another change holds the service, and nobody knows its outcome.
  const plan = 'ref_plan-holder-000001';
  await w.ctx.locks.take(`release:${TARGETS.worker}`, plan, await w.ctx.locks.holder(`release:${TARGETS.worker}`));
  const find = w.world.ledger.find.bind(w.world.ledger);
  w.world.ledger.find = async (ref) => (ref === plan ? { state: 'unknown' } as never : find(ref));
  const n = w.lab.writes.length;
  await releasePromote(w.input(c, a), w.ctx);
  assert.deepEqual([(await find(a.planRef))?.code, w.lab.writes.length], ['OTHER_CHANGE_OPEN', n]);
});

test('a new risk after the approval stops the change', async () => {
  const w = new RecoveryWorld();
  const good = await baseline(w);
  w.upload({ n: 2, assets: w.one.web.assets });
  const c = await promote(w, 2, good);
  assert.deepEqual(c.packet.findings, []);
  const a = await w.approved(c);
  // The frontend that serves turns out to have a file that the next one lacks.
  const reserve = w.world.ledger.reserve.bind(w.world.ledger);
  w.world.ledger.reserve = async (e) => { w.register({ n: 1, assets: ['/assets/chunk-1.js', '/assets/late.js'] }); return reserve(e); };
  await call(w, w.input(c, a), 'release.promote');
  assert.deepEqual([(await w.world.ledger.find(a.planRef))?.code, w.lab.writes], ['RISK_CHANGED', []]);
});

test('who sent a change cannot settle it', async () => {
  const w = new RecoveryWorld();
  const good = await baseline(w);
  w.upload({ n: 2 });
  const c = await promote(w, 2, good);
  w.lab.faults.push({ on: 'traffic', fault: 'delayed', delayMs: 20 * MINUTE });
  await run(w, c);
  const open = await again(w, c, 16);
  const [worker, web] = [(await w.ctx.adapter.read(TARGETS.worker, 'worker.deployment')).digest, (await w.ctx.adapter.read(TARGETS.web, 'pages.deployment')).digest];
  w.settlements.set(open.running ?? '', { planRef: open.running ?? '', caseRef: c.ref, live: { worker, web }, principalRef: w.world.actorRef, principalKind: 'human', at: iso(w.clock.now()) });
  await assert.rejects(settleCase(c.ref, { ...w.ctx, actorRef: 'ref_agent-another00001' }), { code: 'NOT_SETTLED' });
});
