import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { sha256 } from '../../../../src/core/digest.ts';
import { compileCatalog, loadFragments, loadReviewed, operationId, type Result } from '../../../../src/cloudflare/architecture/catalog/index.ts';
import { type AssignedResource, type AssignedScope, createInventory, INVENTORY_FRAGMENT, READERS } from '../../../../src/cloudflare/inventory/graph/index.ts';
import { createStateMap, migrationHistory, STATE_FRAGMENT, STATE_READERS, type StateMapOptions, TEMPLATES } from '../../../../src/cloudflare/inventory/state-map/index.ts';
import { rehearse } from '../../../../src/cloudflare/inventory/state-map/rehearse.ts';
import { declarationOf, WORKER_FRAGMENT, workerConfig } from '../../../../src/cloudflare/inventory/worker-map/index.ts';
import { counter, failure, hex, page, REF_KEY, REQUEST_ID, scopeOf, type Script, uuid, world, ZONE } from '../graph/support/fakes.ts';

const CANARY = 'canary-7f3a-do-not-show';
const AT = '2026-01-01T00:00:00Z';
const FRAGMENTS = [INVENTORY_FRAGMENT, WORKER_FRAGMENT, STATE_FRAGMENT];
const catalog = compileCatalog(FRAGMENTS, { ungated: true });
const OPS = FRAGMENTS.flatMap((f) => f.operations.map(operationId));

const WORKER = workerConfig(`
name = "app"
[env.preview]
name = "app-preview"
[[env.preview.d1_databases]]
binding = "DB"
database_name = "app-preview"
[[env.preview.r2_buckets]]
binding = "BUCKET"
bucket_name = "app-assets"
[[env.preview.queues.producers]]
binding = "JOBS"
queue = "app-preview-jobs"
[[env.preview.queues.consumers]]
queue = "app-preview-jobs"
max_retries = 3
dead_letter_queue = "app-preview-dlq"
[[env.preview.durable_objects.bindings]]
name = "ROOM"
class_name = "Room"
`, 'preview');
const FILES: Readonly<Record<string, string>> = { '0001_first.sql': 'CREATE TABLE users (id TEXT, email TEXT);\nCREATE INDEX users_email ON users (email);', '0002_second.sql': 'CREATE TABLE projects (id TEXT);', '0003_third.sql': 'ALTER TABLE projects ADD COLUMN title TEXT;' };
const HISTORY = migrationHistory(JSON.stringify({ version: 1, d1: Object.entries(FILES).map(([name, sql]) => ({ name, sha256: sha256(sql) })), durableObjects: [{ tag: 'v1', new_sqlite_classes: ['Room', 'Lobby'] }] }));
const EXPECTED = rehearse(HISTORY, (n) => FILES[n]!);

const [DB, KV, JOBS, DLQ, ROOM] = [uuid(1), hex(0x11), hex(0x31), hex(0x32), hex(0x41)];
const METADATA_GRANTS = ['Account Settings Read', 'Workers Metadata Read-Only', 'D1 Metadata Read', 'Workers R2 Storage Metadata Read', 'Workers KV Storage Metadata Read', 'Queues Metadata Read'];
const CONTENT_GRANTS = ['D1 Read', 'Workers R2 Storage Bucket Item Read', 'Workers KV Storage Read'];
const on = (kind: AssignedResource['kind'], alias: string, providerId: string, more: Partial<AssignedResource> = {}): AssignedResource => ({ alias, kind, account: 'main', providerId, ...more });
const SCOPE: AssignedScope = scopeOf({
  allowedOps: OPS, zones: [], accounts: [{ alias: 'main', accountId: hex(0xa1), grants: [...METADATA_GRANTS, ...CONTENT_GRANTS] }],
  resources: [
    on('worker', 'api', 'app-preview'), on('d1', 'database', DB, { declaredAs: 'app-preview' }), on('r2', 'assets', 'app-assets', { prefixes: ['public/', 'models/'] }), on('kv', 'cache', KV, { prefixes: ['flag:'] }),
    on('queue', 'jobs', JOBS, { declaredAs: 'app-preview-jobs' }), on('queue', 'letters', DLQ, { declaredAs: 'app-preview-dlq' }), on('durable-object', 'room', ROOM, { declaredAs: 'Room' }),
  ],
});

