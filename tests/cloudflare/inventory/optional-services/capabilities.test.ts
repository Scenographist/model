import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { compileCatalog, type Evidence, loadFragments, loadReviewed, operationId, type Result } from '../../../../src/cloudflare/architecture/catalog/index.ts';
import { type AssignedResource, type AssignedScope, collect, createInventory, INVENTORY_FRAGMENT, type Observation, READERS } from '../../../../src/cloudflare/inventory/graph/index.ts';
import { CAPABILITIES, type Capability, CAPABILITY_FRAGMENT, capabilityProfile, type CapabilityProfile, containerListing, createCapabilities } from '../../../../src/cloudflare/inventory/optional-services/index.ts';
import { counter, failure, hex, page, REF_KEY, REQUEST_ID, scopeOf, type Script, uuid, world } from '../graph/support/fakes.ts';
import { integrated, missing, missingIdentity } from '../graph/support/integrated.ts';

const CANARY = 'canary-7f3a-do-not-show';
const AT = '2026-01-01T00:00:00Z';
const ISO = '2026-01-01T00:00:00.000Z';
const FRAGMENTS = [INVENTORY_FRAGMENT, CAPABILITY_FRAGMENT];
const catalog = compileCatalog(FRAGMENTS, { ungated: true });
const OPS = FRAGMENTS.flatMap((f) => f.operations.map(operationId));
const GRANTS = ['Vectorize Read', 'Workers AI Metadata Read', 'AI Gateway Metadata Read', 'Workers Metadata Read-Only', 'Workers Containers Read'];
const [APP, OBJECT] = [uuid(7), hex(0x41)];
const on = (kind: AssignedResource['kind'], alias: string, providerId: string): AssignedResource => ({ alias, kind, account: 'main', providerId });
const SCOPE: AssignedScope = scopeOf({
  allowedOps: OPS, zones: [], accounts: [{ alias: 'main', accountId: hex(0xa1), grants: GRANTS }],
  resources: [on('worker', 'api', 'app'), on('vectorize', 'search', 'app-search'), on('ai-gateway', 'gateway', 'app-gateway'), on('workflow', 'build', 'app-build'), on('container', 'render', APP), on('durable-object', 'room', OBJECT)],
});
const PROFILE: CapabilityProfile = capabilityProfile({ v: 1, project: 'stage', environment: 'preview', enabled: [...CAPABILITIES], entitlements: [], declared: null });

/** The provider read that each service starts with. */
const READ = {
  vectorize: 'capability.read-vectorize/default', workersAI: 'capability.read-models/default', aiGateway: 'capability.read-gateways/default', workflows: 'capability.read-workflows/default', containers: 'capability.read-container/default',
} as const satisfies Record<Capability, string>;
const ANSWERS: Readonly<Record<string, unknown>> = {
  [READ.vectorize]: [{ name: 'app-search', description: CANARY, created_on: AT, config: { dimensions: 768, metric: 'cosine' } }, { name: CANARY, config: { dimensions: 1 } }],
  [READ.workersAI]: [{ id: uuid(1), name: '@cf/example/small-model', description: CANARY, task: { name: 'Text Generation', description: CANARY } }, { name: '@cf/example/other', task: null }],
  [READ.aiGateway]: [{
    id: 'app-gateway', created_at: AT, authentication: true, collect_logs: true, cache_ttl: 60, rate_limiting_limit: 100, rate_limiting_interval: 60, rate_limiting_technique: 'sliding', dlp: { enabled: true, profiles: [CANARY] }, spend_limits: { enabled: false },
    otel: [{ authorization: CANARY, url: `https://${CANARY}` }], stripe: { authorization: CANARY }, logpush_public_key: CANARY, store_id: CANARY, zdr: false,
  }, { id: CANARY }],
  [READ.workflows]: [{ name: 'app-build', id: uuid(2), class_name: 'Build', script_name: 'app', created_on: AT, instances: { running: 3 } }, { name: CANARY, script_name: 'app' }],
  'capability.read-workflow-versions/default': [{ id: uuid(3), created_on: '2026-01-03T00:00:00Z' }, { id: uuid(4), created_on: AT }],
  [READ.containers]: {
    id: APP, name: CANARY, created_at: AT, account_id: hex(0xa1), instances: 2, max_instances: 5, version: 3, scheduling_policy: 'default', observability: { logs: { enabled: true } }, durable_objects: { namespace_id: OBJECT },
    configuration: { image: `registry/${CANARY}`, environment_variables: [{ name: 'KEY', value: CANARY }], authorized_keys: [{ public_key: CANARY }], command: [CANARY] }, health: { summary: 'healthy', instances: { active: 2 }, errors: [{ event: CANARY }] },
  },
};
const provider = (more: Readonly<Record<string, unknown>>): Script => (attempt) => {
  const found = { ...ANSWERS, ...more }[attempt.operation];
  return typeof found === 'function' ? (found as Script)(attempt, new AbortController().signal) : typeof found === 'string' ? failure(found as 'DENIED') : page(found ?? null);
};
interface Data { items: Record<string, unknown>[]; availability: string; reasons: string[]; [k: string]: unknown }
function setup(more: Readonly<Record<string, unknown>> = {}, profile: CapabilityProfile | null = PROFILE, scope = SCOPE) {
  const w = world(scope);
  w.answer = provider(more);
  const inventory = createInventory({ ...w.ports, catalog, declaration: null, readers: READERS, refKey: REF_KEY, random: counter() });
  const map = createCapabilities({ session: inventory.session, profile });
  const ref = (alias: string): string => inventory.session.refOf([...inventory.graph().nodes.values()].find((n) => n.alias === alias)!.key);
  const ask = async (kind: Capability, extra: object = {}): Promise<Result> => {
    const r = await map.call('capability.inspect', { v: 1, requestId: REQUEST_ID, target: inventory.projectRef(), kind, ...extra });
    for (const hidden of [CANARY, APP, OBJECT]) assert.ok(!JSON.stringify([r, w.audit]).includes(hidden), hidden);
    return r;
  };
  const look = async (kind: Capability): Promise<Data> => { const r = await ask(kind); assert.ok(r.data, `${r.status} ${r.error?.code}`); return r.data as unknown as Data; };
  return { w, inventory, map, ref, ask, look, calls: () => w.attempts.map((a) => a.operation) };
}

