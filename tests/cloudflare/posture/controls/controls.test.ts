import assert from 'node:assert/strict';
import test from 'node:test';
import { compileCatalog, loadFragments, loadReviewed } from '../../../../src/cloudflare/architecture/catalog/index.ts';
import { type Control, CONTROLS_FRAGMENT, Snapshots, type View, VIEWS } from '../../../../src/cloudflare/posture/controls/index.ts';
import { ACCOUNT, failure, hex, page, REQUEST_ID, scopeOf, type Script, uuid, ZONE } from '../../inventory/graph/support/fakes.ts';
import { ACCOUNT_GRANTS, ANSWERS, CANARY, catalog, dataOf, exact, ID, line, POLICIES, provider, RULES, SCOPE, setup, without } from './support.ts';

const answer = (operation: string, value: unknown): Script => provider({ [`controls.read-${operation}/default`]: value });

test('the operations only read, and those whose answers hold expressions or identities are sensitive', async () => {
  for (const o of CONTROLS_FRAGMENT.operations) assert.ok(o.effect === 'read' && (o.provider.kind === 'local' || (o.provider.kind === 'rest' && o.provider.method === 'GET')), o.tool);
  const risk = Object.fromEntries(CONTROLS_FRAGMENT.operations.filter((o) => o.tool === 'controls.inspect').map((o) => [o.variant, o.risk.production]));
  assert.deepEqual(risk, { dns: 'R', tls: 'R', waf: 'S', access: 'S', apiShield: 'R', gateway: 'S' });
  assert.deepEqual(catalog.tools.map((t) => t.name).filter((n) => n.startsWith('controls.')), ['controls.inspect'], 'provider reads are not tools');
  const shared = compileCatalog(await loadFragments(), { reviewed: loadReviewed() });
  assert.deepEqual(shared.unavailable.filter((u) => u.operation.startsWith('controls.')), []);
});

test('every view makes exactly these calls, all for the assigned zone or account', async () => {
  const expected: Record<View, string[]> = {
    dns: [`read-dns ${ZONE}`], tls: [`read-ssl ${ZONE}`, `read-min-tls-version ${ZONE}`], waf: [`read-rulesets ${ZONE}`, `read-ruleset ${ZONE} ${ID.managed}`, `read-ruleset ${ZONE} ${ID.rate}`],
    access: [`read-access-apps ${ACCOUNT}`, `read-access-policies ${ACCOUNT} ${ID.admin}`, `read-access-policies ${ACCOUNT} ${ID.docs}`], apiShield: [`read-api-operations ${ZONE}`], gateway: [`read-gateway-rules ${ACCOUNT}`],
  };
  for (const view of VIEWS) {
    const s = setup();
    const r = await s.ask(view);
    exact(view, dataOf(r).items);
    assert.equal(r.status, 'ok', view);
    assert.deepEqual(s.calls(), expected[view]);
    const shown = JSON.stringify([r, s.w.audit, s.controls.snapshots.get(SCOPE, dataOf(r).snapshotRef)]);
    for (const hidden of [CANARY, '192.0.2', 'example', ...Object.values(ID), ZONE, ACCOUNT, 'r-skip', 'r-rate', 'p-a', 'p-b']) assert.ok(!shown.includes(hidden), `${view} shows ${hidden}`);
  }
});

test('dns: type and proxy state of assigned records only, and absent is not the same as unseen', async () => {
  const s = setup(provider(), { ...SCOPE, resources: [...SCOPE.resources, { alias: 'gone', kind: 'dns-record', account: 'main', zone: 'site', providerId: ID.gone }] });
  const all = await s.items('dns');
  assert.deepEqual(all.map((c) => `${c['alias']} ${line(c, 'recordType', 'proxied', 'changedAt')}`), [
    'api dns-record observed A false 2026-01-02T00:00:00.000Z', 'gone dns-record absent - - -', 'www dns-record observed CNAME true 2026-01-01T00:00:00.000Z',
  ]);
  assert.deepEqual(all.map((c) => c.target), ['api', 'gone', 'www'].map((a) => s.ref(a)), 'a control points at its assigned resource');
  // The stranger in the shared zone leaves no sign, not even a malformed one.
  const strange = setup(answer('dns', [...(ANSWERS['controls.read-dns/default'] as object[]), { id: ID.strangerDns, type: 7 }, { name: CANARY }]));
  assert.equal((await strange.ask('dns')).status, 'ok');
  // One page arrives and the next does not: what is missing is unknown.
  const cut = setup(({ next }) => (next ? failure('PROVIDER') : page([(ANSWERS['controls.read-dns/default'] as object[])[0]], 'p2')));
  assert.deepEqual((await cut.items('dns')).map((c) => line(c)), ['dns-record unknown listing-incomplete provider-failed', 'dns-record observed']);
  // A record that cannot be read is unknown, not absent.
  for (const bad of [{ id: ID.api, type: 'NOT-A-TYPE', proxied: true }, { id: ID.api, type: 'A' }]) assert.equal(line((await setup(answer('dns', [bad])).items('dns'))[0]!), 'dns-record unknown malformed-item');
});

