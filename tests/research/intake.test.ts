import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, beforeEach } from 'node:test';
import zlib from 'node:zlib';
import { loadStrictRunner, NO_ISOLATION, ProductModules, Quarantine, type StrictRunner } from '../../src/policy/index.ts';
import { ResearchIntake, type AssetRecord } from '../../src/research/intake.ts';
import type { SourceEntry } from '../../src/research/manifest.ts';
import { reconcile, type Report } from '../../src/research/reconcile.ts';
import { decodeReport } from '../../src/research/report.ts';
import { reconcileDirectory } from '../../src/research/run.ts';
import { claimChunks } from '../../src/retrieval/corpus.ts';
import { grant, HOUR, T0, world, type World } from '../policy/helpers.ts';
import { COLUMNS, manifest, syntheticRow, table, tsv, zip } from './fixtures.ts';

const MARK = 'CANARY-7f3a';
const base = mkdtempSync(join(tmpdir(), 'sceno-intake-'));
after(() => rmSync(base, { recursive: true, force: true }));

// What a refused file must never reach. These count calls in this process, whoever makes them.
const calls = { unpack: 0, decode: 0, connect: 0 };
const originals = { inflate: zlib.inflateRawSync, decode: TextDecoder.prototype.decode, connect: Socket.prototype.connect };
zlib.inflateRawSync = ((...a: Parameters<typeof originals.inflate>) => { calls.unpack++; return originals.inflate(...a); }) as typeof zlib.inflateRawSync;
syncBuiltinESMExports();
TextDecoder.prototype.decode = function decode(...a) { calls.decode++; return originals.decode.apply(this, a); };
Socket.prototype.connect = function connect(): never { calls.connect++; throw new Error('outbound connection'); };
after(() => {
  zlib.inflateRawSync = originals.inflate;
  syncBuiltinESMExports();
  TextDecoder.prototype.decode = originals.decode;
  Socket.prototype.connect = originals.connect;
});
beforeEach(() => { Object.assign(calls, { unpack: 0, decode: 0, connect: 0 }); });
const NOTHING = { unpack: 0, decode: 0, connect: 0 };

type Verdict = { outcome: string; code: string; format: string | null };
const CLEAN: Verdict = { outcome: 'clean', code: 'ok', format: 'text' };
interface Bench { w: World; q: Quarantine; intake: ResearchIntake; runs: () => number; record: { now: AssetRecord | null }; opened: string[]; reconcile(over?: Record<string, unknown>): Report; digest: string }
interface Setup { bytes?: Buffer; name?: string; member?: string; verdict?: Verdict; record?: Partial<AssetRecord> | null; grants?: boolean; runner?: StrictRunner; parser?: string; isolation?: boolean; onRun?: (w: World) => void }
let seq = 0;

function bench(s: Setup = {}): Bench {
  const bytes = s.bytes ?? tsv(COLUMNS, [syntheticRow('SYN-RES-001', { Claim: `${MARK} claim` })]), name = s.name ?? 'rows.tsv';
  const w = world({ isolationAvailable: () => s.isolation ?? true });
  let runs = 0;
  // Stands for the sandbox where none is installed. The real one is used in the last test.
  const fake: StrictRunner = { strictIsolationAvailable: () => true, runStrictCommand: () => {
    runs++;
    s.onRun?.(w);
    return { exitCode: 0, stdout: Buffer.from(JSON.stringify({ ...(s.verdict ?? CLEAN), entries: 0, expandedBytes: 0, depth: 0 })), stderr: Buffer.alloc(0) };
  } } as unknown as StrictRunner;
  const q = new Quarantine({ dir: join(base, `q${seq++}`), engine: w.engine, runner: s.runner ?? fake, parser: s.parser ?? import.meta.filename });
  if (s.grants !== false) w.engine.grant('registrar', grant({ principal: 'local-operator', purpose: 'inspection', operations: ['file-parse', 'source-read'] }));
  const listed = { ...manifest([{ id: 'rows', bytes, over: { path: name, member: s.member ?? null, classification: s.record?.classification ?? ['public'] } }]), project: 'stage-one' };
  const digest = listed.sources[0]!.sha256, opened: string[] = [];
  const record = { now: s.record === null ? null : { digest, project: 'stage-one', origin: 'operator-upload', classification: ['public'], synthetic: false, rights: null, ...s.record } as AssetRecord | null };
  const intake = new ResearchIntake({ engine: w.engine, quarantine: q, principal: 'local-operator', registrar: 'registrar', record: () => record.now });
  return { w, q, intake, record, runs: () => runs, opened, digest, reconcile: (over = {}) => {
    const m = { ...listed, ...over };
    return reconcile(m, { policy: intake.policy, inspection: intake.inspection, read: (path) => { opened.push(path); return bytes; }, principal: 'local-operator', now: T0 });
  } };
}
const last = (b: Bench) => { const { outcome, code } = b.intake.receipts().at(-1)!; return [outcome, code]; };

