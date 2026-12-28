import assert from 'node:assert/strict';
import test from 'node:test';
import { configFindings, declarationOf, pagesConfig, parseToml, workerConfig } from '../../../../src/cloudflare/inventory/worker-map/index.ts';
import { git } from '../../../../src/product/git.ts';

const plain = (v: unknown): unknown => JSON.parse(JSON.stringify(v));

test('the TOML that Wrangler files use', () => {
  const parsed = parseToml(`# comment
a = "x # not a comment" # comment
'b c' = 'raw \\n'
n = -1_000
ratio = 0.25
on = true
list = ["1", # one
  "2",
]
[t.u]
k = "\\u00e9\\t\\""
inline = { limit = 10, deep.er = 1 }
[[rows]]
id = 1
[rows.sub]
x = 1
[[rows]]
id = 2
[t]
late = false
`);
  assert.deepEqual(plain(parsed), {
    a: 'x # not a comment', 'b c': 'raw \\n', n: -1000, ratio: 0.25, on: true, list: ['1', '2'],
    t: { u: { k: 'é\t"', inline: { limit: 10, deep: { er: 1 } } }, late: false }, rows: [{ id: 1, sub: { x: 1 } }, { id: 2 }],
  });
  assert.deepEqual(plain(parseToml('')), {});
  assert.deepEqual(plain(parseToml('a = 1\r\nb = 2\r\n')), { a: 1, b: 2 });
});

test('TOML that is malformed, ambiguous or not supported is refused, and never quoted', () => {
  const secret = 'canary-7f3a';
  for (const source of [
    'a', 'a =', 'a = 1 b = 2', 'a = "x', `a = "${secret}\nb"`, 'a = "\\q"', 'a = "\\ud800"', 'a = 1\na = 2', '[a]\n[a]', 'a = 1\n[a]', '[a]\nb = 1\n[a.b]', 'a = [1, 2', 'a = [1 2]', 'a = {b = 1', 'a = { b = 1 }\n[a]\nc = 2',
    'a = { b = 1 }\na.c = 2', 'a = [1]\n[[a]]', 'a = [{ b = 1 }]\n[[a]]', '[[a]]\n[a]\n[a]', `a = """${secret}"""`, "a = '''x'''", 'a = 2026-01-01', 'a = nan', 'a = 0x10', 'a = 01', 'a = 99999999999999999999', '[a', '[[a]', '= 1', 'a..b = 1',
    `a = ${'['.repeat(20)}`, `a = "${'x'.repeat(300_000)}"`,
  ]) {
    assert.throws(() => parseToml(source), (e: Error) => /INVALID_CONFIG/.test(e.message) && !e.message.includes(secret), source.slice(0, 40));
  }
  const odd = parseToml('__proto__ = 1\nconstructor = 2');
  assert.deepEqual([Object.keys(odd), ({} as Record<string, unknown>)['1']], [['__proto__', 'constructor'], undefined]);
});

const SOURCE = `
name = "app"
compatibility_date = "2026-08-01"
[triggers]
crons = ["17 * * * *"]
[assets]
directory = "dist"
binding = "ASSETS"
[version_metadata]
binding = "META"
[ai]
binding = "AI"
[[d1_databases]]
binding = "DB"
database_name = "app"
database_id = "00000000-0000-0000-0000-000000000000"
[[unsafe.bindings]]
name = "LIMIT"
type = "ratelimit"
[env.preview]
[[env.preview.d1_databases]]
binding = "DB"
database_name = "app-preview"
database_id = "00000000-0000-4000-8000-000000000001"
[[env.preview.queues.producers]]
binding = "JOBS"
queue = "app-preview-jobs"
[[env.preview.queues.consumers]]
queue = "app-preview-jobs"
max_retries = 3
dead_letter_queue = "app-preview-dead"
[[env.preview.durable_objects.bindings]]
name = "ROOM"
class_name = "Room"
[env.production]
name = "app-live"
compatibility_date = "2026-01-01"
[env.production.triggers]
crons = []
`;

