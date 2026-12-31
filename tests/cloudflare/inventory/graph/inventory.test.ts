import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type { JsonObject } from '../../../../src/core/json-schema.ts';
import { compileCatalog, loadFragments, loadReviewed, type Result } from '../../../../src/cloudflare/architecture/catalog/index.ts';
import { type AssignedScope, codesOf, type CoverageReason, createInventory, failureOf, type Inventory, INVENTORY_FRAGMENT, type InventoryItem, READERS } from '../../../../src/cloudflare/inventory/graph/index.ts';
import { ACCOUNT, counter, failure, hex, INVENTORY_OPS, page, REF_KEY, REQUEST_ID, scopeOf, type World, worker, world, ZONE } from './support/fakes.ts';

const catalog = compileCatalog([INVENTORY_FRAGMENT], { ungated: true });
const CANARY = 'canary-7f3a-do-not-show';
const inventory = (w: World, more: Partial<Parameters<typeof createInventory>[0]> = {}): Inventory =>
  createInventory({ ...w.ports, catalog, declaration: null, readers: READERS, refKey: REF_KEY, random: counter(), ...more });
const ask = (inv: Inventory, tool: string, more: object = {}): Promise<Result> => inv.call(tool, { v: 1, requestId: REQUEST_ID, target: inv.projectRef(), ...more });
const items = (r: Result): readonly InventoryItem[] => { assert.ok(r.data, `${r.status} has no data`); return (r.data as { items: InventoryItem[] }).items; };
const shown = (r: Result) => items(r).map((i) => `${i.nameAlias} ${i.state}`);
/** Answers like a provider that holds these Workers and zones, assigned or not. */
const provider = (workers: readonly string[], zones: readonly (readonly [string, string])[] = [[ZONE, ACCOUNT]]): World['answer'] => ({ operation, scope }) => {
  const zone = ([id, account]: readonly [string, string]) => ({ id, name: `${CANARY}.example`, account: { id: account, name: CANARY } });
  if (operation === 'inventory.read-worker/default') return page(workers.map((id) => ({ id, etag: `etag-${id}`, compatibility_date: '2026-08-01', last_deployed_from: CANARY })));
  if (operation === 'inventory.read-zone/default') return page(zones.filter(([, a]) => a === scope.accountId).map(zone));
  if (operation === 'inventory.zone/default') { const z = zones.find(([id]) => id === scope.zoneId); return z ? page(zone(z)) : failure('NOT_FOUND'); }
  return page({ id: scope.accountId, name: CANARY });
};
/** Everything but the audit reference, which counts up. */
const body = ({ auditId: _a, ...rest }: Result) => rest;

test('list, search and get show assigned resources only', async () => {
  const w = world(scopeOf({ resources: [worker('api'), worker('api-canary'), worker('gone')] }));
  w.answer = provider(['api', 'api-canary', 'unrelated-1', 'unrelated-2']);
  const inv = inventory(w);
  const listed = await ask(inv, 'inventory.list', { kind: 'worker' });
  assert.deepEqual([listed.status, shown(listed)], ['ok', ['api undeclared', 'api-canary undeclared', 'gone absent']]);
  assert.deepEqual(w.attempts.map((a) => a.operation), ['inventory.read-worker/default']);
  assert.equal(items(listed)[0]!.source, 'fixture', 'synthetic data says so');
  const found = await ask(inv, 'inventory.search', { kind: 'worker', aliasPrefix: 'api-' });
  assert.deepEqual(shown(found), ['api-canary undeclared']);
  const one = await inv.call('inventory.get', { v: 1, requestId: REQUEST_ID, target: items(found)[0]!.ref });
  const { resource, edges } = one.data as { resource: InventoryItem; edges: { kind: string; direction: string }[] };
  assert.deepEqual([one.status, resource.nameAlias, edges.map((e) => `${e.kind} ${e.direction}`)], ['ok', 'api-canary', ['owns in']]);
  assert.equal(w.attempts.length, 1, 'search and get read nothing');
  const all = JSON.stringify([listed, found, one, w.audit]);
  for (const hidden of ['unrelated', CANARY, ACCOUNT, 'etag-']) assert.ok(!all.includes(hidden), hidden);
});