const CONSUMER = { consumer_id: hex(0x61), type: 'worker', script_name: 'app-preview', dead_letter_queue: 'app-preview-dlq', settings: { max_retries: 3, batch_size: 5, max_wait_time_ms: 5000, max_concurrency: null } };
const queue = (id: string, name: string, more: object = {}) => ({ queue_id: id, queue_name: name, consumers: [], producers: [], consumers_total_count: 0, producers_total_count: 0, created_on: AT, settings: { delivery_paused: false, message_retention_period: 345600 }, ...more });
const JOBS_QUEUE = queue(JOBS, 'app-preview-jobs', { consumers: [CONSUMER], consumers_total_count: 1, producers: [{ type: 'worker', script: 'app-preview' }, { type: 'worker', script: CANARY }, { type: 'r2_bucket', bucket_name: 'app-assets' }], producers_total_count: 3 });
const answer = (rows: object[]) => [{ success: true, results: rows, meta: { served_by_region: CANARY } }];
const TABLE = [{ type: 'index', name: 'users_email', tbl_name: 'users', sql: 'CREATE INDEX users_email ON users (email)' }, { type: 'table', name: 'projects', tbl_name: 'projects', sql: 'CREATE TABLE projects (id TEXT, title TEXT)' }, { type: 'table', name: 'users', tbl_name: 'users', sql: 'CREATE TABLE users (id TEXT, email TEXT)' }];
const applied = (...names: string[]) => answer(names.map((name, i) => ({ id: i + 1, name })));
const ANSWERS: Readonly<Record<string, unknown>> = {
  'inventory.read-d1/default': [{ uuid: DB, name: 'app-preview', created_at: AT, file_size: 4096, num_tables: 2, version: 'production', jurisdiction: 'eu' }, { uuid: uuid(9), name: CANARY }],
  'inventory.read-r2/default': { buckets: [{ name: 'app-assets', creation_date: AT, location: 'weur', storage_class: 'InfrequentAccess' }, { name: 'app-assets', jurisdiction: 'eu', location: 'enam' }, { name: CANARY }] },
  'inventory.read-kv/default': [{ id: KV, title: CANARY, supports_url_encoding: true }, { id: hex(0x99), title: CANARY }],
  'inventory.read-queue/default': [JOBS_QUEUE, queue(DLQ, 'app-preview-dlq'), queue(hex(0x99), CANARY)],
  'inventory.read-durable-object/default': [
    { id: ROOM, class: 'Room', script: 'app-preview', name: `app-preview_${CANARY}`, use_sqlite: true }, { id: hex(0x42), class: 'Extra', script: 'app-preview', use_sqlite: false }, { id: hex(0x43), class: 'Stranger', script: 'other' },
  ],
  'state.read-consumers/default': [CONSUMER],
  'state.read-bucket-development-url/default': { bucketId: CANARY, domain: `${CANARY}.r2.dev`, enabled: false },
  'state.read-bucket-domains/default': { domains: [] },
  'state.query-d1-schema/default': answer(TABLE),
  'state.query-d1-migration-table/default': answer([{ name: 'd1_migrations' }]),
  'state.query-d1-migrations/default': applied(...Object.keys(FILES)),
};
const provider = (more: Readonly<Record<string, unknown>> = {}): Script => (attempt) => {
  const found = { ...ANSWERS, ...more }[attempt.operation];
  if (typeof found === 'function') return (found as Script)(attempt, new AbortController().signal);
  return typeof found === 'string' ? failure(found as 'DENIED') : page(found ?? null);
};

function setup(more: Readonly<Record<string, unknown>> = {}, options: Partial<StateMapOptions> = {}, scope = SCOPE) {
  const w = world(scope);
  w.answer = provider(more);
  w.decision = () => 'approved';
  const inventory = createInventory({ ...w.ports, catalog, declaration: declarationOf('r', WORKER, null), readers: { ...READERS, ...STATE_READERS }, refKey: REF_KEY, random: counter() });
  const map = createStateMap({ session: inventory.session, worker: WORKER, history: HISTORY, schema: EXPECTED, ...options });
  const ref = (alias: string): string => inventory.session.refOf([...inventory.graph().nodes.values()].find((n) => n.alias === alias)!.key);
  const ask = async (view: string, alias: string, extra: object = {}): Promise<Result> => {
    const r = await map.call('state.inspect', { v: 1, requestId: REQUEST_ID, target: alias.startsWith('ref_') ? alias : ref(alias), view, ...extra });
    for (const hidden of [CANARY, DB, KV, JOBS, DLQ, ROOM]) assert.ok(!JSON.stringify([r, w.audit]).includes(hidden), hidden);
    return r;
  };
  return { w, inventory, map, ref, ask, calls: () => w.attempts.map((a) => a.operation) };
}
const data = <T>(r: Result): T => { assert.ok(r.data, `${r.status} ${r.error?.code} ${r.warnings.join()}`); return r.data as T; };
type Item = Record<string, unknown>;
interface Listing { items: Item[]; findings: { code: string }[]; [k: string]: unknown }
const codes = (d: Listing): string[] => d.findings.map((f) => f.code);
interface Meta { resource: { state: string }; details: Item; findings: { code: string }[] }

test('metadata of every kind, and nothing about a neighbour with the same name', async () => {
  const { ask, calls } = setup();
  const show = async (alias: string) => { const d = data<Meta>(await ask('metadata', alias)); return [d.resource.state, d.details]; };
  const createdAt = '2026-01-01T00:00:00.000Z';
  assert.deepEqual(await show('database'), ['matched', { createdAt, sizeBytes: 4096, tables: 2, jurisdiction: 'eu', engine: 'production' }]);
  assert.deepEqual(await show('assets'), ['matched', { createdAt, location: 'weur', storageClass: 'infrequent-access' }]);
  assert.deepEqual(await show('cache'), ['undeclared', { urlEncoding: true }]);
  assert.deepEqual(await show('jobs'), ['matched', { createdAt, producers: 3, consumers: 1, deliveryPaused: false, retentionSeconds: 345600 }]);
  assert.deepEqual(await show('room'), ['matched', { className: 'Room', sqlite: true }]);
  assert.equal(calls().length, 5);
  await show('letters');
  assert.equal(calls().length, 5, 'the queues were read a moment ago');
});