test('tls: a value that is missing, foreign or unheard of is unknown, and contradictory facts are marked', async () => {
  const tls = async (ssl: unknown, least: unknown) => (await setup(provider({ 'controls.read-ssl/default': ssl, 'controls.read-min-tls-version/default': least })).items('tls')).map((c) => line(c, 'value'));
  const least = { id: 'min_tls_version', value: '1.2' }, no = 'certificate unknown not-read -';
  assert.deepEqual(await tls({ id: 'ssl', value: 'full' }, least), ['tls-mode observed full', 'tls-minimum observed 1.2', no]);
  assert.deepEqual(await tls({ id: 'min_tls_version', value: 'full' }, { id: 'min_tls_version', value: '9.9' }), ['tls-mode unknown malformed-item -', 'tls-minimum unknown malformed-item -', no]);
  assert.deepEqual(await tls('NOT_FOUND', 'DENIED'), ['tls-mode unknown not-found -', 'tls-minimum unknown provider-denied -', no]);
  assert.deepEqual(await tls({ id: 'ssl', value: 'off' }, least), ['tls-mode observed contradictory-tls-settings off', 'tls-minimum observed contradictory-tls-settings 1.2', no]);
  assert.deepEqual(await tls({ id: 'ssl', value: 'off' }, { id: 'min_tls_version', value: '1.0' }), ['tls-mode observed off', 'tls-minimum observed 1.0', no]);
  assert.deepEqual(await tls({ id: 'ssl', value: 'off' }, 'NOT_FOUND'), ['tls-mode observed off', 'tls-minimum unknown not-found -', no]);
  const r = await setup(answer('ssl', { id: 'ssl', value: 'off' })).ask('tls');
  assert.deepEqual([r.status, r.warnings], ['partial', ['contradictory-tls-settings']]);
});

test('waf: the order of rules is kept, and each parent policy is resolved or unknown', async () => {
  const s = setup();
  const d = dataOf(await s.ask('waf'));
  assert.deepEqual(d.items.map((c) => `${(c['phase'] as string).replace('http_', '')} ${line(c, 'position', 'action', 'enabled', 'matches', 'parent')}`), [
    'request_firewall_custom waf-phase absent - - - - -',
    'request_firewall_managed waf-phase observed - - - - -',
    'request_firewall_managed waf-rule observed 1 skip yes some -',
    'request_firewall_managed waf-rule observed 2 execute yes all managed',
    'request_firewall_managed waf-rule observed 3 execute no some assigned',
    'request_firewall_managed waf-rule unknown parent-policy-not-visible 4 execute yes all unknown',
    'ratelimit waf-phase observed - - - - -',
    'ratelimit waf-rule observed 1 block yes some -',
  ]);
  assert.equal(d.items[4]!['parentRef'], s.ref('shared-rules'));
  assert.deepEqual(d.parts.map((p) => `${p.source} ${p.coverage}`), ['rulesets complete', 'ruleset-rules complete', 'account-rulesets not-read'], 'what the account adds is said to be unread');
  // A rule that cannot be read keeps its place.
  const broken = setup(provider({}, { ...RULES, [ID.rate]: { ...RULES[ID.rate], rules: [null, { id: 'b', action: 'mystery', enabled: true, expression: 'x' }, { action: 'block', expression: 'true' }, { action: 'block', expression: 'true' }] } }));
  const rules = (await broken.items('waf')).filter((c) => c.type === 'waf-rule' && c['phase'] === 'http_ratelimit');
  assert.deepEqual(rules.map((c) => line(c, 'position', 'action', 'enabled', 'matches')), [
    'waf-rule unknown rule-not-readable 1 unknown unknown unknown', 'waf-rule observed 2 other yes some', 'waf-rule unknown rule-not-readable 3 block unknown all', 'waf-rule unknown rule-not-readable 4 block unknown all',
  ]);
  assert.equal(new Set(rules.map((c) => c.ref)).size, 4);
  const whole = { id: 'a', action: 'block', enabled: true, expression: 'x' };
  for (const bad of [{ id: null }, { action: null }, { enabled: null }, { expression: ' ' }]) {
    const one = await setup(provider({}, { ...RULES, [ID.rate]: { ...RULES[ID.rate], rules: [{ ...whole, ...bad }] } })).items('waf');
    assert.equal(line(one.at(-1)!), 'waf-rule unknown rule-not-readable', JSON.stringify(bad));
  }
  // A ruleset of somebody else is in the list, but may not be resolved.
  const heads = ANSWERS['controls.read-rulesets/default'] as object[];
  const theirs = await setup(answer('rulesets', [...heads, { id: ID.strangerRules, kind: 'custom', phase: 'http_request_firewall_managed' }])).items('waf');
  assert.equal(line(theirs[5]!, 'parent'), 'waf-rule unknown parent-policy-not-visible unknown');
});

