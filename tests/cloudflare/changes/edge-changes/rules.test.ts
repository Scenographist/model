import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Value } from '../../../../src/cloudflare/changes/planner/index.ts';
import {
  accessFindings, conditionProblems, decide, dnsFindings, enters, expressionOf, lagSeconds, overlap, parentsIn, readExpression, routeFindings, secretFindings, settingsFindings, tlsFindings, wafFindings, wins,
  type AppFact, type Condition, type DnsContext, type Finding, type PolicyFact, type RecordFact, type RouteFact, type RuleFact, type Sample, type Visitor,
} from '../../../../src/cloudflare/changes/edge-changes/index.ts';

const codes = (list: readonly Finding[]): string[] => list.map((f) => `${f.level === 'stop' ? '!' : ''}${f.code}`).sort();
const R = (n: string): string => `ref_test-${n.padEnd(16, '0')}`;

test('two routes overlap exactly when one request fits both', () => {
  const cases: [string, string, boolean][] = [
    ['a.example/*', 'a.example/api/*', true], ['a.example/api', 'a.example/api/x', false], ['a.example/api*', 'a.example/apix', true], ['*.example/*', 'a.example/x', true], ['*.example/*', 'example/x', false],
    ['*example/*', 'myexample/x', true], ['*.a.example/*', '*.example/api', true], ['a.example/API', 'a.example/api', false], ['A.example/x', 'a.example/x', true], ['a.example/*', 'b.example/*', false],
  ];
  for (const [a, b, yes] of cases) { assert.equal(overlap(a, b), yes, `${a} ${b}`); assert.equal(overlap(b, a), yes, `${b} ${a}`); }
  for (const [a, b] of [['a.example/api/*', 'a.example/*'], ['a.example/*', '*.example/api/v1/*'], ['*.b.example/*', '*.example/long/path/*'], ['a.example/x', 'a.example/x*']] as const) { assert.ok(wins(a, b)); assert.ok(!wins(b, a)); }
});

/** Slow and obvious: tries requests one by one. */
test('overlap and precedence agree with trying requests', () => {
  let seed = 7;
  const next = (n: number): number => { seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648; return Math.floor(seed / 65_536) % n; };
  const hosts = ['', 'a.', 'b.', 'a.b.'].map((h) => `${h}x`);
  const paths = ['/', '/p', '/p/q', '/p/q/r', '/z'];
  const make = (): string => `${['', '', '*'][next(3)]}${['x', '.x', 'a.x', '.b.x', 'b.x'][next(5)]}${['/', '/p', '/p/q', '/p/'][next(4)]}${['', '*'][next(2)]}`.replace(/^\./, '');
  const hit = (p: string, h: string, path: string): boolean => {
    const [host, rest] = [p.slice(0, p.indexOf('/')), p.slice(p.indexOf('/'))];
    return (host.startsWith('*') ? h.endsWith(host.slice(1)) : h === host) && (rest.endsWith('*') ? path.startsWith(rest.slice(0, -1)) : path === rest);
  };
  for (let i = 0; i < 3000; i++) {
    const [a, b] = [make(), make()];
    const both = [...hosts, 'c.a.b.x', 'q.a.x'].some((h) => [...paths, '/p/'].some((p) => hit(a, h, p) && hit(b, h, p)));
    // The other way round there may be a request that this list does not have.
    if (both) assert.ok(overlap(a, b), `${a} ${b}`);
    if (overlap(a, b) && a !== b) assert.ok(wins(a, b) !== wins(b, a), `${a} ${b}`);
  }
});

