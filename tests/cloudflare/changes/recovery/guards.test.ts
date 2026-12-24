import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { sha256 } from '../../../../src/core/digest.ts';
import { assertValid } from '../../../../src/core/json-schema.ts';
import { compileCatalog, loadFragments, loadReviewed } from '../../../../src/cloudflare/architecture/catalog/index.ts';
import { D1, DURABLE_OBJECTS, health, record } from '../../../../src/cloudflare/changes/dev-release/testing.ts';
import { iso, refFor, type Value } from '../../../../src/cloudflare/changes/planner/index.ts';
import { CASE_SCHEMA, CONFIRMATION_SCHEMA, contracts, KNOWN_GOOD_SCHEMA, RECOVERY_RECEIPT_SCHEMA } from '../../../../src/cloudflare/changes/recovery/contracts.ts';
import {
  judge, look, openCase, packageProblems, releaseEvidence, releasePromote, rollbackCoverage, rollbackReceipt, workerRollback, type KnownGood, type OpenInput, type Probe, type RecoveryCase,
} from '../../../../src/cloudflare/changes/recovery/index.ts';
import { commitOf, LIMITS, pack, PROVIDER_BINDINGS, RecoveryWorld, SECRET, TARGETS, type Build } from '../../../../src/cloudflare/changes/recovery/testing.ts';
import { again, baseline, call, codes, MINUTE, promote, release, rollback, run } from './helpers.ts';

const NEXT = [...D1, { name: '0003_third.sql', sha256: sha256('three') }];
const V2 = 'scenographist.api/v2';
/** A world in which release 2 is approved to start. */
async function ready(b: Build = { n: 2 }): Promise<{ w: RecoveryWorld; good: string; c: RecoveryCase }> {
  const w = new RecoveryWorld();
  const good = await baseline(w);
  w.upload(b);
  return { w, good, c: await promote(w, b.n, good) };
}

test('health counts only for this version, this release and this time', () => {
  const [api, web] = [pack({ n: 2 }), pack({ n: 2 })];
  const t0 = Date.parse('2026-01-01T00:00:00.000Z');
  const at = (minutes: number): string => iso(t0 + minutes * MINUTE);
  const fine = health(web.identity.digest, { environment: 'production' });
  const good: Probe = { at: at(6), api: api.api.record, frontend: web.web.record, receipt: fine, receiptOf: { digest: fine.digest, at: at(6), versionRef: 'ref_version-two00001' }, window: { versionRef: 'ref_version-two00001', from: at(0), to: at(6), requests: 200, errors: 2, p95Ms: 800, oldClientRequests: 50, oldClientErrors: 1 } };
  const ask = (change: Partial<Probe>, w: Partial<Probe['window']> = {}, gate: 'traffic' | 'release' = 'release', now = 6): string => {
    const v = judge({ ...good, ...change, window: { ...good.window, ...w } }, { gate, versionRef: 'ref_version-two00001', api, web, environment: 'production', since: t0, now: t0 + now * MINUTE, limits: LIMITS });
    return `${v.state} ${v.code}`;
  };
  assert.equal(ask({}), 'pass HEALTHY');
  const early = (minutes: number): string => ask({ at: at(4), receiptOf: { digest: fine.digest, at: at(minutes), versionRef: 'ref_version-two00001' } }, { to: at(4) }, 'release', 4);
  assert.deepEqual([early(0), early(-0.5)], ['wait SOAKING', 'wait HEALTH_OF_ANOTHER_TIME'], 'a receipt from just before the change is not about it');
  const receipt = (change: Parameters<typeof health>[1], of = web.identity.digest): Partial<Probe> => { const r = health(of, { environment: 'production', ...change }); return { receipt: r, receiptOf: { digest: r.digest, at: at(6), versionRef: 'ref_version-two00001' } }; };
  const cases: [string, Partial<Probe>, Partial<Probe['window']>][] = [
    ['wait HEALTH_OF_ANOTHER_TIME', {}, { versionRef: 'ref_version-one00001' }], ['wait HEALTH_OF_ANOTHER_TIME', {}, { from: at(-1) }], ['wait HEALTH_OF_ANOTHER_TIME', { at: at(7) }, {}], ['wait HEALTH_OF_ANOTHER_TIME', { at: at(5) }, {}],
    ['wait HEALTH_OF_ANOTHER_TIME', {}, { from: 'yesterday' }], ['wait SOAKING', { at: at(4), receiptOf: { digest: fine.digest, at: at(4), versionRef: 'ref_version-two00001' } }, { to: at(4) }], ['wait TOO_FEW_REQUESTS', {}, { requests: 199, errors: 0 }], ['wait TOO_FEW_REQUESTS', {}, { requests: 10, errors: 9 }],
    ['wait HEALTH_MISSING', {}, { requests: -1 }], ['wait HEALTH_MISSING', {}, { errors: 201 }], ['wait HEALTH_MISSING', {}, { oldClientErrors: 51 }], ['wait HEALTH_MISSING', {}, { p95Ms: Number.NaN }],
    ['fail ERROR_RATE', {}, { errors: 3 }], ['fail TOO_SLOW', {}, { p95Ms: 801 }], ['fail OLD_CLIENTS_FAIL', {}, { oldClientErrors: 2 }],
    ['fail PAIR_INCOMPATIBLE', { api: record('api', commitOf(2), { apiContract: V2 }) }, {}], ['wait IDENTITY_NOT_SEEN', { api: record('api', commitOf(1)) }, {}], ['wait IDENTITY_NOT_SEEN', { frontend: record('frontend', commitOf(1)) }, {}],
    ['wait IDENTITY_NOT_SEEN', { api: record('api', commitOf(2), { artifactId: null }) }, {}],
    ['wait HEALTH_RECEIPT_INVALID', receipt({}, pack({ n: 1 }).identity.digest), {}], ['wait HEALTH_RECEIPT_INVALID', receipt({ environment: 'preview' }), {}], ['wait HEALTH_RECEIPT_INVALID', { receipt: { ...health(web.identity.digest, { environment: 'production' }), outcome: 'failed' } }, {}],
    ['wait HEALTH_RECEIPT_INVALID', { receipt: null }, {}], ['fail UNHEALTHY', receipt({ outcome: 'failed', code: 'SMOKE_STALE_BUNDLE' }), {}], ['fail UNHEALTHY', receipt({ releasePair: 'incompatible' }), {}],
    ['wait HEALTH_INCONCLUSIVE', receipt({ checks: { health: true, unauthorized: true, spa: true, buildId: true, asset: true, deepLink: true, hydration: 'not-run' } }), {}], ['wait HEALTH_INCONCLUSIVE', receipt({ releasePair: 'unknown' }), {}],
  ];
  for (const [want, change, window] of cases) assert.equal(ask(change, window), want, JSON.stringify([change, window]).slice(0, 200));
  // What waits too long has failed. What passed in time does not become late.
  for (const [want, change, window] of cases) if (want.startsWith('wait')) assert.match(ask(change, window, 'release', 30), /^fail HEALTH_OVERDUE$/);
  assert.equal(ask({ api: record('api', commitOf(1)), receipt: null }, {}, 'traffic'), 'pass HEALTHY', 'a share of the traffic is judged by its numbers');
  assert.equal(judge(null, { gate: 'release', versionRef: '', api, web, environment: 'production', since: t0, now: t0, limits: LIMITS }).code, 'HEALTH_MISSING');
});