test('waf: a phase is absent only when a complete list shows none, and never protected by what was not seen', async () => {
  const phases = async (script: Script, scope = SCOPE) => (await setup(script, scope).items('waf')).filter((c) => c.type === 'waf-phase').map((c) => line(c));
  const heads = ANSWERS['controls.read-rulesets/default'] as { id: string }[];
  // Somebody else's ruleset in a shared zone.
  assert.deepEqual(await phases(provider(), without('rate-limit')), ['waf-phase absent', 'waf-phase observed', 'waf-phase unknown ruleset-not-assigned']);
  // The list ends early, in the middle of the phases.
  assert.deepEqual(await phases((a) => (a.operation.includes('rulesets') ? (a.next ? failure('THROTTLED') : page([heads[0]], 'c2')) : provider()(a, new AbortController().signal))),
    ['waf-phase unknown listing-incomplete throttled', 'waf-phase observed', 'waf-phase unknown listing-incomplete throttled']);
  // Rules that may not be read, or belong to another phase or ruleset, leave the phase unknown.
  const wrong = { ...RULES[ID.managed], phase: 'http_ratelimit' }, other = { ...RULES[ID.managed], id: ID.rate };
  for (const [rules, why] of [['DENIED', 'provider-denied'], ['NOT_FOUND', 'not-found'], [wrong, 'malformed-item'], [other, 'malformed-item'], [{ ...RULES[ID.managed], rules: undefined }, 'malformed-item']] as const) {
    assert.deepEqual((await phases(provider({}, { ...RULES, [ID.managed]: rules })))[1], `waf-phase unknown rules-not-read ${why}`);
  }
  assert.equal((await phases(answer('rulesets', [...heads, { ...heads[1], id: ID.strangerRules }])))[2], 'waf-phase unknown more-than-one-entry-point');
  assert.deepEqual(await phases(answer('rulesets', 'NOT_FOUND')), Array(3).fill('waf-phase unknown not-found'));
  // An empty entry point is a fact. It is not an absent phase, and not protection.
  const empty = await setup(provider({}, { ...RULES, [ID.rate]: { ...RULES[ID.rate], rules: [] } })).items('waf');
  assert.equal(line(empty.at(-1)!, 'rules'), 'waf-phase observed 0');
});

test('waf: 120 rulesets over three pages keep one order, whatever the pages hold', async () => {
  const heads = ANSWERS['controls.read-rulesets/default'] as object[];
  const filler = Array.from({ length: 116 }, (_, i) => ({ id: hex(0x9000 + i), kind: 'managed', phase: 'ddos_l7' }));
  const paged = (all: readonly object[]): Script => (a) => {
    if (!a.operation.includes('rulesets')) return provider()(a, new AbortController().signal);
    const at = Number(a.next ?? 0);
    return page(all.slice(at, at + 50), at + 50 < all.length ? String(at + 50) : null);
  };
  const one = await setup(paged([...heads, ...filler])).items('waf');
  const s = setup(paged([...filler, ...heads].reverse()));
  assert.deepEqual(await s.items('waf'), one);
  assert.equal(s.calls().filter((c) => c.startsWith('read-rulesets')).length, 3);
});

test('access: policies in their order, kinds of condition instead of people', async () => {
  const s = setup();
  const items = await s.items('access');
  assert.deepEqual(items.map((c) => line(c, 'alias', 'policyCoverage', 'policies', 'position', 'decision', 'shared', 'admits', 'requires', 'excludes')), [
    'access-app observed admin complete 2 - - - - - -', 'access-policy observed - - - 1 allow yes email+okta geo other', 'access-policy observed - - - 2 deny unknown everyone  ',
    'access-app observed docs complete 1 - - - - - -', 'access-policy observed - - - 1 bypass unknown everyone  ',
  ]);
  assert.equal(items[1]!.target, s.ref('admin'));
  const shared = async (more: object) => (await setup(provider({}, RULES, { ...POLICIES, [ID.admin]: [{ id: 'a', decision: 'allow', precedence: 1, include: [{ everyone: {} }], ...more }] }), without('docs')).items('access'))[1]!['shared'];
  assert.deepEqual([await shared({ reusable: true }), await shared({ reusable: false }), await shared({ reusable: null }), await shared({ reusable: 'no' }), await shared({})], ['yes', 'no', 'unknown', 'unknown', 'unknown']);
  const admin = async (list: unknown) => (await setup(provider({}, RULES, { ...POLICIES, [ID.admin]: list }), without('docs')).items('access')).map((c) => line(c, 'policyCoverage', 'position'));
  const ok = { id: 'a', decision: 'allow', precedence: 1, include: [{ everyone: {} }] };
  assert.deepEqual(await admin([]), ['access-app observed complete -'], 'no policy is a fact');
  for (const bad of ['DENIED', 'NOT_FOUND', 'PROVIDER']) assert.deepEqual(await admin(bad), ['access-app observed policies-not-read unknown -']);
  for (const same of [[ok, { ...ok, id: 'b' }, { ...ok, id: 'c', precedence: null }], [{ ...ok, id: 'c', precedence: null }, { ...ok, id: 'b' }, ok]]) assert.deepEqual(await admin(same),
    ['access-app observed complete -', 'access-policy unknown order-ambiguous - 1', 'access-policy unknown order-ambiguous - 2', 'access-policy unknown order-ambiguous precedence-missing - 3']);
  const tied = async (list: unknown) => (await setup(provider({}, RULES, { ...POLICIES, [ID.admin]: list }), without('docs')).items('access')).map((c) => c.ref);
  assert.deepEqual(await tied([ok, { ...ok, id: 'b' }]), await tied([{ ...ok, id: 'b' }, ok]), 'a tie does not follow the order of the list');
  for (const hidden of [{ include: null }, { include: [] }, { include: [{}] }, { include: [{ everyone: {}, email: {} }] }, { include: 'x' }, { require: 7 }, { require: null }, { exclude: null }, { exclude: [null] }, { decision: 'maybe' }]) {
    assert.deepEqual((await admin([{ ...ok, ...hidden }]))[1], 'access-policy unknown policy-not-readable - 1', JSON.stringify(hidden));
  }
  assert.deepEqual(await admin([ok, { decision: 'bypass' }]), ['access-app observed partial -', 'access-policy observed policies-incomplete - 1']);
  // An application that is not there is never asked for its policies.
  const none = setup(answer('access-apps', []));
  assert.deepEqual((await none.items('access')).map((c) => line(c, 'policyCoverage')), ['access-app absent unknown', 'access-app absent unknown']);
  assert.equal(none.calls().length, 1);
});

