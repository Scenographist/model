import assert from 'node:assert/strict';
import { test } from 'node:test';
import { digestJson } from '../../../../src/core/digest.ts';
import { refFor } from '../../../../src/cloudflare/changes/planner/index.ts';
import { assessServing, look, openCase, releasePromote, type KnownGood, type Live, type RecoveryCase, type VersionFacts } from '../../../../src/cloudflare/changes/recovery/index.ts';
import { commitOf, RecoveryWorld, TARGETS } from '../../../../src/cloudflare/changes/recovery/testing.ts';
import { again, baseline, call, codes, MINUTE, promote, release, rollback, run } from './helpers.ts';

async function ready(): Promise<{ w: RecoveryWorld; good: string; c: RecoveryCase }> {
  const w = new RecoveryWorld();
  const good = await baseline(w);
  w.upload({ n: 2 });
  return { w, good, c: await promote(w, 2, good) };
}
const denied = async (w: RecoveryWorld, input: Record<string, unknown>, code: string): Promise<void> => { const [n, r] = [w.lab.log.length, await call(w, input, 'release.promote')]; assert.deepEqual([r.status, r.warnings, w.lab.log.length], ['denied', [code], n]); };

test('a known release belongs to one service and cannot be edited', async () => {
  const { w, good } = await ready();
  const k = w.known.get(good) as KnownGood;
  const make = (change: Partial<KnownGood>): string => {
    const { ref: _ref, digest: _digest, ...body } = { ...k, ...change };
    const ref = refFor('good', body);
    w.known.set(ref, { ...body, ref, digest: digestJson(body) });
    return ref;
  };
  for (const change of [{ workerTarget: 'ref_another-worker-001' }, { webTarget: 'ref_another-web-000001' }, { environment: 'preview' }, { schema: 'other/v1' as never }] as Partial<KnownGood>[]) await assert.rejects(rollback(w, make(change)), { code: 'NOT_KNOWN_GOOD' }, JSON.stringify(change));
  w.known.set('ref_good-borrowed-00001', k);
  await assert.rejects(rollback(w, 'ref_good-borrowed-00001'), { code: 'NOT_KNOWN_GOOD' }, 'sound, but under another name');
  assert.ok((await rollback(w, make({}))).ref);
});

test('an incident waits for an outcome that nobody knows, and then goes first', async () => {
  const { w, good, c } = await ready();
  w.lab.faults.push({ on: 'traffic', fault: 'delayed', delayMs: 90_000 });
  await run(w, c);
  await assert.rejects(rollback(w, good), { code: 'OUTCOME_OPEN' });
  assert.equal((await again(w, c, 2)).done, 1);
  const back = await rollback(w, good);
  assert.equal(back.status, 'open');
  await run(w, back);
  await assert.rejects(promote(w, 2, good), { code: 'CASE_OPEN' }, 'a rollback that has begun is not pushed aside by a release');
});

test('there is nothing to roll back to the release that serves', async () => {
  const w = new RecoveryWorld();
  const good = await baseline(w);
  const c = await rollback(w, good);
  assert.deepEqual([c.status, c.code, c.packet.steps], ['halted', 'SAME_RELEASE', []]);
});

test('a second plan waits until the case knows what the first one did', async () => {
  const { w, c } = await ready();
  const [a, b] = [await w.approved(c), await w.approved(c)];
  w.lab.faults.push({ on: 'traffic', fault: { status: 400 } });
  // The process stops before the case takes the answer in.
  await releasePromote(w.input(c, a), { ...w.ctx, directory: { find: w.ctx.directory.find }, cases: { ...w.ctx.cases, get: w.cases.get.bind(w.cases), open: w.cases.open.bind(w.cases), save: w.cases.save.bind(w.cases), byPlan: async () => null } });
  await denied(w, w.input(c, b), 'look-first');
  assert.equal((await again(w, c)).code, 'PROVIDER_REJECTED');
  assert.equal((await call(w, w.input(c, b), 'release.promote')).status, 'pending');
});

test('a confirmation is by the approver, for this plan, and not by who acts', async () => {
  const { w, c } = await ready();
  const a = await w.approved(c);
  const said = w.confirmed.get(a.planRef);
  assert.ok(said);
  w.confirmed.set(a.planRef, { ...said, planRef: 'ref_plan-another00001' });
  await denied(w, w.input(c, a), 'not-confirmed');
  w.confirmed.set(a.planRef, { ...said, principalRef: w.world.actorRef });
  const own = w.world.approve(a.plan, { approvals: [{ principalRef: w.world.actorRef, principalKind: 'human', at: said.at }] });
  await denied(w, w.input(c, { ...a, grantRef: own }), 'not-confirmed');
});