test('a package must agree with its own receipt', () => {
  const p = pack({ n: 2 });
  assert.deepEqual(packageProblems(p, p.commit), []);
  assert.deepEqual(packageProblems(p, commitOf(1)), ['COMMIT', 'RECORD']);
  assert.deepEqual(packageProblems({ ...p, d1: NEXT }, p.commit), ['MIGRATIONS']);
  assert.deepEqual(packageProblems({ ...p, classes: [] }, p.commit), ['MIGRATIONS']);
  assert.deepEqual(packageProblems({ ...p, identity: { ...p.identity, commit: commitOf(1) } }, p.commit), ['IDENTITY']);
  assert.deepEqual(packageProblems({ ...p, web: { ...p.web, assets: ['/favicon.svg'] } }, p.commit), ['ASSETS']);
  assert.deepEqual(packageProblems({ ...p, api: { ...p.api, record: p.web.record } }, p.commit), ['RECORD']);
  assert.throws(() => rollbackReceipt({ ...p, d1: NEXT }, p), /history/);
});

test('coverage: a changed migration or a missing frontend is not covered', () => {
  const pair = (b: Build) => { const p = pack(b); return { api: p, web: p }; };
  assert.equal(rollbackCoverage(pair({ n: 2 }), pair({ n: 1 }), true), 'worker-only');
  assert.equal(rollbackCoverage(pair({ n: 2, contract: V2 }), pair({ n: 1 }), true), 'paired');
  assert.equal(rollbackCoverage(pair({ n: 2, contract: V2 }), pair({ n: 1 }), false), 'none');
  assert.equal(rollbackCoverage(pair({ n: 2, d1: NEXT }), pair({ n: 1 }), true), 'none');
  assert.equal(rollbackCoverage(pair({ n: 2, classes: [...DURABLE_OBJECTS, { tag: 'v3' }] }), pair({ n: 1 }), true), 'none');
  assert.equal(rollbackCoverage(pair({ n: 2, d1: [D1[1] as (typeof D1)[number], D1[0] as (typeof D1)[number]] }), pair({ n: 1 }), true), 'worker-only', 'the order of a list is not the history');
});