test('waf: a constant is seen in any brackets, and one that was not worked out is unknown', async () => {
  const first = async (rule: object) => line((await setup(provider({}, { ...RULES, [ID.rate]: { ...RULES[ID.rate], rules: [{ id: 'a', action: 'block', enabled: true, expression: 'x', ...rule }] } })).items('waf')).at(-1)!, 'matches', 'overrides', 'skips');
  for (const [expression, said] of [['true', 'all'], [' ( TRUE ) ', 'all'], ['((true))', 'all'], ['false', 'none'], ['(false)', 'none'], ['http.host eq "true"', 'some'], ['truehost', 'some']] as const) assert.equal(await first({ expression }), `waf-rule observed ${said} - -`, expression);
  for (const expression of ['not false', '!(false)', 'true or false', '(true) && (true)', '()', 7]) assert.equal(await first({ expression }), 'waf-rule unknown rule-not-readable unknown - -', String(expression));
});

test('waf: what a rule changes in the ruleset it runs, and what a skip leaves out, is shown or unknown', async () => {
  const seen = async (rule: object, ...fields: string[]) => {
    const items = await setup(provider({}, { ...RULES, [ID.managed]: { ...RULES[ID.managed], rules: [{ id: 'a', enabled: true, expression: 'true', ...rule }] } })).items('waf');
    return line(items.find((c) => c.type === 'waf-rule' && c['phase'] === 'http_request_firewall_managed')!, ...fields);
  };
  const run = (overrides: unknown) => seen({ action: 'execute', action_parameters: { id: ID.cloudflare, overrides } }, 'overrides');
  for (const [overrides, said] of [
    [undefined, 'none'], [null, 'none'], [{}, 'none'], [{ rules: [] }, 'none'], [{ enabled: false }, 'off'], [{ enabled: false, rules: [{ id: 'x', action: 'block' }] }, 'off'], [{ enabled: false, rules: [{ id: 'x', enabled: true }] }, 'changed'],
    [{ enabled: false, categories: [{ category: 'x', enabled: true }] }, 'changed'], [{ action: 'log' }, 'log-only'], [{ action: 'log', rules: [{ id: 'x', action: 'log' }] }, 'log-only'], [{ action: 'log', rules: [{ id: 'x', action: 'block' }] }, 'changed'],
    [{ rules: [{ id: 'x', enabled: false }] }, 'changed'], [{ enabled: true }, 'changed'], [{ sensitivity_level: 'low' }, 'changed'],
  ] as const) assert.equal(await run(overrides), `waf-rule observed ${said}`, JSON.stringify(overrides));
  for (const bad of [7, [], { enabled: 'no' }, { action: 1 }, { rules: {} }, { categories: [null] }, { rules: [{ enabled: 0 }] }, { rules: [{ action: 0 }] }]) assert.equal(await run(bad), 'waf-rule unknown rule-not-readable unknown', JSON.stringify(bad));

  const skip = (action_parameters: unknown) => seen({ action: 'skip', action_parameters }, 'skips');
  for (const [given, said] of [
    [{ ruleset: 'current' }, 'rest-of-phase'], [{ phase: 'current', products: ['waf'] }, 'other+rest-of-phase'], [{ phases: ['http_ratelimit'] }, 'http_ratelimit'], [{ phases: ['http_request_sbfm', 'http_ratelimit'] }, 'http_ratelimit+other'], [{ rulesets: [CANARY] }, 'named-rules'],
    [{ rules: { [CANARY]: [CANARY] } }, 'named-rules'], [{ products: [CANARY] }, 'other'],
  ] as const) assert.equal(await skip(given), `waf-rule observed ${said}`, JSON.stringify(given));
  for (const bad of [undefined, {}, { ruleset: CANARY }, { phases: 'http_ratelimit' }, { phases: [] }]) assert.equal(await skip(bad), 'waf-rule unknown rule-not-readable -', JSON.stringify(bad));
});