test('a named environment has its own bindings, and no others', () => {
  const root = workerConfig(SOURCE, 'development');
  assert.deepEqual(root.bindings.map((b) => `${b.name} ${b.type}`), ['DB d1', 'LIMIT ratelimit', 'AI ai', 'META version_metadata', 'ASSETS assets']);
  assert.deepEqual([root.name, root.section, root.placeholders, root.notInherited], ['app', 'root', ['DB'], []]);
  const preview = workerConfig(SOURCE, 'preview');
  assert.equal(preview.name, 'app-preview', 'Wrangler adds the environment to the name');
  assert.deepEqual(preview.bindings.map((b) => `${b.name} ${b.type} ${b.target?.name ?? '-'}`), ['DB d1 app-preview', 'JOBS queue app-preview-jobs', 'ROOM durable_object_namespace Room', 'ASSETS assets -']);
  assert.deepEqual(preview.notInherited.map((b) => b.name), ['LIMIT', 'AI', 'META']);
  assert.deepEqual([preview.compatibilityDate, preview.crons, preview.placeholders], ['2026-08-01', ['17 * * * *'], []], 'these are inherited');
  assert.deepEqual(preview.consumers, [{ queue: 'app-preview-jobs', deadLetter: 'app-preview-dead', maxRetries: 3 }]);
  const production = workerConfig(SOURCE, 'production');
  assert.deepEqual([production.name, production.compatibilityDate, production.crons, production.bindings.map((b) => b.name)], ['app-live', '2026-01-01', [], ['ASSETS']]);
  assert.throws(() => workerConfig('name = "x"', 'preview'), /UNDECLARED_ENVIRONMENT/);
  for (const source of ['name = 1', 'name = "x"\nd1_databases = 1', 'name = "x"\n[[d1_databases]]\nbinding = "DB"', 'name = "x"\n[[services]]\nbinding = "A"\nservice = "a"\n[[services]]\nbinding = "A"\nservice = "b"']) {
    assert.throws(() => workerConfig(source, 'development'), /INVALID_CONFIG/);
  }
});

test('one Pages file serves both kinds of deployment unless it says otherwise', () => {
  const one = 'name = "app"\n[[services]]\nbinding = "API"\nservice = "app-live"\n';
  const services = (source: string, e: 'preview' | 'production') => pagesConfig(source, e).services;
  assert.deepEqual(services(one, 'preview'), [{ binding: 'API', service: 'app-live' }]);
  assert.deepEqual(services(one, 'production'), services(one, 'preview'));
  assert.deepEqual(services(`${one}[[env.preview.services]]\nbinding = "API"\nservice = "app-preview"\n`, 'preview'), [{ binding: 'API', service: 'app-preview' }]);
  assert.deepEqual(services(`${one}[env.preview]\ncompatibility_date = "2026-01-01"\n`, 'preview'), [], 'an override that names no service has none');
  assert.deepEqual(configFindings(workerConfig(SOURCE, 'preview'), pagesConfig(one, 'preview')), [
    { code: 'not-inherited', binding: 'LIMIT' }, { code: 'not-inherited', binding: 'AI' }, { code: 'not-inherited', binding: 'META' }, { code: 'other-environment', binding: 'API' },
  ]);
  assert.deepEqual(configFindings(workerConfig(SOURCE, 'production'), pagesConfig(one, 'production')).filter((f) => f.code === 'other-environment'), []);
});

// Runs where a checkout of the product is at hand. The facts were read from the file by a person.
const PRODUCT = process.env['SCENO_PRODUCT_PATH'];
const PIN = '0c3769060f444938eb1e9a7a3e7d8a85b444665f';
test('the pinned product', { skip: PRODUCT ? false : 'SCENO_PRODUCT_PATH is not set' }, () => {
  const read = (path: string): string => { const r = git(PRODUCT!, ['show', `${PIN}:${path}`]); assert.equal(r.status, 0, path); return r.stdout.toString('utf8'); };
  const [wrangler, pages] = [read('wrangler.toml'), read('cloudflare-pages/wrangler.toml')];
  const limits = ['RL_AUTH', 'RL_GENERATION', 'RL_DEFAULT', 'RL_REVIEW_STRICT', 'RL_REVIEW', 'RL_REVIEW_ASSETS', 'RL_MCP'];
  const root = workerConfig(wrangler, 'development');
  assert.deepEqual(new Set(root.bindings.map((b) => b.name)), new Set(['DB', 'BUCKET', 'AI', 'GENERATION_QUEUE', 'GENERATION_JOB', 'SCENE_GRAPH', 'ASSETS', 'CF_VERSION_METADATA', ...limits]));
  for (const e of ['preview', 'production'] as const) {
    const c = workerConfig(wrangler, e);
    assert.equal(c.name, `scenographist-${e}`);
    assert.deepEqual(new Set(c.bindings.map((b) => b.name)), new Set(['DB', 'BUCKET', 'GENERATION_QUEUE', 'GENERATION_JOB', 'SCENE_GRAPH', 'ASSETS', 'CF_VERSION_METADATA', ...limits]));
    assert.deepEqual(c.notInherited.map((b) => b.name), ['AI'], 'AI is only configured at the root');
    assert.deepEqual([c.compatibilityDate, c.crons, c.placeholders], ['2026-08-01', ['17 * * * *'], ['DB']]);
    assert.deepEqual(c.consumers, [{ queue: `scenographist-${e}-generation`, deadLetter: `scenographist-${e}-generation-dlq`, maxRetries: 3 }]);
    const crossing = configFindings(c, pagesConfig(pages, e)).filter((f) => f.code === 'other-environment');
    assert.deepEqual(crossing, e === 'preview' ? [{ code: 'other-environment', binding: 'SCENOGRAPHIST_API' }] : []);
    const d = declarationOf(PIN, c, pagesConfig(pages, e));
    assert.equal(d.edges.filter((x) => x.kind === 'dependsOn' && x.from.kind === 'pages-project')[0]!.to.name, 'scenographist-production');
    assert.equal(d.edges.length, 8);
  }
});