test('a plan for another way of doing the same is not the approved step', async () => {
  const { w, c } = await ready();
  // All traffic back to the old version would be a rollback, and this case is a promotion.
  const [first] = c.packet.steps;
  assert.ok(first);
  const other = await w.planned({ action: 'rollback', kind: 'worker.deployment', targetRef: TARGETS.worker, value: { ...(c.packet.steps[1]?.value ?? {}) }, recoveryRef: `${c.packet.knownGoodRef}-worker` }, c);
  const n = w.lab.log.length;
  const r = await call(w, w.input(c, other), 'worker.rollback');
  assert.deepEqual([r.status, r.warnings, w.lab.log.length], ['denied', ['plan-mismatch'], n]);
});

test('nothing runs while a person is due, or before the numbers are in', async () => {
  const { w, c } = await ready();
  const [a, b] = [await w.approved(c), await w.approved(c)];
  await call(w, w.input(c, a), 'release.promote');
  await denied(w, w.input(c, b), 'not-ready');
  let d = await again(w, c, 6);
  await run(w, d);
  d = await again(w, d, 6);
  assert.equal(d.code, 'PERSON_NEXT');
  await denied(w, w.input(d, b), 'person-only');
});

test('nothing is written down when nothing happened', async () => {
  const { w, c } = await ready();
  const a = await again(w, c);
  const b = await again(w, c, 1);
  assert.deepEqual([a.revision, b.revision, b.history.length], [c.revision, c.revision, 1]);
});

test('the numbers of the approved version are not enough when something else serves at the end', async () => {
  // Between the state that was read first and the last look, the version changes under the same share.
  const w = new RecoveryWorld();
  const good = await baseline(w);
  const c = await release(w, { n: 2 }, good);
  const verify = await openCase({ purpose: 'verify', workerTarget: TARGETS.worker }, w.ctx);
  w.clock.advance(6 * MINUTE);
  w.onProbe = (p) => { w.lab.setTraffic([{ version_id: w.version1, percentage: 100 }]); w.lab.setSite(w.site1); return p; };
  assert.equal((await look(verify.ref, w.ctx)).code, 'UNEXPECTED_STATE');
  const end = await again(w, verify, 1);
  assert.deepEqual([c.status, end.status, end.code, end.receipt], ['verified', 'failed', 'OTHER_RELEASE', null]);
  const x = new RecoveryWorld();
  const open = await openCase({ purpose: 'verify', workerTarget: TARGETS.worker }, x.ctx);
  x.packages.set(commitOf(1), { ...x.one, identity: x.register({ n: 1, assets: [] }).identity, web: { ...x.one.web, assets: [] } });
  assert.equal((await again(x, open, 6)).code, 'PACKAGE_CHANGED');
});

test('what serves is judged field by field', async () => {
  const w = new RecoveryWorld();
  const traffic = await w.ctx.adapter.traffic(TARGETS.worker);
  const site = await w.ctx.adapter.site(TARGETS.web);
  const facts = traffic.versions[0]?.facts as VersionFacts;
  const live: Live = { versions: [{ percentage: 100, facts, pkg: w.one, reachable: true }], web: { facts: { ...site, missing: [] }, pkg: w.one }, state: { d1: w.one.d1, classes: w.one.classes } };
  assert.deepEqual(assessServing(live), []);
  const version = (change: Partial<VersionFacts>): Live => ({ ...live, versions: [{ percentage: 100, facts: { ...facts, ...change }, pkg: w.one, reachable: true }] });
  const web = (value: object, unknownFields: readonly string[] = []): Live => ({ ...live, web: { facts: { ...site, value: { ...site.value, ...value }, unknownFields, missing: [] }, pkg: w.one } });
  for (const [now, code] of [
    [version({ value: { ...facts.value, sourceCommit: commitOf(3) } }), 'VERSION_CHANGED'], [version({ value: { ...facts.value, artifactDigest: 'a'.repeat(64) } }), 'VERSION_CHANGED'], [version({ unknownFields: ['/compatibilityFlags'] }), 'VERSION_CHANGED'], [version({ unknownFields: ['/bindings/X'] }), 'BINDING_GONE'],
    [web({ artifactDigest: 'a'.repeat(64) }), 'FRONTEND_GONE'], [web({ buildId: 'another0' }), 'FRONTEND_GONE'], [web({}, ['/buildId']), 'FRONTEND_GONE'], [web({ apiWorker: 'x' }), 'FRONTEND_OTHER_API'], [{ ...live, versions: [...live.versions, ...live.versions] }, 'SPLIT_TRAFFIC'], [{ ...live, web: null }, 'SERVING_UNKNOWN'], [{ ...live, versions: [] }, 'SERVING_UNKNOWN'],
  ] as [Live, string][]) assert.deepEqual(assessServing(now), [code]);
});

test('traffic that is split is not a release, also while it is being verified', async () => {
  const w = new RecoveryWorld();
  const { version } = w.upload({ n: 2 });
  w.lab.setTraffic([{ version_id: w.version1, percentage: 60 }, { version_id: version, percentage: 40 }]);
  const c = await openCase({ purpose: 'verify', workerTarget: TARGETS.worker }, w.ctx);
  assert.deepEqual([c.status, codes(c)], ['halted', ['SPLIT_TRAFFIC']]);
});