test('a zone or an account with many resources still shows what else it is connected to', async () => {
  const names = Array.from({ length: 120 }, (_, i) => `w${String(i).padStart(3, '0')}`);
  const w = world(scopeOf({ resources: names.map((n) => worker(n)) }));
  w.answer = provider(names);
  const inv = inventory(w);
  const account = items(await ask(inv, 'inventory.list', { kind: 'account' }))[0]!.ref;
  // A kind that sorts after `owns`, so that only the rule puts it first.
  const [first, last] = [names[0]!, names.at(-1)!].map((providerId) => ({ kind: 'worker', providerId }) as const);
  const scope = { kind: 'account', providerId: ACCOUNT } as const;
  inv.session.learn(w.scope!, [{
    kind: 'worker', account: 'main', subject: first!.providerId, nodes: [], edgesOnly: true, coverage: { state: 'complete', reasons: [], calls: 1, observedAt: '2026-01-01T00:00:00.000Z' },
    edges: [{ kind: 'routesTo', from: last!, to: scope }],
  }]);
  const got = (await inv.call('inventory.get', { v: 1, requestId: REQUEST_ID, target: account })).data as { edges: { kind: string }[]; moreEdges: boolean };
  assert.deepEqual([got.edges.length, got.moreEdges, got.edges[0]!.kind, new Set(got.edges.slice(1).map((e) => e.kind))], [100, true, 'routesTo', new Set(['owns'])]);
});

test('the answer does not change with the number of unrelated resources', async () => {
  const answers = [];
  for (const extra of [0, 500]) {
    const w = world(scopeOf({ resources: [worker('api')] }));
    w.answer = provider(['api', ...Array.from({ length: extra }, (_, i) => `other-${i}`)]);
    answers.push(body(await ask(inventory(w), 'inventory.list', { kind: 'worker' })));
  }
  assert.deepEqual(answers[0], answers[1]);
});

test('unknown, foreign and unauthorized targets get the same answer and cause no read', async () => {
  const w = world(scopeOf({ resources: [worker('api')] }));
  const other = world(scopeOf({ project: 'tenant-b', resources: [worker('api')] }));
  const inv = inventory(w);
  const theirs = items(await ask(inventory(other), 'inventory.list', { kind: 'worker' }))[0]!.ref;
  const get = async (target: string) => body(await inv.call('inventory.get', { v: 1, requestId: REQUEST_ID, target }));
  const expected = { v: 1, requestId: REQUEST_ID, status: 'denied', evidenceRefs: [], observedAt: '2026-01-01T00:00:00.000Z', warnings: [], error: { code: 'DENIED', retryable: false } };
  assert.deepEqual(await get(theirs), expected);
  assert.deepEqual(await get('ref_0000000000000000000000000000000000000000'), expected);
  const list = { v: 1, requestId: REQUEST_ID, kind: 'worker' };
  assert.deepEqual(body(await inv.call('inventory.list', { ...list, target: theirs })), expected);
  assert.deepEqual(body(await inv.call('inventory.list', { ...list, target: inv.projectRef(), parentRef: theirs })), expected);
  w.scope = scopeOf({ resources: [worker('api')], allowedOps: INVENTORY_OPS.filter((o) => o !== 'inventory.list/worker') });
  assert.deepEqual(body(await ask(inv, 'inventory.list', { kind: 'worker' })), expected);
  w.scope = null;
  assert.deepEqual(body(await ask(inv, 'inventory.list', { kind: 'worker' })), expected);
  assert.equal(w.attempts.length, 0);
});

