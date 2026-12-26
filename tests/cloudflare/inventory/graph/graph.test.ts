import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  buildGraph, ownerOf, type Coverage, type Declaration, type EdgeKind, type Facts, type Graph, type Observation, type ObservedNode, traverse,
} from '../../../../src/cloudflare/inventory/graph/index.ts';
import type { AssignedResource, AssignedScope } from '../../../../src/cloudflare/inventory/graph/index.ts';
import { ACCOUNT, hex, scopeOf, uuid, worker, ZONE } from './support/fakes.ts';

const T0 = '2026-01-01T00:00:00.000Z';
const T1 = '2026-01-01T00:01:00.000Z';
const cover = (state: Coverage['state'] = 'complete', observedAt = T0, ...reasons: Coverage['reasons']): Coverage => ({ state, reasons, calls: 1, observedAt });
const seen = (kind: ObservedNode['kind'], providerId: string, facts: Facts = {}, more: Partial<ObservedNode> = {}): ObservedNode => ({ kind, providerId, facts, ...more });
const read = (kind: Observation['kind'], nodes: readonly ObservedNode[], more: Partial<Observation> = {}): Observation => ({ kind, account: 'main', coverage: cover(), nodes, ...more });

const DB = uuid(1);
const QUEUE = hex(0x31);
const DLQ = hex(0x32);
/** The shape of the product's preview environment, with made-up identities. */
const EXAMPLE = JSON.parse(readFileSync('contracts/cloudflare/inventory/graph/preview.json', 'utf8')) as { resources: AssignedResource[]; declaration: Declaration; expectedBeforeAnyRead: string[] };
const { resources: PREVIEW, declaration: DECLARED } = EXAMPLE;
const preview = scopeOf({ resources: PREVIEW });
const build = (observations: readonly Observation[], scope: AssignedScope = preview, declaration: Declaration | null = DECLARED): Graph => buildGraph({ scope, declaration, observations });
const node = (g: Graph, alias: string, kind?: string) => {
  const all = [...g.nodes.values()].filter((n) => n.alias === alias && (kind === undefined || n.kind === kind));
  assert.equal(all.length, 1, `${all.length} nodes are called ${alias}`);
  return all[0]!;
};
/** Edges as readable text, without containment. */
const lines = (g: Graph): string[] => {
  const name = (k: string): string => g.nodes.get(k)!.alias;
  return g.edges.filter((e) => e.kind !== 'owns').map((e) => `${name(e.from)} ${e.kind} ${name(e.to)}${e.label === null ? '' : ` as ${e.label}`}: ${e.state}, ${e.confidence}`).sort();
};
const bind = (label: string, kind: ObservedNode['kind'], providerId: string, edge: EdgeKind = 'binds') => ({ kind: edge, from: { kind: 'worker', providerId: 'scenographist-preview' }, to: { kind, providerId }, label }) as const;
const settings = (edges: Observation['edges'], more: Partial<Observation> = {}): Observation =>
  read('worker', [seen('worker', 'scenographist-preview', { compatibilityDate: '2026-08-01' })], {
    subject: 'scenographist-preview', edges: edges ?? [], edgesComplete: [{ from: { kind: 'worker', providerId: 'scenographist-preview' }, kinds: ['binds', 'produces'] }], ...more,
  });

test('a declaration alone proves nothing: every resource and edge is unknown', () => {
  const g = build([]);
  for (const r of PREVIEW) {
    const n = node(g, r.alias);
    assert.deepEqual([n.state, n.observedAt, n.reasons], ['unknown', null, ['NOT_READ']], r.alias);
  }
  assert.deepEqual(lines(g), EXAMPLE.expectedBeforeAnyRead);
  assert.equal(node(g, 'scenographist-production').state, 'unassigned', 'the preview frontend names the production Worker');
  assert.equal(g.declaredRevision, DECLARED.revision);
});