test('an allowed file is inspected first, and only once', () => {
  const b = bench({ name: 'rows.zip', member: 'a.tsv', bytes: zip({ 'a.tsv': table(['SYN-RES-001']) }), verdict: { ...CLEAN, format: 'zip' } }), report = b.reconcile();
  assert.deepEqual([report.sources[0]!.state, report.rows.length, last(b), b.runs()], ['ingested', 1, ['released', 'ok'], 1]);
  assert.equal(b.reconcile().sources[0]!.state, 'ingested');
  assert.deepEqual([b.runs(), b.opened.length, last(b)], [1, 2, ['released', 'ok']]);
  // The counters do count: without this the zeros below would say nothing.
  assert.ok(calls.unpack > 0 && calls.decode > 0);
  assert.equal(calls.connect, 0);
});

test('a refused file is not opened, not put in the sandbox, not decoded and not sent', () => {
  const licensed = (expiresAt: number, purposes: readonly never[] | readonly ['inspection'] = ['inspection']) => ({ classification: ['public', 'licensed'] as const, rights: { purposes, expiresAt } });
  const cases: readonly [string, Setup, unknown[]][] = [
    ['nobody recorded it', { record: null }, ['denied', 'not-recorded']],
    ['its origin is unknown', { record: { origin: 'unknown' } }, ['denied', 'unknown-provenance']],
    ['its license has expired', { record: licensed(T0) }, ['denied', 'rights-expired']],
    ['its license does not cover this', { record: licensed(T0 + HOUR, []) }, ['denied', 'rights-missing']],
    ['it was recorded for another project', { record: { project: 'stage-two' } }, ['denied', 'not-recorded']],
    ['the record is about other bytes', { record: { digest: 'a'.repeat(64) } }, ['denied', 'not-recorded']],
    ['nobody granted it', { grants: false }, ['denied', 'not-visible']],
    ['this host has no sandbox', { isolation: false }, ['blocked', 'isolation-unavailable']],
  ];
  for (const [why, setup, receipt] of cases) for (const name of ['rows.tsv', 'rows.zip']) {
    const b = bench({ ...setup, name, ...(name === 'rows.zip' ? { bytes: zip({ 'a.tsv': table(['SYN-RES-001']) }), member: 'a.tsv' } : {}) });
    Object.assign(calls, NOTHING);
    const report = b.reconcile();
    assert.deepEqual([report.sources[0]!.state, report.rows.length, report.catalogue.length], ['refused-by-policy', 0, 0], why);
    assert.deepEqual([last(b), b.opened, b.runs(), calls], [receipt, [], 0, NOTHING], why);
    assert.deepEqual(claimChunks(report, { domain: 'd', classification: ['public'] }), [], why);
  }
});

test('the project of the request decides, not the one that holds the same bytes', () => {
  const b = bench();
  assert.equal(b.reconcile().sources[0]!.state, 'ingested');
  Object.assign(calls, NOTHING);
  assert.equal(b.reconcile({ project: 'stage-two' }).sources[0]!.state, 'refused-by-policy');
  assert.deepEqual([last(b), b.runs(), calls], [['denied', 'not-recorded'], 1, NOTHING]);
});

test('the sandbox may vanish between the decision and the look, and that is a block, not a pass', () => {
  const b = bench({ runner: NO_ISOLATION });
  assert.equal(b.reconcile().sources[0]!.state, 'not-inspected');
  assert.deepEqual([last(b), calls], [['blocked', 'isolation-unavailable'], NOTHING]);
});

test('a file that the sandbox refuses is never unpacked or decoded here', () => {
  const b = bench({ name: 'rows.zip', member: 'a.tsv', bytes: zip({ 'a.tsv': table(['SYN-RES-001']) }), verdict: { outcome: 'refused', code: 'too-large', format: null } });
  Object.assign(calls, NOTHING);
  assert.equal(b.reconcile().sources[0]!.state, 'refused-by-inspection');
  assert.deepEqual([last(b), calls], [['denied', 'too-large'], NOTHING]);
});

test('a stop during the inspection holds', () => {
  const b = bench({ onRun: (w) => w.engine.engageStop('registrar') });
  assert.equal(b.reconcile().sources[0]!.state, 'refused-by-inspection');
  assert.deepEqual([last(b)[0], calls], ['denied', NOTHING]);
});

test('permission to look is not permission to read', () => {
  const b = bench({ grants: false });
  b.w.engine.grant('registrar', grant({ principal: 'local-operator', purpose: 'inspection', operations: ['file-parse'] }));
  assert.equal(b.reconcile().sources[0]!.state, 'refused-by-inspection');
  assert.deepEqual([last(b), b.runs(), calls], [['denied', 'outside-grant'], 1, NOTHING]);
});