test('without a profile everything is off, and nothing is called', async () => {
  const other = { ...PROFILE, project: 'another' };
  const elsewhere = { ...PROFILE, environment: 'production' as const };
  for (const profile of [null, other, elsewhere, { ...PROFILE, enabled: [] }]) {
    const { look, w } = setup({}, profile);
    for (const kind of CAPABILITIES) {
      const d = await look(kind);
      assert.deepEqual([d.availability, d.reasons, d['enabled'], d['documented'], d['observed'], d.items], ['disabled', ['not-enabled-in-profile'], false, true, 'unknown', []], kind);
    }
    assert.equal(w.attempts.length, 0);
  }
});

test('one service on does not switch on another', async () => {
  const { look, calls } = setup({}, { ...PROFILE, enabled: ['vectorize'] });
  for (const kind of CAPABILITIES) await look(kind);
  assert.deepEqual(calls(), [READ.vectorize]);
});

test('each service, available', async () => {
  const { look, ref, calls } = setup();
  const details = async (kind: Capability) => { const d = await look(kind); assert.deepEqual([d.availability, d['permission'], d['observed'], d['entitled'], d['verifiedAt'], d.items.length], ['available', 'verified', 'yes', 'unknown', ISO, 1], kind); return d.items[0]!['details']; };
  assert.deepEqual(await details('vectorize'), { createdAt: ISO, dimensions: 768, metric: 'cosine' });
  assert.deepEqual(await details('aiGateway'), {
    createdAt: ISO, authentication: true, collectLogs: true, cacheSeconds: 60, rateLimit: 100, rateWindowSeconds: 60, rateTechnique: 'sliding', dlp: true, spendLimits: false, zeroRetention: false,
  });
  assert.deepEqual(await details('workflows'), { createdAt: ISO, className: 'Build', workerRef: ref('api'), workerState: 'assigned', versions: 2, latestVersionAt: '2026-01-03T00:00:00.000Z' });
  assert.deepEqual(await details('containers'), { createdAt: ISO, health: 'healthy', instances: 2, maxInstances: 5, activeInstances: 2, scheduling: 'default', revisionNumber: 3, logs: true, objectRef: ref('room'), objectState: 'assigned' });
  assert.deepEqual(calls(), [READ.vectorize, READ.aiGateway, READ.workflows, 'capability.read-workflow-versions/default', READ.containers]);
});

