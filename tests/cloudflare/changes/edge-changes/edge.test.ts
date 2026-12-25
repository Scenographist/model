import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { validate } from '../../../../src/core/json-schema.ts';
import { Refusal } from '../../../../src/core/refusal.ts';
import { compileCatalog, resolveCall } from '../../../../src/cloudflare/architecture/catalog/index.ts';
import { resume, type Action, type Desired, type Value } from '../../../../src/cloudflare/changes/planner/index.ts';
import { applyEdge, compensation, edgeChangesFragment, edgeConfigure, planEdge, propagation } from '../../../../src/cloudflare/changes/edge-changes/index.ts';
import { contracts, REVIEW_SCHEMA } from '../../../../src/cloudflare/changes/edge-changes/contracts.ts';
import { CREDENTIAL, EdgeWorld, REFS, SECRET_VALUE, TOKEN_TEXT, type LabFault } from '../../../../src/cloudflare/changes/edge-changes/testing.ts';

const Q = { requestId: '00000000-0000-4000-8000-000000000001' };
const refuses = (code: string) => (e: unknown): boolean => { assert.ok(e instanceof Refusal, String(e)); assert.equal(e.code, code, e.message); return true; };
const NEW_RECORD: Value = { zoneRef: REFS.zone, name: 'new.lab.example', type: 'A', content: '192.0.2.20', proxied: true };
const NEW_RULE: Value = { zoneRef: REFS.zone, rulesetRef: REFS.ruleset, action: 'managed_challenge', enabled: true, position: 3, match: 'all', conditions: [{ field: 'cf.threat_score', operator: 'ge', values: ['50'] }] };
const NEW_DB = { name: 'EXTRA', type: 'd1', ref: REFS.otherDb };
/** One good change of every variant. */
const VARIANTS: readonly [string, Action, string, (w: EdgeWorld) => Promise<Value>, Partial<Desired>?][] = [
  ['dns-create', 'create', REFS.newRecord, async () => NEW_RECORD],
  ['dns-edit', 'update', REFS.record, (w) => w.value(REFS.record, { content: '192.0.2.11' })],
  ['route-edit', 'update', REFS.route, (w) => w.value(REFS.route, { pattern: 'app.lab.example/api/v2/*' })],
  ['tls-setting', 'configure', REFS.tls, (w) => w.value(REFS.tls, { value: '1.3' })],
  ['waf-create', 'create', REFS.newRule, async () => NEW_RULE],
  ['waf-edit', 'update', REFS.rule, (w) => w.value(REFS.rule, { action: 'managed_challenge' })],
  ['access-policy', 'update', REFS.policy, (w) => w.value(REFS.policy, { sessionMinutes: 60 })],
  ['worker-settings', 'configure', REFS.settings, async (w) => { const v = await w.value(REFS.settings); return { ...v, bindings: [...v['bindings'] as Value[], NEW_DB] }; }],
  ['worker-secret', 'configure', REFS.secret, (w) => w.value(REFS.secret, { secretVersion: 4 })],
];
type Variant = (typeof VARIANTS)[number];
const prepare = async (w: EdgeWorld, [, action, ref, value, extra]: Variant) => { const { plan, review } = await planEdge(await w.ask(action, ref, await value(w), extra), w.ctx); assert.ok(review); return { plan, review }; };
const change = (w: EdgeWorld, action: Action, ref: string, value: Value, extra: Partial<Desired> = {}) => prepare(w, ['', action, ref, async () => value, extra]);

test('each variant is one call after one person agreed, and the result is read back', async () => {
  for (const v of VARIANTS) {
    const w = new EdgeWorld();
    const { plan, review } = await prepare(w, v);
    assert.deepEqual([plan.risk, plan.approval.humans, w.lab.writes], ['H', 1, 0], v[0]);
    assert.deepEqual(validate(REVIEW_SCHEMA, review).errors, []);
    assert.ok(review.findings.length > 0, `${v[0]} says what it does`);
    const r = await applyEdge(plan, w.approve(plan.ref), Q, w.ctx);
    assert.deepEqual([r.status, r.code, w.lab.writes, w.lab.effects], ['ok', v[0] === 'worker-secret' ? 'ACCEPTED_NOT_VERIFIABLE' : 'APPLIED', 1, 1], v[0]);
    const s = await w.snap(v[2]);
    assert.deepEqual([s.digest, s.unknownFields], [plan.afterDigest, []]);
  }
});