test('other bytes, another ending, another reader and a class that only the manifest names are refused', () => {
  const b = bench(), source = { sha256: b.digest, path: 'rows.tsv', member: null, classification: ['public'] } as unknown as SourceEntry;
  const ask = (over: object) => b.intake.policy.decide({ principal: 'local-operator', project: 'stage-one', classification: ['public'], purpose: 'reconciliation', operation: 'parse', origin: 'x', subject: b.digest, now: T0, ...over });
  const good = tsv(COLUMNS, [syntheticRow('SYN-RES-001', { Claim: `${MARK} claim` })]);
  const look = (over: object, bytes = good) => b.intake.inspection.inspect({ ...source, ...over }, bytes, 'stage-one');
  assert.deepEqual(look({}), { outcome: 'refused', code: 'not-recorded', format: null }, 'nobody asked policy first');
  assert.deepEqual([ask({ classification: ['public', 'confidential'] }), ask({ principal: 'agent-one' }), ask({ operation: 'export' })].map((d) => [d.allow, d.reason]), [[false, 'classification-mismatch'], [false, 'not-an-intake'], [false, 'not-an-intake']]);
  assert.equal(ask({}).allow, true);
  const other = () => assert.deepEqual(look({}, Buffer.from('other')), { outcome: 'refused', code: 'digest-mismatch', format: null });
  other();
  assert.deepEqual([b.runs(), calls], [0, NOTHING]);
  assert.equal(b.reconcile().sources[0]!.state, 'ingested');
  other();
  assert.deepEqual(look({ path: 'rows.json' }), { outcome: 'refused', code: 'ambiguous-name', format: null });
});

test('a withdrawn source keeps its report out of an index', () => {
  const b = bench(), report = b.reconcile();
  assert.equal(b.intake.forIndex(report), report);
  b.w.engine.withdrawAsset('registrar', 'stage-one', b.digest);
  assert.throws(() => b.intake.forIndex(report), { code: 'source-not-allowed' });
  assert.equal(b.q.has('stage-one', b.digest), false);
  // The same intake does not bring it back.
  assert.equal(b.reconcile().sources[0]!.state, 'refused-by-policy');
});

test('a record that changes after the first read counts from then on', () => {
  const licensed = (expiresAt: number) => ({ classification: ['public', 'licensed'] as const, rights: { purposes: ['inspection'] as const, expiresAt } });
  const later: readonly [string, Partial<AssetRecord> | null, string][] = [
    ['removed', null, 'not-recorded'], ['origin unknown', { origin: 'unknown' }, 'unknown-provenance'], ['expired', licensed(T0), 'rights-expired'],
    ['no rights', { rights: null }, 'rights-missing'], ['a stricter class', { classification: ['public', 'licensed', 'confidential'] }, 'classification-mismatch'],
  ];
  for (const [why, change, code] of later) {
    const b = bench({ record: licensed(T0 + HOUR) }), first = b.record.now!;
    const report = b.reconcile();
    assert.equal(report.sources[0]!.state, 'ingested', why);
    b.record.now = change && { ...first, ...change };
    // An index first: nobody has asked for the file again since the change.
    assert.throws(() => b.intake.forIndex(report), { code: 'source-not-allowed' }, why);
    assert.deepEqual(last(b), ['denied', code], why);
    Object.assign(calls, NOTHING);
    assert.equal(b.reconcile().sources[0]!.state, 'refused-by-policy', why);
    assert.deepEqual([last(b), b.opened.length, calls], [['denied', code], 1, NOTHING], why);
    // The operator may put it right again.
    b.record.now = first;
    assert.equal(b.reconcile().sources[0]!.state, 'ingested', why);
  }
});

test('a record that changes during the look counts', () => {
  const b: Bench = bench({ onRun: () => { b.record.now = { ...b.record.now!, origin: 'unknown' }; } });
  assert.equal(b.reconcile().sources[0]!.state, 'refused-by-inspection');
  assert.deepEqual([last(b), calls], [['denied', 'unknown-provenance'], NOTHING]);
});

test('a changed record does not bring a withdrawn file back', () => {
  for (const end of [(b: Bench) => b.w.engine.withdrawAsset('registrar', 'stage-one', b.digest), (b: Bench) => b.w.engine.revokeProject('registrar', 'stage-one')]) {
    const b = bench();
    b.reconcile();
    end(b);
    b.w.engine.grant('registrar', grant({ id: 'again', principal: 'local-operator', purpose: 'inspection', operations: ['file-parse', 'source-read'] }));
    b.record.now = { ...b.record.now!, origin: 'tool-output' };
    assert.equal(b.reconcile().sources[0]!.state, 'refused-by-policy');
    assert.deepEqual(last(b), ['denied', 'withdrawn']);
  }
});