test('equal zone aliases and identities in two projects never meet', async () => {
  const a = world(scopeOf({ project: 'tenant-a' }));
  const b = world(scopeOf({ project: 'tenant-b', accounts: [{ alias: 'main', accountId: hex(0xb2), grants: ['Zone Read'] }], zones: [{ alias: 'site', zoneId: hex(0x22), account: 'main', grants: ['Zone Read'] }] }));
  const zones = [[ZONE, ACCOUNT], [hex(0x22), hex(0xb2)]] as const;
  a.answer = provider([], zones);
  b.answer = provider([], zones);
  const [ia, ib] = [inventory(a), inventory(b)];
  const [za, zb] = [items(await ask(ia, 'inventory.list', { kind: 'zone' })), items(await ask(ib, 'inventory.list', { kind: 'zone' }))];
  assert.deepEqual([za.map((z) => z.nameAlias), zb.map((z) => z.nameAlias)], [['site'], ['site']]);
  assert.notEqual(za[0]!.ref, zb[0]!.ref);
  assert.equal((await ia.call('inventory.get', { v: 1, requestId: REQUEST_ID, target: zb[0]!.ref })).status, 'denied');
  // The same zone in the same account, assigned to two environments, still has two refs.
  const production = world(scopeOf({ project: 'tenant-a', environment: 'production' }));
  production.answer = provider([], zones);
  assert.notEqual(items(await ask(inventory(production), 'inventory.list', { kind: 'zone' }))[0]!.ref, za[0]!.ref);
});

test('a zone is ours, moved, missing or hidden, and each looks different to its owner', async () => {
  const cases: [string, World['answer'], string, string[], number][] = [
    ['ours', provider([]), 'matched', [], 1],
    ['moved', provider([], [[ZONE, hex(0xbad)]]), 'inaccessible', ['ownership-changed'], 2],
    ['missing', provider([], []), 'absent', [], 2],
    ['hidden', ({ operation }) => (operation === 'inventory.read-zone/default' ? page([]) : failure('DENIED')), 'inaccessible', ['ownership-unconfirmed', 'provider-denied'], 2],
    ['refused', () => failure('DENIED'), 'inaccessible', ['provider-denied'], 2],
    ['down', () => failure('UNAVAILABLE'), 'unavailable', ['provider-unavailable'], 2],
    ['listed without a holder', ({ operation }) => page(operation === 'inventory.read-zone/default' ? [{ id: ZONE }] : { id: ZONE }), 'unknown', ['malformed-item'], 2],
  ];
  for (const [what, answer, state, reasons, calls] of cases) {
    const w = world();
    w.answer = answer;
    const [z] = items(await ask(inventory(w), 'inventory.list', { kind: 'zone' }));
    assert.deepEqual([z!.state, z!.reasons, w.attempts.length], [state, reasons, calls], what);
  }
});

test('revoking a resource, or changing any authority, forgets what was seen', async () => {
  const both: AssignedScope = scopeOf({ resources: [worker('api'), worker('jobs')] });
  const w = world(both);
  w.answer = provider(['api', 'jobs']);
  const inv = inventory(w);
  const before = items(await ask(inv, 'inventory.list', { kind: 'worker' }));
  const jobs = before.find((i) => i.nameAlias === 'jobs')!.ref;
  w.scope = scopeOf({ resources: [worker('api')], policyRevision: 'policy-2' });
  assert.equal((await inv.call('inventory.get', { v: 1, requestId: REQUEST_ID, target: jobs })).status, 'denied');
  const search = items(await ask(inv, 'inventory.search', { kind: 'worker', aliasPrefix: 'a' }));
  assert.deepEqual(search.map((i) => [i.nameAlias, i.state, i.freshness, i.source]), [['api', 'unknown', 'never', 'declared']]);
  assert.equal(search[0]!.ref, before.find((i) => i.nameAlias === 'api')!.ref, 'the ref of what is still ours stays');
  // Even a profile that forgot to raise its revision.
  w.scope = both;
  await ask(inv, 'inventory.list', { kind: 'worker' });
  w.scope = { ...both, resources: [worker('api')] };
  assert.equal((await inv.call('inventory.get', { v: 1, requestId: REQUEST_ID, target: jobs })).status, 'denied');
  // A withdrawn grant takes its facts with it.
  w.scope = both;
  await ask(inv, 'inventory.list', { kind: 'worker' });
  w.scope = { ...both, accounts: [{ ...both.accounts[0]!, grants: [] }], credentialGeneration: 2 };
  assert.deepEqual(shown(await ask(inv, 'inventory.list', { kind: 'worker' })), ['api inaccessible', 'jobs inaccessible']);
});