test('access: bypass and service auth come first, whatever their precedence', async () => {
  const policy = (id: string, decision: string, precedence: number) => ({ id, decision, precedence, include: [{ everyone: {} }] });
  const items = await setup(provider({}, RULES, { ...POLICIES, [ID.admin]: [policy('a', 'deny', 1), policy('b', 'non_identity', 3), policy('c', 'allow', 2), policy('d', 'bypass', 4)] }), without('docs')).items('access');
  assert.deepEqual(items.slice(1).map((c) => line(c, 'position', 'decision')), ['access-policy observed 1 non_identity', 'access-policy observed 2 bypass', 'access-policy observed 3 deny', 'access-policy observed 4 allow']);
});

test('api shield: a listed operation is not protection, and an unsupported product is unknown', async () => {
  assert.deepEqual((await setup().items('apiShield')).map((c) => line(c, 'alias', 'verb')), ['api-operation observed create-project POST', 'api-enforcement unknown not-read - -']);
  for (const [code, why] of [['NOT_FOUND', 'not-found'], ['DENIED', 'provider-denied']] as const) {
    const r = await setup(answer('api-operations', code)).ask('apiShield');
    assert.deepEqual([r.status, dataOf(r).items.map((c) => line(c)), dataOf(r).parts[0]!.coverage], ['partial', [`api-operation unknown ${why}`, 'api-enforcement unknown not-read'], 'unavailable']);
  }
  assert.equal(line((await setup(answer('api-operations', [{ operation_id: ID.create, method: 'BREW' }])).items('apiShield'))[0]!), 'api-operation unknown malformed-item');
});

test('gateway: rules in order of precedence, conditions by kind only', async () => {
  const facts = ['alias', 'position', 'action', 'filters', 'conditions'];
  assert.deepEqual((await setup().items('gateway')).map((c) => line(c, ...facts)), ['gateway-rule observed malware 1 block dns traffic', 'gateway-rule observed office 2 allow http identity']);
  const rule = (id: string, more: object) => ({ id, precedence: 5, action: 'block', enabled: true, filters: ['dns'], traffic: 'x', ...more });
  const gateway = async (...rules: object[]) => (await setup(answer('gateway-rules', rules)).items('gateway')).map((c) => line(c, 'alias', 'position'));
  assert.deepEqual(await gateway(rule(ID.malware, {}), rule(ID.office, {})), ['gateway-rule unknown order-ambiguous office 1', 'gateway-rule unknown order-ambiguous malware 2']);
  // Two rules of others with the same number say nothing about ours.
  assert.deepEqual(await gateway(rule(ID.malware, {}), rule(ID.strangerGateway, {})), ['gateway-rule observed malware 1', 'gateway-rule absent office -']);
  for (const bad of [{ traffic: null }, { identity: 7 }, { filters: 'dns' }, { enabled: undefined }]) assert.equal((await gateway(rule(ID.malware, bad), rule(ID.office, { precedence: 9 })))[0], 'gateway-rule unknown rule-not-readable malware 1', JSON.stringify(bad));
  const applies = async (more: object) => line((await setup(answer('gateway-rules', [rule(ID.malware, more)])).items('gateway')).find((c) => c['alias'] === 'malware')!, 'applies');
  const end = (expires_at: unknown) => ({ expiration: { expires_at } });
  for (const [more, said] of [
    [{}, 'always'], [{ deleted_at: null, expiration: null, schedule: null }, 'always'], [{ deleted_at: '2025-12-01T00:00:00Z' }, 'ended'], [end('2025-12-31T00:00:00Z'), 'ended'], [end('2099-01-01T00:00:00Z'), 'until-its-end'], [{ schedule: { mon: '08:00-12:30' } }, 'scheduled'],
    [{ expiration: { expires_at: '2099-01-01T00:00:00Z', expired: true } }, 'ended'], [{ expiration: { expires_at: '2099-01-01T00:00:00Z', expired: false } }, 'until-its-end'],
    [{ schedule: { mon: '08:00-12:30' }, ...end('2099-01-01T00:00:00Z') }, 'until-its-end'],
  ] as const) assert.equal(await applies(more), `gateway-rule observed ${said}`, JSON.stringify(more));
  for (const bad of [end('soon'), end(null), { expiration: 'never' }, { expiration: { expires_at: '2099-01-01T00:00:00Z', expired: 'no' } }]) assert.equal(await applies(bad), 'gateway-rule unknown rule-not-readable unknown', JSON.stringify(bad));
  assert.deepEqual(await gateway(rule(ID.malware, { precedence: -1 }), rule(ID.office, {})), ['gateway-rule unknown rules-incomplete office 1', 'gateway-rule unknown malformed-item malware -'], 'the one that was not read may come first');
});