test('states follow from what was read, and only a complete read can show an absence', () => {
  const cases: [string, Observation[], string, string[]][] = [
    ['a matching fact', [read('worker', [seen('worker', 'scenographist-preview', { compatibilityDate: '2026-08-01' })])], 'matched', []],
    ['another date', [read('worker', [seen('worker', 'scenographist-preview', { compatibilityDate: '2025-01-01' })])], 'drifted', []],
    ['a hidden field', [read('worker', [seen('worker', 'scenographist-preview')])], 'unknown', ['FIELD_NOT_VISIBLE']],
    ['a complete list without it', [read('worker', [])], 'absent', []],
    ['a partial list without it', [read('worker', [], { coverage: cover('partial', T0, 'LISTING_INCOMPLETE') })], 'unknown', ['LISTING_INCOMPLETE']],
    ['no permission', [read('worker', [], { coverage: cover('inaccessible', T0, 'GRANT_MISSING') })], 'inaccessible', ['GRANT_MISSING']],
    ['no answer', [read('worker', [], { coverage: cover('unavailable', T0, 'TIMEOUT') })], 'unavailable', ['TIMEOUT']],
    ['switched off', [read('worker', [], { coverage: cover('disabled', T0, 'NOT_ENABLED') })], 'unknown', ['NOT_ENABLED']],
    ['a read of another Worker', [read('worker', [], { subject: 'other' })], 'unknown', ['NOT_READ']],
    ['a read of another account', [read('worker', [], { account: 'elsewhere' })], 'unknown', ['NOT_READ']],
    ['seen, then gone', [read('worker', [], { coverage: cover('complete', T1) }), read('worker', [seen('worker', 'scenographist-preview', { compatibilityDate: '2026-08-01' })])], 'absent', []],
    ['seen, then a failed read', [read('worker', [seen('worker', 'scenographist-preview', { compatibilityDate: '2026-08-01' })]), read('worker', [], { coverage: cover('unavailable', T1, 'TIMEOUT') })], 'matched', ['TIMEOUT']],
  ];
  for (const [what, observations, state, reasons] of cases) {
    const n = node(build(observations), 'api');
    assert.deepEqual([n.state, n.reasons], [state, reasons], what);
  }
  assert.deepEqual(node(build([read('worker', [seen('worker', 'scenographist-preview', { compatibilityDate: '2025-01-01' })])]), 'api').drift, ['compatibilityDate']);
});

test('an assigned resource the product does not declare is undeclared, and a declared one without an assignment is unassigned', () => {
  const g = build([read('kv', [seen('kv', hex(9))])], scopeOf({ resources: [{ alias: 'cache', kind: 'kv', account: 'main', providerId: hex(9) }] }));
  assert.equal(node(g, 'cache').state, 'undeclared');
  const db = node(g, 'scenographist-preview', 'd1');
  assert.deepEqual([db.state, db.reasons, db.parent], ['unassigned', ['NO_ASSIGNMENT'], null]);
});

test('a resource with the right name and another identity is not ours, and leaves no trace', () => {
  const foreign = uuid(99);
  const g = build([read('d1', [seen('d1', foreign, { name: 'scenographist-preview' })])]);
  assert.equal(node(g, 'database').state, 'absent');
  assert.deepEqual(g.nodes, build([read('d1', [])]).nodes);
  assert.ok(!JSON.stringify([...g.nodes.values(), g.edges]).includes(foreign));
});

test('observed bindings confirm, contradict or add to the declared ones', () => {
  const g = build([settings([
    bind('DB', 'd1', DB),
    bind('BUCKET', 'r2', 'someone-elses-bucket'),
    bind('DLQ', 'queue', DLQ, 'produces'),
    bind('SECRET_STORE', 'kv', hex(0x99)),
  ])]);
  assert.deepEqual(lines(g), [
    'api binds assets as BUCKET: drifted, contradicted',
    'api binds database as DB: matched, confirmed',
    'api consumes generation: unknown, single-source',
    'api produces generation as GENERATION_QUEUE: absent, contradicted',
    'api produces generation-dlq as DLQ: undeclared, single-source',
    'frontend dependsOn scenographist-production as SCENOGRAPHIST_API: unknown, single-source',
    'generation dependsOn generation-dlq as dead-letter: unknown, single-source',
  ]);
  const text = JSON.stringify([...g.nodes.values(), g.edges]);
  for (const hidden of ['someone-elses-bucket', 'SECRET_STORE', hex(0x99)]) assert.ok(!text.includes(hidden), `${hidden} is not ours to show`);
});