test('a denied call reaches nobody outside', async () => {
  const { w, c } = await ready();
  const a = await w.approved(c);
  const other = await w.planned({ action: 'deploy', kind: 'worker.deployment', targetRef: TARGETS.worker, value: { ...(c.packet.steps[1]?.value as Value) }, recoveryRef: null }, c);
  const model = w.world.approve(a.plan, { approvals: [{ principalRef: 'ref_person-reviewer01', principalKind: 'model', at: iso(w.clock.now()) }] });
  const self = w.world.approve(a.plan, { approvals: [{ principalRef: w.world.actorRef, principalKind: 'human', at: iso(w.clock.now()) }] });
  const second = w.world.approve(a.plan, { approvals: [{ principalRef: 'ref_person-reviewer09', principalKind: 'human', at: iso(w.clock.now()) }] });
  const said = w.confirmed.get(a.planRef);
  assert.ok(said);
  const before = w.lab.log.length;
  const denied = async (input: Record<string, unknown>, code: string): Promise<void> => {
    const r = await call(w, input, 'release.promote');
    assert.deepEqual([r.status, r.warnings], ['denied', [code]]);
    assert.equal(w.world.ledger.decisions.at(-1)?.code.toLowerCase().replaceAll('_', '-'), code, 'and it is written down');
  };
  await denied(w.input(c, a, { knownGoodRef: 'ref_good-another000001' }), 'other-known-good');
  await denied(w.input(c, other), 'plan-mismatch');
  await denied(w.input(c, { ...a, grantRef: 'ref_grant-none0000001' }), 'not-confirmed');
  await denied(w.input(c, { ...a, grantRef: model }), 'not-confirmed');
  await denied(w.input(c, { ...a, grantRef: self }), 'not-confirmed');
  await denied(w.input(c, { ...a, grantRef: second }), 'not-confirmed');
  for (const [change, code] of [[{ codes: [] }, 'risk-not-confirmed'], [{ codes: ['OPEN_TABS_LOSE_ASSETS', 'NO_WAY_BACK'] }, 'risk-not-confirmed'], [{ principalKind: 'model' }, 'not-confirmed'], [{ caseRef: 'ref_case-another000001' }, 'not-confirmed'], [{ at: iso(w.clock.now() + 1) }, 'not-confirmed'], [{ at: iso(w.clock.now() - 1) }, 'not-confirmed']] as const) {
    w.confirmed.set(a.planRef, { ...said, ...change as object });
    await denied(w.input(c, a), code);
  }
  w.confirmed.set(a.planRef, said);
  w.limitsNow = { ...LIMITS, revision: 'a'.repeat(64) };
  await denied(w.input(c, a), 'limits-changed');
  w.limitsNow = LIMITS;
  const [ref, k] = [...w.known][0] ?? assert.fail();
  w.known.set(ref, { ...k, expiresAt: iso(w.clock.now() + 1e12) });
  await denied(w.input(c, a), 'not-known-good');
  w.known.set(ref, k);
  await assert.rejects(workerRollback(w.input(c, a), w.ctx), { code: 'INVALID' });
  await assert.rejects(releasePromote({ ...w.input(c, a), force: true }, w.ctx), { code: 'INVALID' });
  w.world.ledger.failAt = { at: 'recordDecision', when: 'before', times: 9 };
  assert.equal((await call(w, w.input(c, other), 'release.promote')).status, 'unavailable');
  w.world.ledger.failAt = null;
  assert.equal(w.lab.log.length, before);
  w.cases.docs.clear();
  await denied(w.input(c, a), 'case-missing');
  assert.equal(w.lab.log.length, before);
});

test('the calls of one stage are known, few, and hold no secret', async () => {
  const { w, c } = await ready();
  const a = await w.approved(c);
  const from = w.lab.log.length;
  const r = await call(w, w.input(c, a), 'release.promote');
  const mine = w.lab.log.slice(from);
  const short = mine.map((l) => `${l.method} ${l.path.replace(/^\/accounts\/[^/]+\//, '').replace(/[0-9a-f]{8}-0000-4000-8000-0{9}\d{3}/, '{id}')}`);
  const [W, P] = ['workers/scripts/lab-api', 'pages/projects/lab-web'];
  assert.deepEqual(short, [
    `GET ${W}/deployments`, `GET ${W}/versions/{id}`, // the state that was approved
    `GET ${W}/deployments`, `GET ${W}/versions`, `GET ${W}/versions/{id}`, `GET ${P}`, `GET ${W}/versions`, `GET ${W}/versions/{id}`, // the case, asked again
    `GET ${W}/versions`, `GET ${W}/versions/{id}`, `POST ${W}/deployments`, `GET ${W}/deployments`, `GET ${W}/versions/{id}`, // the change and the look after it
    `GET ${W}/deployments`, `GET ${W}/versions/{id}`, `GET ${P}`, `GET ${W}/deployments`, `GET ${W}/versions/{id}`, // the case, and what the change replaced
  ]);
  assert.ok(mine.length <= 20);
  assert.deepEqual(mine.find((l) => l.method === 'POST')?.body?.['versions'], [{ version_id: w.version1, percentage: 90 }, { version_id: w.lab.versions[0]?.id, percentage: 10 }]);
  const texts = JSON.stringify([r, w.world.ledger.decisions, [...w.world.ledger.entries.values()], [...w.cases.docs.values()], [...w.known.values()]]);
  for (const secret of [SECRET, 'refused for', w.version1, 'd1-lab']) assert.ok(!texts.includes(secret), secret);
});