test('every fault ends without a second effect, and an open outcome is looked at first', async () => {
  const faults: readonly [LabFault, string][] = [['timeout-before', 'unknown'], ['timeout-after', 'ok'], ['late', 'unknown'], ['delayed', 'pending'], ['garbage-after', 'ok'], [{ status: 403 }, 'failed'], [{ status: 429 }, 'failed'], [{ status: 502 }, 'unknown']];
  for (const v of VARIANTS) for (const [fault, status] of faults) {
    const w = new EdgeWorld();
    const { plan } = await prepare(w, v);
    w.lab.faults.push({ fault });
    const r = await applyEdge(plan, w.approve(plan.ref), Q, w.ctx);
    // Cloudflare never says which value a secret has. Without its answer nobody knows.
    const wanted = v[0] === 'worker-secret' ? { ok: 'unknown', pending: 'ok' }[status] ?? status : status;
    assert.equal(r.status, wanted, `${v[0]} ${JSON.stringify(fault)} ${r.code}`);
    if (['unknown', 'pending'].includes(r.status)) {
      await assert.rejects(compensation(plan, w.ctx), refuses('OUTCOME_OPEN'));
      assert.equal((await applyEdge(plan, w.approve(plan.ref), Q, w.ctx)).status, r.status);
    }
    w.clock.advance(120_000);
    if (r.entryRef) await resume(r.entryRef, plan, w.ctx);
    assert.ok(w.lab.writes === 1 && w.lab.effects <= 1);
  }
});

test('a refusal before the reservation makes no call at all', async () => {
  const cases: [string, string, (w: EdgeWorld, planRef: string) => void][] = [
    ['no confirmation', 'NOT_CONFIRMED', (w, p) => { w.confirmations.delete(p); }],
    ['a model confirmed', 'NOT_CONFIRMED', (w, p) => { w.confirmations.set(p, { ...w.confirmations.get(p) as never as object, principalKind: 'model' } as never); }],
    ['the actor confirmed', 'NOT_CONFIRMED', (w, p) => { w.confirmations.set(p, { ...w.confirmations.get(p) as never as object, principalRef: w.ctx.actorRef } as never); }],
    ['someone else confirmed than approved', 'NOT_CONFIRMED', (w, p) => { w.confirmations.set(p, { ...w.confirmations.get(p) as never as object, principalRef: 'ref_person-passer-by1' } as never); }],
    ['confirmed before the plan was made', 'NOT_CONFIRMED', (w, p) => { w.confirmations.set(p, { ...w.confirmations.get(p) as never as object, at: '2020-01-01T00:00:00.000Z' } as never); }],
    ['another review', 'NOT_CONFIRMED', (w, p) => { w.confirmations.set(p, { ...w.confirmations.get(p) as never as object, reviewRef: 'ref_review-other-00001' } as never); }],
    ['an effect left out', 'EFFECT_NOT_CONFIRMED', (w, p) => { w.confirmations.set(p, { ...w.confirmations.get(p) as never as object, codes: [] } as never); }],
    ['a changed review', 'REVIEW_MISSING', (w, p) => { w.reviews.set(p, { ...w.reviews.get(p) as never as object, findings: [] } as never); }],
    ['no review', 'REVIEW_MISSING', (w, p) => { w.reviews.delete(p); }],
    ['no scope', 'SCOPE_ABSENT', (w) => { const e = w.entries.get(REFS.record); if (e) w.entries.set(e.ref, { ...e, scopes: [] }); }],
    ['the scope of another zone', 'SCOPE_ABSENT', (w) => { const e = w.entries.get(REFS.record); if (e) w.entries.set(e.ref, { ...e, scopes: [{ permission: 'DNS Write', boundaryRef: 'ref_zone-other-000001' }] }); }],
    ['a second right to write', 'SCOPE_TOO_WIDE', (w) => { const e = w.entries.get(REFS.record); if (e) w.entries.set(e.ref, { ...e, scopes: [...e.scopes, { permission: 'Zone WAF Write', boundaryRef: REFS.zone }] }); }],
    ['an expired plan', 'PLAN_EXPIRED', (w) => { w.clock.advance(900_000); }],
    ['no grant', 'NOT_CONFIRMED', (w) => { w.world.grants.clear(); }],
  ];
  for (const [name, code, edit] of cases) {
    const w = new EdgeWorld();
    const { plan } = await change(w, 'update', REFS.record, await w.value(REFS.record, { content: '192.0.2.11' }));
    const grant = w.approve(plan.ref);
    edit(w, plan.ref);
    const calls = w.lab.log.length;
    const r = await applyEdge(plan, grant, Q, w.ctx);
    assert.deepEqual([r.status, r.code, w.lab.log.length - calls, r.auditId !== null], ['denied', code, 0, true], name);
    const tool = await edgeConfigure({ v: 1, ...Q, target: REFS.record, change: 'dns-edit', planRef: plan.ref, grantRef: grant }, w.ctx);
    assert.deepEqual([tool.status, w.lab.log.length - calls], ['denied', 0], name);
  }
});

