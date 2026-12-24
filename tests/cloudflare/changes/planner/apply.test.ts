import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ManualClock } from '../../../../src/core/clock.ts';
import { sha256 } from '../../../../src/core/digest.ts';
import { validate } from '../../../../src/core/json-schema.ts';
import { Refusal } from '../../../../src/core/refusal.ts';
import { compileCatalog, FRAGMENT_SCHEMA } from '../../../../src/cloudflare/architecture/catalog/index.ts';
import { applySpec, applyTool, catalogueOf, iso, planChange, Refused, Wire, type ApiAnswer, type ApiRequest, type ApplyContext, type DispatchRequest } from '../../../../src/cloudflare/changes/planner/index.ts';
import { World, type Fault } from '../../../../src/cloudflare/changes/planner/testing.ts';

const QUEUE = 'ref_queue-main0000001';
const evidence = { kind: 'synthetic', source: 'test', readOn: '2026-12-24', sha256: sha256('test') } as const;
const spec = applySpec({ kind: 'queue', action: 'configure', discriminator: 'resource', description: 'Change one queue.', template: { settings: '{desired}' }, params: { account_id: 'account.id', queue_id: 'target.id' }, evidence });

function setup(): { w: World; ctx: ApplyContext; ask: (change?: Record<string, unknown>) => Promise<Record<string, unknown>> } {
  const w = new World();
  w.cloud.put({ ref: QUEUE, kind: 'queue', alias: 'app-dev-jobs', value: { name: 'app-dev-jobs' } });
  const ctx = w as unknown as ApplyContext;
  const ask = async (change = {}) => {
    const plan = await planChange(await w.ask('configure', QUEUE, { name: 'app-dev-jobs', deliveryDelaySeconds: 5, messageRetentionSeconds: 345_600 }), w);
    await w.plans.put(plan);
    return { v: 1, requestId: '00000000-0000-4000-8000-000000000001', target: QUEUE, resource: 'queue', planRef: plan.ref, grantRef: w.approve(plan), ...change };
  };
  return { w, ctx, ask };
}

test('a write tool gives every outcome in the form of the catalogue', async () => {
  const cases: [Fault | null, string, string[]][] = [[null, 'ok', []], ['reject', 'failed', ['provider-rejected']], ['not-sent', 'failed', ['not-sent']], ['lost-request', 'unknown', ['no-ack']], ['lost-answer', 'ok', []], ['delayed', 'pending', ['propagating']]];
  for (const [fault, status, warnings] of cases) {
    const { w, ctx, ask } = setup();
    if (fault) w.cloud.faults.push({ fault });
    const r = await applyTool('state.configure', [spec], await ask(), ctx);
    assert.deepEqual([r.status, r.warnings], [status, warnings], String(fault));
    assert.deepEqual(validate(spec.outputSchema, r).errors, []);
  }
});

test('a plan for another operation or target, or an unknown one, is denied, audited and sends nothing', async () => {
  const { w, ctx, ask } = setup();
  for (const [change, warning] of [[{ target: 'ref_queue-other000001' }, 'plan-mismatch'], [{ planRef: 'ref_plan-of-nobody-01' }, 'plan-unknown'], [{ grantRef: 'ref_grant-of-nobody-1' }, 'grant-missing']] as const) {
    const before = w.ledger.decisions.length;
    const r = await applyTool('state.configure', [spec], await ask(change), ctx);
    assert.deepEqual([r.status, r.warnings, w.ledger.decisions.length - before], ['denied', [warning], 1]);
    assert.deepEqual(validate(spec.outputSchema, r).errors, []);
  }
  for (const bad of [null, await ask({ resource: 'd1' }), await ask({ url: 'https://evil.test' })]) await assert.rejects(applyTool('state.configure', [spec], bad, ctx), (e) => e instanceof Refusal && e.code === 'INVALID' && !e.message.includes('evil'));
  const guarded = await applyTool('state.configure', [spec], await ask(), ctx, () => async () => 'NOT_NOW');
  assert.deepEqual([guarded.status, guarded.warnings], ['failed', ['not-now']]);
  assert.deepEqual(w.ledger.decisions.slice(-2).map((d) => [d.outcome, d.code]), [['allowed', 'ALLOWED'], ['denied', 'NOT_NOW']], 'a late refusal is audited too');
  w.ledger.failAt = { at: 'recordDecision', when: 'before', times: 9 };
  for (const change of [{}, { planRef: 'ref_plan-of-nobody-01' }]) {
    const lost = await applyTool('state.configure', [spec], await ask(change), ctx);
    assert.deepEqual([lost.status, lost.warnings.at(-1), validate(spec.outputSchema, lost).errors], ['unavailable', 'audit-unavailable', []]);
  }
  assert.equal(w.cloud.writes.length, 0);
});