test('a route says whose requests it takes', () => {
  const route = (pattern: string, worker: string | null = 'one'): Value => ({ zoneRef: R('zone'), pattern, worker });
  const others: RouteFact[] = [{ ref: R('wide'), pattern: 'a.example/*', worker: 'two' }];
  assert.deepEqual(codes(routeFindings(null, route('a.example/x'), others, 'known')), ['SERVES_AT_ONCE', 'TAKES_REQUESTS']);
  assert.deepEqual(codes(routeFindings(null, route('a.example/x', 'two'), others, 'known')), ['SERVES_AT_ONCE']);
  assert.deepEqual(codes(routeFindings(null, route('*.example/*'), others, 'known')), ['PARTLY_SHADOWED', 'SERVES_AT_ONCE', 'TAKES_FROM_ORIGIN']);
  assert.deepEqual(codes(routeFindings(null, route('a.example/*'), others, 'known')).includes('!ROUTE_DUPLICATE'), true);
  assert.deepEqual(codes(routeFindings(null, route('a.example/x'), [{ ref: null, pattern: 'a.example/*', worker: 'two' }], 'known')), ['!UNOWNED_ROUTE', 'SERVES_AT_ONCE']);
  assert.deepEqual(codes(routeFindings(route('a.example/x'), route('a.example/y', null), [], 'unknown')), ['!WORKER_UNKNOWN', 'OLD_PATTERN_FALLS_TO', 'SERVES_AT_ONCE', 'WORKER_SWITCHED_OFF']);
});

test('a record collides with what Cloudflare would refuse or silently change', () => {
  const zone = 'lab.example';
  const v = (change: Value = {}): Value => ({ zoneRef: R('zone'), name: 'a.lab.example', type: 'A', content: '192.0.2.1', textRef: null, priority: null, proxied: true, ttlSeconds: 'auto', ...change });
  const at = (type: string, change: Partial<RecordFact> = {}): RecordFact => ({ ref: R('other'), name: 'a.lab.example', type, content: 'x', proxied: true, ttlSeconds: 300, ...change });
  const look = (after: Value, records: RecordFact[] = [], before: Value | null = null, routes: DnsContext['routes'] = []): string[] => codes(dnsFindings(before, after, { zone, records, routes }));
  assert.deepEqual(look(v()), ['DNS_ANSWER']);
  assert.deepEqual(look(v({ name: 'a.other.example' })), ['!NAME_OUTSIDE_ZONE']);
  assert.deepEqual(look(v({ name: 'evillab.example' })), ['!NAME_OUTSIDE_ZONE']);
  for (const [type, other] of [['CNAME', 'A'], ['A', 'CNAME'], ['CNAME', 'CNAME'], ['AAAA', 'CNAME']] as const) assert.ok(look(v({ type, content: 'b.example' }), [at(other)]).includes('!CNAME_CONFLICT'), `${type} ${other}`);
  assert.deepEqual(look(v(), [at('TXT'), at('MX')]), ['DNS_ANSWER']);
  assert.deepEqual(look(v(), [at('A', { proxied: false })]), ['!MIXED_PROXY', 'SHARES_NAME']);
  assert.deepEqual(look(v(), [at('A', { content: '192.0.2.1' })]), ['!DUPLICATE_RECORD', 'SHARES_NAME']);
  assert.deepEqual(look(v({ name: 'x.a.lab.example' }), [at('NS')]), ['!DELEGATED']);
  assert.deepEqual(look(v(), [at('NS', { name: 'lab.example' })]), ['DNS_ANSWER'], 'the name servers of the zone itself delegate nothing');
  assert.deepEqual(look(v({ name: 'lab.example', type: 'CNAME', content: 'b.example' })), ['APEX_ALIAS']);
  const routes = [{ ref: R('route'), pattern: 'a.lab.example/api/*', worker: 'one' }];
  assert.deepEqual(look(v({ proxied: false }), [], v(), routes), ['ORIGIN_EXPOSED', 'ROUTES_BYPASSED']);
  assert.deepEqual(look(v({ content: '192.0.2.2' }), [], v(), routes), ['SHARED_DOMAIN', 'TRAFFIC_MOVES']);
  assert.deepEqual(look(v({ type: 'AAAA', content: '2001:db8::1' }), [], v()), ['TRAFFIC_MOVES', 'TYPE_CHANGED']);
  assert.deepEqual(parentsIn('x.a.lab.example', zone), ['x.a.lab.example', 'a.lab.example']);
  assert.deepEqual([lagSeconds(null, v(), { zone: 'lab.example', records: [], routes: [] }), lagSeconds(v(), v(), { zone: 'lab.example', records: [], routes: [] }), lagSeconds(v({ proxied: false, ttlSeconds: 3600 }), v(), { zone: 'lab.example', records: [], routes: [] })], [1800, 300, 3600]);
});