test('a refusal before the call makes no call at all', async () => {
  const none = async (s: ReturnType<typeof setup>, view: string, target?: string, code = 'DENIED'): Promise<void> => {
    const r = await s.ask(view, target);
    assert.deepEqual([r.status, r.error?.code, r.data, s.w.attempts.length], ['denied', code, undefined, 0]);
    assert.ok(s.w.audit.length, 'the refusal is recorded');
  };
  const kinds: Record<View, string> = { dns: 'main', tls: 'www', waf: 'managed-rules', access: 'site', apiShield: 'main', gateway: 'site' };
  for (const view of VIEWS) {
    const s = setup();
    await none(s, view, s.ref(kinds[view]));
    await none(setup(), view, `ref_${'0'.repeat(40)}`);
    await none(setup(provider(), { ...SCOPE, allowedOps: SCOPE.allowedOps.filter((o) => !o.startsWith('controls.inspect')) }), view);
    await none(setup(provider(), { ...SCOPE, allowedOps: SCOPE.allowedOps.filter((o) => !o.startsWith('controls.read')) }), view);
    await none(setup(provider(), { ...SCOPE, accounts: [{ ...SCOPE.accounts[0]!, grants: [] }], zones: [{ ...SCOPE.zones[0]!, grants: [] }] }), view);
    const deny = setup();
    deny.w.decision = () => 'deny';
    await none(deny, view);
    const ended = setup(), target = ended.ref(view === 'access' || view === 'gateway' ? 'main' : 'site');
    ended.w.scope = null;
    await none(ended, view, target);
    const unrecorded = setup(), at = unrecorded.ref(view === 'access' || view === 'gateway' ? 'main' : 'site');
    unrecorded.w.auditWorks = false;
    await assert.rejects(unrecorded.ask(view, at), { code: 'AUDIT_UNAVAILABLE' });
    assert.equal(unrecorded.w.attempts.length, 0);
  }
  for (const extra of [{ view: 'secrets' }, { expression: 'true' }, { zone_id: ZONE }]) { const s = setup(); await assert.rejects(s.ask('dns', undefined, extra)); assert.equal(s.w.attempts.length, 0); }
});

test('without a sensitive grant a sensitive view shows nothing and reads nothing, also for a later page', async () => {
  const s = setup();
  s.w.decision = (_o, risk) => (risk === 'R' ? 'read' : 'needsGrant');
  for (const view of ['waf', 'access', 'gateway'] as const) { const r = await s.ask(view); assert.deepEqual([r.status, r.error?.code, r.data], ['denied', 'DENIED', undefined]); }
  assert.equal(s.w.attempts.length, 0);
  for (const view of ['dns', 'tls', 'apiShield'] as const) assert.ok(dataOf(await s.ask(view)).items.length);
  const t = setup();
  const first = await t.ask('waf', undefined, { page: { limit: 2 } });
  assert.ok(first.next);
  t.w.decision = (_o, risk) => (risk === 'R' ? 'read' : 'needsGrant');
  assert.equal((await t.ask('waf', undefined, { page: { limit: 2, cursor: first.next } })).status, 'denied');
});

test('a call that is cancelled sends nothing more', async () => {
  for (const [view, sent] of [['tls', 1], ['waf', 1], ['access', 1]] as const) {
    const stop = new AbortController();
    const s = setup((a, signal) => { stop.abort(); return provider()(a, signal); });
    const r = await s.controls.call('controls.inspect', { v: 1, requestId: '00000000-0000-4000-8000-0000000000aa', target: s.ref(view === 'access' ? 'main' : 'site'), view }, stop.signal);
    assert.deepEqual([r.data, s.w.attempts.length], [undefined, sent], view);
  }
});

test('nothing assigned means nothing asked', async () => {
  const s = setup(provider(), { ...SCOPE, resources: [] });
  for (const [view, controls] of [['dns', []], ['access', []], ['gateway', []], ['apiShield', ['api-enforcement unknown not-read']]] as const) {
    const r = await s.ask(view);
    assert.deepEqual([r.status, r.warnings, dataOf(r).items.map((c) => line(c))], ['partial', ['nothing-assigned'], controls]);
  }
  assert.equal(s.w.attempts.length, 0);
});

test('a loop, an endless list, a slow provider and a small budget all end', async () => {
  const loop = setup(() => page([], 'again'));
  assert.deepEqual((await loop.items('dns')).map((c) => line(c)), Array(2).fill('dns-record unknown listing-incomplete'));
  assert.equal(loop.w.attempts.length, 2);
  let n = 0;
  const endless = setup(() => page([], `p${++n}`));
  await endless.ask('dns');
  assert.equal(endless.w.attempts.length, 10);
  for (const [code, status] of [['THROTTLED', 'unavailable'], ['TIMEOUT', 'unavailable'], ['PROVIDER', 'failed']] as const) {
    const r = await setup(answer('dns', code)).ask('dns');
    assert.deepEqual([r.status, r.error?.code, r.data], [status, code, undefined]);
  }
  const slow = setup(() => new Promise(() => {}));
  const asked = slow.ask('tls', undefined, { deadlineMs: 1000 });
  for (let i = 0; i < 5; i++) { await new Promise(setImmediate); slow.w.ports.clock.advance(1000); }
  assert.deepEqual([(await asked).error?.code, slow.w.attempts.length], ['TIMEOUT', 1], 'the second setting is not asked for after the deadline');
  const poor = setup(provider(), SCOPE, { maxReads: 2 });
  assert.deepEqual((await poor.items('access')).map((c) => line(c, 'policyCoverage')), [
    'access-app observed complete', 'access-policy observed -', 'access-policy observed -', 'access-app observed policies-not-read unknown',
  ]);
});