test('a model in the catalogue says nothing about this project', async () => {
  const { look } = setup();
  const d = await look('workersAI');
  assert.deepEqual([d.availability, d['configured'], d.items.map(({ ref: _r, ...m }) => m)], ['available', 'unknown', [{ model: '@cf/example/small-model', task: 'text-generation' }, { model: '@cf/example/other' }]]);
  assert.equal((await setup({}, { ...PROFILE, declared: ['vectorize'] }).look('workersAI'))['configured'], 'no');
  assert.equal((await setup({}, { ...PROFILE, declared: ['workersAI'] }).look('workersAI'))['configured'], 'yes');
});

test('each service, refused twice: here without a grant, and by the provider', async () => {
  for (const kind of CAPABILITIES) {
    const here = setup({}, PROFILE, { ...SCOPE, accounts: [{ ...SCOPE.accounts[0]!, grants: [] }] });
    const a = await here.ask(kind);
    const d = a.data as unknown as Data;
    assert.deepEqual([a.status, d.availability, d.reasons, d['permission'], here.w.attempts.length], ['ok', 'no-permission', ['grant-missing'], 'missing', 0], kind);
    const there = await setup({ [READ[kind]]: 'DENIED' }).ask(kind);
    const e = there.data as unknown as Data;
    assert.deepEqual([there.status, e.availability, e.reasons, e['permission'], e['observed'], e['entitled'], e['verifiedAt']], ['partial', 'unavailable', ['provider-denied'], 'refused', 'unknown', 'unknown', undefined], kind);
  }
});

test('Containers without a permission fails alone', async () => {
  const s = setup({}, PROFILE, { ...SCOPE, accounts: [{ ...SCOPE.accounts[0]!, grants: GRANTS.filter((g) => !g.includes('Containers')) }] });
  assert.deepEqual(await Promise.all(CAPABILITIES.map(async (k) => [k, (await s.look(k)).availability])), [['vectorize', 'available'], ['workersAI', 'available'], ['aiGateway', 'available'], ['workflows', 'available'], ['containers', 'no-permission']]);
  assert.ok(!s.calls().includes(READ.containers));
});

const place = { place: { account: 'main' }, items: (r: unknown) => r as unknown[], identity: (x: string) => x, project: (i: unknown) => (i as { id: string }).id };
test('the container listing stays closed until the provider names its permission', async () => {
  const { w } = setup();
  const closed = containerListing(null);
  assert.ok(!OPS.includes(operationId(closed)));
  w.scope = { ...SCOPE, allowedOps: [...OPS, operationId(closed)] };
  assert.deepEqual([(await collect(w.ports, { ...place, operation: closed })).coverage.reasons, w.attempts.length], [['NOT_ENABLED'], 0]);
  const undeclared = { ...closed, feature: { state: 'offline', reason: null } } as const;
  assert.deepEqual([(await collect(w.ports, { ...place, operation: undeclared })).coverage.reasons, w.attempts.length], [['PERMISSION_UNDECLARED'], 0]);
  const evidence: Evidence = { kind: 'synthetic', source: 'https://example.com/fixture', readOn: '2026-01-01', sha256: 'c'.repeat(64) };
  const open = containerListing(evidence);
  assert.deepEqual([open.paging?.codec, open.permissions.evidence], ['page_token', evidence]);
  w.answer = ({ next }) => (next === undefined ? page([{ id: 'a' }], 'token-1') : failure('INVALID'));
  const cut = await collect(w.ports, { ...place, operation: open });
  assert.deepEqual([cut.items, cut.coverage.state, cut.coverage.reasons, w.attempts.map((a) => a.next)], [['a'], 'partial', ['LISTING_INCOMPLETE', 'PROVIDER_FAILED'], [undefined, 'token-1']], 'an expired page token ends the list, and does not finish it');
});

test('a second page that fails leaves the rest unknown', async () => {
  const two = { ...SCOPE, resources: [...SCOPE.resources, on('ai-gateway', 'second', 'app-second')] };
  const { ask } = setup({ [READ.aiGateway]: ({ next }: { next?: string }) => (next ? failure('THROTTLED') : page([{ id: 'app-gateway' }], 'more')) }, PROFILE, two);
  const r = await ask('aiGateway');
  const d = r.data as unknown as Data;
  assert.deepEqual([r.status, d.availability, d.reasons, d.items.map((i) => [i['nameAlias'], i['state']])], ['partial', 'partial', ['listing-incomplete', 'throttled'], [['gateway', 'undeclared'], ['second', 'unknown']]]);
  const versions = await setup({ 'capability.read-workflow-versions/default': 'TIMEOUT' }).look('workflows');
  assert.deepEqual([versions.availability, (versions.items[0]!['details'] as Record<string, unknown>)['versions']], ['partial', undefined]);
});

