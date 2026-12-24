// One case for each fault that an independent review of this package found.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Refusal } from '../../../../src/core/refusal.ts';
import type { JsonObject } from '../../../../src/core/json-schema.ts';
import type { Action, Desired, Value } from '../../../../src/cloudflare/changes/planner/index.ts';
import {
  accessFindings, applyEdge, compensation, contains, dnsFindings, edgeConfigure, enters, overlap, planEdge, propagation, routeFindings, settingsFindings, tlsFindings, wafFindings, wildcardsOver, wins,
  type AppFact, type EdgeEntry, type Finding, type PolicyFact, type RecordFact, type RuleFact, type Sample, type Selector, type Visitor,
} from '../../../../src/cloudflare/changes/edge-changes/index.ts';
import { EdgeWorld, REFS, SECRET_VALUE } from '../../../../src/cloudflare/changes/edge-changes/testing.ts';

const Q = { requestId: '00000000-0000-4000-8000-000000000001' };
const codes = (list: readonly Finding[] | undefined): string[] => (list ?? []).map((f) => `${f.level === 'stop' ? '!' : ''}${f.code}`).sort();
const plan = async (w: EdgeWorld, action: Action, ref: string, change: Value, extra: Partial<Desired> = {}) => planEdge(await w.ask(action, ref, action === 'create' ? change : { ...await w.value(ref), ...change }, extra), w.ctx);
const refused = async (work: Promise<unknown>): Promise<string> => work.then(() => 'planned', (e: unknown) => (e instanceof Refusal ? e.code : `raw ${String(e)}`));
const tool = (w: EdgeWorld, ref: string, change: string, planRef: string, grantRef: string) => edgeConfigure({ v: 1, ...Q, target: ref, change, planRef, grantRef }, w.ctx);
const RECORD: Value = { zoneRef: REFS.zone, name: 'new.lab.example', type: 'A', content: '192.0.2.20', proxied: true };

const [admin, robot, stranger]: Visitor[] = [{ ref: 'admin', admin: true, service: false, holds: ['g-admin'] }, { ref: 'robot', admin: false, service: true, holds: ['t-1'] }, { ref: 'stranger', admin: false, service: false, holds: [] }] as [Visitor, Visitor, Visitor];
const sel = (type: string, ref: string | null = null): Selector => ({ type, ref });
const rule = (decision: string, include: Selector[], more: Partial<PolicyFact> = {}): PolicyFact => ({ ref: 'me', decision, include, exclude: [], require: [], ...more });

test('a policy without a login admits nobody by group, and one with a login admits no service (1, 2)', async () => {
  for (const type of ['group', 'login_method']) for (const decision of ['non_identity', 'bypass']) assert.ok(!enters([rule(decision, [sel(type, 'g-admin')])], admin), `${type} ${decision}`);
  for (const s of [sel('service_token', 't-1'), sel('any_valid_service_token')]) {
    assert.ok(enters([rule('non_identity', [s])], robot));
    for (const decision of ['allow', 'bypass']) assert.ok(!enters([rule(decision, [s])], robot), `${s.type} ${decision}`);
  }
  assert.ok(!enters([rule('allow', [sel('everyone')])], robot), 'a service cannot log in');
  assert.ok(enters([rule('bypass', [sel('everyone')])], robot));
  for (const decision of ['non_identity', 'bypass']) { const w = new EdgeWorld(); assert.equal(await refused(plan(w, 'update', REFS.policy, { decision })), 'LAST_ADMIN'); }
  const w = new EdgeWorld();
  w.entries.set(REFS.otherPolicy, { ...w.entries.get(REFS.policy) as EdgeEntry, ref: REFS.otherPolicy, id: 'policy-other', alias: 'robots' });
  assert.equal(await refused(plan(w, 'update', REFS.otherPolicy, { decision: 'allow' })), 'SELECTOR_MISFIT');
  const apps = (p: PolicyFact, more: PolicyFact[] = []): AppFact[] => [{ ref: 'app', administrative: false, policies: [p, ...more] }];
  const robots = rule('non_identity', [sel('service_token', 't-1')]);
  assert.deepEqual(codes(accessFindings('me', { ...robots, decision: 'allow' } as unknown as Value, apps(robots), [admin, robot, stranger])), ['!SELECTOR_MISFIT', 'ACCESS_BROADENED', 'LOSES_ACCESS']);
  const odd = rule('bypass', [sel('group', 'g-admin')], { ref: 'neighbour' });
  assert.deepEqual(accessFindings('me', robots as unknown as Value, apps(robots, [odd]), [admin, robot, stranger]), [{ code: 'SELECTOR_MISFIT', level: 'stop', refs: ['neighbour'] }]);
});