test('metadata: a changed name, a missing resource, no permission', async () => {
  const renamed = data<Meta>(await setup({ 'inventory.read-d1/default': [{ uuid: DB, name: CANARY }] }).ask('metadata', 'database'));
  assert.deepEqual(renamed.findings, [{ code: 'name-differs' }]);
  const gone = data<Meta>(await setup({ 'inventory.read-r2/default': { buckets: [{ name: 'app-assets', jurisdiction: 'eu' }] } }).ask('metadata', 'assets'));
  assert.deepEqual([gone.resource.state, gone.details], ['absent', {}], 'the same name in another jurisdiction is another bucket');
  const abroad = setup({}, {}, { ...SCOPE, resources: [...SCOPE.resources, on('r2', 'eu', 'eu/app-assets'), on('r2', 'us', 'us/app-assets')] });
  const [found, missing] = [await abroad.ask('metadata', 'eu'), await abroad.ask('metadata', 'us')];
  assert.deepEqual([data<Meta>(found).details, data<Meta>(missing).resource.state, missing.warnings], [{ location: 'enam', jurisdiction: 'eu' }, 'unknown', ['listing-incomplete']], 'a listing may leave out other jurisdictions');
  const denied = await setup({ 'inventory.read-kv/default': 'DENIED' }).ask('metadata', 'cache');
  assert.deepEqual([denied.status, denied.error?.code, denied.warnings], ['unavailable', 'UNAVAILABLE', ['provider-denied']]);
  const cut = await setup({ 'inventory.read-queue/default': (a: { next?: string }) => (a.next ? failure('TIMEOUT') : page([queue(JOBS, 'app-preview-jobs')], 'more')) }).ask('metadata', 'letters');
  assert.deepEqual([cut.status, cut.warnings, data<Meta>(cut).resource.state], ['partial', ['listing-incomplete', 'timeout'], 'unknown']);
});

test('consumers: retries, dead letters and producers, without foreign names', async () => {
  const { ask, ref, inventory, calls } = setup();
  const d = data<Listing>(await ask('consumers', 'jobs'));
  const [c] = d.items;
  assert.deepEqual(
    ['consumerType', 'state', 'drift', 'workerRef', 'workerState', 'deadLetterRef', 'deadLetterState', 'maxRetries', 'batchSize', 'maxWaitMs', 'maxConcurrency'].map((k) => c![k]),
    ['worker', 'matched', [], ref('api'), 'assigned', ref('letters'), 'assigned', 3, 5, 5000, undefined],
  );
  assert.deepEqual([d['producers'], d['producersKnown'], codes(d)], [[{ producerType: 'worker', state: 'assigned', ref: ref('api') }, { producerType: 'worker', state: 'not-assigned' }, { producerType: 'r2-bucket', state: 'assigned', ref: ref('assets') }], true, []]);
  assert.deepEqual(calls(), ['state.read-consumers/default', 'inventory.read-queue/default']);
  const edges = inventory.graph().edges.filter((e) => e.kind === 'consumes' || e.label === 'dead-letter').map((e) => [e.kind, inventory.session.refOf(e.from), inventory.session.refOf(e.to), e.state]);
  assert.deepEqual(edges.sort(), [['consumes', ref('api'), ref('jobs'), 'matched'], ['dependsOn', ref('jobs'), ref('letters'), 'matched']]);
});

test('consumers: drift, strangers, an unbound queue and what is unknown', async () => {
  const consumers = (...c: object[]) => ({ 'state.read-consumers/default': c });
  const look = async (more: Record<string, unknown>, alias = 'jobs') => { const r = await setup(more).ask('consumers', alias); return [r.status, data<Listing>(r)] as const; };
  const [, drifted] = await look(consumers({ ...CONSUMER, dead_letter_queue: '', settings: { max_retries: 10 } }, { ...CONSUMER, consumer_id: 'x', script_name: CANARY, dead_letter_queue: CANARY }, { consumer_id: 'y', type: 'http_pull', dead_letter_queue: '', settings: { visibility_timeout_ms: 1000 } }));
  assert.deepEqual(drifted.items.map((i) => [i['consumerType'], i['state'], i['drift'], i['workerState'], i['deadLetterState']]), [
    ['worker', 'drifted', ['maxRetries', 'deadLetter'], 'assigned', 'none'], ['worker', 'undeclared', [], 'not-assigned', 'not-assigned'], ['http-pull', 'undeclared', [], 'none', 'none'],
  ]);
  assert.deepEqual(codes(drifted), ['no-dead-letter', 'dead-letter-outside-scope', 'consumer-outside-scope']);
  // An empty text is how the provider says none. Without the field, or with something else in it, nobody knows.
  for (const letters of [undefined, null, 7]) assert.deepEqual((await look(consumers({ ...CONSUMER, dead_letter_queue: letters })))[1].items.map((i) => [i['state'], i['deadLetterState']]), [['unknown', 'unknown']]);
  assert.deepEqual(codes((await look(consumers(), 'letters'))[1]), ['no-consumer', 'no-producer']);
  assert.deepEqual(codes((await look(consumers()))[1]), ['no-consumer', 'declared-consumer-absent']);
  const [status, blind] = await look({ 'inventory.read-queue/default': 'DENIED' });
  assert.deepEqual([status, blind.items[0]!['deadLetterState'], blind['producersKnown'], codes(blind)], ['partial', 'unknown', false, []]);
  const [, short] = await look({ 'inventory.read-queue/default': [{ ...JOBS_QUEUE, producers: [], producers_total_count: 3 }, queue(DLQ, 'app-preview-dlq')] });
  assert.deepEqual([short['producersKnown'], codes(short)], [false, []], 'three are counted and none is shown, so it is not "no producer"');
  const [bad, items] = await look(consumers({ consumer_id: 'x', type: 'new_kind' }));
  assert.deepEqual([bad, items.items, codes(items)], ['partial', [], []]);
});

test('Durable Object classes: matched, undeclared, absent, and other state storage', async () => {
  const { ask, ref } = setup();
  const d = data<Listing>(await ask('namespace', 'api'));
  assert.deepEqual(d.items, [
    { className: 'Extra', state: 'undeclared', drift: [], sqlite: false, assigned: false }, { className: 'Lobby', state: 'absent', drift: [], assigned: false },
    { className: 'Room', state: 'matched', drift: [], sqlite: true, assigned: true, ref: ref('room') },
  ]);
  const other = data<Listing>(await setup({ 'inventory.read-durable-object/default': (a: { next?: string }) => (a.next ? failure('THROTTLED') : page([{ id: ROOM, class: 'Room', script: 'app-preview', use_sqlite: false }], 'more')) }).ask('namespace', 'api'));
  assert.deepEqual(other.items.map((i) => [i['className'], i['state'], i['drift']]), [['Lobby', 'unknown', []], ['Room', 'drifted', ['sqlite']]]);
});

