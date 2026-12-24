// Each check on its own, where another check would usually catch the same fault first.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Refusal } from '../../../../src/core/refusal.ts';
import type { Action, Desired, DispatchRequest, Value } from '../../../../src/cloudflare/changes/planner/index.ts';
import { applyEdge, compensation, planEdge, type EdgeEntry } from '../../../../src/cloudflare/changes/edge-changes/index.ts';
import { EdgeWorld, REFS, SECRET_VALUE, ZONE_ID } from '../../../../src/cloudflare/changes/edge-changes/testing.ts';

const Q = { requestId: '00000000-0000-4000-8000-000000000001' };
const refuses = (code: string) => (e: unknown): boolean => { assert.ok(e instanceof Refusal, String(e)); assert.equal(e.code, code, e.message); return true; };
const entry = (w: EdgeWorld, ref: string, change: Partial<EdgeEntry>): void => { w.entries.set(ref, { ...w.entries.get(ref) as EdgeEntry, ...change }); };
const plan = async (w: EdgeWorld, action: Action, ref: string, value: Value, extra: Partial<Desired> = {}) => planEdge(await w.ask(action, ref, value, extra), w.ctx);

test('a request that no approval can allow has no plan', async () => {
  const record: Value = { zoneRef: REFS.zone, name: 'new.lab.example', type: 'A', content: '192.0.2.20', proxied: true };
  const rule: Value = { zoneRef: REFS.zone, rulesetRef: REFS.ruleset, action: 'block', enabled: true, position: 1, match: 'all', conditions: [{ field: 'http.request.uri.path', operator: 'prefix', values: ['/'] }] };
  const cases: [string, string, (w: EdgeWorld) => Promise<unknown>][] = [
    ['another name for a record', 'NAME_FIXED', async (w) => plan(w, 'update', REFS.record, await w.value(REFS.record, { name: 'b.lab.example' }))],
    ['a record under a delegated name', 'DELEGATED', async (w) => { w.lab.record({ type: 'NS', name: 'new.lab.example', content: 'ns.other.example', ttl: 1 }); return plan(w, 'create', REFS.newRecord, record); }],
    ['an alias next to an address', 'CNAME_CONFLICT', async (w) => { w.lab.record({ type: 'A', name: 'new.lab.example', content: '192.0.2.1', ttl: 1, proxied: true }); return plan(w, 'create', REFS.newRecord, { ...record, type: 'CNAME', content: 'a.example' }); }],
    ['a route on another host', 'NEW_DOMAIN', async (w) => plan(w, 'update', REFS.route, await w.value(REFS.route, { pattern: 'b.lab.example/api/*' }))],
    ['a pattern that exists', 'ROUTE_DUPLICATE', async (w) => plan(w, 'update', REFS.route, await w.value(REFS.route, { pattern: 'app.lab.example/*' }))],
    ['a Worker nobody knows', 'WORKER_UNKNOWN', async (w) => plan(w, 'update', REFS.route, await w.value(REFS.route, { worker: 'ghost' }))],
    ['requests of an unowned route', 'UNOWNED_ROUTE', async (w) => { w.lab.route('app.lab.example/api/v2*', 'theirs'); return plan(w, 'update', REFS.route, await w.value(REFS.route, { pattern: 'app.lab.example/api/v2/x*' })); }],
    ['no encryption to the origin', 'UNENCRYPTED_ORIGIN', async (w) => plan(w, 'configure', REFS.ssl, await w.value(REFS.ssl, { value: 'flexible' }))],
    ['a block on everyone', 'BLOCKS_NEEDED_TRAFFIC', async (w) => plan(w, 'create', REFS.newRule, rule)],
    ['a new exception', 'VARIANT_UNAVAILABLE', async (w) => plan(w, 'create', REFS.newRule, { ...rule, action: 'skip' })],
    ['a condition without a recipe', 'WAF_CONDITION', async (w) => plan(w, 'create', REFS.newRule, { ...rule, conditions: [{ field: 'ip.src.country', operator: 'in', values: ['de'] }] })],
    ['a ruleset with an unknown rule', 'RULESET_UNREADABLE', async (w) => { w.lab.rules.push({ id: 'x', action: 'block', expression: '(http.referer contains "x")', enabled: true }); return plan(w, 'update', REFS.rule, await w.value(REFS.rule, { action: 'log' })); }],
    ['the last administrator', 'LAST_ADMIN', async (w) => plan(w, 'update', REFS.policy, await w.value(REFS.policy, { include: [{ type: 'service_token', ref: REFS.robots }] }), { removes: ['/include'] })],
    ['an open door', 'ADMIN_OPEN_TO_ALL', async (w) => plan(w, 'update', REFS.policy, await w.value(REFS.policy, { include: [{ type: 'group', ref: REFS.admins }, { type: 'everyone', ref: null }] }))],
    ['other apps', 'APPS_FIXED', async (w) => plan(w, 'update', REFS.policy, await w.value(REFS.policy, { administrative: false }))],
    ['a binding under a new name', 'BINDING_RENAMED', async (w) => { const v = await w.value(REFS.settings); return plan(w, 'configure', REFS.settings, { ...v, bindings: (v['bindings'] as Value[]).map((b) => (b['name'] === 'DB' ? { ...b, name: 'DATA' } : b)) }, { removes: ['/bindings/DB'] }); }],
    ['a binding without a recipe', 'BINDING_UNAVAILABLE', async (w) => { const v = await w.value(REFS.settings); return plan(w, 'configure', REFS.settings, { ...v, bindings: [...v['bindings'] as Value[], { name: 'AI', type: 'ai', ref: null }] }); }],
    ['split traffic', 'SPLIT_TRAFFIC', async (w) => { w.lab.serving = [{ version_id: 'version-0001', percentage: 90 }, { version_id: 'version-0000', percentage: 10 }]; return plan(w, 'configure', REFS.secret, await w.value(REFS.secret, { secretVersion: 4 })); }],
    ['a staged version', 'STAGED_VERSION', async (w) => { w.lab.versions.unshift('version-0002'); return plan(w, 'configure', REFS.secret, await w.value(REFS.secret, { secretVersion: 4 })); }],
    ['a version the store does not have', 'SECRET_UNAVAILABLE', async (w) => plan(w, 'configure', REFS.secret, await w.value(REFS.secret, { secretVersion: 9 }))],
    ['a credential without the right', 'SCOPE_ABSENT', async (w) => { entry(w, REFS.tls, { scopes: [{ permission: 'DNS Write', boundaryRef: REFS.zone }] }); return plan(w, 'configure', REFS.tls, await w.value(REFS.tls, { value: '1.3' })); }],
    ['another zone', 'REPLACEMENT_REFUSED', async (w) => plan(w, 'configure', REFS.tls, await w.value(REFS.tls, { zoneRef: 'ref_zone-other-0000001', value: '1.3' }))],
  ];
  for (const [name, code, run] of cases) { const w = new EdgeWorld(); await assert.rejects(run(w), refuses(code), name); assert.deepEqual([w.lab.writes, w.world.planDocs.size], [0, 0], name); }
});