test('a rule that admits more says so, also when no example visitor shows it (3)', () => {
  const g = (n: string): Selector => sel('group', n);
  const base = rule('allow', [g('g-admin')], { exclude: [g('x')], require: [g('g-admin')] });
  const look = (before: PolicyFact, change: Partial<PolicyFact>): boolean => codes(accessFindings('me', { ...before, ...change } as unknown as Value, [{ ref: 'app', administrative: false, policies: [before] }], [admin, stranger])).includes('ACCESS_BROADENED');
  assert.ok(look(base, { include: [g('g-admin'), g('unseen')] }));
  assert.ok(look(base, { exclude: [] }));
  assert.ok(look(base, { require: [] }));
  assert.ok(look(rule('deny', [sel('everyone')]), { decision: 'allow', include: [g('unseen')] }));
  assert.ok(!look(base, { exclude: [g('x'), g('y')] }) && !look(base, {}));
  // For a rule that shuts out it is the other way round.
  const deny = rule('deny', [g('x'), g('y')]);
  assert.ok(look(deny, { include: [g('x')] }) && look(deny, { exclude: [g('z')] }) && look(deny, { require: [g('z')] }) && !look(deny, { include: [g('x'), g('y'), g('z')] }));
});

test('settings of the logs are kept, and never guessed at (4)', async () => {
  const detail = { enabled: true, head_sampling_rate: 0.1, logs: { enabled: true, invocation_logs: false } };
  const w = new EdgeWorld();
  w.lab.script = { ...w.lab.script, observability: detail };
  const p = await plan(w, 'configure', REFS.settings, { compatibilityDate: '2026-07-01' });
  assert.equal((await applyEdge(p.plan, w.approve(p.plan.ref), Q, w.ctx)).status, 'ok');
  assert.deepEqual(w.lab.script['observability'], detail);
  assert.equal(await refused(plan(w, 'configure', REFS.settings, { observability: false })), 'LOGGING_UNREADABLE');
});

test('a route with a setting that would be lost is not written (5)', async () => {
  const w = new EdgeWorld();
  w.lab.routes[0] = { ...w.lab.routes[0], request_limit_fail_open: true };
  assert.equal(await refused(plan(w, 'update', REFS.route, { pattern: 'app.lab.example/api/v2/*' })), 'UNKNOWN_MANAGED_FIELD');
  assert.equal(w.lab.writes, 0);
});

test('a route with a scheme or without a path is seen (6)', async () => {
  const yes: [string, string][] = [['https://a.example/*', 'a.example/x'], ['a.example', 'a.example/*'], ['http://a.example/*', 'a.example/'], ['*/*', 'a.example/x'], ['a.example/?x=*', 'a.example/y']];
  for (const [a, b] of yes) assert.ok(overlap(a, b) && overlap(b, a), `${a} ${b}`);
  assert.ok(!overlap('https://a.example/*', 'http://a.example/*') && !overlap('a.example', 'a.example/x'));
  assert.ok(wins('a.example/images*', 'a.example/images/*') && !wins('a.example/images/*', 'a.example/images*'), 'the fault that Cloudflare documents');
  assert.ok(contains('a.example/*', 'a.example/x*') && contains('*.example/*', 'a.example/x') && contains('a.example/*', 'https://a.example/x'));
  assert.ok(!contains('a.example/x', 'a.example/x*') && !contains('a.example/*', '*a.example/*') && !contains('https://a.example/*', 'a.example/x') && !contains('a.example/x*', 'a.example/*'));
  for (const text of ['https://app.lab.example/api/v2*', 'app.lab.example/api/v2*?x=1']) {
    const w = new EdgeWorld();
    w.lab.route(text, 'theirs');
    assert.equal(await refused(plan(w, 'update', REFS.route, { pattern: 'app.lab.example/api/v2/x*' })), 'ROUTES_UNREADABLE', text);
  }
  const w = new EdgeWorld();
  w.lab.routes = w.lab.routes.map((r) => ({ ...r, pattern: `https://${String(r['pattern'])}` }));
  assert.deepEqual(codes((await plan(w, 'update', REFS.record, { proxied: false })).review?.findings), ['ORIGIN_EXPOSED', 'ROUTES_BYPASSED']);
});

