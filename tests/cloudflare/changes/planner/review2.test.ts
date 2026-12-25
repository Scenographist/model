// One test for each finding of the second independent review.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { digestJson } from '../../../../src/core/digest.ts';
import { diffDigest, execute, observe, planChange, planProblems, riskOf, changesOf, seal, stateDigest, valueProblems, changeIdentity, iso, type ChangePlan, type Value } from '../../../../src/cloudflare/changes/planner/index.ts';
import { World } from '../../../../src/cloudflare/changes/planner/testing.ts';

const QUEUE = 'ref_queue-main0000001';
const queue = (delay: number): Value => ({ name: 'jobs', deliveryDelaySeconds: delay, messageRetentionSeconds: 345_600 });
const world = (): World => { const w = new World(); w.cloud.put({ ref: QUEUE, kind: 'queue', alias: 'jobs', value: queue(0) }); return w; };
const planned = async (w: World, delay = 5): Promise<ChangePlan> => planChange(await w.ask('configure', QUEUE, queue(delay)), w);
/** Changes a plan and gives it matching digests, as someone with this code could. */
const forge = (p: ChangePlan, change: Partial<ChangePlan>): ChangePlan => { const { ref: _r, digest: _d, ...body } = { ...p, ...change }; const b = { ...body, diffDigest: diffDigest(body.diff) }; return seal({ ...b, changeDigest: changeIdentity(b) }); };

test('1. an accepted write is never called "not applied", however long it takes to show', async () => {
  const DB = 'ref_database-new00001';
  const w = new World();
  w.cloud.put({ ref: DB, kind: 'd1.database', alias: 'app-dev-db', value: null });
  const make = async (): Promise<ChangePlan> => planChange(await w.ask('create', DB, { name: 'app-dev-db' }), w);
  const plan = await make();
  w.cloud.faults.push({ fault: 'delayed', delayMs: 120_000 });
  const r = await execute(w.request(plan, w.approve(plan)), w);
  assert.equal(r.code, 'PROPAGATING');
  w.clock.advance(96_000);
  assert.deepEqual([(await observe(r.entryRef ?? '', plan, w)).status, (await observe(r.entryRef ?? '', plan, w)).code], ['unknown', 'ACCEPTED_NOT_SEEN']);
  const second = await make();
  assert.equal((await execute(w.request(second, w.approve(second)), w)).code, 'TARGET_BUSY');
  assert.equal(w.cloud.writes.length, 1);
  w.clock.advance(60_000);
  assert.equal((await observe(r.entryRef ?? '', plan, w)).code, 'APPLIED');
});

test('1. nor when the first look after it failed', async () => {
  const w = world();
  const plan = await planned(w);
  w.cloud.faults.push({ fault: 'delayed', delayMs: 10 * 60_000 });
  w.cloud.onWrite = () => { w.cloud.inaccessible.add(QUEUE); };
  const r = await execute(w.request(plan, w.approve(plan)), w);
  assert.deepEqual([r.status, r.code], ['unknown', 'ACCEPTED_UNREADABLE']);
  w.cloud.inaccessible.clear();
  w.clock.advance(300_000);
  assert.equal((await observe(r.entryRef ?? '', plan, w)).code, 'ACCEPTED_NOT_SEEN');
});

test('2. everything that allowed the change is asked again right before it is sent', async () => {
  const cases: [string, (w: World, plan: ChangePlan) => void][] = [
    ['COST_CHANGED', (w) => { w.priceBook = { ...w.priceBook, revision: digestJson('prices 2') }; }],
    ['OWNER_CONFLICT', (w) => { w.projections.push(w.projection({ ref: QUEUE, kind: 'queue', manager: 'terraform', environment: 'development' })); }],
    ['DESIRED_CHANGED', (w, p) => { w.desiredDocs.set(p.desiredRef, { ...w.desiredDocs.get(p.desiredRef) as object, value: queue(9) }); }],
    ['OPERATION_CHANGED', (w) => { w.blocked.add('state.configure/queue'); }],
    ['POLICY_CHANGED', (w) => { w.policyNow = { ...w.policyNow, revision: digestJson('policy 2') }; }],
    ['GRANT_MISSING', (w) => { w.grants.clear(); }],
  ];
  for (const [code, change] of cases) {
    const w = world();
    const plan = await planned(w);
    const grant = w.approve(plan);
    w.cloud.onRead = () => { change(w, plan); };
    const r = await execute(w.request(plan, grant), w);
    assert.ok(r.code === code || (code === 'OWNER_CONFLICT' && r.code.startsWith('OWNER')), `${code}: ${r.code}`);
    assert.deepEqual([r.status, w.cloud.writes.length, w.ledger.decisions.at(-1)?.outcome], ['failed', 0, 'denied']);
  }
  const w = world();
  w.policyNow = { ...w.policyNow, destructive: true };
  const proof = w.addEvidence('restore-test', QUEUE);
  const plan = await planChange(await w.ask('delete', QUEUE, null, { recoveryRef: proof }), w);
  const grant = w.approve(plan);
  w.cloud.onRead = () => { w.evidenceDocs.clear(); };
  assert.equal((await execute(w.request(plan, grant), w)).code, 'RECOVERY_UNVERIFIED');
});