test('what cannot be read in full is not written over', async () => {
  const cases: [string, 'UNKNOWN_MANAGED_FIELD' | 'SNAPSHOT_INACCESSIBLE', (w: EdgeWorld) => void][] = [
    [REFS.record, 'UNKNOWN_MANAGED_FIELD', (w) => { w.lab.records[0] = { ...w.lab.records[0], settings: { ipv4_only: true } }; }],
    [REFS.text, 'UNKNOWN_MANAGED_FIELD', (w) => { w.texts.clear(); }],
    [REFS.tls, 'UNKNOWN_MANAGED_FIELD', (w) => { w.lab.settings.set('min_tls_version', { id: 'min_tls_version', value: '1.2', editable: false }); }],
    [REFS.rule, 'UNKNOWN_MANAGED_FIELD', (w) => { w.lab.rules[1] = { ...w.lab.rules[1], ratelimit: { period: 10 } }; }],
    [REFS.rule, 'SNAPSHOT_INACCESSIBLE', (w) => { w.lab.rules[1] = { ...w.lab.rules[1], expression: 'http.host contains "x"' }; }],
    [REFS.policy, 'UNKNOWN_MANAGED_FIELD', (w) => { w.lab.policies.set('policy-admin', { ...w.lab.policies.get('policy-admin'), approval_required: true }); }],
    [REFS.policy, 'SNAPSHOT_INACCESSIBLE', (w) => { w.lab.policies.set('policy-admin', { ...w.lab.policies.get('policy-admin'), include: [{ email: { email: 'jane@customer.test' } }] }); }],
    [REFS.policy, 'SNAPSHOT_INACCESSIBLE', (w) => { w.lab.policies.set('policy-admin', { ...w.lab.policies.get('policy-admin'), include: [{ group: { id: 'unknown' } }] }); }],
    [REFS.settings, 'UNKNOWN_MANAGED_FIELD', (w) => { w.lab.script = { ...w.lab.script, placement: { mode: 'smart' } }; }],
    [REFS.settings, 'UNKNOWN_MANAGED_FIELD', (w) => { w.names.delete([...w.names].find(([, r]) => r === REFS.db)?.[0] ?? ''); }],
    [REFS.settings, 'UNKNOWN_MANAGED_FIELD', (w) => { w.lab.script = { ...w.lab.script, bindings: [...w.lab.script['bindings'] as object[], { name: 'HOOK', type: 'send_email' }] as never }; }],
    [REFS.secret, 'SNAPSHOT_INACCESSIBLE', (w) => { w.secretNow.clear(); }],
    [REFS.secret, 'SNAPSHOT_INACCESSIBLE', (w) => { w.secretOpen.add(REFS.secret); }],
    [REFS.route, 'SNAPSHOT_INACCESSIBLE', (w) => { w.lab.routes[0] = { ...w.lab.routes[0], script: `Jane <jane@customer.test> ${SECRET_VALUE}` }; }],
  ];
  for (const [ref, code, edit] of cases) {
    const w = new EdgeWorld();
    const { action, value } = { action: ref === REFS.record || ref === REFS.text || ref === REFS.rule || ref === REFS.policy || ref === REFS.route ? 'update' as const : 'configure' as const, value: await w.value(ref) };
    edit(w);
    const s = await w.adapter.read(ref, (w.entries.get(ref) as EdgeEntry).kind);
    assert.ok(!JSON.stringify(s).includes('customer') && !JSON.stringify(s).includes(SECRET_VALUE));
    await assert.rejects(plan(w, action, ref, value), refuses(code), `${ref} ${code}`);
  }
});