test('what stops a release', async () => {
  const cases: [string, (w: RecoveryWorld) => void, Build?][] = [
    ['MIGRATIONS_PENDING', () => undefined, { n: 2, d1: NEXT }], ['HISTORY_DIVERGED', () => undefined, { n: 2, d1: [{ name: '0001_first.sql', sha256: sha256('x') }, ...D1.slice(1)] }], ['HISTORY_DIVERGED', () => undefined, { n: 2, classes: [{ tag: 'v1' }, ...DURABLE_OBJECTS.slice(1)] }],
    ['DATABASE_AHEAD', (w) => { w.state = { d1: NEXT, classes: DURABLE_OBJECTS }; }], ['STATE_UNKNOWN', (w) => { w.state = null; }], ['PAIR_INCOMPATIBLE', () => undefined, { n: 2, webContract: V2 }],
    ['BINDING_INCOMPATIBLE', (w) => { w.lab.versions[0] = { ...(w.lab.versions[0] as RecoveryWorld['lab']['versions'][number]), bindings: PROVIDER_BINDINGS.slice(1) }; }],
    ['BINDING_GONE', (w) => { w.lab.versions[0] = { ...(w.lab.versions[0] as RecoveryWorld['lab']['versions'][number]), bindings: [...PROVIDER_BINDINGS, { name: 'X', type: 'r2_bucket', bucket_name: 'someone-else' }] }; }],
    ['VERSION_GONE', (w) => { w.lab.versions.shift(); }], ['VERSION_GONE', (w) => { w.lab.versions[0] = { ...(w.lab.versions[0] as RecoveryWorld['lab']['versions'][number]), by: 'x', note: 'made by hand', pkg: pack({ n: 3 }) }; }], ['SPLIT_TRAFFIC', (w) => { w.lab.setTraffic([{ version_id: w.version1, percentage: 60 }, { version_id: w.lab.versions[0]?.id ?? '', percentage: 40 }]); }],
    ['BASELINE_NOT_SERVING', (w) => { w.lab.setTraffic([{ version_id: w.lab.versions[0]?.id ?? '', percentage: 100 }]); }], ['BASELINE_NOT_SERVING', (w) => { w.deploySite(w.packages.get(commitOf(2)) as never); }],
    ['SERVING_UNKNOWN', (w) => { w.lab.setSite(w.lab.addSite(w.one, { note: 'made by hand' })); }], ['SERVING_UNKNOWN', (w) => { w.packages.delete(commitOf(1)); }],
    ['SECRET_CHANGED', (w) => { w.lab.addVersion(w.one, { by: 'secret' }); }],
  ];
  for (const [code, change, build] of cases) {
    const w = new RecoveryWorld();
    const good = await baseline(w);
    w.upload(build ?? { n: 2 });
    change(w);
    const c = await promote(w, 2, good);
    assert.equal(c.status, 'halted', code);
    assert.ok(c.packet.findings.some((f) => f.code === code && f.level === 'stop'), `${code}: ${codes(c)}`);
    assert.deepEqual([c.packet.steps, w.lab.writes], [[], []]);
    assert.equal((await again(w, c, 60)).status, 'halted');
  }
  const { w, good } = await ready();
  w.lab.setTraffic([{ version_id: w.lab.versions[0]?.id ?? '', percentage: 100 }]);
  w.deploySite(w.packages.get(commitOf(2)) as never);
  assert.ok(codes(await promote(w, 2, good)).includes('SAME_RELEASE'));
});