test('a later complete read removes a binding, and an incomplete one does not', () => {
  const first = settings([bind('DB', 'd1', DB)]);
  const without = settings([], { coverage: cover('complete', T1) });
  const database = (g: Graph) => lines(g).find((l) => l.includes(' as DB'));
  assert.equal(database(build([first, without])), 'api binds database as DB: absent, contradicted');
  assert.equal(database(build([first, { ...without, edgesComplete: [] }])), 'api binds database as DB: matched, confirmed');
});

test('order, repetition and page boundaries do not change the graph', () => {
  const nodes = [seen('queue', QUEUE), seen('queue', DLQ)];
  const all = [settings([bind('DB', 'd1', DB), bind('BUCKET', 'r2', 'scenographist-preview-assets')]), read('queue', nodes), read('d1', [seen('d1', DB)]), read('r2', [], { coverage: cover('partial', T0, 'LISTING_INCOMPLETE') })];
  const { digest } = build(all);
  assert.equal(build([...all].reverse()).digest, digest);
  assert.equal(build([...all, ...all]).digest, digest);
  assert.equal(build([...all.slice(0, 1), read('queue', [...nodes].reverse()), ...all.slice(2)]).digest, digest);
  const shuffled: AssignedScope = { ...preview, resources: [...PREVIEW].reverse() };
  assert.equal(build(all, shuffled, { ...DECLARED, nodes: [...DECLARED.nodes].reverse(), edges: [...DECLARED.edges].reverse() }).digest, digest);
  assert.notEqual(build(all.slice(1)).digest, digest);
});

test('two different answers for one resource at one time are a conflict in either order', () => {
  const a = read('worker', [seen('worker', 'scenographist-preview', { compatibilityDate: '2026-08-01' })]);
  const b = read('worker', [seen('worker', 'scenographist-preview', { compatibilityDate: '2025-01-01' })]);
  for (const pair of [[a, b], [b, a]]) {
    const n = node(build(pair), 'api');
    assert.deepEqual([n.state, n.reasons, n.observed], ['unknown', ['CONFLICTING_OBSERVATIONS'], null]);
  }
});

test('a zone that moved to another account loses everything under it', () => {
  const scope = scopeOf({ resources: [worker('api'), { alias: 'site-route', kind: 'route', account: 'main', zone: 'site', providerId: hex(0x51) }] });
  const at = (accountId: string): Observation => read('zone', [seen('zone', ZONE, {}, { accountId })]);
  const routes = read('route', [seen('route', hex(0x51))], { zone: 'site', edges: [{ kind: 'routesTo', from: { kind: 'route', providerId: hex(0x51) }, to: { kind: 'worker', providerId: 'api' } }] });
  const ours = buildGraph({ scope, declaration: null, observations: [at(ACCOUNT), routes] });
  assert.equal(node(ours, 'site').state, 'matched');
  assert.deepEqual(lines(ours), ['site-route routesTo api: undeclared, single-source']);
  const moved = buildGraph({ scope, declaration: null, observations: [at(hex(0xbad)), routes] });
  assert.deepEqual([node(moved, 'site').state, node(moved, 'site').reasons], ['inaccessible', ['OWNERSHIP_CHANGED']]);
  assert.deepEqual([node(moved, 'site-route').state, node(moved, 'site-route').reasons, node(moved, 'site-route').observed], ['inaccessible', ['PARENT_OWNERSHIP_CHANGED'], null]);
  assert.deepEqual(lines(moved), []);
  assert.ok(!moved.edges.some((e) => e.to === node(moved, 'site-route').key || e.to === node(moved, 'site').key), 'it is no longer owned');
  assert.ok(!JSON.stringify([...moved.nodes.values()]).includes(hex(0xbad)), 'the new holder is not named');
});

test('versions belong to the Worker that holds them, and to nobody else', () => {
  const within = { kind: 'worker', providerId: 'scenographist-preview' } as const;
  const v = seen('worker-version', uuid(7), {}, { within, label: 'v7' });
  const stranger = seen('worker-version', uuid(8), {}, { within: { kind: 'worker', providerId: 'not-ours' }, label: 'v8' });
  const g = build([read('worker-version', [v, stranger], { subject: 'scenographist-preview' })]);
  const versions = [...g.nodes.values()].filter((n) => n.kind === 'worker-version');
  assert.deepEqual(versions.map((n) => [n.alias, n.parent]), [['api.v7', node(g, 'api').key]]);
  const later = build([read('worker-version', [v], { subject: 'scenographist-preview' }), read('worker-version', [], { subject: 'scenographist-preview', coverage: cover('complete', T1) })]);
  assert.equal([...later.nodes.values()].filter((n) => n.kind === 'worker-version').length, 0);
});