test('a secret or setting that is replaced by something else is lost, and a person brings it back (7)', async () => {
  for (const change of ['replace', 'remove'] as const) {
    const w = new EdgeWorld();
    const list = (await w.value(REFS.settings))['bindings'] as readonly Value[];
    const bindings = change === 'remove' ? list.filter((b) => b['name'] !== 'MAIL_KEY') : list.map((b) => (b['name'] === 'MAIL_KEY' ? { name: 'MAIL_KEY', type: 'd1', ref: REFS.otherDb } : b));
    const p = await plan(w, 'configure', REFS.settings, { bindings }, change === 'remove' ? { removes: ['/bindings/MAIL_KEY'] } : {});
    assert.ok(codes(p.review?.findings).includes('BINDING_REMOVED'), change);
    assert.deepEqual(p.review?.recovery, { method: 'person', needs: ['BINDING_SET_BY_HAND'] });
    assert.equal((await applyEdge(p.plan, w.approve(p.plan.ref), Q, w.ctx)).status, 'ok');
    assert.equal(await refused(compensation(p.plan, w.ctx)), 'PERSON_ONLY');
  }
});

test('a DNS change says everything it moves (8)', async () => {
  const v = (change: Value = {}): Value => ({ zoneRef: 'z', name: 'a.lab.example', type: 'A', content: '192.0.2.1', textRef: null, priority: null, proxied: true, ttlSeconds: 'auto', ...change });
  const at = (type: string, change: Partial<RecordFact> = {}): RecordFact => ({ ref: 'other', name: 'a.lab.example', type, content: 'x', proxied: false, ttlSeconds: 300, ...change });
  const look = (before: Value | null, after: Value, records: RecordFact[] = [], pattern: string | null = null): string[] => codes(dnsFindings(before, after, { zone: 'lab.example', records, routes: pattern ? [{ ref: 'route', pattern, worker: 'one' }] : [] }));
  assert.deepEqual(look(v({ proxied: false }), v(), [], 'a.lab.example/*'), ['NOW_PROXIED']);
  assert.deepEqual(look(v(), v({ content: '192.0.2.2' })), ['TRAFFIC_MOVES']);
  assert.deepEqual(look(v({ type: 'MX', content: 'm.example', priority: 10, proxied: false }), v({ type: 'MX', content: 'm.example', priority: 5, proxied: false })), ['TRAFFIC_MOVES']);
  assert.deepEqual(look(null, v({ type: 'MX', content: 'm.example', priority: 10, proxied: false })), ['TRAFFIC_MOVES']);
  const alias = v({ type: 'CNAME', content: 'b.example', proxied: false });
  for (const type of ['MX', 'TXT', 'NS']) assert.ok(look(null, alias, [at(type)]).includes('!CNAME_CONFLICT'), type);
  assert.ok(look(null, v({ type: 'TXT', content: null, textRef: 't', proxied: false }), [at('CNAME')]).includes('!CNAME_CONFLICT'));
  assert.deepEqual(look(null, { ...alias, proxied: true }, [at('TXT')]), ['DNS_ANSWER'], 'Cloudflare answers for a proxied alias itself');
  assert.deepEqual(look(null, { ...alias, name: 'lab.example' }, [at('MX', { name: 'lab.example' })]), ['APEX_ALIAS']);
  assert.deepEqual(look(null, v({ proxied: false }), [at('A', { name: 'b.lab.example', content: '192.0.2.1', proxied: true })]), ['ORIGIN_EXPOSED']);
  assert.deepEqual(look(null, v(), [at('A', { name: 'b.lab.example', content: '192.0.2.1', proxied: true })]), ['DNS_ANSWER']);
  assert.deepEqual(look(null, v({ type: 'TXT', content: null, textRef: 't', proxied: false }), [at('A', { name: '*.lab.example' })]), ['HIDES_WILDCARD', 'STOPS_ANSWERING']);
  assert.deepEqual(look(null, v({ name: '*.lab.example' })), ['WILDCARD']);
  assert.deepEqual(wildcardsOver('x.a.lab.example', 'lab.example'), ['*.a.lab.example', '*.lab.example']);
  // And the adapter really asks for them.
  const w = new EdgeWorld();
  w.lab.record({ type: 'A', name: '*.lab.example', content: '192.0.2.77', ttl: 300, proxied: false });
  assert.deepEqual(codes((await plan(w, 'create', REFS.newRecord, RECORD)).review?.findings), ['HIDES_WILDCARD']);
  const x = new EdgeWorld();
  assert.deepEqual(codes((await plan(x, 'create', REFS.newRecord, { ...RECORD, content: '192.0.2.10', proxied: false })).review?.findings), ['ORIGIN_EXPOSED']);
});