test('nothing outlives the authority it was read under', async () => {
  const s = setup();
  const before = dataOf(await s.ask('dns', undefined, { page: { limit: 1 } })), next = (await s.ask('dns', undefined, { page: { limit: 1 } })).next!;
  s.w.scope = { ...SCOPE, credentialGeneration: 2 };
  assert.throws(() => s.controls.snapshots.get(s.w.scope!, before.snapshotRef), { code: 'STALE' });
  assert.equal((await s.ask('dns', undefined, { page: { limit: 1, cursor: next } })).error?.code, 'STALE');
  // Revoked while the provider answers.
  const during = setup((a) => { during.w.scope = { ...SCOPE, policyRevision: 'policy-2' }; return provider()(a, new AbortController().signal); });
  const r = await during.ask('waf');
  assert.deepEqual([r.status, r.data, during.w.attempts.length], ['denied', undefined, 1]);
});

test('a snapshot holds the whole answer, and its content digest changes only with the content', async () => {
  const snapshots = new Snapshots(setup().w.ports.clock);
  const s = setup(provider(), SCOPE, { snapshots });
  const whole = dataOf(await s.ask('waf'));
  const first = await s.ask('waf', undefined, { page: { limit: 3 } });
  const calls = s.w.attempts.length;
  const pages: Control[] = [...dataOf(first).items];
  for (let r = first; r.next;) { r = await s.ask('waf', undefined, { page: { limit: 3, cursor: r.next } }); assert.equal(dataOf(r).snapshotRef, dataOf(first).snapshotRef); pages.push(...dataOf(r).items); }
  assert.deepEqual([pages, s.w.attempts.length], [whole.items, calls]);
  const kept = snapshots.get(SCOPE, whole.snapshotRef);
  assert.deepEqual([kept.controls, kept.view, kept.target, kept.environment, kept.policyRevision], [whole.items, 'waf', s.ref('site'), 'production', 'policy-1']);
  s.w.ports.clock.advance(60_000);
  const later = dataOf(await s.ask('waf'));
  assert.notEqual(later.snapshotRef, whole.snapshotRef);
  assert.equal(snapshots.get(SCOPE, later.snapshotRef).contentDigest, kept.contentDigest);
  s.w.answer = provider({}, { ...RULES, [ID.rate]: { ...RULES[ID.rate], rules: [] } });
  assert.notEqual(snapshots.get(SCOPE, dataOf(await s.ask('waf')).snapshotRef).contentDigest, kept.contentDigest);
});

test('only what is assigned in this very zone and account is looked for', async () => {
  const other = hex(0x22), second = hex(0xa2);
  const s = setup(provider(), {
    ...SCOPE, accounts: [...SCOPE.accounts, { alias: 'second', accountId: second, grants: ACCOUNT_GRANTS }], zones: [...SCOPE.zones, { alias: 'other', zoneId: other, account: 'main', grants: ['DNS Read'] }],
    resources: [...SCOPE.resources, { alias: 'elsewhere', kind: 'dns-record', account: 'main', zone: 'other', providerId: ID.gone }, { alias: 'far', kind: 'gateway-rule', account: 'second', providerId: ID.strangerGateway }],
  });
  assert.deepEqual((await s.items('dns')).map((c) => c['alias']), ['api', 'www']);
  assert.deepEqual((await s.items('gateway')).map((c) => c['alias']), ['malware', 'office']);
});

test('every answer says that things of others were not looked at, whether or not there are any', async () => {
  const views = { dns: ['dns', 'other-dns-records'], access: ['access-apps', 'other-access-apps'], apiShield: ['api-operations', 'other-api-operations'], gateway: ['gateway-rules', 'other-gateway-rules'] } as const;
  const parts = async (s: ReturnType<typeof setup>, view: View) => dataOf(await s.ask(view)).parts.map((p) => `${p.source} ${p.coverage}`);
  for (const [view, [source, others]] of Object.entries(views) as [keyof typeof views, readonly [string, string]][]) {
    const all = await parts(setup(), view), operation = `controls.read-${source === 'dns' ? 'dns' : source}/default`, held = new Set(SCOPE.resources.map((r) => r.providerId));
    const alone = await parts(setup(provider({ [operation]: (ANSWERS[operation] as Record<string, string>[]).filter((x) => held.has(x['id'] ?? x['operation_id']!)) })), view);
    assert.ok(all.includes(`${source} complete`) && all.includes(`${others} not-read`), `${view}: ${all}`);
    assert.deepEqual(alone, all, view);
  }
});

test('a zone that moved to another account is not looked at', async () => {
  const s = setup((a) => (a.operation === 'inventory.read-zone/default' ? page([{ id: ZONE, account: { id: hex(0xbad) } }]) : provider()(a, new AbortController().signal)), { ...SCOPE, accounts: [{ ...SCOPE.accounts[0]!, grants: [...ACCOUNT_GRANTS, 'Zone Read'] }] });
  const site = s.ref('site');
  await s.inventory.call('inventory.list', { v: 1, requestId: REQUEST_ID, target: s.inventory.projectRef(), kind: 'zone' });
  const before = s.w.attempts.length;
  assert.equal((await s.ask('dns', site)).status, 'denied');
  assert.deepEqual([before, s.w.attempts.length], [1, 1]);
});