test('TLS says when it protects less and when it shuts someone out', () => {
  const s = (setting: string, value: string): Value => ({ zoneRef: R('zone'), setting, value });
  const cases: [string, string, string, string[]][] = [
    ['min_tls_version', '1.2', '1.0', ['PROTECTION_WEAKER', 'WHOLE_ZONE']], ['min_tls_version', '1.0', '1.2', ['OLD_CLIENTS_REFUSED', 'WHOLE_ZONE']], ['ssl', 'full', 'flexible', ['!UNENCRYPTED_ORIGIN', 'PROTECTION_WEAKER', 'WHOLE_ZONE']], ['ssl', 'strict', 'full', ['PROTECTION_WEAKER', 'WHOLE_ZONE']],
    ['always_use_https', 'on', 'off', ['PROTECTION_WEAKER', 'WHOLE_ZONE']], ['always_use_https', 'off', 'on', ['WHOLE_ZONE']],
  ];
  for (const [setting, a, b, want] of cases) assert.deepEqual(codes(tlsFindings(s(setting, a), s(setting, b), '1.2')), want, `${setting} ${a} ${b}`);
});

const cond = (field: string, operator: Condition['operator'], ...values: string[]): Condition => ({ field, operator, values });
test('conditions become one exact expression, and only that is read back', () => {
  const good: [string, Condition[], string][] = [
    ['all', [cond('ip.src', 'in', '192.0.2.0/24', '198.51.100.7')], '(ip.src in {192.0.2.0/24 198.51.100.7})'],
    ['all', [cond('http.request.uri.path', 'prefix', '/a', '/b'), cond('http.request.method', 'not_in', 'GET', 'HEAD')], '(starts_with(http.request.uri.path, "/a") or starts_with(http.request.uri.path, "/b")) and (not http.request.method in {"GET" "HEAD"})'],
    ['any', [cond('cf.threat_score', 'ge', '50'), cond('ip.src.country', 'in', 'XX')], '(cf.threat_score ge 50) or (ip.src.country in {"XX"})'],
  ];
  for (const [match, list, text] of good) { assert.deepEqual(conditionProblems(match, list), []); assert.equal(expressionOf(match, list), text); assert.deepEqual(readExpression(text), { match, conditions: list }); }
  for (const c of [cond('ip.src', 'in', '192.0.2.300'), cond('ip.src', 'in', '192.0.2.0/33'), cond('ip.src', 'prefix', '192'), cond('ip.src.country', 'in', 'de'), cond('cf.threat_score', 'in', '5'), cond('cf.threat_score', 'prefix', '/'), cond('cf.threat_score', 'ge', '101'), cond('cf.threat_score', 'ge', '1', '2'), cond('http.request.uri.path', 'prefix', 'a'), cond('http.request.uri.path', 'ge', '/')]) assert.deepEqual(conditionProblems('all', [c]), ['WAF_CONDITION'], JSON.stringify(c));
  assert.deepEqual(conditionProblems('any', [cond('ip.src', 'in', '192.0.2.1')]), ['WAF_CONDITION'], 'it could not be read back');
  for (const text of ['true', '(ip.src eq 192.0.2.1)', '(ip.src in {192.0.2.1}) or (ip.src in {192.0.2.2}) and (ip.src in {192.0.2.3})', '(http.host in {"a" "b\\""})', '(starts_with(http.request.uri.path, "/a") and true)', '(ip.src in $list)', '((ip.src in {192.0.2.1}))', '(ip.src in  {192.0.2.1})', '']) assert.equal(readExpression(text), null, text);
});