test('after the plan expired the same call still looks, and only looks (9)', async () => {
  const w = new EdgeWorld();
  w.lab.records[0] = { ...w.lab.records[0], proxied: false, ttl: 3600 };
  w.seen = ['before'];
  const p = await plan(w, 'update', REFS.record, { content: '192.0.2.11' });
  const grant = w.approve(p.plan.ref);
  assert.equal((await tool(w, REFS.record, 'dns-edit', p.plan.ref, grant)).status, 'pending');
  w.clock.advance(1_000_000);
  assert.deepEqual((await tool(w, REFS.record, 'dns-edit', p.plan.ref, grant)).warnings, ['dns-propagating']);
  w.seen = ['after'];
  assert.deepEqual([(await tool(w, REFS.record, 'dns-edit', p.plan.ref, grant)).status, w.lab.writes], ['ok', 1]);
  const late = new EdgeWorld();
  const t = await plan(late, 'configure', REFS.tls, { value: '1.3' });
  const g = late.approve(t.plan.ref);
  late.lab.faults.push({ fault: 'late' });
  assert.equal((await tool(late, REFS.tls, 'tls-setting', t.plan.ref, g)).status, 'unknown');
  late.clock.advance(1_000_000);
  assert.deepEqual([(await tool(late, REFS.tls, 'tls-setting', t.plan.ref, g)).status, late.lab.writes], ['ok', 1]);
});

test('an exception counts only when it covers these rules, and an unknown rule stops the plan (10)', async () => {
  for (const [parameters, code] of [[{ phases: ['http_ratelimit'] }, 'BLOCKS_NEEDED_TRAFFIC'], [{ products: ['waf'] }, 'BLOCKS_NEEDED_TRAFFIC'], [{ phase: 'current' }, 'planned'], [{ ruleset: 'current', phases: ['http_ratelimit'] }, 'planned']] as const) {
    const w = new EdgeWorld();
    w.lab.rules[0] = { ...w.lab.rules[0], action_parameters: parameters as unknown as JsonObject };
    w.lab.rules[1] = { ...w.lab.rules[1], enabled: false };
    assert.equal(await refused(plan(w, 'update', REFS.rule, { enabled: true })), code, JSON.stringify(parameters));
  }
  for (const odd of [{ action: 'execute', action_parameters: { id: 'x' } }, { ratelimit: { period: 10 } }]) {
    const w = new EdgeWorld();
    w.lab.rules[0] = { ...w.lab.rules[0], ...odd };
    assert.equal(await refused(plan(w, 'update', REFS.rule, { action: 'log' })), 'RULESET_UNREADABLE');
  }
});

test('a weaker rule is called weaker, and both kinds of sample are needed in full (11, 20)', () => {
  const c = { field: 'http.request.uri.path', operator: 'prefix' as const, values: ['/admin'] };
  const v = (change: Value = {}): Value => ({ action: 'block', enabled: true, position: 1, match: 'all', conditions: [c], ...change });
  const samples: Sample[] = [{ ref: 'home', expect: 'pass', request: { 'http.request.uri.path': '/' } }, { ref: 'far', expect: 'stopped', request: { 'http.request.uri.path': '/admin' } }];
  const look = (before: Value | null, after: Value, s = samples, others: RuleFact[] = []): string[] => codes(wafFindings('me', before, after, others, s));
  // Another rule stops the sample as well, so the samples alone show nothing.
  const twin: RuleFact[] = [{ ref: 'twin', action: 'block', enabled: true, match: 'all', conditions: [c] }];
  for (const action of ['log', 'js_challenge', 'managed_challenge']) assert.deepEqual(look(v(), v({ action }), samples, twin), ['PROTECTION_WEAKER'], action);
  assert.deepEqual(look(v({ action: 'log' }), v(), samples, twin), ['FILTERS_REQUESTS']);
  assert.deepEqual(look(v(), v({ conditions: [{ ...c, values: ['/admin/deep'] }] }), samples, twin), ['OTHER_REQUESTS', 'PROTECTION_WEAKER']);
  assert.deepEqual(look(v(), v({ match: 'any' }), samples, twin), ['OTHER_REQUESTS']);
  assert.deepEqual(look(v({ action: 'skip' }), v({ action: 'skip', conditions: [{ ...c, values: ['/y'] }] }), samples, twin), ['OTHER_REQUESTS', 'PROTECTION_WEAKER']);
  assert.deepEqual(look(v({ action: 'skip', enabled: false }), v({ action: 'skip', position: 2 }), samples, twin), ['ORDER_CHANGED', 'PROTECTION_WEAKER']);
  for (const s of [samples.slice(0, 1), samples.slice(1), [...samples, { ref: 'thin', expect: 'pass' as const, request: {} }]]) assert.deepEqual(look(null, v(), s), ['!SAMPLES_MISSING']);
});