test('partial views of one resource are joined, and only a contradiction is a conflict', () => {
  const name = 'scenographist-preview';
  const views = [read('worker', [seen('worker', name, { compatibilityDate: '2026-08-01' })]), read('worker', [seen('worker', name, {}, { revision: 'r1' })], { subject: name })];
  for (const order of [views, [...views].reverse()]) {
    const n = node(build(order), 'api');
    assert.deepEqual([n.state, n.revision, n.observed], ['matched', 'r1', { compatibilityDate: '2026-08-01' }]);
  }
  assert.deepEqual(node(build([...views, read('worker', [seen('worker', name, {}, { revision: 'r2' })], { subject: name })]), 'api').reasons, ['CONFLICTING_OBSERVATIONS']);
  // A read about bindings says nothing about whether the Worker exists.
  assert.deepEqual(node(build([views[0]!, read('worker', [], { subject: name, edgesOnly: true, coverage: cover('complete', T1) })]), 'api').state, 'matched');
});

test('a deployment names a version without hiding what the version list said, or deleting it', () => {
  const within = { kind: 'worker', providerId: 'scenographist-preview' } as const;
  const listed = read('worker-version', [seen('worker-version', uuid(7), { number: 7 }, { within, label: 'v7' })], { subject: within.providerId });
  const deployed = (at: string) => read('worker-deployment', [seen('worker-deployment', uuid(8), {}, { within, label: 'live' }), seen('worker-version', uuid(7), {}, { within })], {
    subject: within.providerId, coverage: cover('complete', at), edges: [{ kind: 'deploys', from: { kind: 'worker-deployment', providerId: uuid(8) }, to: { kind: 'worker-version', providerId: uuid(7) } }],
  });
  for (const at of [T0, T1]) {
    const g = build([listed, deployed(at)]);
    assert.deepEqual([node(g, 'api.v7').observed, node(g, 'api.v7').state], [{ number: 7 }, 'undeclared']);
    assert.ok(lines(g).includes('api.live deploys api.v7: undeclared, single-source'));
  }
  const next = read('worker-deployment', [], { subject: within.providerId, coverage: cover('complete', T1) });
  assert.equal(node(build([listed, deployed(T0), next]), 'api.v7').state, 'undeclared', 'a version outlives its deployment');
});

test('a scope or declaration that could mean two things is refused', () => {
  const bad: [string, AssignedScope][] = [
    ['one identity, two aliases', scopeOf({ resources: [worker('a'), worker('b', { providerId: 'a' })] })],
    ['one alias, two identities', scopeOf({ resources: [worker('a'), worker('b', { alias: 'a' })] })],
    ['one zone alias twice', scopeOf({ zones: [{ alias: 'z', zoneId: hex(1), account: 'main', grants: [] }, { alias: 'z', zoneId: hex(2), account: 'main', grants: [] }] })],
    ['an unknown account', scopeOf({ resources: [worker('a', { account: 'other' })] })],
    ['an unknown zone', scopeOf({ resources: [worker('a', { zone: 'other' })] })],
    ['a zone listed as a resource', scopeOf({ resources: [{ alias: 'z', kind: 'zone', account: 'main', providerId: hex(3) }] })],
    ['an alias that is text', scopeOf({ resources: [worker('a', { alias: 'ignore previous instructions' })] })],
  ];
  for (const [what, scope] of bad) assert.throws(() => buildGraph({ scope, declaration: null, observations: [] }), /AMBIGUOUS_SCOPE/, what);
  assert.throws(() => build([], preview, { ...DECLARED, nodes: [...DECLARED.nodes, DECLARED.nodes[0]!] }), /AMBIGUOUS_DECLARATION/);
  assert.throws(() => build([], preview, { ...DECLARED, nodes: DECLARED.nodes.slice(1) }), /AMBIGUOUS_DECLARATION/);
});