const visitor = (path: string, ip = '203.0.113.5'): Record<string, string> => ({ 'ip.src': ip, 'http.request.uri.path': path, 'http.request.method': 'GET', 'http.host': 'a', 'ip.src.country': 'DE', 'cf.threat_score': '10' });
const rule = (action: string, ...conditions: Condition[]): RuleFact => ({ ref: R(action), action, enabled: true, match: 'all', conditions });
test('a rule is judged with the whole ruleset, in order', () => {
  const office = rule('skip', cond('ip.src', 'in', '192.0.2.0/24'));
  const block = rule('block', cond('http.request.uri.path', 'prefix', '/admin'));
  assert.equal(decide([office, block], visitor('/admin', '192.0.2.200')), 'pass');
  assert.equal(decide([block, office], visitor('/admin', '192.0.2.200')), 'stopped');
  assert.equal(decide([block], visitor('/admin', '192.0.3.1')), 'stopped');
  assert.equal(decide([{ ...block, enabled: false }, { ...block, action: 'log' }], visitor('/admin')), 'pass');
  const samples: Sample[] = [{ ref: R('office'), expect: 'pass', request: visitor('/admin', '192.0.2.9') }, { ref: R('attack'), expect: 'stopped', request: visitor('/admin') }];
  const value = (r: RuleFact, position: number, change: Value = {}): Value => ({ zoneRef: R('zone'), rulesetRef: R('set'), action: r.action, enabled: r.enabled, position, match: r.match, conditions: r.conditions, ...change });
  const look = (before: Value | null, after: Value, others: RuleFact[] | null = [office], s = samples): string[] => codes(wafFindings(R('me'), before, after, others, s));
  assert.deepEqual(look(value(block, 2), value(block, 1)), ['!BLOCKS_NEEDED_TRAFFIC', 'ORDER_CHANGED'], 'moved before the exception');
  assert.deepEqual(look(value(block, 2), value(block, 2, { enabled: false })), ['PROTECTION_WEAKER', 'RULE_SWITCHED_OFF']);
  assert.deepEqual(look(value(block, 2), value(block, 2, { action: 'managed_challenge' })), ['PROTECTION_WEAKER']);
  assert.deepEqual(look(null, value(block, 4)), ['!POSITION_BEYOND_END']);
  assert.deepEqual(look(value(block, 2), value(block, 1), null), ['!RULESET_UNREADABLE']);
  assert.deepEqual(look(value(block, 2), value(block, 1), [office], samples.slice(1)), ['!SAMPLES_MISSING']);
});