test('schema: compared by definition, with unknown names only counted', async () => {
  const { ask, w } = setup();
  const d = data<Listing>(await ask('schema', 'database'));
  assert.deepEqual([d.items.map((i) => `${i['objectType']} ${i['name']} ${i['state']}`), d['undeclared'], d['comparison']], [['index users_email matched', 'table projects matched', 'table users matched'], 0, 'match']);
  assert.deepEqual(w.attempts.map((a) => [a.operation, a.params, a.scope.path]), [['state.query-d1-schema/default', {}, { database_id: DB }]], 'no SQL and no parameter comes from here');
  const changed = data<Listing>(await setup({ 'state.query-d1-schema/default': answer([{ ...TABLE[2]!, sql: `CREATE TABLE users (id TEXT, email TEXT DEFAULT '${CANARY}')` }, { type: 'table', name: CANARY, tbl_name: CANARY, sql: '' }]) }).ask('schema', 'database'));
  assert.deepEqual([changed.items.map((i) => i['state']), changed['undeclared'], changed['comparison']], [['absent', 'absent', 'drifted'], 1, 'differs']);
  const many = Array.from({ length: 1_000 }, (_, i) => ({ type: 'table', name: `t${i}`, tbl_name: `t${i}`, sql: '' }));
  const full = await setup({ 'state.query-d1-schema/default': answer(many) }).ask('schema', 'database');
  assert.deepEqual([full.warnings, data<Listing>(full).items.map((i) => i['state'])], [['truncated'], ['unknown', 'unknown', 'unknown']], 'a cut list proves no absence');
  assert.equal(data<Listing>(await setup({}, { schema: null }).ask('schema', 'database'))['comparison'], 'no-reference');
  for (const bad of [null, [], [{ success: false, results: [] }], [{ results: TABLE }], [...answer([]), ...answer([])]]) {
    const r = await setup({ 'state.query-d1-schema/default': bad }).ask('schema', 'database');
    assert.deepEqual([r.warnings, r.status, r.error?.code, r.data], [['malformed-page'], 'failed', 'PROVIDER', undefined]);
  }
});

test('migrations: applied, pending, skipped, out of order, and a database without the table', async () => {
  const look = async (rows: unknown) => { const r = await setup({ 'state.query-d1-migrations/default': rows }).ask('migrations', 'database'); const d = data<Listing>(r); return [d.items.map((i) => i['state']).join(' '), d['unexpected'], codes(d).join(' ')]; };
  assert.deepEqual(await look(applied(...Object.keys(FILES))), ['applied applied applied', 0, '']);
  assert.deepEqual(await look(applied('0001_first.sql')), ['applied pending pending', 0, '']);
  assert.deepEqual(await look(applied('0001_first.sql', '0003_third.sql', `${CANARY}.sql`)), ['applied pending applied', 1, 'migration-skipped migration-unexpected']);
  assert.deepEqual(await look(applied('0002_second.sql', '0001_first.sql')), ['applied applied pending', 0, 'migration-order-differs']);
  const { ask, calls } = setup({ 'state.query-d1-migration-table/default': answer([]) });
  const none = data<Listing>(await ask('migrations', 'database'));
  assert.deepEqual([none.items.map((i) => i['state']), none['table'], codes(none), calls()], [['pending', 'pending', 'pending'], 'absent', ['migration-table-absent'], ['state.query-d1-migration-table/default']]);
  const odd = await setup({ 'state.query-d1-migration-table/default': [] }).ask('migrations', 'database');
  assert.deepEqual([odd.status, odd.warnings], ['failed', ['malformed-page']], 'an answer that is not understood does not say that nothing was applied');
});

test('without schema permission the metadata still works', async () => {
  const s = setup({}, {}, { ...SCOPE, accounts: [{ ...SCOPE.accounts[0]!, grants: METADATA_GRANTS }] });
  for (const [view, alias] of [['schema', 'database'], ['migrations', 'database'], ['objectHeaders', 'assets'], ['keyMetadata', 'cache']] as const) {
    const r = await s.ask(view, alias);
    assert.deepEqual([r.status, r.warnings, s.w.attempts.length], ['denied', ['grant-missing'], 0], view);
  }
  for (const alias of ['database', 'assets', 'cache']) assert.equal((await s.ask('metadata', alias)).status, 'ok');
  const unapproved = setup();
  unapproved.w.decision = (_o, risk) => (risk === 'R' ? 'read' : 'needsGrant');
  for (const [view, alias] of [['schema', 'database'], ['objectHeaders', 'assets'], ['keyMetadata', 'cache']] as const) assert.deepEqual([(await unapproved.ask(view, alias)).warnings, unapproved.w.attempts.length], [['grant-required'], 0], view);
});