test('the guard looks again at everything around the target', async () => {
  const cases: [string, string, string, Value, (w: EdgeWorld) => void][] = [
    ['someone took the pattern', 'UNOWNED_ROUTE', REFS.route, { pattern: 'app.lab.example/api/v2/*' }, (w) => { w.lab.route('app.lab.example/api/v2*', 'theirs'); }],
    ['another route appeared', 'IMPACT_CHANGED', REFS.route, { pattern: 'app.lab.example/api/v2/*' }, (w) => { w.names.set(`worker.route|${REFS.zone}|${w.lab.route('app.lab.example/api/v2/deep/*', 'dev-lab-pages')}`, 'ref_route-lab-deep-001'); }],
    ['an exception went away', 'BLOCKS_NEEDED_TRAFFIC', REFS.rule, { conditions: [{ field: 'http.request.uri.path', operator: 'prefix', values: ['/admin', '/intern'] }] }, (w) => { w.lab.rules[0] = { ...w.lab.rules[0], enabled: false }; }],
    ['the version is gone', 'SECRET_UNAVAILABLE', REFS.secret, { secretVersion: 4 }, (w) => { w.vault.clear(); }],
    ['a version was staged', 'STAGED_VERSION', REFS.secret, { secretVersion: 4 }, (w) => { w.lab.versions.unshift('version-0002'); }],
  ];
  for (const [name, code, ref, change, edit] of cases) {
    const w = new EdgeWorld();
    const p = await plan(w, ref === REFS.secret ? 'configure' : 'update', ref, await w.value(ref, change), ref === REFS.rule ? { removes: ['/conditions'] } : {});
    edit(w);
    assert.equal((await applyEdge(p.plan, w.approve(p.plan.ref), Q, w.ctx)).code, code, name);
    assert.equal(w.lab.writes, 0);
  }
});