test('a member is read only from what was inspected as a zip', () => {
  const bytes = zip({ 'a.tsv': table(['SYN-RES-001']) });
  for (const [format, member] of [['gzip', 'a.tsv'], ['png', 'a.tsv'], ['text', 'a.tsv'], ['zip', undefined]] as const) {
    const b = bench({ name: 'rows.gz', bytes, verdict: { ...CLEAN, format }, ...(member ? { member } : {}) });
    Object.assign(calls, NOTHING);
    // Twice: a remembered verdict keeps its format.
    for (let i = 0; i < 2; i++) assert.equal(b.reconcile().sources[0]!.state, 'refused-by-inspection', format);
    assert.deepEqual([last(b), b.runs(), calls], [['denied', 'read-as-another-format'], 1, NOTHING], format);
  }
});

test('receipts and the audit log hold codes, and nothing from the file', () => {
  const b = bench({ name: `${MARK}.tsv` });
  b.reconcile();
  b.reconcile({ project: 'stage-two' });
  const kept = JSON.stringify([b.intake.receipts(), b.w.engine.audit.entries()]);
  assert.ok(b.intake.receipts().length === 2 && !kept.includes(MARK) && !kept.includes('SYN-RES'));
});

test('a directory that calls itself a fixture still has to pass the intake when there is one', () => {
  const b = bench({ record: null }), dir = join(base, 'dir'), bytes = table(['SYN-RES-001']);
  mkdirSync(dir);
  writeFileSync(join(dir, 'rows.tsv'), bytes);
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ ...manifest([{ id: 'rows', bytes }]), project: 'stage-one' }));
  const run = (out: string, intake?: ResearchIntake) => reconcileDirectory({ source: dir, out: join(base, out), now: T0, ...(intake ? { policy: intake.policy, inspection: intake.inspection } : {}) });
  assert.deepEqual(run('gated.json', b.intake).sources, { 'refused-by-policy': 1 });
  assert.deepEqual(run('open.json').sources, { ingested: 1 });
  assert.equal(decodeReport(readFileSync(join(base, 'gated.json'))).rows.length, 0);
});

const repo = process.env['SCENO_PRODUCT_PATH'];
test('with the real sandbox: good files are read, hostile archives are not', { skip: repo ? false : 'SCENO_PRODUCT_PATH is not set: the sandboxed parser was not run' }, async () => {
  const product = ProductModules.open(repo!), runner = await loadStrictRunner(product), parser = product.file('scripts/intelligence/bounded-input.mjs');
  assert.ok(runner.strictIsolationAvailable(), 'Bubblewrap is needed for this test');
  const good = table(['SYN-RES-001']), one = (over: Setup) => { const b = bench({ runner, parser, ...over }); Object.assign(calls, NOTHING); return { state: b.reconcile().sources[0]!.state, receipt: last(b) }; };
  assert.equal(one({}).state, 'ingested');
  assert.equal(one({ name: 'rows.zip', member: 'a.tsv', bytes: zip({ 'a.tsv': good }) }).state, 'ingested');
  // A zip in the extra field of a good gzip: harmless to the look, and an archive to a reader that searches for one.
  const inner = zip({ 'a.tsv': good }), body = zlib.gzipSync('nothing'), size = Buffer.alloc(2);
  size.writeUInt16LE(inner.length);
  const hidden = Buffer.concat([body.subarray(0, 3), Buffer.from([4]), body.subarray(4, 10), size, inner, body.subarray(10)]);
  assert.deepEqual([one({ name: 'rows.gz', member: 'a.tsv', bytes: hidden }), calls], [{ state: 'refused-by-inspection', receipt: ['denied', 'read-as-another-format'] }, NOTHING]);
  const hostile: Record<string, Buffer> = {
    'a path that leads out': zip({ '../a.tsv': good }), 'a wrong checksum': zip({ 'a.tsv': [good, { corrupt: true }] }), 'a link': zip({ 'a.tsv': [good, { mode: 0o120777 }] }),
    'a bomb': zip({ 'a.tsv': Buffer.alloc(8 * 1024 ** 2) }), 'a program beside the table': zip({ 'a.tsv': good, 'run.tsv': Buffer.from('#!/bin/sh\nexit 0\n') }), 'half an archive': zip({ 'a.tsv': good }).subarray(0, 60),
  };
  for (const [what, bytes] of Object.entries(hostile)) {
    const r = one({ name: 'rows.zip', member: 'a.tsv', bytes });
    assert.deepEqual([r.state, r.receipt[0], calls], ['refused-by-inspection', 'denied', NOTHING], `${what}: ${r.receipt[1]}`);
  }
});