const object = (key: string, more: object = {}) => ({ key, size: 10, last_modified: AT, etag: CANARY, custom_metadata: { a: CANARY }, http_metadata: { contentType: 'image/png', contentDisposition: CANARY }, storage_class: 'Standard', ...more });
test('object headers: approved prefixes only, and no key', async () => {
  const byPrefix = (more: object[] = []): Script => ({ params, next }) => (params['prefix'] === 'public/' ? (next ? page([object(`public/${CANARY}/2`, { http_metadata: { contentType: `x/${CANARY}` } })]) : page([object(`public/${CANARY}/1`)], 'more')) : page([object('models/a.glb', { http_metadata: {} }), ...more]));
  const { ask, w } = setup({ 'state.read-objects/default': byPrefix() });
  const r = await ask('objectHeaders', 'assets');
  const { items } = data<Listing>(r);
  assert.deepEqual(items.map(({ ref: _r, ...i }) => i), [1, 1, 2].map((prefix, i) => ({ prefix, sizeBytes: 10, modifiedAt: '2026-01-01T00:00:00.000Z', storageClass: 'standard', media: ['image', 'other', 'unknown'][i] })));
  assert.equal(new Set(items.map((i) => i['ref'])).size, 3);
  assert.deepEqual(w.attempts.map((a) => [a.params, a.scope.path, a.next]), [
    [{ prefix: 'public/', pageSize: 100 }, { bucket_name: 'app-assets' }, undefined], [{ prefix: 'public/', pageSize: 100 }, { bucket_name: 'app-assets' }, 'more'], [{ prefix: 'models/', pageSize: 100 }, { bucket_name: 'app-assets' }, undefined],
  ]);
  const escaped = await setup({ 'state.read-objects/default': byPrefix([object('private/x')]) }).ask('objectHeaders', 'assets');
  assert.deepEqual([escaped.warnings, data<Listing>(escaped).items.length], [['malformed-item'], 3], 'a provider that ignores the prefix does not widen it');
  for (const prefixes of [undefined, [], ['']]) {
    const s = setup({}, {}, { ...SCOPE, resources: SCOPE.resources.map((x) => { const { prefixes: _p, ...rest } = x; return x.kind === 'r2' && prefixes ? { ...rest, prefixes } : rest; }) });
    const none = await s.ask('objectHeaders', 'assets');
    assert.deepEqual([none.status, none.warnings, s.w.attempts.length], ['denied', ['no-approved-prefix', ...(prefixes?.length ? ['prefix-not-usable'] : [])], 0]);
  }
});

test('key metadata: an empty page with a cursor is not the end', async () => {
  const pages = [page([], 'a'), page([{ name: `flag:${CANARY}`, expiration: 1_767_225_600, metadata: { a: CANARY } }], 'b'), page([], 'c'), page([{ name: 'flag:two' }])];
  const { ask, w } = setup({ 'state.read-keys/default': () => pages.shift()! });
  const r = await ask('keyMetadata', 'cache');
  assert.deepEqual([r.status, data<Listing>(r).items.map(({ ref: _r, ...i }) => i), w.attempts.length], ['ok', [{ prefix: 1, hasMetadata: true, expiresAt: '2026-01-01T00:00:00.000Z' }, { prefix: 1, hasMetadata: false }], 4]);
});

test('traversal is bounded, and later pages cost nothing', async () => {
  let n = 0;
  const { ask, w } = setup({ 'state.read-keys/default': () => page(Array.from({ length: 100 }, () => ({ name: `flag:${n++}` })), `p${n}`) });
  let r = await ask('keyMetadata', 'cache', { page: { limit: 100 } });
  assert.deepEqual([r.warnings, w.attempts.length], [['listing-incomplete'], 10]);
  const seen = new Set(data<Listing>(r).items.map((i) => i['ref']));
  while (r.next) { r = await ask('keyMetadata', 'cache', { page: { limit: 100, cursor: r.next } }); for (const i of data<Listing>(r).items) seen.add(i['ref']); }
  assert.deepEqual([seen.size, w.attempts.length], [1_000, 10]);
});

test('a target of another kind, an unknown one and a disabled view get one refusal, without a call', async () => {
  const { ask, w } = setup();
  for (const [view, alias] of [['schema', 'cache'], ['consumers', 'database'], ['namespace', 'room'], ['metadata', 'api'], ['keyMetadata', 'assets'], ['metadata', 'ref_0000000000000000000000000000000000000000']] as const) {
    const r = await ask(view, alias);
    assert.deepEqual([r.status, r.error, r.warnings], ['denied', { code: 'DENIED', retryable: false }, []], view);
  }
  w.scope = { ...SCOPE, allowedOps: OPS.filter((o) => o !== 'state.query-d1-schema/default') };
  assert.deepEqual((await ask('schema', 'database')).status, 'denied');
  await assert.rejects(ask('schema', 'database', { sql: 'SELECT 1' }));
  assert.equal(w.attempts.length, 0);
});

test('the operations are recorded, and each statement carries its reviewed digest', async () => {
  const shared = compileCatalog(await loadFragments(), { reviewed: loadReviewed() });
  const own = STATE_FRAGMENT.operations.map(operationId);
  assert.deepEqual(shared.unavailable.filter((u) => own.includes(u.operation)), []);
  const views = shared.operations.filter((o) => o.tool === 'state.inspect').map((o) => `${o.variant} ${o.risk.preview}`).sort();
  assert.deepEqual(views, ['consumers R', 'keyMetadata S', 'metadata R', 'migrations S', 'namespace R', 'objectHeaders S', 'publicAccess R', 'schema S']);
  for (const o of STATE_FRAGMENT.operations) if (o.provider.kind === 'rest' && o.provider.body) assert.equal(o.provider.body.templateSha256, TEMPLATES[o.provider.body.templateId as keyof typeof TEMPLATES].sha256);
});

test('the published examples are what the tool answers', async () => {
  const examples = JSON.parse(readFileSync('contracts/cloudflare/inventory/state-map/examples.json', 'utf8')) as { name: string; request: object; result: object }[];
  assert.ok(examples.length >= 3);
  const { map } = setup();
  for (const { name, request, result } of examples) {
    const { auditId: _a, ...rest } = await map.call('state.inspect', request);
    assert.deepEqual(rest, result, name);
  }
});