test('what stops a rollback', async () => {
  const cases: [string, (w: RecoveryWorld) => void][] = [
    ['FRONTEND_GONE', (w) => { w.lab.sites = w.lab.sites.filter((s) => s.id !== w.site1); }], ['FRONTEND_GONE', (w) => { w.lab.sites = w.lab.sites.map((s) => (s.id === w.site1 ? { ...s, status: 'failure' } : s)); }],
    ['FRONTEND_GONE', (w) => { w.lab.sites = w.lab.sites.map((s) => (s.id === w.site1 ? { ...s, environment: 'preview' } : s)); }], ['FRONTEND_OTHER_API', (w) => { w.lab.apiWorker = 'another-api'; }],
    ['VERSION_CHANGED', (w) => { w.lab.versions = w.lab.versions.map((v) => (v.id === w.version1 ? { ...v, runtime: { ...v.runtime, compatibility_date: '2026-01-01' } } : v)); }], ['SECRET_CHANGED', (w) => { w.lab.versions = w.lab.versions.map((v, i) => (i === 0 ? { ...v, by: 'secret' } : v)); }],
    ['CLASSES_AHEAD', (w) => { w.state = { d1: D1, classes: [...DURABLE_OBJECTS, { tag: 'v3' }] }; }], ['HISTORY_DIVERGED', (w) => { w.state = { d1: D1.slice(1), classes: DURABLE_OBJECTS }; }],
    ['BINDING_INCOMPATIBLE', (w) => { w.lab.versions = w.lab.versions.map((v) => (v.id === w.version1 ? v : { ...v, bindings: PROVIDER_BINDINGS.map((b) => (b['name'] === 'BUCKET' ? { ...b, bucket_name: 'lab-exports' } : b)) })); }],
  ];
  for (const [code, change] of cases) {
    const w = new RecoveryWorld();
    const good = await baseline(w);
    await release(w, { n: 2 }, good);
    const writes = w.lab.writes.length;
    change(w);
    const c = await rollback(w, good);
    assert.ok(c.status === 'halted' && c.packet.findings.some((f) => f.code === code && f.level === 'stop'), `${code}: ${c.status} ${codes(c)}`);
    assert.ok(c.needs.length > 0 && w.lab.writes.length === writes);
  }
});

test('contracts decide how much goes back, and in which order', async () => {
  const w = new RecoveryWorld();
  const good = await baseline(w);
  // Release 2 speaks another contract. It went out by other means, so all of it is there already.
  const { pkg, version } = w.upload({ n: 2, contract: V2 });
  w.lab.setTraffic([{ version_id: version, percentage: 100 }]);
  w.deploySite(pkg);
  const alone = await rollback(w, good, 'worker-only');
  assert.deepEqual([alone.status, alone.code, alone.needs], ['halted', 'PAIR_INCOMPATIBLE', ['ROLL_BACK_BOTH']]);
  const both = await rollback(w, good);
  assert.deepEqual([both.status, codes(both)], ['open', ['GAP_BETWEEN_SIDES', 'OPEN_TABS_BREAK', 'OPEN_TABS_LOSE_ASSETS']]);
  assert.deepEqual(both.packet.steps.map((s) => s.side), ['web', 'worker']);
  // Something that serves without a package can still go back, with a warning about its tabs.
  w.packages.delete(commitOf(2));
  const unknown = await rollback(w, good);
  assert.ok(unknown.status === 'halted' ? codes(unknown).includes('MIGRATION_DRIFT') : codes(unknown).includes('OPEN_TABS_BREAK'));
  // A store that was added since stays, unused.
  const v = new RecoveryWorld();
  const base = await baseline(v);
  v.lab.setTraffic([{ version_id: v.upload({ n: 2 }, { bindings: [...PROVIDER_BINDINGS, { name: 'EXPORTS', type: 'r2_bucket', bucket_name: 'lab-exports' }] }).version, percentage: 100 }]);
  assert.deepEqual(codes(await rollback(v, base)), ['DATA_UNUSED']);
});

test('a release of the frontend alone never touches the Worker', async () => {
  const w = new RecoveryWorld();
  const good = await baseline(w);
  const pkg = w.register({ n: 2 });
  let c = await promote(w, 1, good, 2);
  assert.deepEqual([c.status, c.packet.steps.map((s) => [s.side, s.by])], ['open', [['web', 'person']]]);
  const plan = await w.approved(c);
  assert.equal((await run(w, c).catch((e: { code: string }) => e.code)), 'INVALID', 'no tool deploys a frontend');
  assert.equal(plan.plan.operation?.id, 'release.promote/pages');
  c = await again(w, c, 1);
  assert.equal(c.code, 'PERSON_NEXT');
  w.deploySite(pkg);
  c = await again(w, await again(w, c), 6);
  assert.deepEqual([c.status, c.receipt?.knownGood.commits, w.lab.writes], ['verified', { api: commitOf(1), web: commitOf(2) }, []]);
});