test('every kind of binding that has no target is still expected', () => {
  const w = workerConfig(`name = "app"
[[hyperdrive]]
binding = "PG"
id = "00000000000000000000000000000001"
[[analytics_engine_datasets]]
binding = "EVENTS"
dataset = "events"
[browser]
binding = "BROWSER"
[images]
binding = "IMAGES"
[[durable_objects.bindings]]
name = "ROOM"
class_name = "Room"
script_name = "app"
[[durable_objects.bindings]]
name = "LOBBY"
class_name = "Lobby"
script_name = "other"
[[d1_databases]]
binding = "DB"
database_name = "db"
migrations_table = "own_table"
`, 'development');
  assert.deepEqual(w.bindings.map((b) => `${b.name} ${b.type} ${b.target?.name ?? '-'}`), [
    'DB d1 db', 'ROOM durable_object_namespace Room', 'LOBBY durable_object_namespace other/Lobby', 'PG hyperdrive -', 'EVENTS analytics_engine -', 'BROWSER browser -', 'IMAGES images -',
  ]);
  assert.deepEqual(w.customMigrations, ['db']);
  assert.throws(() => workerConfig('name = "x"\n[ai]\nbinding = "my-ai"', 'development'), /INVALID_CONFIG/);
});

test('two bindings are one namespace only if they have the same id', () => {
  const kv = (binding: string, id: string | null) => `[[kv_namespaces]]\nbinding = "${binding}"\n${id === null ? '' : `id = "${id}"\n`}`;
  const [one, two] = ['1'.repeat(32), '2'.repeat(32)];
  const w = workerConfig(`name = "app"\n${kv('A', one)}${kv('B', two)}${kv('C', two)}${kv('D', null)}${kv('E', null)}`, 'development');
  assert.deepEqual(w.bindings.map((b) => `${b.name} ${b.target?.name}`), ['A A', 'B B', 'C B', 'D D', 'E E']);
});

test('only the same Worker of another environment is the wrong environment', () => {
  const worker = workerConfig(SOURCE, 'preview');
  assert.deepEqual(worker.otherNames, ['app', 'app-live']);
  const pages = (...services: string[]) => pagesConfig(`name = "app"\n${services.map((s, i) => `[[services]]\nbinding = "S${i}"\nservice = "${s}"`).join('\n')}`, 'preview');
  const wrong = (p: ReturnType<typeof pages>) => configFindings(worker, p).filter((f) => f.code === 'other-environment').map((f) => f.binding);
  assert.deepEqual([wrong(pages('app-preview', 'auth')), wrong(pages('app-live', 'auth'))], [[], ['S0']]);
});

test('public addresses: the environment decides, then the root, then a route. Otherwise nobody did', () => {
  const read = (root: string, env = '') => { const c = workerConfig(`name = "a"\n${root}\n[env.preview]\n${env}`, 'preview'); return [c.workersDev, c.previewUrls]; };
  assert.deepEqual(read(''), [null, null]);
  assert.deepEqual(read('workers_dev = false\npreview_urls = false'), [false, false]);
  assert.deepEqual(read('workers_dev = false', 'workers_dev = true\npreview_urls = true'), [true, true]);
  assert.deepEqual(read('route = "a.example/*"'), [false, null]);
  assert.deepEqual(read('route = "a.example/*"\nworkers_dev = true'), [true, null]);
  assert.deepEqual(read('', 'routes = []'), [null, null], 'an empty list is no route');
  assert.throws(() => read('workers_dev = "false"'), /workers_dev must be true or false/);
});