test('a caller that gives up causes no further call', async () => {
  const { map, ref, w } = setup();
  const stop = new AbortController();
  const answer = w.answer;
  w.answer = (a, s) => { stop.abort(); return answer(a, s); };
  const r = await map.call('state.inspect', { v: 1, requestId: REQUEST_ID, target: ref('database'), view: 'migrations' }, stop.signal);
  assert.deepEqual([r.status, r.warnings, r.data, w.attempts.length], ['unavailable', ['cancelled'], undefined, 1]);
});

test('an item without a readable identity proves no absence', async () => {
  for (const [kind, operation] of [['d1', 'd1'], ['kv', 'kv'], ['queue', 'queue'], ['durable-object', 'durable-object']] as const) {
    const { inventory } = setup({ [`inventory.read-${operation}/default`]: [{ odd: true }] });
    const r = await inventory.call('inventory.list', { v: 1, requestId: REQUEST_ID, target: inventory.projectRef(), kind });
    assert.deepEqual([r.status, r.warnings, data<Listing>(r).items.every((i) => i['state'] === 'unknown')], ['partial', ['malformed-item'], true], kind);
  }
});

test('schema: an object with an unusual name still counts', async () => {
  const files = { '0001_first.sql': 'CREATE TABLE "order-items" (id TEXT);' };
  const history = migrationHistory(JSON.stringify({ version: 1, d1: Object.entries(files).map(([name, sql]) => ({ name, sha256: sha256(sql) })) }));
  const schema = rehearse(history, () => files['0001_first.sql']);
  const row = { type: 'table', name: 'order-items', tbl_name: 'order-items', sql: 'CREATE TABLE "order-items" (id TEXT)' };
  const look = async (...rows: object[]) => { const r = await setup({ 'state.query-d1-schema/default': answer(rows) }, { schema }).ask('schema', 'database'); const d = data<Listing>(r); return [d.items.length, d['undeclared'], d['comparison'], r.warnings.join()]; };
  assert.deepEqual(await look(row), [0, 0, 'match', 'name-not-shown']);
  assert.deepEqual(await look(), [0, 0, 'differs', 'name-not-shown']);
  assert.deepEqual(await look({ ...row, sql: 'CREATE TABLE "order-items" (id INTEGER)' }), [0, 0, 'differs', 'name-not-shown']);
});

test('a queue that is gone by now is said to be gone, with a record', async () => {
  const s = setup({ 'inventory.read-queue/default': [queue(DLQ, 'app-preview-dlq')] });
  const r = await s.ask('consumers', 'jobs');
  assert.deepEqual([r.status, r.warnings, s.w.audit.at(-1)!.operation], ['failed', ['not-found'], 'state.inspect/consumers']);
});

test('what an answer leaves out is unknown: Worker, retries, dead letter, class, storage', async () => {
  const look = async (consumer: object, list: object[] = [JOBS_QUEUE, queue(DLQ, 'app-preview-dlq')]) => {
    const s = setup({ 'state.read-consumers/default': [consumer], 'inventory.read-queue/default': list });
    const d = data<Listing>(await s.ask('consumers', 'jobs'));
    const consumes = s.inventory.graph().edges.find((e) => e.kind === 'consumes')!;
    return [d.items[0]!['state'], (d.items[0]!['drift'] as string[]).join(), d.items[0]!['deadLetterState'], codes(d).join(), consumes.state];
  };
  const { script_name: _s, ...nameless } = CONSUMER;
  assert.deepEqual(await look(nameless, [{ ...JOBS_QUEUE, consumers: [nameless] }, queue(DLQ, 'app-preview-dlq')]), ['unknown', '', 'assigned', '', 'unknown']);
  assert.deepEqual(await look({ ...CONSUMER, settings: {} }), ['unknown', '', 'assigned', '', 'matched']);
  assert.deepEqual(await look({ ...CONSUMER, dead_letter_queue: 7 }), ['unknown', '', 'unknown', '', 'matched']);
  assert.deepEqual(await look({ ...CONSUMER, dead_letter_queue: 7, settings: { max_retries: 9 } }), ['drifted', 'maxRetries', 'unknown', '', 'matched']);
  assert.deepEqual((await look(CONSUMER, [JOBS_QUEUE, { ...queue(DLQ, 'x'), queue_name: 7 }])).slice(2, 4), ['unknown', ''], 'the dead letter queue has no readable name');
  const classes = async (...list: object[]) => { const r = await setup({ 'inventory.read-durable-object/default': list }).ask('namespace', 'api'); return [r.warnings.join(), data<Listing>(r).items.map((i) => `${i['className']} ${i['state']}`).join()]; };
  assert.deepEqual(await classes({ id: ROOM, class: 'Room', script: 'app-preview' }), ['', 'Lobby absent,Room unknown']);
  assert.deepEqual(await classes({ id: ROOM, class: 'Room', use_sqlite: true }), ['malformed-item', 'Lobby unknown,Room unknown']);
});

test('more producers than are shown', async () => {
  const producers = Array.from({ length: 60 }, () => ({ type: 'worker', script: 'app-preview' }));
  const r = await setup({ 'inventory.read-queue/default': [{ ...JOBS_QUEUE, producers, producers_total_count: 60 }, queue(DLQ, 'app-preview-dlq')] }).ask('consumers', 'jobs');
  const d = data<Listing>(r);
  assert.deepEqual([(d['producers'] as object[]).length, d['producersKnown'], r.warnings], [40, false, ['truncated']]);
});