test('a change of authority while the provider answers gives a refusal, not data', async () => {
  const w = world(scopeOf({ resources: [worker('api')] }));
  w.answer = (a) => { w.scope = scopeOf({ resources: [worker('api')], policyRevision: 'policy-2' }); return provider(['api'])(a, new AbortController().signal); };
  assert.equal((await ask(inventory(w), 'inventory.list', { kind: 'worker' })).status, 'denied');
});

test('pages cover the list once, and a cursor fits only its own list', async () => {
  const names = Array.from({ length: 7 }, (_, i) => `w${i}`);
  const scope = scopeOf({ resources: names.map((n) => worker(n)) });
  const w = world(scope);
  w.answer = provider(names);
  const inv = inventory(w);
  const list = (limit: number, cursor?: string, more: object = {}) => ask(inv, 'inventory.list', { kind: 'worker', page: { limit, ...(cursor ? { cursor } : {}), ...more } });
  const seen: string[] = [];
  let cursor: string | undefined;
  do { const r = await list(3, cursor); seen.push(...items(r).map((i) => i.nameAlias)); cursor = r.next; } while (cursor);
  assert.deepEqual(seen, names);
  assert.equal(w.attempts.length, 1, 'later pages read nothing');

  const first = (await list(3)).next!;
  const stale = async (r: Promise<Result>, what: string) => assert.deepEqual((await r).error, { code: 'STALE', retryable: false }, what);
  await stale(list(4, first), 'another page size');
  await stale(list(3, first, { filter: { state: 'absent' } }), 'another filter');
  await stale(ask(inv, 'inventory.search', { kind: 'worker', aliasPrefix: 'w', page: { limit: 3, cursor: first } }), 'another tool');
  await stale(list(3, 'cur_00000000000000000000'), 'an invented cursor');
  await stale(ask(inventory(w), 'inventory.list', { kind: 'worker', page: { limit: 3, cursor: first } }), 'another session');
  assert.deepEqual(items(await list(3, first)).map((i) => i.nameAlias), ['w3', 'w4', 'w5'], 'it still works for its own list');
  w.scope = { ...scope, credentialGeneration: 2 };
  await stale(list(3, first), 'a rotated credential');
  w.scope = scope;
  await stale(list(3, first), 'the old credential, after everything was forgotten');
  const again = (await list(3)).next!;
  w.ports.clock.advance(5 * 60_000);
  await stale(list(3, again), 'an expired cursor');
});

test('a saved inspection page ends when assignments change without a new revision', async () => {
  const scope = scopeOf({ resources: [worker('api'), worker('jobs')] });
  const w = world(scope);
  w.answer = provider(['api', 'jobs']);
  const inv = inventory(w);
  let loads = 0;
  const inspect = (cursor?: string) => inv.session.call('inventory.list', {
    v: 1, requestId: REQUEST_ID, target: inv.projectRef(), kind: 'worker', page: { limit: 1, ...(cursor ? { cursor } : {}) },
  }, {
    'inventory.list': (call, current) => inv.session.page(call, current, async () => {
      loads++;
      const { data } = await ask(inv, 'inventory.list', { kind: 'worker' });
      assert.ok(data);
      return { items: (data as { items: readonly JsonObject[] }).items, observedAt: [], warnings: [] };
    }),
  });
  const first = await inspect();
  assert.ok(first.next);
  assert.deepEqual(shown(await inspect(first.next)), ['jobs undeclared']);

  w.scope = { ...scope, resources: [worker('api')] };
  const refused = await inspect(first.next);
  assert.deepEqual([refused.status, refused.error?.code, refused.data], ['denied', 'STALE', undefined]);
  assert.deepEqual([loads, w.attempts.length, w.audit.at(-1)?.outcome], [1, 1, 'STALE']);

  w.scope = scope;
  assert.equal((await inspect(first.next)).error?.code, 'STALE');
  assert.equal((await inspect()).status, 'ok');
  assert.deepEqual([loads, w.attempts.length], [2, 2]);
});