test('the adapter prepares a call only for the very target that was approved', async () => {
  const send = async (operationId: string, ref: string, change: Value, edit: (w: EdgeWorld) => void = () => {}, more: Partial<DispatchRequest> = {}): Promise<[string, number]> => {
    const w = new EdgeWorld();
    const value = await w.value(ref, change);
    edit(w);
    const r = await w.adapter.dispatch({ operationId, targetRef: ref, value, environment: 'development', afterDigest: 'a'.repeat(64), idempotencyDigest: 'b'.repeat(64), deadlineMs: 5_000, notAfter: new Date(w.clock.now() + 60_000).toISOString(), ...more });
    return [r.kind, w.lab.writes];
  };
  const ok: [string, number] = ['accepted', 1];
  const no: [string, number] = ['not-sent', 0];
  assert.deepEqual(await send('edge.configure/tls-setting', REFS.tls, { value: '1.3' }), ok);
  const other = 'ref_zone-other-0000001';
  const cases: Parameters<typeof send>[] = [
    ['edge.configure/tls-setting', REFS.tls, { zoneRef: other, value: '1.3' }], ['edge.configure/tls-setting', REFS.tls, { setting: 'ssl', value: 'off' }], ['edge.configure/dns-edit', REFS.tls, { value: '1.3' }], ['edge.configure/anything', REFS.tls, { value: '1.3' }],
    ['edge.configure/tls-setting', REFS.tls, { value: '1.3' }, undefined, { environment: 'production' }], ['edge.configure/tls-setting', REFS.tls, {}, undefined, { value: null }], ['edge.configure/tls-setting', REFS.tls, { value: '1.3' }, (w) => { entry(w, REFS.tls, { credentialRef: 'ref_credential-other-001' }); }],
    ['edge.configure/tls-setting', REFS.tls, { value: '1.3' }, (w) => { entry(w, REFS.tls, { zone: { ref: REFS.zone, id: `${ZONE_ID}/../x`, name: 'lab.example' } }); }],
    ['edge.configure/dns-edit', REFS.record, { name: 'app.other.example' }], ['edge.configure/tls-setting', REFS.tls, { value: '1.3' }, (w) => { entry(w, REFS.tls, { zone: null }); }], ['edge.configure/tls-setting', REFS.tls, { value: '1.3' }, (w) => { entry(w, REFS.tls, { ref: REFS.ssl }); }],
    ['edge.configure/worker-settings', REFS.settings, { bindings: [{ name: 'DB', type: 'd1', ref: 'ref_dev-lab-d1-unknown1' }] }], ['edge.configure/dns-create', REFS.record, {}], ['edge.configure/route-edit', REFS.route, { pattern: 'other.example/*' }], ['edge.configure/waf-edit', REFS.rule, { rulesetRef: 'ref_ruleset-other-0001' }],
    ['edge.configure/worker-settings', REFS.settings, { worker: 'other' }], ['edge.configure/worker-secret', REFS.secret, { worker: 'other' }], ['edge.configure/worker-secret', REFS.secret, { binding: 'OTHER' }], ['edge.configure/worker-secret', REFS.secret, { secretVersion: 4 }, (w) => { w.secretOpen.add(REFS.secret); }],
    ['edge.configure/access-policy', REFS.policy, { include: [{ type: 'group', ref: 'ref_group-unknown-0001' }] }], ['edge.configure/access-policy', REFS.policy, { include: [{ type: 'group', ref: REFS.robots }] }], ['edge.configure/dns-edit', REFS.text, { textRef: 'ref_text-unknown-00001' }],
  ];
  for (const c of cases) assert.deepEqual(await send(...c), no, JSON.stringify(c.slice(0, 3)));
});

test('unchanged bindings are inherited, so no setting or secret is ever sent', async () => {
  const w = new EdgeWorld();
  const { plan: p } = await plan(w, 'configure', REFS.settings, await w.value(REFS.settings, { compatibilityDate: '2026-07-01' }));
  assert.equal((await applyEdge(p, w.approve(p.ref), Q, w.ctx)).status, 'ok');
  const body = w.lab.log.find((l) => l.method === 'PATCH')?.body as { settings: { bindings: { type: string }[] } };
  assert.ok(body.settings.bindings.length === 5 && body.settings.bindings.every((b) => b.type === 'inherit'));
  assert.equal((w.lab.script['bindings'] as Value[]).find((b) => b['name'] === 'MODE')?.['text'], SECRET_VALUE);
});

test('a refused secret leaves the old version known, a lost answer does not', async () => {
  for (const [fault, state] of [[{ status: 403 }, 'present'], ['timeout-before', 'inaccessible'], ['timeout-after', 'inaccessible']] as const) {
    const w = new EdgeWorld();
    const { plan: p } = await plan(w, 'configure', REFS.secret, await w.value(REFS.secret, { secretVersion: 4 }));
    w.lab.faults.push({ fault });
    await applyEdge(p, w.approve(p.ref), Q, w.ctx);
    const s = await w.adapter.read(REFS.secret, 'worker.secret');
    assert.deepEqual([s.state, s.value?.['secretVersion'] ?? null], [state, state === 'present' ? 3 : null]);
  }
});

test('a rule keeps its description and mark, and a new one is recognized by its own', async () => {
  const w = new EdgeWorld();
  const { plan: p } = await plan(w, 'update', REFS.rule, await w.value(REFS.rule, { action: 'managed_challenge' }));
  await applyEdge(p, w.approve(p.ref), Q, w.ctx);
  assert.deepEqual([w.lab.rules[1]?.['description'], w.lab.rules[1]?.['ref']], ['made by hand', w.lab.rules[1]?.['id']]);
  const s = await w.adapter.read(REFS.newRecord, 'dns.record');
  assert.equal(s.state, 'absent');
  w.lab.record({ type: 'A', name: 'new.lab.example', content: '192.0.2.20', ttl: 1, proxied: true, comment: 'sceno-by-someone' });
  assert.equal((await w.adapter.read(REFS.newRecord, 'dns.record')).state, 'absent', 'the same name is not enough');
  for (let i = 0; i < 2; i++) w.lab.record({ type: 'A', name: 'new.lab.example', content: '192.0.2.21', ttl: 1, proxied: true, comment: w.mark(REFS.newRecord) });
  await assert.rejects(w.adapter.read(REFS.newRecord, 'dns.record'), /two records/);
});