const withPrefixes = (kind: 'r2' | 'kv', prefixes: string[], providerId?: string): AssignedScope => ({ ...SCOPE, resources: SCOPE.resources.map((x) => (x.kind === kind ? { ...x, prefixes, ...(providerId ? { providerId } : {}) } : x)) });
test('prefixes keep their number, and share the ten pages of one request', async () => {
  const s = setup({ 'state.read-objects/default': [object('public/1')] }, {}, withPrefixes('r2', ['My models/', 'public/']));
  const r = await s.ask('objectHeaders', 'assets');
  assert.deepEqual([r.warnings, data<Listing>(r).items.map((i) => i['prefix']), s.w.attempts.length], [['prefix-not-usable'], [2], 1]);
  let n = 0;
  const many = setup({ 'state.read-keys/default': (a: { params: { prefix: string } }) => page([{ name: `${a.params.prefix}${n++}` }], `p${n}`) }, {}, withPrefixes('kv', Array.from({ length: 20 }, (_, i) => `k${i}:`)));
  assert.deepEqual([(await many.ask('keyMetadata', 'cache')).warnings, many.w.attempts.length], [['listing-incomplete', 'truncated'], 10]);
  const small = setup({ 'state.read-keys/default': (a: { params: { prefix: string } }) => page([{ name: `${a.params.prefix}x` }]) }, {}, withPrefixes('kv', Array.from({ length: 10 }, (_, i) => `k${i}:`)));
  const all = await small.ask('keyMetadata', 'cache');
  assert.deepEqual([all.status, data<Listing>(all).items.length], ['ok', 10]);
});

test('what cannot be asked is refused without a call: another jurisdiction, another migration table', async () => {
  const eu = setup({}, {}, withPrefixes('r2', ['public/'], 'eu/app-assets'));
  const r = await eu.ask('objectHeaders', 'assets');
  assert.deepEqual([r.status, r.warnings, eu.w.attempts.length], ['unavailable', ['jurisdiction-not-supported'], 0]);
  const own = setup({}, { worker: { ...WORKER, customMigrations: ['app-preview'] } });
  const m = await own.ask('migrations', 'database');
  assert.deepEqual([m.status, m.warnings, own.w.attempts.length], ['unavailable', ['custom-migrations-table'], 0]);
  assert.equal(data<Listing>(await own.ask('schema', 'database'))['comparison'], 'incomplete');
});

test('an expiry that makes no sense drops one key, and not the view', async () => {
  const r = await setup({ 'state.read-keys/default': [{ name: 'flag:a', expiration: 1_767_225_600_000 }, { name: 'flag:b', expiration: 1_767_225_600 }] }).ask('keyMetadata', 'cache');
  assert.deepEqual([r.status, r.warnings, data<Listing>(r).items.map((i) => i['expiresAt'])], ['partial', ['malformed-item'], ['2026-01-01T00:00:00.000Z']]);
});

interface PublicData { target: string; developmentUrl: string; domainsKnown: boolean; domains: { domainRef?: string; enabled: string; zoneState: string; zoneRef?: string }[] }
const READ_BUCKETS = { ...SCOPE, zones: [{ alias: 'site', zoneId: ZONE, account: 'main', grants: ['Zone Read'] }], accounts: [{ ...SCOPE.accounts[0]!, grants: [...SCOPE.accounts[0]!.grants, 'Workers R2 Storage Read'] }] };
test('publicAccess: both ways to a public bucket, without the addresses', async () => {
  const domain = (n: number, more: object) => ({ domain: `${n}-${CANARY}`, zoneName: CANARY, minTLS: '1.0', ...more });
  const s = setup({
    'state.read-bucket-development-url/default': { domain: CANARY, enabled: true },
    'state.read-bucket-domains/default': { domains: [domain(1, { enabled: true, zoneId: ZONE }), domain(2, { enabled: true, zoneId: hex(0xbad) }), domain(3, { enabled: false, zoneId: ZONE }), domain(4, {})] },
  }, {}, READ_BUCKETS);
  const r = await s.ask('publicAccess', 'assets');
  /** Each domain has a reference of its own, which is checked here and then left out. */
  const plain = (data: unknown): PublicData => { const d = data as PublicData; assert.equal(new Set(d.domains.map((x) => x.domainRef)).size, d.domains.length); return { ...d, domains: d.domains.map(({ domainRef, ...x }) => { assert.match(domainRef!, /^ref_[0-9a-f]{40}$/); return x; }) }; };
  assert.deepEqual((r.data as unknown as PublicData).domains, ((await s.ask('publicAccess', 'assets')).data as unknown as PublicData).domains, 'the same domain keeps its reference');
  assert.deepEqual([r.status, plain(r.data)], ['ok', {
    target: s.ref('assets'), developmentUrl: 'on', domainsKnown: true,
    domains: [{ enabled: 'yes', zoneState: 'assigned', zoneRef: s.ref('site') }, { enabled: 'yes', zoneState: 'not-assigned' }, { enabled: 'no', zoneState: 'assigned', zoneRef: s.ref('site') }, { enabled: 'unknown', zoneState: 'unknown' }],
  }]);
  // The docs say that a domain's zone is in the bucket's own account. One that is assigned under another account contradicts that.
  const second = { ...READ_BUCKETS, accounts: [...READ_BUCKETS.accounts, { alias: 'second', accountId: hex(0xacc2), grants: [] }], zones: [{ ...READ_BUCKETS.zones[0]!, account: 'second' }] };
  const apart = await setup({ 'state.read-bucket-domains/default': { domains: [domain(1, { enabled: true, zoneId: ZONE })] } }, {}, second).ask('publicAccess', 'assets');
  assert.deepEqual(plain(apart.data).domains, [{ enabled: 'yes', zoneState: 'not-assigned' }]);
  const twice = await setup({ 'state.read-bucket-domains/default': { domains: [domain(1, { enabled: true }), domain(1, { enabled: false })] } }, {}, READ_BUCKETS).ask('publicAccess', 'assets');
  assert.deepEqual([(twice.data as unknown as PublicData).domainsKnown, twice.warnings], [false, ['conflicting-item']], 'two answers for one domain are no answer');
});