test('a saved page cannot resume after a denied request under withdrawn authority', async () => {
  for (const revoke of [(scope: AssignedScope) => ({ ...scope, allowedOps: [] }), () => null]) {
    const scope = scopeOf({ resources: [worker('api'), worker('jobs')] });
    const w = world(scope);
    w.answer = provider(['api', 'jobs']);
    const inv = inventory(w);
    const list = (cursor?: string) => ask(inv, 'inventory.list', { kind: 'worker', page: { limit: 1, ...(cursor ? { cursor } : {}) } });
    const first = await list();
    assert.ok(first.next);
    w.scope = revoke(scope);
    assert.equal((await list(first.next)).error?.code, 'DENIED');
    w.scope = scope;
    assert.equal((await list(first.next)).error?.code, 'STALE');
    assert.equal(w.attempts.length, 1);
  }
});

test('filters by alias, state and parent', async () => {
  const w = world(scopeOf({ resources: [worker('api'), worker('gone')] }));
  w.answer = provider(['api']);
  const inv = inventory(w);
  assert.deepEqual(shown(await ask(inv, 'inventory.list', { kind: 'worker', page: { filter: { state: 'absent' } } })), ['gone absent']);
  assert.deepEqual(shown(await ask(inv, 'inventory.list', { kind: 'worker', page: { filter: { nameAlias: 'api' } } })), ['api undeclared']);
  const [account] = items(await ask(inv, 'inventory.list', { kind: 'account' }));
  assert.equal(items(await ask(inv, 'inventory.list', { kind: 'worker', parentRef: account!.ref })).length, 2);
  const [zone] = items(await ask(inv, 'inventory.list', { kind: 'zone' }));
  assert.equal(items(await ask(inv, 'inventory.list', { kind: 'worker', parentRef: zone!.ref })).length, 0);
});

test('a failed refresh keeps the last answer, marks it stale and asks again next time', async () => {
  const w = world(scopeOf({ resources: [worker('api')] }));
  w.answer = provider(['api']);
  const inv = inventory(w);
  assert.equal((await ask(inv, 'inventory.list', { kind: 'worker' })).status, 'ok');
  w.ports.clock.advance(5 * 60_000 + 1);
  w.answer = () => failure('UNAVAILABLE');
  const old = await ask(inv, 'inventory.list', { kind: 'worker' });
  assert.deepEqual([old.status, old.error, old.warnings, old.observedAt], ['partial', { code: 'PARTIAL', retryable: true }, ['provider-unavailable', 'stale'], '2026-01-01T00:00:00.000Z']);
  assert.deepEqual(items(old).map((i) => [i.state, i.freshness, i.reasons]), [['undeclared', 'stale', ['provider-unavailable']]]);
  w.answer = provider(['api']);
  assert.equal((await ask(inv, 'inventory.list', { kind: 'worker' })).status, 'ok');
  assert.equal(w.attempts.length, 3);
});

test('one request cannot start more reads than its budget', async () => {
  const zones = Array.from({ length: 20 }, (_, i) => ({ alias: `z${i}`, zoneId: hex(0x100 + i), account: 'main', grants: ['Zone Read'] }));
  const w = world(scopeOf({ zones }));
  w.answer = provider([], []);
  const r = await ask(inventory(w, { maxReads: 5 }), 'inventory.list', { kind: 'zone' });
  assert.equal(w.attempts.length, 5);
  assert.deepEqual([r.status, r.warnings], ['partial', ['budget-spent']]);
});