test('an early objection makes no call, and the same request again only looks', async () => {
  const { w, ctx, ask } = setup();
  const denied = await applyTool('state.configure', [spec], await ask(), ctx, () => null, async () => 'NOT_REVIEWED');
  assert.deepEqual([denied.status, denied.warnings, w.cloud.reads.length, w.ledger.decisions.at(-1)?.code], ['denied', ['not-reviewed'], 0, 'NOT_REVIEWED']);
  const broken = await applyTool('state.configure', [spec], await ask(), ctx, () => null, async () => { throw new Error('x'); });
  assert.deepEqual([broken.status, w.cloud.reads.length], ['denied', 0]);
  w.cloud.faults.push({ fault: 'delayed', delayMs: 20_000 });
  const q = await ask();
  assert.equal((await applyTool('state.configure', [spec], q, ctx)).status, 'pending');
  assert.equal((await applyTool('state.configure', [spec], q, ctx)).status, 'pending');
  w.clock.advance(20_000);
  assert.deepEqual([(await applyTool('state.configure', [spec], q, ctx)).status, w.cloud.writes.length], ['ok', 1]);
});

test('the outcome of a used plan can be asked for after it expired, and only that', async () => {
  for (const [fault, late, status] of [['delayed', true, 'ok'], ['lost-request', false, 'failed'], ['lost-answer', false, 'ok'], ['reject', false, 'failed']] as const) {
    const { w, ctx, ask } = setup();
    w.cloud.faults.push({ fault, ...(late ? { delayMs: 20_000 } : {}) });
    const q = await ask();
    await applyTool('state.configure', [spec], q, ctx);
    w.clock.advance(3_600_000);
    // Nothing is checked again that only matters for a new write.
    const r = await applyTool('state.configure', [spec], q, ctx, () => null, async () => 'NOT_REVIEWED');
    assert.deepEqual([r.status, w.cloud.writes.length, w.ledger.decisions.at(-1)?.code, r.auditId], [status, 1, 'LOOKED', r.auditId], fault);
    assert.deepEqual(validate(spec.outputSchema, r).errors, []);
    const reads = w.cloud.reads.length;
    assert.equal((await applyTool('state.configure', [spec], q, ctx)).status, status);
    assert.equal(w.cloud.reads.length, reads, 'a closed outcome needs no read');
    w.ledger.failAt = { at: 'recordDecision', when: 'before', times: 9 };
    assert.equal((await applyTool('state.configure', [spec], q, ctx)).status, 'unavailable');
    w.ledger.failAt = null;
    assert.equal((await applyTool('state.configure', [spec], q, { ...ctx, projectRef: 'ref_project-other-0001' })).status, 'denied', 'another project learns nothing');
    assert.equal(w.cloud.writes.length, 1);
  }
  const { w, ctx, ask } = setup();
  const q = await ask();
  w.clock.advance(3_600_000);
  assert.deepEqual((await applyTool('state.configure', [spec], q, ctx)).warnings, ['plan-expired'], 'a plan that was never used stays expired');
});

test('the catalogue takes the entry as the planner\'s own operation', () => {
  const known = catalogueOf(compileCatalog([{ schema: FRAGMENT_SCHEMA, domain: 'test', issue: 97, seed: false, extends: [], operations: [spec] }], { ungated: true }));
  assert.deepEqual([known.operation('state.configure/queue', 'development')?.active, known.operation('state.configure/queue', 'development')?.riskFloor], [true, 'D']);
  assert.equal(known.operation('state.configure/queue', 'production')?.riskFloor, 'H');
  assert.throws(() => applySpec({ kind: 'd1.migrations', action: 'update', discriminator: 'resource', description: 'x', template: null, params: {}, evidence }), /no such operation/);
});