test('entitlement: stated, absent and expired', async () => {
  const say = (entitled: boolean, validUntil: string) => ({ ...PROFILE, entitlements: CAPABILITIES.map((capability) => ({ capability, entitled, validUntil })) });
  for (const kind of CAPABILITIES) {
    const no = setup({}, say(false, '2030-01-01T00:00:00.000Z'));
    const d = await no.look(kind);
    assert.deepEqual([d.availability, d.reasons, d['entitled'], no.w.attempts.length], ['not-entitled', ['plan-does-not-include-it'], 'no', 0], kind);
  }
  assert.equal((await setup({}, say(true, '2030-01-01T00:00:00.000Z')).look('vectorize'))['entitled'], 'yes');
  assert.deepEqual([(await setup({}, say(false, ISO)).look('vectorize'))].map((d) => [d['entitled'], d.availability]), [['unknown', 'available']], 'an old statement decides nothing');
});

test('nothing assigned means nothing to look for', async () => {
  const none = { ...SCOPE, resources: [] };
  const { look, w } = setup({}, { ...PROFILE, declared: ['vectorize'] }, none);
  assert.deepEqual([(await look('vectorize')).reasons, (await look('containers')).reasons, (await look('containers'))['configured'], w.attempts.length], [['declared-but-not-assigned'], ['nothing-assigned'], 'no', 0]);
});

test('bindings that were only partly seen are not called absent', async () => {
  const { look, inventory, ref, w } = setup();
  assert.deepEqual([(await look('vectorize'))['bindingsKnown'], (await look('vectorize')).items[0]!['boundBy']], [false, []]);
  const from = { kind: 'worker', providerId: 'app' } as const;
  const seen = (whole: boolean): Observation => ({
    kind: 'worker', account: 'main', subject: 'app', nodes: [], edgesOnly: true, coverage: { state: whole ? 'complete' : 'partial', reasons: whole ? [] : ['MALFORMED_ITEM'], calls: 1, observedAt: ISO },
    edges: [{ kind: 'binds', from, to: { kind: 'vectorize', providerId: 'app-search' }, label: 'SEARCH' }], ...(whole ? { edgesComplete: [{ from, kinds: ['binds'] }] } : {}),
  });
  inventory.session.learn(w.scope!, [seen(false)]);
  const partly = await look('vectorize');
  assert.deepEqual([partly['bindingsKnown'], partly.items[0]!['boundBy']], [false, [{ ref: ref('api'), state: 'undeclared' }]]);
  inventory.session.learn(w.scope!, [seen(true)]);
  assert.equal((await look('vectorize'))['bindingsKnown'], true);
});

test('a missing resource, a wrong answer and a stranger', async () => {
  const gone = await setup({ [READ.containers]: 'NOT_FOUND' }).look('containers');
  assert.deepEqual(gone.items.map((i) => [i['state'], i['details']]), [['absent', {}]]);
  const wrong = await setup({ [READ.containers]: { id: uuid(99), name: CANARY } }).look('containers');
  assert.deepEqual([wrong.availability, wrong.items.map((i) => i['state'])], ['partial', ['unknown']]);
  const foreign = await setup({ [READ.workflows]: [{ name: 'app-build', script_name: CANARY }] }).look('workflows');
  assert.deepEqual((foreign.items[0]!['details'] as Record<string, unknown>)['workerState'], 'not-assigned');
});

test('the profile is read strictly', () => {
  const good = { v: 1, project: 'stage', environment: 'preview', enabled: ['vectorize'], entitlements: [{ capability: 'vectorize', entitled: true, validUntil: ISO }], declared: null };
  assert.deepEqual(capabilityProfile(good), good);
  const [e] = good.entitlements;
  for (const bad of [null, {}, { ...good, v: 2 }, { ...good, note: 1 }, { ...good, enabled: ['all'] }, { ...good, enabled: ['vectorize', 'vectorize'] }, { ...good, enabled: 'vectorize' }, { ...good, environment: 'staging' }, { ...good, entitlements: [e, e] }, { ...good, entitlements: [{ ...e, validUntil: 'soon' }] }]) {
    assert.throws(() => capabilityProfile(bad), { code: 'INVALID_PROFILE' }, JSON.stringify(bad));
  }
});