test('malformed requests are refused before anything else, and leave only a code in the audit', async () => {
  const w = world(scopeOf({ resources: [worker('api')] }));
  const inv = inventory(w);
  const good = { v: 1, requestId: REQUEST_ID, target: inv.projectRef(), kind: 'worker' };
  const bad: object[] = [
    { ...good, accountId: ACCOUNT }, { ...good, url: 'https://api.cloudflare.com/' }, { ...good, kind: 'secret' }, { ...good, target: ACCOUNT }, { ...good, page: { limit: 101 } },
    { ...good, page: { filter: { name: CANARY } } }, { ...good, approved: true }, { ...good, v: 2 }, { ...good, deadlineMs: 99 },
  ];
  for (const input of bad) await assert.rejects(inv.call('inventory.list', input), /INVALID/, JSON.stringify(input));
  await assert.rejects(inv.call('inventory.zone', { v: 1, requestId: REQUEST_ID, target: inv.projectRef() }), /UNKNOWN_OPERATION/, 'an internal operation is not a tool');
  assert.equal(w.attempts.length, 0);
  assert.equal(w.audit.length, bad.length + 1);
  assert.ok(!JSON.stringify(w.audit).includes(CANARY));
  w.auditWorks = false;
  await assert.rejects(inv.call('inventory.list', good), /AUDIT_UNAVAILABLE/);
  assert.equal(w.attempts.length, 0);
});

test('1,000 resources: exact, in few calls and in reasonable time', async (t) => {
  const kinds = 1_000;
  const resources = Array.from({ length: kinds }, (_, i) => worker(`w${String(i).padStart(4, '0')}`));
  const w = world(scopeOf({ resources }));
  w.answer = provider([...resources.map((r) => r.providerId), ...Array.from({ length: 1_000 }, (_, i) => `foreign-${i}`)]);
  const inv = inventory(w);
  const start = performance.now();
  const seen = new Set<string>();
  let cursor: string | undefined;
  let pages = 0;
  do {
    const r = await ask(inv, 'inventory.list', { kind: 'worker', page: { limit: 100, ...(cursor ? { cursor } : {}) } });
    for (const i of items(r)) seen.add(i.nameAlias);
    cursor = r.next;
    pages += 1;
  } while (cursor);
  const ms = performance.now() - start;
  assert.deepEqual([...seen].sort(), resources.map((r) => r.alias));
  assert.deepEqual([pages, w.attempts.length], [10, 1]);
  t.diagnostic(`1,000 of 2,000 resources in ${pages} pages and ${w.attempts.length} provider call: ${Math.round(ms)} ms`);
  assert.ok(ms < 10_000, `${Math.round(ms)} ms`);
});

test('the operations are recorded, so the shared catalogue offers them', async () => {
  const shared = compileCatalog(await loadFragments(), { reviewed: loadReviewed() });
  const own = INVENTORY_FRAGMENT.operations.map((o) => `${o.tool}/${o.variant}`);
  assert.deepEqual(shared.unavailable.filter((u) => own.includes(u.operation)), []);
  assert.deepEqual(shared.tools.map((t) => t.name).filter((n) => n.startsWith('inventory.')), ['inventory.get', 'inventory.list', 'inventory.search'], 'provider reads are not tools');
});

test('the published examples are what the tools answer', async () => {
  const examples = JSON.parse(readFileSync('contracts/cloudflare/inventory/graph/examples.json', 'utf8')) as { name: string; tool: string; request: object; result: object }[];
  const w = world(scopeOf({ resources: [worker('api'), worker('gone')] }));
  w.answer = provider(['api', 'unrelated']);
  const inv = inventory(w);
  for (const { name, tool, request, result } of examples) assert.deepEqual(body(await inv.call(tool, request)), result, name);
});