test('publicAccess: a zone that left the account is not ours any more, whatever the assignment says', async () => {
  const scope: AssignedScope = { ...READ_BUCKETS, accounts: [{ ...READ_BUCKETS.accounts[0]!, grants: [...READ_BUCKETS.accounts[0]!.grants, 'Zone Read'] }] };
  const zone = (account: string) => ({ id: ZONE, name: CANARY, status: 'active', paused: false, type: 'full', account: { id: account } });
  const seen = async (zones: Record<string, unknown> | null) => {
    const s = setup({ 'state.read-bucket-domains/default': { domains: [{ domain: `1-${CANARY}`, enabled: true, zoneId: ZONE }] }, ...zones }, {}, scope);
    if (zones) await s.inventory.call('inventory.list', { v: 1, requestId: REQUEST_ID, target: s.inventory.session.projectRef(), kind: 'zone' });
    const [d] = ((await s.ask('publicAccess', 'assets')).data as unknown as PublicData).domains;
    return [d!.zoneState, d!.zoneRef === undefined ? 'no ref' : 'ref'];
  };
  const [list, one] = ['inventory.read-zone/default', 'inventory.zone/default'];
  assert.deepEqual(await seen(null), ['assigned', 'ref'], 'nobody read the zones');
  assert.deepEqual(await seen({ [list]: [zone(hex(0xa1))], [one]: zone(hex(0xa1)) }), ['assigned', 'ref']);
  assert.deepEqual(await seen({ [list]: [zone(hex(0xbad))], [one]: zone(hex(0xbad)) }), ['not-assigned', 'no ref']);
  assert.deepEqual(await seen({ [list]: [], [one]: 'DENIED' }), ['unknown', 'no ref']);
  // The list lacks the zone, and the look at it by its id gives nothing either.
  for (const nothing of ['TIMEOUT', 'UNAVAILABLE', 'NOT_FOUND', { id: ZONE, name: CANARY, status: 'active' }]) assert.deepEqual(await seen({ [list]: [], [one]: nothing }), ['unknown', 'no ref'], JSON.stringify(nothing));
});

test('publicAccess: the ref of a domain says nothing about an object with the same name', async () => {
  const host = 'public/guess.example', s = setup({ 'state.read-bucket-domains/default': { domains: [{ domain: host, enabled: true, zoneId: ZONE }] }, 'state.read-objects/default': [{ key: host, size: 1, etag: 'e', last_modified: AT, http_metadata: {}, storage_class: 'Standard' }] }, {}, READ_BUCKETS);
  const [d] = ((await s.ask('publicAccess', 'assets')).data as unknown as PublicData).domains, items = data<Listing>(await s.ask('objectHeaders', 'assets')).items;
  assert.ok(items.length);
  assert.ok(items.every((i) => i['ref'] !== d!.domainRef));
});

test('publicAccess: one way that cannot be read leaves the other, and is not called closed', async () => {
  const ask = async (more: Record<string, unknown>, scope: AssignedScope = READ_BUCKETS) => { const s = setup(more, {}, scope); return { r: await s.ask('publicAccess', 'assets'), calls: s.w.attempts.length }; };
  const url = (await ask({ 'state.read-bucket-development-url/default': 'DENIED' })).r;
  assert.deepEqual([url.status, url.warnings, (url.data as unknown as PublicData).developmentUrl, (url.data as unknown as PublicData).domainsKnown], ['partial', ['provider-denied'], 'unknown', true]);
  const domains = (await ask({ 'state.read-bucket-domains/default': 'TIMEOUT' })).r;
  assert.deepEqual([domains.status, (domains.data as unknown as PublicData).developmentUrl, (domains.data as unknown as PublicData).domainsKnown], ['partial', 'off', false]);
  for (const bad of [{}, { enabled: 'false' }, { enabled: null }]) assert.equal(((await ask({ 'state.read-bucket-development-url/default': bad })).r.data as unknown as PublicData).developmentUrl, 'unknown');
  const none = (await ask({ 'state.read-bucket-development-url/default': 'NOT_FOUND', 'state.read-bucket-domains/default': 'NOT_FOUND' })).r;
  assert.deepEqual([none.data, none.status], [undefined, 'failed']);
  // The metadata group is not named as enough anywhere, so with it alone nothing is asked.
  const metadata = await ask({}, { ...READ_BUCKETS, accounts: [{ ...SCOPE.accounts[0]!, grants: METADATA_GRANTS }] });
  assert.deepEqual([metadata.r.status, metadata.r.warnings, metadata.calls], ['denied', ['grant-missing'], 0]);
  const elsewhere = await ask({}, { ...READ_BUCKETS, resources: READ_BUCKETS.resources.map((x) => (x.kind === 'r2' ? { ...x, providerId: 'eu/app-assets' } : x)) });
  assert.deepEqual([elsewhere.r.status, elsewhere.r.warnings, elsewhere.calls], ['unavailable', ['jurisdiction-not-supported'], 0]);
});

test('a database that refuses a statement answers no question about it', async () => {
  for (const [view, operation] of [['schema', 'state.query-d1-schema/default'], ['migrations', 'state.query-d1-migrations/default']] as const) {
    for (const [why, status, warning] of [['DENIED', 'unavailable', 'provider-denied'], ['THROTTLED', 'unavailable', 'throttled'], ['UNAVAILABLE', 'unavailable', 'provider-unavailable']] as const) {
      const r = await setup({ [operation]: why }).ask(view, 'database');
      assert.deepEqual([r.status, r.warnings, (r.data as Listing | undefined)?.items], [status, [warning], undefined], `${view} ${why}`);
    }
  }
});