test('an approval works once, for its own plan', async () => {
  const w = new EdgeWorld();
  const first = await change(w, 'configure', REFS.tls, await w.value(REFS.tls, { value: '1.3' }));
  const grant = w.approve(first.plan.ref);
  assert.equal((await applyEdge(first.plan, grant, Q, w.ctx)).status, 'ok');
  assert.equal((await applyEdge(first.plan, grant, Q, w.ctx)).code, 'DUPLICATE');
  const second = await change(w, 'configure', REFS.tls, await w.value(REFS.tls, { value: '1.2' }));
  w.approve(second.plan.ref);
  assert.equal((await applyEdge(second.plan, grant, Q, w.ctx)).status, 'denied');
  assert.equal(w.lab.writes, 1);
});

test('a state that is not the approved one stops the change', async () => {
  const edits: Record<string, (w: EdgeWorld) => void> = {
    'dns-create': (w) => { w.lab.record({ type: 'CNAME', name: 'new.lab.example', content: 'elsewhere.example', ttl: 1, proxied: true }); },
    'dns-edit': (w) => { w.lab.records[0] = { ...w.lab.records[0], content: '192.0.2.99' }; },
    'route-edit': (w) => { w.lab.routes[0] = { ...w.lab.routes[0], script: 'other' }; },
    'tls-setting': (w) => { w.lab.settings.set('min_tls_version', { id: 'min_tls_version', value: '1.0', editable: true }); },
    'waf-create': (w) => { w.lab.rules.reverse(); },
    'waf-edit': (w) => { w.lab.rules.reverse(); },
    'access-policy': (w) => { w.lab.policies.set('policy-admin', { ...w.lab.policies.get('policy-admin'), session_duration: '9h' }); },
    'worker-settings': (w) => { w.lab.script = { ...w.lab.script, compatibility_date: '2026-07-01' }; },
    'worker-secret': (w) => { w.lab.versions.unshift('version-0002'); },
  };
  for (const v of VARIANTS) {
    const w = new EdgeWorld();
    const { plan } = await prepare(w, v);
    edits[v[0]]?.(w);
    const r = await applyEdge(plan, w.approve(plan.ref), Q, w.ctx);
    assert.deepEqual([r.status, w.lab.writes], ['failed', 0], `${v[0]} ${r.code}`);
  }
});