test('the wire tells refused, accepted and unknown apart, and sends no more than it says', async () => {
  const clock = new ManualClock();
  const sent: ApiRequest[] = [];
  let answers: ApiAnswer[] = [];
  const answer = (status: number, body: unknown): ApiAnswer => ({ status, headers: {}, body: typeof body === 'string' ? body : JSON.stringify(body) });
  const ok = (result: unknown): ApiAnswer => answer(200, { success: true, result });
  const wire = new Wire({
    clock, requestId: 'r', credentials: { resolve: (ref) => (ref === 'none' ? null : { ref: ref === 'other' ? 'swapped' : ref, secret: 's' }) },
    transport: { send: async (r) => { sent.push(r); const a = answers.shift(); if (!a) { queueMicrotask(() => clock.advance(5_000)); return new Promise(() => { /* no answer */ }); } return a; } },
  });
  const q = (notAfter = iso(clock.now() + 1_000)): DispatchRequest => ({ operationId: 'x/y', targetRef: QUEUE, environment: 'development', value: null, afterDigest: '', idempotencyDigest: 'k', deadlineMs: 1, notAfter });
  const put = async (credentialRef = 'c') => ({ method: 'PUT' as const, path: '/x', credentialRef });
  answers = [ok({ id: 1 })];
  assert.equal((await wire.write(q(), put)).kind, 'accepted');
  for (const status of [400, 401, 403, 404, 409, 422, 429]) { answers = [answer(status, '')]; assert.equal((await wire.write(q(), put)).kind, 'rejected'); }
  for (const a of [answer(500, ''), answer(302, ''), answer(408, ''), answer(200, 'garbage'), answer(200, { success: false }), null]) { answers = a ? [a] : []; await assert.rejects(wire.write(q(), put)); }
  answers = [ok({})];
  await assert.rejects(wire.write(q(), put, async () => { throw new Error('the receipt was not stored'); }), 'an answer that was not kept is not known');
  let count = sent.length;
  assert.deepEqual([await wire.write(q(iso(clock.now())), put), await wire.write(q(), async () => { throw new Error('no'); })], [{ kind: 'not-sent', code: 'TOO_LATE' }, { kind: 'not-sent', code: 'NOT_PREPARED' }]);
  assert.equal(sent.length, count);
  for (const ref of ['none', 'other']) await assert.rejects(wire.call(ref, 'x/y', 'GET', '/x'), Refused);
  assert.equal(sent.length, count, 'without its own credential nothing leaves');

  answers = [answer(404, '')];
  assert.equal(await wire.find('c', 'x/y', '/x'), null);
  answers = [answer(403, '')];
  await assert.rejects(wire.find('c', 'x/y', '/x'), Refused, 'not allowed is not absent');
  const full = Array.from({ length: 100 }, (_, i) => ({ i }));
  answers = [ok(full), ok([{ i: 100 }])];
  assert.equal((await wire.all('c', 'x/y', '/x')).length, 101);
  answers = Array.from({ length: 11 }, (_, page) => ok(full.map((x) => ({ ...x, page }))));
  count = sent.length;
  await assert.rejects(wire.all('c', 'x/y', '/x'), /too long/);
  assert.equal(sent.length - count, 10);
  // A list without pages sends everything every time.
  const long = Array.from({ length: 150 }, (_, i) => ({ i }));
  answers = [ok(long), ok(long)];
  assert.equal((await wire.all('c', 'x/y', '/x')).length, 150);
  answers = [ok(full), ok(full)];
  await assert.rejects(wire.all('c', 'x/y', '/x'), /repeats/, 'a full page twice may be cut off');
});

test('a release and a rollback need a person in every environment, the development deploy does not', () => {
  const make = (action: 'deploy' | 'rollback', released: boolean) => applySpec({ kind: 'worker.deployment', action, released, discriminator: 'change', description: 'x', template: { strategy: 'percentage' }, params: { account_id: 'account.id', script_name: 'target.name' }, evidence }).risk;
  assert.deepEqual([make('deploy', false).development, make('deploy', true), make('rollback', false)], ['D', { development: 'H', preview: 'H', production: 'H' }, { development: 'H', preview: 'H', production: 'H' }]);
});