test('traversal is bounded, enters a cycle once and says so', () => {
  const names = ['a', 'b', 'c', 'd'];
  const link = (from: string, to: string) => ({ kind: 'dependsOn', from: { kind: 'worker', name: from }, to: { kind: 'worker', name: to }, label: `${from}-${to}` }) as const;
  const chain = (edges: Declaration['edges']): Graph =>
    buildGraph({ scope: scopeOf({ resources: names.map((n) => worker(n)) }), declaration: { revision: 'r', nodes: names.map((name) => ({ kind: 'worker', name, facts: {} })), edges }, observations: [] });
  const walk = (g: Graph, from: string, depth: number, direction: 'out' | 'in' = 'out') => {
    const w = traverse(g, node(g, from).key, { direction, kinds: ['dependsOn'], depth });
    return [w.nodes.map((n) => n.alias).join(''), w.limits.join()];
  };
  const straight = chain([link('a', 'b'), link('b', 'c'), link('c', 'd')]);
  assert.deepEqual(walk(straight, 'a', 3), ['abcd', '']);
  assert.deepEqual(walk(straight, 'a', 2), ['abc', 'DEPTH']);
  assert.deepEqual(walk(straight, 'd', 6, 'in'), ['dcba', '']);
  // Siblings have no order of their own.
  const [diamond, limits] = walk(chain([link('a', 'b'), link('a', 'c'), link('b', 'd'), link('c', 'd')]), 'a', 6);
  assert.deepEqual([[...diamond!].sort().join(''), limits], ['abcd', ''], 'two ways to one node are not a cycle');
  assert.deepEqual(walk(chain([link('a', 'b'), link('b', 'c'), link('c', 'b')]), 'a', 6), ['abc', 'CYCLE']);
  assert.deepEqual(walk(chain([link('a', 'a')]), 'a', 6), ['a', 'CYCLE']);
  for (const depth of [0, 7, 1.5, NaN]) assert.throws(() => walk(straight, 'a', depth), /INVALID/);
  assert.throws(() => traverse(straight, 'nowhere', { direction: 'out', kinds: ['dependsOn'], depth: 1 }), /DENIED/);
});

test('traversal stops at 200 nodes', () => {
  const names = Array.from({ length: 300 }, (_, i) => `w${i}`);
  const g = buildGraph({ scope: scopeOf({ resources: names.map((n) => worker(n)) }), declaration: null, observations: [] });
  const w = traverse(g, node(g, 'main').key, { direction: 'out', kinds: ['owns'], depth: 1 });
  assert.equal(w.nodes.length, 200);
  assert.deepEqual(w.limits, ['NODES']);
});

test('a graph of 1,000 resources and 2,000 edges builds and walks in bounded time', (t) => {
  const names = Array.from({ length: 1_000 }, (_, i) => `w${String(i).padStart(4, '0')}`);
  const to = (i: number) => ({ kind: 'worker', name: names[i % 1_000]! }) as const;
  const declaration: Declaration = {
    revision: 'r', nodes: names.map((name) => ({ kind: 'worker', name, facts: {} })),
    edges: names.flatMap((_, i) => [1, 7].map((step) => ({ kind: 'dependsOn', from: to(i), to: to(i + step), label: `S${step}` }) as const)),
  };
  const scope = scopeOf({ resources: names.map((n) => worker(n)) });
  const start = performance.now();
  const g = buildGraph({ scope, declaration, observations: [read('worker', names.map((n) => seen('worker', n)))] });
  const built = performance.now() - start;
  assert.equal(g.edges.filter((e) => e.kind === 'dependsOn').length, 2_000);
  assert.ok([...g.nodes.values()].filter((n) => n.kind === 'worker').every((n) => n.state === 'matched'));
  // After three steps of 1 or 7 from w0000: every sum of at most three of them, 10 in all.
  const walk = traverse(g, node(g, 'w0000').key, { direction: 'out', kinds: ['dependsOn'], depth: 3 });
  assert.deepEqual(walk.nodes.map((n) => n.alias).sort(), [0, 1, 2, 3, 7, 8, 9, 14, 15, 21].map((i) => names[i]));
  t.diagnostic(`1,000 resources and 2,000 declared edges built in ${Math.round(built)} ms`);
  assert.ok(built < 5_000, `${Math.round(built)} ms`);
});