test('while a neighbour is open nothing else in the zone or Worker is changed', async () => {
  const w = new EdgeWorld();
  const [a, b, c] = [await prepare(w, VARIANTS[3] as Variant), await prepare(w, VARIANTS[5] as Variant), await prepare(w, VARIANTS[8] as Variant)];
  w.lab.faults.push({ fault: 'late', delayMs: 20_000 });
  const open = await applyEdge(a.plan, w.approve(a.plan.ref), Q, w.ctx);
  assert.equal(open.status, 'unknown');
  assert.equal((await applyEdge(b.plan, w.approve(b.plan.ref), Q, w.ctx)).code, 'NEIGHBOUR_OPEN');
  assert.equal((await applyEdge(c.plan, w.approve(c.plan.ref), Q, w.ctx)).status, 'ok', 'a Worker is no neighbour of a zone setting');
  w.clock.advance(20_000);
  assert.equal((await resume(String(open.entryRef), a.plan, w.ctx)).status, 'ok');
  const again = await prepare(w, VARIANTS[5] as Variant);
  assert.equal((await applyEdge(again.plan, w.approve(again.plan.ref), Q, w.ctx)).status, 'ok');
});

test('a DNS change is pending until the old answers have run out, and overdue only after that', async () => {
  const w = new EdgeWorld();
  w.lagMs = 240_000;
  const { plan, review } = await prepare(w, VARIANTS[1] as Variant);
  assert.equal(review.lagSeconds, 300);
  assert.equal((await propagation(plan, w.ctx)).status, 'not-applied');
  const input = { v: 1, ...Q, target: REFS.record, change: 'dns-edit', planRef: plan.ref, grantRef: w.approve(plan.ref) };
  const first = await edgeConfigure(input, w.ctx);
  assert.deepEqual([first.status, first.warnings], ['pending', ['dns-propagating']]);
  w.clock.advance(120_000);
  assert.equal((await edgeConfigure(input, w.ctx)).status, 'pending');
  w.clock.advance(120_000);
  assert.equal((await edgeConfigure(input, w.ctx)).status, 'ok');
  assert.equal(w.lab.writes, 1);

  w.seen = ['before'];
  w.clock.advance(119_000);
  assert.equal((await propagation(plan, w.ctx)).status, 'pending');
  w.clock.advance(2_000);
  assert.equal((await propagation(plan, w.ctx)).status, 'overdue');
  assert.deepEqual((await edgeConfigure(input, w.ctx)).warnings, ['dns-overdue']);
  w.seen = ['after', 'other'];
  assert.deepEqual([(await propagation(plan, w.ctx)).status, (await edgeConfigure(input, w.ctx)).status], ['conflict', 'unknown']);
  w.seen = [];
  assert.equal((await propagation(plan, w.ctx)).status, 'overdue', 'no answer is not a good answer');
  assert.equal(w.lab.writes, 1);
});

test('a change is taken back by a new plan with its own approval', async () => {
  for (const v of VARIANTS) {
    const w = new EdgeWorld();
    const start = v[1] === 'create' ? null : (await w.snap(v[2])).digest;
    const { plan } = await prepare(w, v);
    await assert.rejects(compensation(plan, w.ctx), refuses('NOTHING_TO_UNDO'));
    const grant = w.approve(plan.ref);
    assert.equal((await applyEdge(plan, grant, Q, w.ctx)).status, 'ok');
    if (start === null) { await assert.rejects(compensation(plan, w.ctx), refuses('PERSON_ONLY')); continue; }
    const back = await compensation(plan, w.ctx);
    assert.equal(w.lab.writes, 1, 'nothing goes back by itself');
    const next = await change(w, v[1], v[2], back.value as Value, { removes: back.removes });
    assert.equal((await applyEdge(next.plan, grant, Q, w.ctx)).status, 'denied', 'the old approval is not enough');
    assert.equal((await applyEdge(next.plan, w.approve(next.plan.ref), Q, w.ctx)).status, 'ok', v[0]);
    assert.equal((await w.snap(v[2])).digest, start);
  }
  const w = new EdgeWorld();
  const { plan } = await prepare(w, VARIANTS[8] as Variant);
  await applyEdge(plan, w.approve(plan.ref), Q, w.ctx);
  w.vault.delete(`${REFS.stored}@3`);
  await assert.rejects(compensation(plan, w.ctx), refuses('SECRET_UNAVAILABLE'));
});