test('a zone that leaves the account is not shown from memory, whatever the look at it says', async () => {
  for (const code of ['DENIED', 'UNAVAILABLE', 'NOT_FOUND'] as const) {
    const w = world(scopeOf({ resources: [worker('api')] }));
    w.answer = provider(['api']);
    const inv = inventory(w);
    assert.deepEqual(shown(await ask(inv, 'inventory.list', { kind: 'zone' })), ['site matched']);
    const { scope } = { scope: w.scope! };
    // A route in the zone, as another tool would have read it.
    const at = new Date(w.ports.clock.now()).toISOString();
    inv.session.learn(scope, [{
      kind: 'route', account: 'main', zone: 'site', subject: 'api', coverage: { state: 'complete', reasons: [], calls: 1, observedAt: at },
      nodes: [{ kind: 'route', providerId: 'r1', facts: {}, within: { kind: 'worker', providerId: 'api' } }], edges: [{ kind: 'routesTo', from: { kind: 'route', providerId: 'r1' }, to: { kind: 'worker', providerId: 'api' } }],
    }]);
    const routes = () => inv.graph().edges.filter((e) => e.kind === 'routesTo').length;
    assert.equal(routes(), 1);
    w.ports.clock.advance(6 * 60_000);
    w.answer = ({ operation }) => (operation === 'inventory.read-zone/default' ? page([]) : failure(code));
    const state = { DENIED: 'inaccessible', UNAVAILABLE: 'unavailable', NOT_FOUND: 'absent' }[code];
    assert.deepEqual(shown(await ask(inv, 'inventory.list', { kind: 'zone' })), [`site ${state}`], code);
    const zone = [...inv.graph().nodes.values()].find((n) => n.kind === 'zone')!;
    assert.deepEqual([inv.graph().edges.some((e) => e.to === zone.key || e.from === zone.key), code === 'NOT_FOUND' || routes() === 0], [false, true], code);
    // A later failure of the listing does not bring it back.
    w.ports.clock.advance(6 * 60_000);
    w.answer = () => failure('UNAVAILABLE');
    assert.notDeepEqual(shown(await ask(inv, 'inventory.list', { kind: 'zone' })), ['site matched'], code);
  }
});

test('an item without a readable identity could be ours, so nothing is called absent', async () => {
  for (const item of [{ name: 'api' }, { id: null }, null]) {
    const w = world(scopeOf({ resources: [worker('api')] }));
    w.answer = () => page([item]);
    const r = await ask(inventory(w), 'inventory.list', { kind: 'worker' });
    assert.deepEqual([r.status, r.warnings, shown(r)], ['partial', ['malformed-item'], ['api unknown']]);
  }
});

test('a search says what was not read', async () => {
  const w = world(scopeOf({ resources: [worker('api')] }));
  const inv = inventory(w);
  const search = () => ask(inv, 'inventory.search', { kind: 'worker', aliasPrefix: 'a', page: { filter: { state: 'undeclared' } } });
  const first = await search();
  assert.deepEqual([first.status, first.warnings, items(first)], ['partial', ['not-read'], []]);
  w.answer = () => failure('THROTTLED');
  await ask(inv, 'inventory.list', { kind: 'worker' });
  assert.deepEqual((await search()).warnings, ['throttled']);
  w.answer = provider(['api']);
  await ask(inv, 'inventory.list', { kind: 'worker' });
  assert.deepEqual([(await search()).status, shown(await search())], ['ok', ['api undeclared']]);
});

test('a part of a list is read again at once, and a whole one is not', async () => {
  const w = world(scopeOf({ resources: [worker('api')] }));
  w.answer = () => ({ ...(page([{ id: 'api' }]) as { ok: true; result: unknown; next: null; requestId: string }), incomplete: true });
  const inv = inventory(w);
  const list = () => ask(inv, 'inventory.list', { kind: 'worker' });
  assert.deepEqual([(await list()).warnings, (await list()).warnings, w.attempts.length], [['listing-incomplete'], ['listing-incomplete'], 2]);
  w.answer = provider(['api']);
  await list();
  await list();
  assert.equal(w.attempts.length, 3);
});

test('with more missing zones than one request may read, the next request goes on where it stopped', async () => {
  const zones = Array.from({ length: 70 }, (_, i) => ({ alias: `z${i}`, zoneId: hex(0x1000 + i), account: 'main', grants: ['Zone Read'] }));
  const w = world(scopeOf({ zones }));
  w.answer = ({ operation, scope }) => (operation === 'inventory.read-zone/default' ? page([]) : page({ id: scope.zoneId, account: { id: ACCOUNT } }));
  const inv = inventory(w);
  const list = () => ask(inv, 'inventory.list', { kind: 'zone', page: { limit: 100 } });
  const counts = async () => { const all = shown(await list()); return [all.filter((s) => s.endsWith(' matched')).length, w.attempts.length]; };
  assert.deepEqual(await counts(), [59, 60]);
  w.ports.clock.advance(1_000);
  assert.deepEqual((await counts())[0], 70);
});

