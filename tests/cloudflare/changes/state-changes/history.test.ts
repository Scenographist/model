/**
 * Migration and Durable Object rules. The last test compares them with the
 * product's own code at the pin, read from Git objects of SCENO_PRODUCT_PATH.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import { digestJson, sha256 } from '../../../../src/core/digest.ts';
import { validate } from '../../../../src/core/json-schema.ts';
import { Refusal } from '../../../../src/core/refusal.ts';
import { git, requireCommit } from '../../../../src/product/git.ts';
import { PRODUCT_SHA } from '../../../../src/product/pin.ts';
import { iso } from '../../../../src/cloudflare/changes/planner/index.ts';
import { World } from '../../../../src/cloudflare/changes/planner/testing.ts';
import { MIGRATION_PACKET_SCHEMA } from '../../../../src/cloudflare/changes/state-changes/contracts.ts';
import { compareClasses, compareD1, migrationStatus, prepareMigration, workerCompatibility, type Migration, type MigrationInput, type MigrationPorts, type Proof, type WorkerShape } from '../../../../src/cloudflare/changes/state-changes/index.ts';

const DB = 'ref_database-main00001';
const HISTORY = 'ref_history-main000001';
const m = (name: string, text = name): Migration => ({ name, sha256: sha256(text) });
const APPLIED = [m('0001_first.sql'), m('0002_second.sql')];
const FILES = [...APPLIED, m('0003_third.sql'), m('0004_fourth.sql')];
const refuses = (code: string) => (e: unknown): boolean => { assert.ok(e instanceof Refusal, String(e)); assert.equal(e.code, code, e.message); return true; };
const value = (list: readonly Migration[]) => ({ databaseRef: DB, sourceCommit: '2'.repeat(40), applied: list.map((x) => ({ name: x.name, digest: x.sha256 })) });

interface Setup { w: World; input: MigrationInput; ports: MigrationPorts; proofs: Map<string, Proof>; names: { now: string[] | null } }
async function setup(files: readonly Migration[] = FILES, applied: readonly Migration[] = APPLIED): Promise<Setup> {
  const w = new World();
  w.cloud.put({ ref: DB, kind: 'd1.database', alias: 'app-dev-db', value: { name: 'app-dev-db' } });
  w.cloud.put({ ref: HISTORY, kind: 'd1.migrations', alias: 'app-dev-db', value: value(applied) });
  const at = w.clock.now();
  const both = { databaseRef: DB, environment: 'development', verified: true, expiresAt: iso(at + 86_400_000) } as const;
  const proofs = new Map<string, Proof>([
    ['ref_backup-000000001', { ref: 'ref_backup-000000001', kind: 'backup', takenAt: iso(at - 60_000), appliedDigest: digestJson(applied), ...both }], ['ref_restore-00000001', { ref: 'ref_restore-00000001', kind: 'restore-test', takenAt: iso(at - 30_000), backupRef: 'ref_backup-000000001', ...both }],
  ]);
  const q = await w.ask('update', HISTORY, value(files), { recoveryRef: 'ref_restore-00000001' });
  const names = { now: applied.map((x) => x.name) as string[] | null };
  const ports: MigrationPorts = { ...w, proofs: { get: async (r) => proofs.get(r) ?? null }, applied: { names: async () => names.now, recorded: async () => applied } };
  return { w, ports, proofs, names, input: { databaseRef: DB, targetRef: HISTORY, desiredRef: q.desiredRef, snapshotRef: q.snapshotRef, ownerRef: q.ownerRef, files, backupRef: 'ref_backup-000000001', restoreRef: 'ref_restore-00000001' } };
}

test('new migrations become an ordered packet for a person, and nothing runs', async () => {
  const s = await setup();
  const { packet, plan } = await prepareMigration(s.input, s.ports);
  assert.deepEqual(packet.steps.map((x) => [x.step, x.name]), [[1, '0003_third.sql'], [2, '0004_fourth.sql']]);
  assert.deepEqual([plan.risk, plan.dispatch, plan.operation, packet.humans], ['H', 'review-only', null, 1]);
  assert.deepEqual(validate(MIGRATION_PACKET_SCHEMA, packet).errors, []);
  assert.ok(!/select|create table|alter/i.test(JSON.stringify(packet)));
  assert.equal(s.w.cloud.writes.length, 0);
  const steps: [string[] | null, string, number][] = [
    [APPLIED.map((x) => x.name), 'not-started', 0], [FILES.slice(0, 3).map((x) => x.name), 'partial', 1], [FILES.map((x) => x.name), 'complete', 2],
    [['0001_first.sql'], 'diverged', 0], [['0001_first.sql', '0002_second.sql', '0004_fourth.sql'], 'diverged', 0], [[...FILES.map((x) => x.name), '0005_x.sql'], 'diverged', 0], [null, 'unknown', 0],
  ];
  for (const [now, status, done] of steps) { s.names.now = now; const r = await migrationStatus(packet, s.ports); assert.deepEqual([r.status, r.done], [status, done]); }
  assert.equal((await migrationStatus(packet, { applied: { names: async () => { throw new Error('x'); }, recorded: async () => [] } })).status, 'unknown');
});

test('a changed history has no packet', async () => {
  const cases: [Migration[], string][] = [
    [[m('0001_first.sql', 'edited'), ...FILES.slice(1)], 'MIGRATION_EDITED'], [FILES.slice(1), 'MIGRATION_DELETED'], [[m('0001_other.sql', '0001_first.sql'), ...FILES.slice(1)], 'MIGRATION_RENAMED'],
    [[...APPLIED, m('0001_late.sql')], 'MIGRATION_ORDER'], [[...FILES, m('0004_twin.sql')], 'MIGRATION_NUMBER_DUPLICATE'], [[FILES[1] as Migration, FILES[0] as Migration, FILES[2] as Migration], 'MIGRATION_ORDER'], [[...APPLIED], 'NOTHING_PENDING'],
    [[...APPLIED, m('0004_fourth.sql'), m('0003_third.sql')], 'MIGRATION_ORDER'], [[...FILES, m('0004_scene_stage.sql')], 'MIGRATION_NUMBER_DUPLICATE'],
  ];
  for (const [files, code] of cases) { const s = await setup(files); await assert.rejects(prepareMigration(s.input, s.ports), refuses(code)); }
});

test('a history that cannot be proven has no packet', async () => {
  const s = await setup();
  s.names.now = null;
  await assert.rejects(prepareMigration(s.input, s.ports), refuses('HISTORY_UNKNOWN'));
  s.names.now = [...APPLIED.map((x) => x.name), '0003_by_hand.sql'];
  await assert.rejects(prepareMigration(s.input, s.ports), refuses('HISTORY_UNPROVEN'));
});

test('without a fresh backup that was restored once there is no packet', async () => {
  const cases: [string, Partial<Proof> | null, string][] = [
    ['ref_backup-000000001', null, 'BACKUP_MISSING'], ['ref_backup-000000001', { verified: false }, 'BACKUP_MISSING'], ['ref_backup-000000001', { databaseRef: 'ref_database-other0001' }, 'BACKUP_MISSING'], ['ref_backup-000000001', { environment: 'production' }, 'BACKUP_MISSING'],
    ['ref_backup-000000001', { expiresAt: '2020-01-01T00:00:00.000Z' }, 'BACKUP_MISSING'], ['ref_backup-000000001', { appliedDigest: 'a'.repeat(64) }, 'BACKUP_STALE'], ['ref_backup-000000001', { takenAt: 'old' }, 'BACKUP_STALE'],
    ['ref_restore-00000001', null, 'RESTORE_UNTESTED'], ['ref_restore-00000001', { verified: false }, 'RESTORE_UNTESTED'], ['ref_restore-00000001', { environment: 'production' }, 'BACKUP_MISSING'], ['ref_restore-00000001', { backupRef: 'ref_backup-000000002' }, 'RESTORE_UNTESTED'], ['ref_restore-00000001', { takenAt: 'old' }, 'RESTORE_UNTESTED'],
  ];
  for (const [ref, change, code] of cases) {
    const s = await setup();
    const old = s.proofs.get(ref);
    if (change === null || !old) s.proofs.delete(ref);
    else s.proofs.set(ref, { ...old, ...change, ...(change.takenAt === 'old' ? { takenAt: iso(s.w.clock.now() - 25 * 3_600_000) } : {}) } as Proof);
    await assert.rejects(prepareMigration(s.input, s.ports), refuses(code), `${ref} ${JSON.stringify(change)}`);
  }
});

test('the plan must be about the same files and the same restore test', async () => {
  const s = await setup();
  const other = await s.w.ask('update', HISTORY, value(FILES.slice(0, 3)), { recoveryRef: 'ref_restore-00000001' });
  await assert.rejects(prepareMigration({ ...s.input, desiredRef: other.desiredRef }, s.ports), refuses('PLAN_MISMATCH'));
  const proof = await s.w.ask('update', HISTORY, value(FILES), { recoveryRef: 'ref_restore-00000009' });
  await assert.rejects(prepareMigration({ ...s.input, desiredRef: proof.desiredRef }, s.ports), refuses('PLAN_MISMATCH'));
  // The database applied one more file than the snapshot knows.
  const later = await setup();
  const applied = FILES.slice(0, 3);
  const backup = later.proofs.get('ref_backup-000000001');
  later.proofs.set('ref_backup-000000001', { ...backup, appliedDigest: digestJson(applied) } as Proof);
  await assert.rejects(prepareMigration(later.input, { ...later.ports, applied: { names: async () => applied.map((x) => x.name), recorded: async () => applied } }), refuses('PLAN_MISMATCH'));
});

const V1 = { tag: 'v1', new_sqlite_classes: ['GenerationJob'] };
const shape = (c: Partial<WorkerShape> = {}): WorkerShape => ({ classes: [V1], bindings: [{ name: 'DB', type: 'd1', ref: DB }, { name: 'APP_URL', type: 'service', ref: 'ref_worker-other00001' }] as never, classBindings: [{ name: 'JOB', className: 'GenerationJob', worker: 'dev-lab', storage: 'sqlite' }], ...c });

test('a Worker may add classes with a migration, and never lose stored data', () => {
  assert.deepEqual(workerCompatibility(shape(), shape()), { status: 'compatible', findings: [], blocksRollback: false });
  assert.deepEqual(workerCompatibility(shape(), shape({ classes: [V1, { tag: 'v2', new_sqlite_classes: ['Other'] }] })), { status: 'migration', findings: ['DURABLE_OBJECT_MIGRATION'], blocksRollback: true });
  const job = shape().classBindings[0] as WorkerShape['classBindings'][0];
  const cases: [Partial<WorkerShape>, string][] = [
    [{ classes: [] }, 'DO_HISTORY_REMOVED'], [{ classes: [{ ...V1, tag: 'v9' }] }, 'DO_HISTORY_TAG'], [{ classes: [{ tag: 'v1', deleted_classes: ['GenerationJob'] }] }, 'DO_HISTORY_OPERATION'], [{ classes: [{ tag: 'v0' }, V1] }, 'DO_HISTORY_ORDER'],
    [{ classBindings: [] }, 'CLASS_BINDING_REMOVED'], [{ classBindings: [{ ...job, className: 'Other' }] }, 'CLASS_REPLACED'], [{ classBindings: [{ ...job, worker: 'other' }] }, 'CLASS_REPLACED'], [{ classBindings: [{ ...job, storage: 'kv' }] }, 'CLASS_STORAGE_CHANGED'],
    [{ bindings: [] }, 'DATA_BINDING_REMOVED'], [{ bindings: [{ name: 'DB', type: 'kv', ref: DB }] as never }, 'BINDING_TYPE_CHANGED'], [{ bindings: [{ name: 'DB', type: 'd1', ref: 'ref_database-other0001' }] as never }, 'DATA_LEFT_BEHIND'],
  ];
  for (const [change, code] of cases) { const r = workerCompatibility(shape(), shape(change)); assert.deepEqual([r.status, r.findings.includes(code), r.blocksRollback], ['incompatible', true, true], code); }
});

const product = process.env['SCENO_PRODUCT_PATH'];
test('the rules are the product\'s own', { skip: product ? false : 'set SCENO_PRODUCT_PATH to a clone of the product' }, async (t) => {
  requireCommit(product as string, PRODUCT_SHA);
  const blob = git(product as string, ['cat-file', 'blob', `${PRODUCT_SHA}:scripts/deployment/history.ts`]);
  assert.equal(blob.status, 0);
  const dir = mkdtempSync(join(tmpdir(), 'sceno-history-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'absent.mjs'), 'export const parse = () => { throw new Error("not part of this test"); };\n');
  writeFileSync(join(dir, 'history.mjs'), ts.transpileModule(blob.stdout.toString('utf8'), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText.replace(/from "smol-toml"/, 'from "./absent.mjs"'));
  const theirs = await import(pathToFileURL(join(dir, 'history.mjs')).href) as Record<'compareD1' | 'compareDurableObjects', (a: unknown, b: unknown) => { findings: { code: string; field: string }[] } | { code: string }[]>;
  const codes = (r: unknown): string[] => [...new Set((Array.isArray(r) ? r : (r as { findings: unknown[] }).findings).map((f: { code: string }) => f.code))].sort();

  // Seeded histories: random picks, edits, renames and orders.
  let seed = 97;
  const rand = (n: number): number => { seed = (seed * 48_271) % 2_147_483_647; return seed % n; };
  const some = new Set<string>();
  for (let i = 0; i < 2_000; i++) {
    const base = Array.from({ length: 1 + rand(4) }, (_, k) => m(`000${k + 1}_n${rand(2)}.sql`, `${k}${rand(2)}`));
    const files = base.filter(() => rand(6)).map((b) => (rand(6) ? b : rand(2) ? m(b.name, 'edited') : { ...b, name: `000${1 + rand(7)}_moved.sql` }));
    if (rand(2)) files.push(m(`000${1 + rand(7)}_new.sql`));
    if (new Set(files.map((f) => f.name)).size !== files.length) continue;
    const ours = codes(compareD1(base, files));
    assert.deepEqual(ours, codes(theirs.compareD1(base, files)), JSON.stringify({ base, files }));
    const entry = (): object => ({ tag: `v${rand(3)}`, [['new_sqlite_classes', 'deleted_classes'][rand(2)] as string]: [['A', 'B'][rand(2)]] });
    const old = Array.from({ length: 1 + rand(3) }, entry);
    const next = rand(3) ? [...old.map((e) => (rand(4) ? e : entry())), ...(rand(2) ? [entry()] : [])] : [...old].reverse();
    const classes = [...compareClasses(old, next)].sort();
    assert.deepEqual(classes, codes(theirs.compareDurableObjects(old, next)), JSON.stringify({ old, next }));
    for (const c of [...ours, ...classes]) some.add(c);
  }
  assert.ok(some.size >= 7, [...some].join());
});