test('a change around the target that gives the same codes still stops the write (12)', async () => {
  const cases: [string, string, Value, (w: EdgeWorld) => void][] = [
    ['the route that loses requests has another Worker', REFS.route, { pattern: 'app.lab.example/api/v2/*' }, (w) => { w.lab.routes[1] = { ...w.lab.routes[1], script: 'somebody-else' }; }],
    ['another version serves', REFS.secret, { secretVersion: 4 }, (w) => { w.lab.versions.unshift('version-0002'); w.lab.serving = [{ version_id: 'version-0002', percentage: 100 }]; }],
    ['an example visitor changed', REFS.policy, { sessionMinutes: 60 }, (w) => { w.visitors = [...w.visitors, { ref: 'ref_visitor-other-0001', admin: false, service: false, holds: [REFS.staff] }]; }],
  ];
  for (const [name, ref, change, edit] of cases) {
    const w = new EdgeWorld();
    const p = await plan(w, ref === REFS.secret ? 'configure' : 'update', ref, change);
    edit(w);
    assert.deepEqual([(await applyEdge(p.plan, w.approve(p.plan.ref), Q, w.ctx)).code, w.lab.writes], ['IMPACT_CHANGED', 0], name);
  }
});

test('TLS settings are judged together (13)', async () => {
  const s = (setting: string, value: string): Value => ({ zoneRef: 'z', setting, value });
  assert.deepEqual(codes(tlsFindings(s('ssl', 'full'), s('ssl', 'strict'), null)), ['ORIGIN_CERTIFICATE_REQUIRED', 'WHOLE_ZONE']);
  assert.ok(codes(tlsFindings(s('tls_1_3', 'on'), s('tls_1_3', 'off'), '1.3')).includes('!NO_TLS_LEFT'));
  assert.ok(!codes(tlsFindings(s('tls_1_3', 'on'), s('tls_1_3', 'off'), '1.2')).includes('!NO_TLS_LEFT'));
  assert.ok(codes(tlsFindings(s('min_tls_version', '1.2'), s('min_tls_version', '1.2'), null)).includes('!SETTINGS_UNREADABLE'));
  const w = new EdgeWorld();
  w.lab.settings.set('tls_1_3', { id: 'tls_1_3', value: 'off', editable: true });
  assert.equal(await refused(plan(w, 'configure', REFS.tls, { value: '1.3' })), 'NO_TLS_LEFT');
  w.lab.settings.delete('tls_1_3');
  assert.equal(await refused(plan(w, 'configure', REFS.tls, { value: '1.3' })), 'SETTINGS_UNREADABLE');
});

test('a shorter TTL does not shorten what resolvers already have (14)', async () => {
  const w = new EdgeWorld();
  w.lab.records[0] = { ...w.lab.records[0], proxied: false, ttl: 86_400 };
  const first = await plan(w, 'update', REFS.record, { ttlSeconds: 60 });
  await applyEdge(first.plan, w.approve(first.plan.ref), Q, w.ctx);
  w.clock.advance(200_000);
  const second = await plan(w, 'update', REFS.record, { content: '192.0.2.11' });
  assert.equal(second.review?.lagSeconds, 86_200);
  await applyEdge(second.plan, w.approve(second.plan.ref), Q, w.ctx);
  w.seen = ['before'];
  w.clock.advance(125_000);
  assert.equal((await propagation(second.plan, w.ctx)).status, 'pending');
  w.clock.advance(86_400_000);
  assert.equal((await plan(w, 'update', REFS.record, { content: '192.0.2.12' })).review?.lagSeconds, 60, 'long enough ago');
});