test('an answer is as old as its oldest reading, and a source is as good as all of its readings', async () => {
  const s = setup((a, signal) => { s.w.ports.clock.advance(1000); return provider()(a, signal); });
  const r = await s.ask('tls');
  assert.deepEqual([r.observedAt, dataOf(r).parts.map((p) => p.observedAt)], ['2026-01-01T00:00:01.000Z', ['2026-01-01T00:00:01.000Z', '2026-01-01T00:00:02.000Z', '2026-01-01T00:00:02.000Z']]);
  assert.equal(s.controls.snapshots.get(SCOPE, dataOf(r).snapshotRef).observedAt, r.observedAt);
  const policies = async (more: Record<string, unknown>) => dataOf(await setup(provider({}, RULES, { ...POLICIES, ...more })).ask('access')).parts[1]!;
  assert.equal((await policies({ [ID.docs]: 'DENIED' })).coverage, 'partial');
  assert.equal((await policies({ [ID.docs]: 'PROVIDER', [ID.admin]: 'PROVIDER' })).coverage, 'unavailable');
  const lost = await setup(provider({ 'controls.read-ssl/default': 'THROTTLED', 'controls.read-min-tls-version/default': 'PROVIDER' })).ask('tls');
  assert.equal(lost.error?.code, 'THROTTLED', 'the first failure is reported');
  assert.equal(dataOf(await setup(answer('ssl', 'NOT_FOUND')).ask('tls')).parts[0]!.coverage, 'unavailable');
});

test('snapshots are bounded in number and time', async () => {
  const { w } = setup(), { clock } = w.ports;
  const snapshots = new Snapshots(clock, { ttlMs: 1000, max: 2 });
  const s = (ref: string) => ({ ref, view: 'dns', target: 'x', project: 'stage', environment: 'production', policyRevision: 'p', observedAt: '', contentDigest: '', parts: [], controls: [] }) as const;
  for (const ref of ['a', 'b', 'c']) snapshots.put(SCOPE, s(ref));
  assert.throws(() => snapshots.get(SCOPE, 'a'), { code: 'STALE' });
  assert.equal(snapshots.get(SCOPE, 'b').ref, 'b');
  clock.advance(1000);
  assert.throws(() => snapshots.get(SCOPE, 'c'), { code: 'STALE' });
});

test('two projects in one shared zone see only their own controls', async () => {
  const theirs = scopeOf({
    project: 'other', environment: 'production', allowedOps: SCOPE.allowedOps, accounts: [{ alias: 'main', accountId: ACCOUNT, grants: ACCOUNT_GRANTS }], zones: SCOPE.zones,
    resources: [{ alias: 'theirs', kind: 'dns-record', account: 'main', zone: 'site', providerId: ID.strangerDns }],
  });
  const a = setup(), b = setup(provider(), theirs);
  assert.deepEqual([(await a.items('dns')).map((c) => c['alias']), (await b.items('dns')).map((c) => c['alias'])], [['api', 'www'], ['theirs']]);
  assert.notEqual(a.ref('site'), b.ref('site'));
  assert.equal((await b.ask('dns', a.ref('site'))).status, 'denied');
});

test('whatever the provider answers, only known words come out and nothing is called absent without a complete list', async () => {
  let seed = 90;
  const random = (n: number): number => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
  const junk = (): unknown => [null, 7, -1, 1.5, '', CANARY, `true ${CANARY}`, [], {}, [CANARY], { [CANARY]: CANARY }, true, uuid(random(200)), [null, [{}]]][random(14)];
  const spoil = (v: unknown): unknown => {
    if (random(12) === 0) return junk();
    if (Array.isArray(v)) return v.map(spoil);
    if (v !== null && typeof v === 'object') return Object.fromEntries(Object.entries(v).filter(() => random(25) > 0).map(([k, x]) => [k, spoil(x)]));
    return v;
  };
  const seen = new Set<string>();
  let failed = 0;
  for (let i = 0; i < 1500; i++) {
    const view = VIEWS[i % VIEWS.length]!;
    const s = setup((a, signal) => { const r = provider()(a, signal) as { result?: unknown }; return page(spoil(r.result)); });
    const r = await s.ask(view);
    assert.ok(!JSON.stringify([r, s.w.audit]).includes(CANARY), view);
    // Nothing that could be read at all: no snapshot, and so nothing that could be called absent.
    if (r.status === 'failed') { assert.deepEqual([r.data, r.error?.code], [undefined, 'PROVIDER']); failed += 1; continue; }
    const { items, parts } = dataOf(r);
    exact(view, items);
    for (const c of items) { seen.add(`${c.type} ${c.state}`); if (c.state === 'absent') assert.ok(parts[0]!.coverage === 'complete' && !parts[0]!.reasons.length); }
  }
  for (const type of ['dns-record', 'tls-mode', 'waf-phase', 'waf-rule', 'access-app', 'access-policy', 'api-operation', 'gateway-rule']) assert.ok(seen.has(`${type} observed`) && seen.has(`${type} unknown`), type);
  assert.ok(failed > 0 && failed < 300, String(failed));
});