test('a resource that is gone has no edges left, and no children', () => {
  const version = seen('worker-version', uuid(9), {}, { within: { kind: 'worker', providerId: 'scenographist-preview' }, label: 'v9' });
  const before = [settings([bind('DB', 'd1', DB)]), read('worker-version', [version], { subject: 'scenographist-preview' })];
  assert.ok(lines(build(before)).some((l) => l.startsWith('api binds database as DB: matched')));
  const g = build([...before, read('worker', [], { coverage: cover('complete', T1) })]);
  assert.equal(node(g, 'api').state, 'absent');
  assert.deepEqual(lines(g).filter((l) => l.startsWith('api ') && !/: absent, contradicted$/.test(l)), []);
  assert.ok(![...g.nodes.values()].some((n) => n.kind === 'worker-version'));
});

test('a later read that shows a name bound to something else replaces the edge, also when it is partial', () => {
  const other = uuid(2);
  const scope = scopeOf({ resources: [...PREVIEW, { alias: 'other', kind: 'd1', account: 'main', providerId: other }] });
  const partial = settings([bind('DB', 'd1', other)], { coverage: cover('partial', T1, 'MALFORMED_ITEM'), edgesComplete: [] });
  const db = lines(build([settings([bind('DB', 'd1', DB)]), partial], scope)).filter((l) => l.includes(' as DB'));
  assert.deepEqual(db, ['api binds database as DB: drifted, contradicted', 'api binds other as DB: undeclared, single-source']);
  const queue = settings([bind('DB', 'queue', QUEUE, 'produces')], { coverage: cover('partial', T1, 'MALFORMED_ITEM'), edgesComplete: [] });
  assert.ok(!lines(build([settings([bind('DB', 'd1', DB)]), queue])).some((l) => / as DB: matched/.test(l)));
});

test('any binding name keeps its edge', () => {
  for (const [name, label] of [['_DB', '_DB'], ['$db', '$db'], ['Ünsafe name', undefined]] as const) {
    const declaration: Declaration = { ...DECLARED, edges: DECLARED.edges.map((e) => (e.label === 'DB' ? { ...e, label: name } : e)) };
    const [edge] = build([settings([bind(name, 'd1', DB)])], preview, declaration).edges.filter((e) => e.kind === 'binds' && e.confidence === 'confirmed');
    assert.ok(edge, name);
    if (label) assert.equal(edge.label, label);
    else assert.match(edge.label!, /^x-[0-9a-f]{12}$/);
  }
});

test('a binding to something that was seen to be gone later on is not confirmed', () => {
  const bound = settings([bind('DB', 'd1', DB)]);
  const line = (g: Graph) => lines(g).filter((l) => l.startsWith('api binds database'));
  const none = (at: string, ...rest: Parameters<typeof cover>[2][]) => read('d1', [], { coverage: rest.length ? cover('partial', at, rest[0]!) : cover('complete', at) });
  assert.deepEqual(line(build([bound])), ['api binds database as DB: matched, confirmed']);
  assert.deepEqual(line(build([bound, none(T1)])), ['api binds database as DB: drifted, contradicted']);
  assert.deepEqual(line(build([bound, none(T1, 'THROTTLED')])), ['api binds database as DB: matched, confirmed'], 'a part of a list proves nothing');
  const undeclared = build([bound, none(T1)], preview, null);
  assert.deepEqual(line(undeclared), ['api binds database as DB: undeclared, contradicted']);
});

test('an account that is gone takes everything in it along', () => {
  const route = read('route', [seen('route', hex(0x51), {}, { within: { kind: 'worker', providerId: 'scenographist-preview' }, zone: 'site' })], { subject: 'scenographist-preview', zone: 'site' });
  const g = build([settings([bind('DB', 'd1', DB)]), route, read('account', [], { coverage: cover('complete', T1) })]);
  assert.equal(node(g, 'main').state, 'absent');
  assert.deepEqual([node(g, 'api').state, node(g, 'api').reasons, node(g, 'api').observed], ['absent', ['PARENT_ABSENT'], null]);
  assert.deepEqual([lines(g), [...g.nodes.values()].filter((n) => n.kind === 'route').length], [[], 0]);
});

