import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { sha256 } from '../../../../src/core/digest.ts';
import { git } from '../../../../src/product/git.ts';
import { rehearse } from '../../../../src/cloudflare/inventory/state-map/rehearse.ts';
import { migrationHistory, normalSql, schemaObject, TEMPLATES } from '../../../../src/cloudflare/inventory/state-map/index.ts';

const history = (d1: object[] = [], durableObjects: object[] = []): string => JSON.stringify({ version: 1, d1, durableObjects });

test('SQL is compared without comments and spacing, but quoted text counts', () => {
  assert.equal(normalSql("CREATE  TABLE a( -- note 'x'\n  b TEXT DEFAULT 'two  spaces -- kept' /* gone */ )\n"), "CREATE TABLE a( b TEXT DEFAULT 'two  spaces -- kept' )");
  assert.equal(normalSql("a 'it''s  one' \"b  c\" [d  e] `f  g`"), "a 'it''s  one' \"b  c\" [d  e] `f  g`");
  const row = (sql: string) => schemaObject({ type: 'table', name: 'a', tbl_name: 'a', sql })!.digest;
  assert.equal(row('CREATE TABLE a (b)'), row('CREATE TABLE a\n(b)'));
  assert.notEqual(row("CREATE TABLE a (b DEFAULT 'x y')"), row("CREATE TABLE a (b DEFAULT 'x  y')"));
  for (const bad of [null, {}, { type: 'secret', name: 'a', tbl_name: 'a', sql: '' }, { type: 'table', name: 'a', tbl_name: 'a', sql: null }]) assert.equal(schemaObject(bad), null);
});

test('the statements are three constants that read no product row', () => {
  const db = new DatabaseSync(':memory:');
  db.exec("CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT UNIQUE); INSERT INTO users (email) VALUES ('row-canary'); CREATE INDEX users_email ON users (email); CREATE TABLE _cf_KV (k); CREATE TABLE xcf_kept (k)");
  const run = (id: keyof typeof TEMPLATES) => db.prepare(TEMPLATES[id].body.sql).all().map((r) => ({ ...r }));
  assert.deepEqual(run('d1-schema').map((r) => `${r['type']} ${r['name']}`), ['index users_email', 'table users', 'table xcf_kept']);
  assert.deepEqual(run('d1-migration-table'), []);
  assert.throws(() => run('d1-migrations'), /no such table/, 'which is why the table is asked for first');
  db.exec("CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP); INSERT INTO d1_migrations (name) VALUES ('0001_first.sql')");
  assert.deepEqual([run('d1-migration-table'), run('d1-migrations'), run('d1-schema').length], [[{ name: 'd1_migrations' }], [{ id: 1, name: '0001_first.sql' }], 3]);
  assert.ok(!JSON.stringify(Object.keys(TEMPLATES).flatMap((id) => run(id as 'd1-schema'))).includes('row-canary'));
  db.close();
  for (const t of Object.values(TEMPLATES)) { assert.match(t.body.sql, /^SELECT [^;]* FROM (sqlite_master|d1_migrations) [^;]*$/); assert.ok(Object.isFrozen(t.body)); }
});

test('the history is read strictly', () => {
  const h = migrationHistory(history([{ name: '0001_a.sql', sha256: 'a'.repeat(64) }], [{ tag: 'v1', new_classes: ['Old', 'Gone'] }, { tag: 'v2', new_sqlite_classes: ['Room'], deleted_classes: ['Gone'] }]));
  assert.deepEqual([...h.classes], [['Old', { sqlite: false }], ['Room', { sqlite: true }]]);
  const m = { name: '0001_a.sql', sha256: 'a'.repeat(64) };
  for (const bad of ['', '[]', '{"version":2}', history([m, m]), history([{ ...m, sha256: 'x' }]), history([{ ...m, name: '../x' }]), history([{ ...m, note: 1 }]), history([], [{ tag: 'v1', renamed_classes: [] }]), history([], [{ new_classes: ['a b'] }])]) {
    assert.throws(() => migrationHistory(bad), { code: 'INVALID_HISTORY' }, bad);
  }
});

test('a rehearsal needs the reviewed files', () => {
  const sql = 'CREATE TABLE a (b);';
  const h = migrationHistory(history([{ name: '0001_a.sql', sha256: sha256(sql) }]));
  assert.deepEqual(rehearse(h, () => sql).map((o) => `${o.type} ${o.name}`), ['table a']);
  assert.throws(() => rehearse(h, () => `${sql} `), { code: 'DIGEST_MISMATCH' });
});

const PRODUCT = process.env['SCENO_PRODUCT_PATH'];
const read = (args: string[]): string => git(PRODUCT!, args).stdout.toString('utf8');
const PIN = '0c3769060f444938eb1e9a7a3e7d8a85b444665f';
test('the migrations of the pinned product', { skip: PRODUCT ? false : 'SCENO_PRODUCT_PATH is not set' }, () => {
  const h = migrationHistory(read(['show', `${PIN}:deployment/migration-history.json`]));
  assert.deepEqual([h.d1.length, [...h.classes]], [35, [['GenerationJob', { sqlite: true }], ['SceneGraph', { sqlite: true }]]]);
  const files = read(['ls-tree', '--name-only', PIN, 'migrations/']).trim().split('\n').filter((f) => f.endsWith('.sql'));
  assert.deepEqual(h.d1.map((m) => `migrations/${m.name}`), files);
  const schema = rehearse(h, (name) => read(['show', `${PIN}:migrations/${name}`]));
  assert.equal(schema.filter((o) => o.type === 'table').length, 51);
  assert.ok(schema.some((o) => o.type === 'table' && o.name === 'scenes'));
});