test('a foreign target is refused, and every operation reads with an account token', async () => {
  const { map, ref, w } = setup();
  for (const target of [ref('search'), 'ref_0000000000000000000000000000000000000000']) assert.equal((await map.call('capability.inspect', { v: 1, requestId: REQUEST_ID, target, kind: 'vectorize' })).error?.code, 'DENIED');
  assert.equal(w.attempts.length, 0);
  for (const o of CAPABILITY_FRAGMENT.operations) {
    if (o.provider.kind === 'rest') assert.deepEqual([o.provider.method, o.permissions.auth, o.exposure], ['GET', 'account-token', 'internal'], operationId(o));
    assert.deepEqual([o.effect, o.risk.production], ['read', 'R'], operationId(o));
  }
});

test('the operations are recorded, so the shared catalogue offers every service', async () => {
  const shared = compileCatalog(await loadFragments(), { reviewed: loadReviewed() });
  const own = CAPABILITY_FRAGMENT.operations.map(operationId);
  assert.deepEqual(shared.unavailable.filter((u) => own.includes(u.operation)), []);
});

test('the published examples are what the tool answers', async () => {
  const examples = JSON.parse(readFileSync('contracts/cloudflare/inventory/optional-services/examples.json', 'utf8')) as { name: string; request: object; result: object }[];
  assert.ok(examples.length >= 3);
  const { map } = setup({}, { ...PROFILE, enabled: ['aiGateway'] });
  for (const { name, request, result } of examples) {
    const { auditId: _a, ...rest } = await map.call('capability.inspect', request);
    assert.deepEqual(rest, result, name);
  }
});

for (const identity of [null, { entitlements: ['sensitive-read'], signs: true }]) test(`on the real transport${identity ? ', with the real profile, policy and ledger' : ''}, each service gives the same facts`, { skip: identity ? missingIdentity : missing }, async () => {
  // The simulator has none of these services, so their answers are the ones above.
  const w = await integrated({
    fragments: FRAGMENTS, readers: READERS, environment: 'preview', ...(identity ? { identity } : {}), grants: GRANTS, resources: () => SCOPE.resources.filter((r) => !['worker', 'durable-object'].includes(r.kind)),
    intercept: ({ operationId: id }) => (id in ANSWERS ? { status: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ success: true, result: ANSWERS[id], result_info: { total_count: Array.isArray(ANSWERS[id]) ? ANSWERS[id].length : 1 } }) } : null),
  });
  const map = createCapabilities({ session: w.session, profile: { ...PROFILE, project: 'aurora' } });
  const here = setup();
  for (const kind of CAPABILITIES) {
    const r = await w.ask(map, 'capability.inspect', { target: w.inventory.projectRef(), kind });
    const d = r.data as unknown as Data;
    const facts = ({ createdAt, details, model, task }: Record<string, unknown>) => ({ createdAt, model, task, details: { ...(details as object | undefined), workerRef: 0, workerState: 0, objectRef: 0, objectState: 0 } });
    assert.deepEqual([r.status, d.availability, d['permission'], d.items.map(facts)], ['ok', 'available', 'verified', (await here.look(kind)).items.map(facts)], kind);
    for (const hidden of [CANARY, APP, OBJECT]) assert.ok(!JSON.stringify(r).includes(hidden), hidden);
  }
  assert.deepEqual(w.failed, []);
  if (identity) assert.deepEqual(w.approved, []);
});

test('a caller that gives up causes no further call, and an unreadable item does not hide a service', async () => {
  const { w, map, inventory } = setup();
  const stop = new AbortController();
  const answer = w.answer;
  w.answer = (a, signal) => { stop.abort(); return answer(a, signal); };
  const r = await map.call('capability.inspect', { v: 1, requestId: REQUEST_ID, target: inventory.projectRef(), kind: 'workflows' }, stop.signal);
  assert.deepEqual([r.status, r.warnings, w.attempts.length], ['unavailable', ['cancelled'], 1]);
  for (const kind of ['vectorize', 'aiGateway', 'workflows'] as const) {
    const d = await setup({ [READ[kind]]: [{}] }).look(kind);
    assert.deepEqual([d.availability, d.reasons.includes('malformed-item'), d.items.map((i) => i['state'])], ['partial', true, ['unknown']], kind);
  }
});