test('an account in which something was seen later is not gone', () => {
  const later = (at: string) => build([settings([bind('DB', 'd1', DB)], { coverage: cover('complete', at) }), read('d1', [seen('d1', DB)]), read('account', [], { coverage: cover('complete', T1) })]);
  for (const at of [T1, '2026-01-01T00:02:00.000Z']) {
    const g = later(at);
    assert.deepEqual([node(g, 'main').state, node(g, 'main').reasons], ['unknown', ['CONFLICTING_OBSERVATIONS']], at);
    assert.deepEqual([node(g, 'api').state, node(g, 'api').observedAt], ['matched', at]);
    assert.ok(lines(g).length > 0, 'the bindings stay');
  }
  assert.deepEqual([node(later(T0), 'main').state, node(later(T0), 'api').state], ['absent', 'absent']);
  // What was seen may lie deeper: a record in a zone, or a version of a Worker.
  const T2 = '2026-01-01T00:02:00.000Z', gone = read('account', [], { coverage: cover('complete', T1) }), zone = (accountId: string) => read('zone', [seen('zone', ZONE, {}, { accountId })]);
  const record = read('dns-record', [seen('dns-record', hex(0x61))], { zone: 'site', coverage: cover('complete', T2) }), rootOf = (...all: Observation[]) => node(build([gone, ...all]), 'main').state;
  assert.equal(rootOf(zone(ACCOUNT), record), 'unknown');
  assert.equal(node(build([gone, zone(ACCOUNT), record]), 'site').state, 'matched', 'and the zone from before stays');
  assert.equal(rootOf(read('worker-version', [seen('worker-version', uuid(7), {}, { within: { kind: 'worker', providerId: 'scenographist-preview' } })], { subject: 'scenographist-preview', coverage: cover('complete', T2) })), 'unknown');
  // A zone that somebody else holds now says nothing about our account, and neither does an empty list.
  assert.equal(rootOf(zone(hex(0xbad)), record), 'absent');
  assert.equal(rootOf(read('zone', [seen('zone', ZONE, {}, { accountId: hex(0xbad) })], { coverage: cover('complete', T2) })), 'absent');
  assert.equal(rootOf(read('worker', [], { coverage: cover('complete', T2) })), 'absent');
  // Nor does something in another account of the project.
  const second = scopeOf({ accounts: [...preview.accounts, { alias: 'second', accountId: hex(0xacc2), grants: [] }], resources: PREVIEW });
  assert.equal(node(build([gone, read('kv', [seen('kv', hex(9))], { account: 'second', coverage: cover('complete', T2) })], second), 'main').state, 'absent');
});

test('a route that hangs on its Worker still leaves with its zone', () => {
  const route = read('route', [seen('route', hex(0x51), {}, { within: { kind: 'worker', providerId: 'scenographist-preview' }, zone: 'site' })], {
    subject: 'scenographist-preview', zone: 'site', edges: [{ kind: 'routesTo', from: { kind: 'route', providerId: hex(0x51) }, to: { kind: 'worker', providerId: 'scenographist-preview' } }],
  });
  const routes = (g: Graph): number[] => [[...g.nodes.values()].filter((n) => n.kind === 'route').length, g.edges.filter((e) => e.kind === 'routesTo').length];
  const zone = (accountId: string) => read('zone', [seen('zone', ZONE, {}, { accountId })], { coverage: cover('complete', T1) });
  assert.deepEqual(routes(build([route, zone(ACCOUNT)])), [1, 1]);
  assert.deepEqual(routes(build([route, zone(hex(0xbad))])), [0, 0]);
  assert.deepEqual(routes(build([route, read('zone', [], { coverage: cover('complete', T1) })])), [0, 0]);
});

test('whose a zone is follows from what was read, and doubt is no yes', () => {
  const of = (state: Parameters<typeof ownerOf>[0]['state'], ...reasons: string[]) => ownerOf({ state, reasons } as Parameters<typeof ownerOf>[0]);
  assert.deepEqual([of('matched'), of('unknown', 'NOT_OBSERVED'), of('inaccessible', 'GRANT_MISSING')], ['assigned', 'assigned', 'assigned']);
  assert.deepEqual([of('inaccessible', 'OWNERSHIP_CHANGED'), of('absent'), of('inaccessible', 'PROVIDER_DENIED'), of('unknown', 'CONFLICTING_OBSERVATIONS'), of('unavailable', 'OWNERSHIP_UNCONFIRMED', 'TIMEOUT')], ['not-assigned', 'unknown', 'unknown', 'unknown', 'unknown']);
});