test('an answer that does not fit the handle gives no state', async () => {
  const read = async (ref: string, edit: (w: EdgeWorld) => void) => { const w = new EdgeWorld(); edit(w); const s = await w.adapter.read(ref, (w.entries.get(ref) as EdgeEntry).kind); return [s.state, s.complete, s.unknownFields.length > 0]; };
  const policy = (include: object, more: object = {}) => (w: EdgeWorld): void => { w.lab.policies.set('policy-admin', { ...w.lab.policies.get('policy-admin'), include: [include], ...more } as never); };
  const none = ['inaccessible', false, true];
  assert.deepEqual(await read(REFS.record, (w) => { w.lab.records[0] = { ...w.lab.records[0], type: 'HTTPS' }; }), none);
  await assert.rejects(read(REFS.record, (w) => { w.lab.records[0] = { ...w.lab.records[0], zone_id: 'another' }; }), /another zone/);
  await assert.rejects(new EdgeWorld().adapter.read(REFS.record, 'worker.route'), /unknown handle/);
  for (const edit of [policy({ group: { id: 'group-admins' }, everyone: {} }), policy({ everyone: { note: 'x' } }), policy({ group: { id: 'group-admins', name: 'x' } }), policy({ group: 'group-admins' }), policy({ group: { id: 'group-admins' } }, { decision: 'maybe' }), policy({ group: { id: 'group-admins' } }, { session_duration: 'never' })]) assert.deepEqual(await read(REFS.policy, edit), none);
  assert.deepEqual(await read(REFS.tls, (w) => { w.lab.settings.set('min_tls_version', { id: 'ssl', value: 'full' }); }), ['absent', true, false]);
  assert.deepEqual(await read(REFS.secret, (w) => { w.lab.secrets = []; }), ['absent', true, false]);
  const w = new EdgeWorld();
  w.lab.script = { ...w.lab.script, bindings: [{ name: 'DB', type: 'd1', id: 'db-0001', replica: true }, { name: 'KEY', type: 'secret_text' }] };
  assert.deepEqual((await w.adapter.read(REFS.settings, 'worker.settings')).unknownFields, ['/bindings/DB', '/bindings/KEY/ref']);
  const many = new EdgeWorld();
  for (let i = 0; i < 100; i++) many.lab.record({ type: 'TXT', name: 'new.lab.example', content: `x${i}`, ttl: 1 });
  await assert.rejects(many.adapter.context(REFS.newRecord, { name: 'new.lab.example' }), /too many/);
});

test('a policy that names no group is sent as it is', async () => {
  const w = new EdgeWorld();
  w.lab.apps[0] = { id: 'app-admin', tags: [], policies: ['policy-admin'] };
  const { plan: p, review } = await plan(w, 'update', REFS.policy, await w.value(REFS.policy, { include: [{ type: 'everyone', ref: null }] }), { removes: ['/include'] });
  assert.ok(review?.findings.some((f) => f.code === 'ACCESS_BROADENED'));
  assert.equal((await applyEdge(p, w.approve(p.ref), Q, w.ctx)).status, 'ok');
  assert.deepEqual(w.lab.policies.get('policy-admin')?.['include'], [{ everyone: {} }]);
});

test('nothing to change has no review, and a refused change has nothing to undo', async () => {
  const w = new EdgeWorld();
  const same = await plan(w, 'configure', REFS.tls, await w.value(REFS.tls));
  assert.deepEqual([same.plan.status, same.review], ['no-op', null]);
  const { plan: p } = await plan(w, 'configure', REFS.tls, await w.value(REFS.tls, { value: '1.3' }));
  w.lab.faults.push({ fault: { status: 403 } });
  assert.equal((await applyEdge(p, w.approve(p.ref), Q, w.ctx)).status, 'failed');
  await assert.rejects(compensation(p, w.ctx), refuses('NOTHING_TO_UNDO'));
  await assert.rejects(planEdge({ ...await w.ask('configure', REFS.tls, await w.value(REFS.tls)), kind: 'queue' }, w.ctx), refuses('VARIANT_UNAVAILABLE'));
});