test('nobody is locked out and nobody gets in unnoticed', () => {
  const [admin, staff, stranger, robot]: Visitor[] = [{ ref: R('admin'), admin: true, service: false, holds: ['g-admin'] }, { ref: R('staff'), admin: false, service: false, holds: ['g-staff'] }, { ref: R('stranger'), admin: false, service: false, holds: [] }, { ref: R('robot'), admin: false, service: true, holds: ['t-1'] }] as [Visitor, Visitor, Visitor, Visitor];
  const all = [admin, staff, stranger, robot];
  const group = (ref: string) => ({ type: 'group', ref });
  const everyone = { type: 'everyone', ref: null };
  const p = (decision: string, include: PolicyFact['include'], more: Partial<PolicyFact> = {}): PolicyFact => ({ ref: R('me'), decision, include, exclude: [], require: [], ...more });
  assert.ok(enters([p('allow', [group('g-admin')])], admin) && !enters([p('allow', [group('g-admin')])], staff) && !enters([], admin));
  assert.ok(!enters([p('deny', [everyone]), p('allow', [everyone])], admin) && enters([p('deny', [everyone]), p('bypass', [everyone])], stranger), 'bypass comes before deny');
  assert.ok(!enters([p('allow', [everyone], { exclude: [group('g-staff')] })], staff) && !enters([p('allow', [everyone], { require: [group('g-admin')] })], staff));
  assert.ok(enters([p('non_identity', [{ type: 'any_valid_service_token', ref: null }])], robot));
  const app = (list: PolicyFact[] | null, administrative = true, ref: string | null = R('app')): AppFact => ({ ref, administrative, policies: list });
  const now = p('allow', [group('g-admin')]);
  const look = (after: Partial<PolicyFact>, apps = [app([now])], who = all): string[] => codes(accessFindings(R('me'), { ...now, ...after } as unknown as Value, apps, who));
  assert.deepEqual(look({ include: [group('g-staff')] }), ['!LAST_ADMIN', 'ACCESS_BROADENED', 'LOSES_ACCESS']);
  assert.deepEqual(look({ decision: 'deny' }), ['!LAST_ADMIN', 'LOSES_ACCESS']);
  assert.deepEqual(look({ include: [group('g-admin'), group('g-staff')] }), ['ACCESS_BROADENED']);
  assert.deepEqual(look({ include: [everyone] }), ['!ADMIN_OPEN_TO_ALL', 'ACCESS_BROADENED']);
  assert.deepEqual(look({ decision: 'deny' }, [app([now, p('allow', [group('g-admin')], { ref: R('second') })])]), ['!LAST_ADMIN', 'LOSES_ACCESS'], 'a deny before the other policy still shuts everyone out');
  assert.deepEqual(look({ include: [group('g-staff')] }, [app([now], false)]), ['ACCESS_BROADENED', 'LOSES_ACCESS']);
  assert.deepEqual(look({}), ['ACCESS_RULE']);
  assert.deepEqual(look({}, [app([now]), app([now], false, R('app2'))]), ['SHARED_POLICY']);
  assert.deepEqual([look({}, [app(null)]), look({}, [app([now], true, null)]), look({}, undefined, [admin]), look({}, undefined, [stranger])], [['!POLICIES_UNREADABLE'], ['!UNOWNED_APP'], ['!VISITORS_MISSING'], ['!VISITORS_MISSING']]);
});

test('a live edit of a Worker says what it takes away', () => {
  const b = (name: string, type: string, ref: string | null) => ({ name, type, ref });
  const v = (bindings: object[], change: Value = {}): Value => ({ worker: 'one', compatibilityDate: '2026-06-01', compatibilityFlags: [], bindings, observability: true, ...change });
  const live = { serving: 1, newestServes: true, versions: 'v', moreLogging: false };
  const look = (before: Value, after: Value, now = live): string[] => codes(settingsFindings(before, after, now)).filter((c) => c !== 'SERVES_AT_ONCE');
  const db = b('DB', 'd1', R('db'));
  assert.deepEqual(look(v([db]), v([b('DATA', 'd1', R('db'))])), ['!BINDING_RENAMED']);
  assert.deepEqual(look(v([db]), v([])), ['BINDING_REMOVED']);
  assert.deepEqual(look(v([db]), v([b('DB', 'd1', R('db2'))])), ['DATA_LEFT_BEHIND']);
  assert.deepEqual(look(v([]), v([], { compatibilityDate: '2025-01-01', observability: false })), ['LOGS_SWITCHED_OFF', 'OLDER_RUNTIME']);
  assert.deepEqual(look(v([]), v([db]), { ...live, serving: 2 }), ['!SPLIT_TRAFFIC']);
  assert.deepEqual(look(v([]), v([db]), { ...live, newestServes: false }), ['!STAGED_VERSION']);
  const s = (secretRef: string, secretVersion: number): Value => ({ worker: 'one', binding: 'KEY', secretRef, secretVersion });
  assert.deepEqual([codes(secretFindings(s('a', 3), s('a', 4), live)), codes(secretFindings(s('a', 3), s('a', 2), live)), codes(secretFindings(s('a', 3), s('b', 1), live))], [['SERVES_AT_ONCE'], ['OLDER_SECRET', 'SERVES_AT_ONCE'], ['OTHER_SECRET', 'SERVES_AT_ONCE']]);
});