test('a cursor outlives a read of another kind', async () => {
  const w = world(scopeOf({ resources: [worker('a'), worker('b')] }));
  w.answer = provider(['a', 'b']);
  const inv = inventory(w);
  const first = await ask(inv, 'inventory.list', { kind: 'worker', page: { limit: 1 } });
  await ask(inv, 'inventory.list', { kind: 'zone' });
  assert.deepEqual(shown(await ask(inv, 'inventory.list', { kind: 'worker', page: { limit: 1, cursor: first.next } })), ['b undeclared']);
});

test('a caller that gives up gets no answer, and causes no further call', async () => {
  const w = world(scopeOf({ resources: [worker('api')] }));
  const stop = new AbortController();
  const inv = inventory(w);
  const list = () => inv.call('inventory.list', { v: 1, requestId: REQUEST_ID, target: inv.projectRef(), kind: 'zone' }, stop.signal);
  w.answer = () => { stop.abort(); return page([]); };
  for (let i = 0; i < 2; i++) {
    const r = await list();
    assert.deepEqual([r.status, r.error?.code, r.warnings, r.data, w.attempts.length], ['unavailable', 'UNAVAILABLE', ['cancelled'], undefined, 1]);
  }
});

test('a fault and an answer that is refused are recorded, and the record never says ok', async () => {
  const w = world(scopeOf({ resources: [worker('api')] }));
  const inv = inventory(w);
  const input = { v: 1, requestId: REQUEST_ID, target: inv.projectRef() };
  const get = (handler: () => Promise<never>) => inv.session.call('inventory.get', input, { 'inventory.get': handler });
  await assert.rejects(get(async () => { throw new TypeError(CANARY); }), TypeError);
  await assert.rejects(get(async () => ({ data: { surprise: CANARY }, observedAt: [], warnings: [] }) as never), { code: 'INVALID_RESULT' });
  assert.deepEqual(w.audit.map((e) => [e.phase, e.outcome]), [['denied', 'FAULT'], ['denied', 'INVALID_RESULT']]);
  assert.ok(!JSON.stringify(w.audit).includes(CANARY));
});

test('only what can pass by itself is worth asking again', async () => {
  const w = world(scopeOf({ resources: [worker('api')] }));
  const inv = inventory(w);
  const answer = async (state: 'inaccessible' | 'unavailable', reason: CoverageReason) => {
    const c = { state, reasons: [reason], calls: 1, observedAt: '2026-01-01T00:00:00.000Z' } as const;
    const r = await inv.session.call('inventory.list', { v: 1, requestId: REQUEST_ID, target: inv.projectRef(), kind: 'worker' }, { 'inventory.list': async () => ({ data: {}, observedAt: [], warnings: codesOf(c), failure: failureOf(c) ?? null }) });
    return [r.status, r.error?.code, r.error?.retryable];
  };
  assert.deepEqual(await answer('inaccessible', 'PROVIDER_DENIED'), ['unavailable', 'UNAVAILABLE', false], 'the provider said no');
  assert.deepEqual(await answer('inaccessible', 'GRANT_MISSING'), ['denied', 'DENIED', false]);
  assert.deepEqual(await answer('unavailable', 'PROVIDER_FAILED'), ['failed', 'PROVIDER', false]);
  for (const reason of ['PROVIDER_UNAVAILABLE', 'THROTTLED', 'TIMEOUT', 'BUDGET_SPENT', 'CANCELLED'] as const) assert.equal((await answer('unavailable', reason))[2], true, reason);
  // A part that stays unreadable is not a reason to ask again.
  w.answer = () => page([{ id: 'api' }, {}]);
  const part = await ask(inv, 'inventory.list', { kind: 'worker' });
  assert.deepEqual([part.error, part.warnings], [{ code: 'PARTIAL', retryable: false }, ['malformed-item']]);
});