test('a failing store says nothing of its own (15)', async () => {
  const w = new EdgeWorld();
  const p = await plan(w, 'update', REFS.record, { content: '192.0.2.11' });
  const grant = w.approve(p.plan.ref);
  const { reviews } = w.ctx;
  const broken = { ...w.ctx, reviews: { ...reviews, get: async (ref: string) => { if (w.lab.writes) throw new Error(`db ${SECRET_VALUE}`); return reviews.get(ref); } } };
  const r = await edgeConfigure({ v: 1, ...Q, target: REFS.record, change: 'dns-edit', planRef: p.plan.ref, grantRef: grant }, broken);
  assert.deepEqual([r.status, r.warnings, w.lab.writes], ['unknown', ['source-unavailable'], 1]);
  const ask = await w.ask('configure', REFS.tls, await w.value(REFS.tls, { value: '1.3' }));
  await assert.rejects(planEdge(ask, { ...w.ctx, reviews: { ...reviews, put: async () => { throw new Error(SECRET_VALUE); } } }), (e) => e instanceof Refusal && e.code === 'SOURCE_UNAVAILABLE' && !e.message.includes(SECRET_VALUE));
});

test('a policy whose apps or order are not all known is not changed (16)', async () => {
  const w = new EdgeWorld();
  const wanted = await w.value(REFS.policy, { sessionMinutes: 60 });
  w.lab.policies.set('policy-admin', { ...w.lab.policies.get('policy-admin'), app_count: 3 });
  assert.equal(await refused(plan(w, 'update', REFS.policy, wanted)), 'SNAPSHOT_INACCESSIBLE');
  for (const precedence of [null, 1]) {
    const x = new EdgeWorld();
    x.lab.precedence = () => precedence;
    assert.equal(await refused(plan(x, 'update', REFS.policy, { sessionMinutes: 60 })), 'POLICIES_UNREADABLE');
  }
});

test('flags, calls to other Workers and requests of the origin are named (17)', () => {
  const live = { serving: 1, newestServes: true, versions: 'v', moreLogging: false };
  const v = (change: Value = {}): Value => ({ worker: 'one', compatibilityDate: '2026-06-01', compatibilityFlags: ['nodejs_compat'], bindings: [], observability: true, ...change });
  assert.deepEqual(codes(settingsFindings(v(), v({ compatibilityFlags: [] }), live)), ['RUNTIME_FLAGS_CHANGED', 'SERVES_AT_ONCE']);
  assert.deepEqual(codes(settingsFindings(v(), v({ compatibilityDate: '2026-07-01' }), live)), ['NEWER_RUNTIME', 'SERVES_AT_ONCE']);
  const to = (ref: string): Value => v({ bindings: [{ name: 'API', type: 'service', ref }] });
  assert.deepEqual(codes(settingsFindings(v(), to('a'), live)), ['CALLS_ANOTHER_WORKER', 'SERVES_AT_ONCE']);
  assert.deepEqual(codes(settingsFindings(to('a'), to('b'), live)), ['CALLS_ANOTHER_WORKER', 'SERVES_AT_ONCE']);
  assert.deepEqual(codes(settingsFindings(to('a'), to('a'), live)), ['SERVES_AT_ONCE']);
  const route = (pattern: string, worker: string | null = 'one'): Value => ({ zoneRef: 'z', pattern, worker });
  const origin = (before: Value | null, after: Value, others: { ref: string; pattern: string; worker: string | null }[] = []): boolean => codes(routeFindings(before, after, others, 'known')).includes('TAKES_FROM_ORIGIN');
  assert.ok(origin(route('a.example/x*'), route('a.example/*')) && origin(route('a.example/*', null), route('a.example/*')) && origin(route('a.example/x*'), route('a.example/*'), [{ ref: 'r', pattern: '*a.example/*', worker: null }]));
  assert.ok(!origin(route('a.example/*'), route('a.example/x*')) && !origin(route('a.example/x*'), route('a.example/y*'), [{ ref: 'r', pattern: 'a.example/*', worker: 'two' }]));
  assert.ok(codes(routeFindings(route('a.example/*'), route('a.example/*', 'two'), [], 'known')).includes('OTHER_WORKER'));
});

test('a development route never points at a Worker of another environment (18)', async () => {
  const w = new EdgeWorld();
  assert.equal(await refused(plan(w, 'update', REFS.route, { worker: 'live' })), 'WORKER_OF_OTHER_ENVIRONMENT');
});

test('a receipt for a secret claims no look at the value (19)', async () => {
  const w = new EdgeWorld();
  const p = await plan(w, 'configure', REFS.secret, { secretVersion: 4 });
  const r = await applyEdge(p.plan, w.approve(p.plan.ref), Q, w.ctx);
  assert.deepEqual([r.status, r.code, r.receipt?.observedDigest], ['ok', 'ACCEPTED_NOT_VERIFIABLE', null]);
});