test('a frontend that comes too early, or by another hand, ends the case', async () => {
  const { w, c } = await ready();
  await run(w, c);
  w.deploySite(w.packages.get(commitOf(2)) as never);
  assert.deepEqual([(await again(w, c, 6)).code, (await again(w, c, 1)).code], ['UNEXPECTED_STATE', 'OTHER_RELEASE']);
  const v = await ready();
  v.w.lab.setTraffic([{ version_id: v.w.version1, percentage: 90 }, { version_id: v.w.lab.versions[0]?.id ?? '', percentage: 10 }]);
  const d = await again(v.w, v.c);
  assert.deepEqual([d.status, d.code], ['failed', 'OTHER_HAND'], 'the right state without an approval');
});

test('everything is read again before the end', async () => {
  for (const [code, change] of [
    ['MIGRATION_DRIFT', (w) => { w.state = { d1: D1.slice(1), classes: DURABLE_OBJECTS }; }], ['ASSETS_MISSING', (w) => { w.missing.add('/assets/index-1.js'); }], ['OTHER_RELEASE', (w) => { w.lab.apiWorker = 'another-api'; }],
    ['PACKAGE_CHANGED', (w) => { w.register({ n: 1, d1: NEXT }); }],
  ] as [string, (w: RecoveryWorld) => void][]) {
    const w = new RecoveryWorld();
    const c = await openCase({ purpose: 'verify', workerTarget: TARGETS.worker }, w.ctx);
    change(w);
    await again(w, c, 6);
    const end = await again(w, c, 1);
    assert.deepEqual([end.status, end.code, end.receipt, w.known.size], ['failed', code, null, 0]);
  }
});

test('the guard looks again once the target is reserved', async () => {
  for (const [change, code] of [
    [(w) => { w.state = { d1: NEXT, classes: DURABLE_OBJECTS }; }, 'DATABASE_AHEAD'], [(w) => { w.lab.addVersion(w.one, { by: 'secret' }); }, 'SECRET_CHANGED'], [(w) => { w.missing.add('/favicon.svg'); w.deploySite(w.one); }, null],
    [(w) => { w.deploySite(w.packages.get(commitOf(2)) as never); }, 'OTHER_RELEASE'], [(w) => { const c = [...w.cases.docs.values()].find((x) => x.status === 'open') as RecoveryCase; w.cases.docs.set(c.ref, { ...c, status: 'failed' }); }, 'CASE_CHANGED'],
  ] as [(w: RecoveryWorld) => void, string | null][]) {
    const { w, c } = await ready();
    const a = await w.approved(c);
    // The first read of the executor happens after the reservation.
    const read = w.ctx.adapter.read.bind(w.ctx.adapter);
    let once = true;
    const ctx = { ...w.ctx, observer: { read: async (...q: Parameters<typeof read>) => { if (once) { once = false; change(w); } return read(...q); } } };
    const r = await releasePromote(w.input(c, a), ctx);
    const entry = await w.world.ledger.find(a.planRef);
    if (code === null) { assert.equal(w.lab.writes.length, 1); continue; }
    assert.deepEqual([entry?.state, entry?.code, w.lab.writes], ['failed', code, []], JSON.stringify(r));
  }
});

test('one of two callers wins, and a crash between the parts loses nothing', async () => {
  const { w, c } = await ready();
  const [a, b] = [await w.approved(c), await w.approved(c)];
  await Promise.all([releasePromote(w.input(c, a), w.ctx), releasePromote(w.input(c, b), w.ctx)]);
  assert.ok(w.lab.writes.length <= 1);
  for (const when of ['before', 'after'] as const) for (let skip = 0; skip < 3; skip++) {
    const x = await ready();
    const p = await x.w.approved(x.c);
    x.w.cases.fail = { when, skip, times: 1 };
    await releasePromote(x.w.input(x.c, p), x.w.ctx);
    x.w.cases.fail = null;
    await releasePromote(x.w.input(x.c, p), x.w.ctx);
    const d = await again(x.w, x.c, 1);
    // When the last save before the write fails, nothing is sent.
    const sent = skip === 1 ? 0 : 1;
    assert.deepEqual([d.status, d.done, x.w.lab.writes.length, x.w.lab.effects.length, d.entries.length], ['open', sent, sent, sent, 1], `${when} ${skip}`);
  }
});

test('a late landing belongs to the case that sent it', async () => {
  const { w, c } = await ready();
  w.lab.faults.push({ on: 'traffic', fault: 'late', delayMs: 10 * MINUTE });
  await run(w, c);
  let d = await again(w, c, 3);
  assert.deepEqual([d.code, d.done], ['OUTCOME_UNKNOWN', 0]);
  d = await again(w, d, 8);
  assert.deepEqual([d.status, d.code, d.done], ['open', 'CHECKING', 1]);
});