test('no secret, token or provider text gets out, whatever goes wrong', async () => {
  for (const v of VARIANTS) for (const fault of [null, 'garbage-after', { status: 403 }, { status: 502 }] as const) {
    const w = new EdgeWorld();
    const { plan, review } = await prepare(w, v);
    if (fault) w.lab.faults.push({ fault });
    const grant = w.approve(plan.ref);
    const r = await edgeConfigure({ v: 1, ...Q, target: v[2], change: v[0], planRef: plan.ref, grantRef: grant }, w.ctx);
    const out = JSON.stringify([plan, review, r, w.world.ledger.decisions, [...w.world.ledger.entries.values()], await w.snap(v[2])]);
    for (const word of [SECRET_VALUE, CREDENTIAL, TOKEN_TEXT, 'refused for']) assert.ok(!out.includes(word), `${v[0]} ${word}`);
    assert.ok(!JSON.stringify(w.lab.log).includes(SECRET_VALUE) && !JSON.stringify(w.lab.log).includes(CREDENTIAL));
  }
  // The text of a TXT record is sent, and appears nowhere else.
  const w = new EdgeWorld();
  const { plan, review } = await change(w, 'update', REFS.text, await w.value(REFS.text, { textRef: REFS.newWords }));
  assert.equal((await applyEdge(plan, w.approve(plan.ref), Q, w.ctx)).status, 'ok');
  assert.ok(!JSON.stringify([plan, review, [...w.world.ledger.entries.values()]]).includes(TOKEN_TEXT));
  assert.equal(w.lab.log.find((l) => l.method === 'PATCH')?.body?.['content'], `${TOKEN_TEXT}-2`);
});

test('a new route is a packet for a person', async () => {
  const w = new EdgeWorld();
  const { plan, review } = await change(w, 'create', REFS.newRoute, { zoneRef: REFS.zone, pattern: 'new.lab.example/*', worker: 'dev-lab' });
  assert.deepEqual([plan.dispatch, plan.operation, review.scope.permission], ['review-only', null, null]);
  assert.equal((await applyEdge(plan, w.approve(plan.ref), Q, w.ctx)).code, 'REVIEW_ONLY');
  assert.equal(w.lab.writes, 0);
});

test('without the mark of the simulator nothing is written', async () => {
  const { EdgeAdapter } = await import('../../../../src/cloudflare/changes/edge-changes/index.ts');
  for (const v of VARIANTS) {
    const w = new EdgeWorld();
    const { plan } = await prepare(w, v);
    const { execution: _e, ...real } = w.ports;
    const r = await applyEdge(plan, w.approve(plan.ref), Q, { ...w.ctx, provider: new EdgeAdapter(real) });
    assert.deepEqual([r.code, w.lab.writes], ['NOT_SENT', 0], v[0]);
  }
});

test('the catalogue takes all nine operations, and the tool runs with it', async () => {
  const catalog = compileCatalog([edgeChangesFragment], { ungated: true });
  for (const v of VARIANTS) {
    const w = new EdgeWorld();
    const ctx = { ...w.ctx, catalogue: w.published };
    const { plan } = await planEdge(await w.ask(v[1], v[2], await v[3](w)), ctx);
    const input = { v: 1, ...Q, target: v[2], change: v[0], planRef: plan.ref, grantRef: w.approve(plan.ref) };
    const r = await edgeConfigure(input, ctx);
    assert.equal(r.status, 'ok', `${v[0]} ${r.warnings.join()}`);
    assert.deepEqual(validate(resolveCall(catalog, 'edge.configure', input).spec.outputSchema, r).errors, []);
    assert.equal(catalog.operations.find((o) => o.variant === v[0])?.risk.development, 'H');
  }
});

test('the published contracts are the ones this code writes', () => {
  const dir = new URL('../../../../contracts/cloudflare/changes/edge-changes/', import.meta.url);
  const all = contracts();
  for (const [name, body] of Object.entries(all)) assert.equal(readFileSync(new URL(name, dir), 'utf8'), body, `${name}: run emit-contracts.ts`);
  assert.deepEqual(readdirSync(dir).filter((f) => f !== 'reviewed.v1.json').sort(), Object.keys(all).sort());
});