test('3. a source that never answers ends in an audited refusal, within one limit', async () => {
  const never = (): Promise<never> => new Promise(() => { /* no answer */ });
  for (const name of ['policy', 'prices', 'ownership', 'approvals', 'desired'] as const) {
    const w = world();
    const plan = await planned(w);
    const grant = w.approve(plan);
    const ports = { ...w, [name]: { current: never, claims: never, get: never } } as unknown as World;
    const started = w.clock.now();
    const running = execute(w.request(plan, grant, { deadlineMs: 1_000 }), ports);
    for (let i = 0; i < 50; i++) await Promise.resolve();
    w.clock.advance(1_000);
    const r = await running;
    assert.deepEqual([r.status, r.code, w.clock.now() - started, w.ledger.decisions.length, w.cloud.writes.length], ['denied', 'SOURCE_UNAVAILABLE', 1_000, 1, 0], name);
  }
  // Slow steps share the limit. Each one alone would fit.
  const w = world();
  const plan = await planned(w);
  const grant = w.approve(plan);
  const slow = { current: async () => { w.clock.advance(600); return w.policyNow; } };
  const started = w.clock.now();
  const r = await execute(w.request(plan, grant, { deadlineMs: 1_000 }), { ...w, policy: slow } as unknown as World);
  assert.equal(w.cloud.writes.length, 0, r.code);
  assert.ok(w.clock.now() - started <= 1_200);
});

test('4. a contradictory answer does not prove a deletion', async () => {
  const w = world();
  w.policyNow = { ...w.policyNow, destructive: true };
  const plan = await planChange(await w.ask('delete', QUEUE, null, { recoveryRef: w.addEvidence('restore-test', QUEUE) }), w);
  const grant = w.approve(plan);
  w.cloud.faults.push({ fault: 'lost-request' });
  const read = w.cloud.read.bind(w.cloud);
  w.cloud.read = async (ref) => { const s = await read(ref); return w.cloud.writes.length ? { ...s, state: 'present', value: null } : s; };
  assert.deepEqual([(await execute(w.request(plan, grant), w)).status], ['unknown']);
});

test('5. a plan made by hand cannot do what the planner refuses', async () => {
  const w = world();
  const plan = await planned(w);
  const run = async (p: ChangePlan): Promise<string> => { const r = await execute(w.request(p, w.approve(p)), w); return r.code; };
  assert.equal(await run(forge(plan, { expiry: iso(w.clock.now() + 24 * 3_600_000) })), 'PLAN_INVALID');
  const { entries } = w.priceBook;
  w.priceBook = { ...w.priceBook, entries: [] };
  assert.equal(await run(forge(plan, { estimatedCost: { status: 'unknown', reason: 'NO_PRICE' } })), 'COST_UNKNOWN');
  w.priceBook = { ...w.priceBook, entries };
  const other = { name: 'other', deliveryDelaySeconds: 0, messageRetentionSeconds: 345_600 };
  const renamed = forge(plan, { desiredRef: w.want('queue', other), afterDigest: stateDigest('queue', other), diff: changesOf('queue', queue(0), other) });
  assert.ok(planProblems(renamed).includes('REPLACEMENT'));
  assert.equal(await run(renamed), 'PLAN_INVALID');
  // The default of an omitted field is a removal that somebody has to ask for.
  w.cloud.put({ ref: QUEUE, kind: 'queue', alias: 'jobs', value: queue(7) });
  const from = await planned(w, 0);
  const omitted = forge(from, { desiredRef: w.want('queue', { name: 'jobs', messageRetentionSeconds: 345_600 }) });
  assert.equal(await run(omitted), 'OMITTED_FIELD');
  assert.equal(w.cloud.writes.length, 0);
});

test('7. a WAF rule that loses a condition is a removal', () => {
  const rule = (hosts: string[]): Value => ({ zoneRef: 'ref_zone-main0000010', rulesetRef: 'ref_ruleset-main0010', action: 'block', enabled: true, position: 1, match: 'any', conditions: hosts.map((h) => ({ field: 'http.host', operator: 'in', values: [h] })) });
  const why = (a: Value, b: Value): readonly string[] => riskOf({ kind: 'waf.rule', action: 'update', environment: 'development', isolated: true, changes: changesOf('waf.rule', a, b) }).reasons;
  assert.ok(why(rule(['a.test', 'b.test']), rule(['a.test'])).includes('REMOVAL'));
  assert.ok(!why(rule(['a.test']), rule(['a.test', 'b.test'])).includes('REMOVAL'));
});

test('8. an IPv4 address has one spelling', () => {
  const record = (content: string): Value => ({ zoneRef: 'ref_zone-main0000010', name: 'www.example.test', type: 'A', content, proxied: true });
  assert.deepEqual(valueProblems('dns.record', record('1.2.3.4')), []);
  for (const bad of ['01.2.3.4', '1.2.3.04', '1.2.3.256', '1.2.3']) assert.ok(valueProblems('dns.record', record(bad)).length, bad);
});