test('three failures end a step', async () => {
  const { w, c } = await ready();
  let d = c;
  for (let i = 0; i < 3; i++) { w.lab.faults.push({ on: 'traffic', fault: { status: 400 } }); assert.equal((await run(w, d)).status, 'failed'); d = await again(w, d, 1); }
  assert.deepEqual([d.status, d.code, d.tries.length, w.lab.effects], ['failed', 'TOO_MANY_TRIES', 3, []]);
});

test('a slow or unreadable provider is an open question, not an answer', async () => {
  const { w, c } = await ready();
  w.lab.faults.push({ on: 'traffic', fault: 'delayed', delayMs: 2 * MINUTE });
  assert.equal((await run(w, c)).status, 'pending');
  assert.equal((await again(w, c)).code, 'CHANGE_OPEN');
  assert.equal((await again(w, c, 3)).done, 1);
  w.lab.faults.push({ on: 'read', fault: { status: 500 } });
  assert.equal((await again(w, c)).code, 'UNREADABLE');
  await assert.rejects(rollback({ ...w, incident: () => w.incident(), ctx: { ...w.ctx, adapter: { traffic: async () => { throw new Error(SECRET); } } } } as never, c.packet.knownGoodRef as string), (e: { code: string; message: string }) => e.code === 'UNREADABLE' && !e.message.includes(SECRET));
});

test('an old answer after the change is not another release, for a while', async () => {
  const { w, c } = await ready();
  const a = await w.approved(c);
  const real = w.lab.traffic;
  await releasePromote(w.input(c, a), { ...w.ctx, cases: { ...w.ctx.cases, get: w.cases.get.bind(w.cases), open: w.cases.open.bind(w.cases), save: w.cases.save.bind(w.cases), byPlan: async () => null } });
  w.lab.setTraffic(real);
  assert.deepEqual([(await again(w, c, 1)).code, (await again(w, c, 31)).code], ['CHANGE_NOT_SEEN', 'OTHER_RELEASE']);
});

test('recovery time is measured, and a late recovery says so', async () => {
  const w = new RecoveryWorld();
  const good = await baseline(w);
  w.upload({ n: 2 });
  await run(w, await promote(w, 2, good));
  const incident = w.incident();
  w.clock.advance(40 * MINUTE);
  const c = await rollback(w, good, 'paired', incident);
  const a = await w.approved(c);
  await call(w, w.input(c, a), 'worker.rollback');
  w.clock.advance(5 * MINUTE);
  const r = await call(w, w.input(c, a), 'worker.rollback');
  assert.deepEqual([r.status, r.warnings], ['ok', ['recovered-late']]);
  const end = await look(c.ref, w.ctx);
  assert.deepEqual(end.receipt?.recovery, { startedAt: incident.startedAt, tookMs: 45 * MINUTE, limitMs: 30 * MINUTE, inTime: false });
  assert.deepEqual(r.evidenceRefs.map((x) => x.split('-')[0]), ['ref_entry', 'ref_receipt', 'ref_identity', 'ref_health', 'ref_rollback']);
  assert.equal(end.receipt?.productEvidence.length, 4);
});

test('who opens a case must say what is needed for it', async () => {
  const w = new RecoveryWorld();
  const good = await baseline(w);
  const open = (q: Partial<OpenInput>): Promise<RecoveryCase> => openCase({ workerTarget: TARGETS.worker, purpose: 'verify', ...q }, w.ctx);
  const candidate = { api: commitOf(2), web: commitOf(2) };
  const from = w.lab.log.length;
  for (const [q, code] of [
    [{ purpose: 'promote', candidate }, 'INPUT_INVALID'], [{ purpose: 'promote', knownGoodRef: good }, 'INPUT_INVALID'], [{ purpose: 'verify', knownGoodRef: good }, 'INPUT_INVALID'], [{ purpose: 'verify', scope: 'paired' }, 'INPUT_INVALID'], [{ purpose: 'other' as never }, 'INPUT_INVALID'],
    [{ purpose: 'promote', candidate: { ...candidate, web: 'main' }, knownGoodRef: good }, 'INPUT_INVALID'], [{ purpose: 'rollback', knownGoodRef: good }, 'INCIDENT_MISSING'], [{ purpose: 'verify', incident: w.incident() }, 'INCIDENT_MISSING'],
    [{ purpose: 'rollback', knownGoodRef: good, incident: { ref: 'x', startedAt: iso(0) } }, 'INPUT_INVALID'], [{ purpose: 'rollback', knownGoodRef: good, incident: { ...w.incident(), startedAt: iso(w.clock.now() + 1) } }, 'INPUT_INVALID'], [{ purpose: 'rollback', knownGoodRef: good, incident: w.incident(), scope: 'all' as never }, 'INPUT_INVALID'],
    [{ purpose: 'rollback', knownGoodRef: 'ref_good-000000000001', incident: w.incident() }, 'NOT_KNOWN_GOOD'], [{ workerTarget: 'ref_somebody-else-0001' }, 'TARGET_UNKNOWN'], [{ workerTarget: TARGETS.web }, 'TARGET_UNKNOWN'],
  ] as [Partial<OpenInput>, string][]) await assert.rejects(open(q), { code }, JSON.stringify(q));
  for (const l of [null, { ...LIMITS, stages: [10] }, { ...LIMITS, stages: [50, 10, 100] }, { ...LIMITS, healthMs: LIMITS.soakMs }, { ...LIMITS, minRequests: 0 }]) { w.limitsNow = l; await assert.rejects(open({}), { code: 'LIMITS_MISSING' }); }
  assert.equal(w.lab.log.length, from, 'and nothing was read for it');
  w.limitsNow = LIMITS;
  await assert.rejects(open({ purpose: 'promote', candidate, knownGoodRef: good }), { code: 'PACKAGE_UNKNOWN' });
  await assert.rejects(look('ref_case-000000000001', w.ctx), { code: 'CASE_UNKNOWN' });
  const c = await open({});
  w.cases.docs.set(c.ref, { ...c, packet: { ...c.packet, limits: { ...LIMITS, minRequests: 1 } } });
  await assert.rejects(look(c.ref, w.ctx), { code: 'CASE_UNKNOWN' }, 'a case that was edited');
});

test('evidence of a known release cannot be made up', async () => {
  const w = new RecoveryWorld();
  const good = await baseline(w);
  const store = { get: async (ref: string) => w.known.get(ref) ?? null };
  const e = releaseEvidence(store, w.world.evidence);
  assert.deepEqual([(await e.get(`${good}-worker`))?.subjectRef, (await e.get(`${good}-web`))?.subjectRef], [TARGETS.worker, TARGETS.web]);
  assert.equal(await e.get(`${good}-other`), null);
  w.known.set(good, { ...w.known.get(good) as KnownGood, versionRef: refFor('version', 1) });
  assert.equal(await e.get(`${good}-worker`), null);
  const other = w.world.addEvidence('backup', TARGETS.worker);
  assert.equal((await e.get(other))?.kind, 'backup');
});

test('a write leaves only for a simulator', async () => {
  const w = new RecoveryWorld({ n: 1 }, 'read-only');
  const good = await baseline(w);
  w.upload({ n: 2 });
  const r = await run(w, await promote(w, 2, good));
  assert.deepEqual([r.status, w.lab.writes], ['failed', []]);
});

test('the catalogue asks a person for each of these calls', async () => {
  const at = new URL('../../../../contracts/cloudflare/changes/recovery/reviewed.v1.json', import.meta.url);
  const catalog = compileCatalog(await loadFragments(), existsSync(at) ? { reviewed: loadReviewed() } : { ungated: true });
  const mine = catalog.operations.filter((o) => ['release.promote', 'worker.rollback'].includes(o.tool));
  assert.deepEqual(mine.map((o) => [`${o.tool}/${o.variant}`, ...Object.values(o.risk)]).sort(), ['release.promote/pages-rollback', 'release.promote/traffic', 'worker.rollback/default'].map((x) => [x, 'H', 'H', 'H']));
});

test('real cases and receipts fit the published schemas', async () => {
  const w = new RecoveryWorld();
  const good = await baseline(w);
  await release(w, { n: 2 }, good);
  let back = await rollback(w, good);
  await run(w, back);
  back = await again(w, back);
  await run(w, back);
  await again(w, back, 6);
  w.state = { d1: NEXT, classes: DURABLE_OBJECTS };
  await rollback(w, good);
  const all = [...w.cases.docs.values()];
  assert.deepEqual(all.map((c) => c.status), ['verified', 'verified', 'verified', 'halted']);
  for (const c of all) { assertValid(CASE_SCHEMA, c); if (c.receipt) assertValid(RECOVERY_RECEIPT_SCHEMA, c.receipt); }
  for (const k of w.known.values()) assertValid(KNOWN_GOOD_SCHEMA, k);
  for (const k of w.confirmed.values()) assertValid(CONFIRMATION_SCHEMA, k);
  assert.throws(() => assertValid(CASE_SCHEMA, { ...all[0], note: 'x' }));
});

test('the published contracts are the ones this code writes', () => {
  const dir = new URL('../../../../contracts/cloudflare/changes/recovery/', import.meta.url);
  const all = contracts();
  for (const [name, body] of Object.entries(all)) assert.equal(readFileSync(new URL(name, dir), 'utf8'), body, `${name}: run emit-contracts.ts`);
  assert.deepEqual(readdirSync(dir).filter((f) => f !== 'reviewed.v1.json').sort(), Object.keys(all).sort());
});
