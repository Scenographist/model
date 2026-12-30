import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { Receipt } from '../../src/bench/native/receipt.ts';
import { main } from '../../src/cli/main.ts';
import { FileJournal, type FileOps, fileOps, firstLink, JOURNAL_SCHEMA } from '../../src/cloudflare/identity/audit/journal.ts';
import { ManualClock } from '../../src/core/clock.ts';
import { digestJson, sha256 } from '../../src/core/digest.ts';
import { canonicalJson } from '../../src/core/json-schema.ts';
import { installNetworkGuard } from '../../src/net/guard.ts';
import { Eligibility, evidenceDenials, hardwareClass, receiptsIn, REVIEWED_STAGE_KEYS, signatureDenials, signedBytes, type StageDecision } from '../../src/native-operations/promotion/decision.ts';
import { type Approval, type Entry, NativeRoute, type Operation, type RouteOptions, type Setting } from '../../src/native/route.ts';
import { inspectTrips, Trips, TRIPS_NAME } from '../../src/native-operations/promotion/trips.ts';
import { NativeWorker, type WorkerSpec } from '../../src/native/worker.ts';
import { HOST, HOUR, promote, stageManifest, stageReceipt } from '../../src/testing/stage-decisions.ts';
import { syntheticAuthority } from '../../src/testing/synthetic-authority.ts';

installNetworkGuard('local-only', { relax: true });
const root = fileURLToPath(new URL('../../', import.meta.url)), PROGRAM = 'a'.repeat(64), OTHER = 'b'.repeat(64);
const approval: Approval = { by: 'a person in a test', at: '2026-12-26', programSha256: PROGRAM, receiptSha256: 'c'.repeat(64), percent: 100 };
const setting = (stage: Setting['stage'], capability = 'test.echo', edit: Partial<Approval> = {}): Setting => ({ capability, version: 1, stage, approval: stage === 'canary' || stage === 'active' ? { ...approval, ...edit } : null, blockedBy: null });
const spec: WorkerSpec = { command: '/usr/bin/python3', args: [], cwd: root, runtime: { name: 'fixture', version: '1' }, capabilities: ['test.echo', 'test.other'].map((name) => ({ name, version: 1 })), evidence: ['fixture'] } as unknown as WorkerSpec;
const caller = { accountId: 'account', projectId: 'project' }, about = (...settings: Setting[]): Pick<RouteOptions, 'settings' | 'spec' | 'programSha256'> => ({ settings, spec, programSha256: PROGRAM });
/** The present path says 1. A process that always completes stands in, so what the native path says is up to `native`. */
const op = (native: () => number, name = 'test.echo'): Operation<null, number> => ({ capability: { name, version: 1 }, check: () => undefined, present: () => 1, tensors: () => [], read: native, same: (a, b) => a === b });
const answering = (ask: () => Promise<unknown> = () => Promise.resolve({ response: { status: 'completed', error: null }, tensors: [] })): RouteOptions['start'] => () => Promise.resolve({ problem: null, ask, close: () => Promise.resolve() } as unknown as NativeWorker);
type Made = ReturnType<typeof promote>;
function route(p: Partial<Made> & Pick<Made, 'settings'>, more: Partial<RouteOptions> = {}): { r: NativeRoute; log: Entry[]; ask: (native?: number, name?: string) => Promise<number> } {
  const log: Entry[] = [], r = new NativeRoute({ ...about(), settings: p.settings, ...(p.eligibility ? { eligibility: p.eligibility } : {}), ...(p.trips ? { trips: p.trips } : {}), digestOf: () => more.programSha256 ?? PROGRAM, log: (e) => log.push(e), start: answering()!, ...more });
  return { r, log, ask: async (native = 1, name = 'test.echo') => { const a = await r.ask(op(() => native, name), null, caller); await r.idle(); return a; } };
}
const brief = (log: readonly Entry[]): string[] => log.map((e) => `${e.stage} ${e.answeredBy} ${e.outcome}${e.code ? ` ${e.code}` : ''}`);
const why = (r: NativeRoute, name = 'test.echo'): string => { const s = r.standing({ name, version: 1 }); return [s.stage, ...s.why.map((d) => d.code)].join(' '); };
const place = (t: TestContext): string => { const d = mkdtempSync(join(tmpdir(), 'trips-')); t.after(() => rmSync(d, { recursive: true, force: true })); return join(d, 'log'); };
const store = (path: string, o: { ops?: FileOps; clock?: ManualClock; create?: boolean } = {}): Promise<Trips> => Trips.open({ store: new FileJournal(path, { takeOver: true, ...(o.ops ? { ops: o.ops } : {}) }), create: o.create ?? true, ...(o.clock ? { clock: o.clock } : {}) });

test('nothing leaves shadow without a signed decision and a store for trips', async (t) => {
  assert.equal(REVIEWED_STAGE_KEYS, null, 'no key was reviewed; this changes only with a review');
  const p = promote(about(setting('active')));
  for (const [parts, codes] of [[{}, 'shadow DECISION_MISSING'], [{ eligibility: p.eligibility }, 'shadow TRIP_STORE_DOWN'], [{ trips: Trips.memory() }, 'shadow DECISION_MISSING'], [{ eligibility: p.eligibility, trips: Trips.memory() }, 'active']] as const) {
    const { r, ask, log } = route({ settings: p.settings, ...parts });
    assert.equal(why(r), codes);
    assert.equal(await ask(7), codes === 'active' ? 7 : 1);
    assert.equal(log[0]?.stage, codes.split(' ')[0]);
  }
  // The same stages file with another receipt named in it, or with nothing but a name.
  assert.equal(why(route({ ...p, settings: [setting('active')] }).r), 'shadow DECISION_MISSING');
  // Outside of tests neither an authority of tests nor a memory that is lost counts.
  for (const environment of ['staging', 'production'] as const) {
    const real = promote(about(setting('active')), { decision: (d) => ({ ...d, environment }), options: { environment } });
    assert.equal(why(route(real).r), 'shadow TRIP_STORE_DOWN');
    const trips = await store(`${place(t)}`);
    assert.equal(why(route({ ...real, trips }).r), 'shadow AUTHORITY_UNREVIEWED');
    await trips.close();
  }
});

test('a decision counts only for exactly what was signed', () => {
  const shape = (edit: (d: StageDecision) => StageDecision, o: Parameters<typeof promote>[1] = {}): string => why(route(promote(about(setting('canary', 'test.echo', { percent: 50 })), { ...o, decision: edit })).r);
  assert.equal(shape((d) => d), 'canary');
  const now = Date.now(), wrong: readonly (readonly [Partial<StageDecision>, string])[] = [
    [{ capability: 'test.other' }, 'DECISION_MISSING'], [{ version: 2 }, 'DECISION_MISSING'], [{ stage: 'active' }, 'DECISION_MISSING'], [{ percent: 49 }, 'DECISION_MISSING'], [{ programSha256: OTHER }, 'DECISION_MISSING'], [{ receiptSha256: OTHER }, 'DECISION_MISSING'],
    [{ runtime: { name: 'fixture', version: '2' } }, 'RUNTIME_MISMATCH'], [{ manifestSha256: OTHER }, 'MANIFEST_STALE'], [{ hardwareSha256: OTHER }, 'HARDWARE_MISMATCH HARDWARE_MISMATCH'], [{ samples: 19 }, 'SAMPLES_MISMATCH'], [{ environment: 'production' }, 'ENVIRONMENT_MISMATCH'],
    [{ requestedBy: 'Reviewer' }, 'NOT_INDEPENDENT'], [{ notBefore: now + HOUR, expiresAt: now + 2 * HOUR }, 'DECISION_STALE'], [{ notBefore: now - 2 * HOUR, expiresAt: now - HOUR }, 'DECISION_STALE'], [{ expiresAt: now + 91 * 24 * HOUR }, 'DECISION_INVALID'], [{ epoch: 2 }, 'DECISION_REVOKED'],
    [{ subject: 'native-trip-reset' } as unknown as Partial<StageDecision>, 'DECISION_MISSING'], [{ extra: 1 } as Partial<StageDecision>, 'DECISION_MISSING'],
  ];
  for (const [edit, code] of wrong) assert.equal(shape((d) => ({ ...d, ...edit })), `shadow ${code}`, JSON.stringify(edit));
});

test('a signature is checked, and so is who signed', () => {
  const p = promote(about(setting('active'))), [signed] = p.decisions as [Made['decisions'][number]], other = syntheticAuthority(), check = (s: unknown, o = {}): string => signatureDenials(s, 'native-stage', { authority: p.authority, environment: 'fixture', ...o }).map((d) => d.code).join(' ');
  assert.equal(check(signed), '');
  assert.equal(check({ ...signed, document: { ...signed.document, percent: 99 } }), 'SIGNATURE_INVALID');
  assert.equal(check({ ...signed, signature: other.attest(signed.document, signedBytes(signed.document)).signature }), 'SIGNATURE_INVALID');
  assert.equal(check(other.attest(signed.document, signedBytes(signed.document))), 'SIGNATURE_INVALID');
  // Signed by the right key, but as another kind of document.
  assert.equal(check(p.authority.attest(signed.document, Buffer.from(JSON.stringify(signed.document)))), 'SIGNATURE_INVALID');
  // An authority that nobody vouched for needs a reviewed key, and there is none.
  const own = syntheticAuthority({ registered: false }), doc = { ...signed.document, environment: 'production' as const }, by = own.attest(doc, signedBytes(doc)), real = { authority: own, environment: 'production' as const };
  assert.equal(check(by, real), 'AUTHORITY_UNREVIEWED');
  assert.equal(check(by, { ...real, reviewed: [own.keyId] }), '');
  assert.equal(check(by, { ...real, reviewed: [other.keyId] }), 'AUTHORITY_UNREVIEWED');
  for (const s of [null, {}, signed.document, { ...signed, more: 1 }]) assert.equal(check(s), 'DECISION_MALFORMED');
});

test('the measurement is worked out again: a receipt that was made up, changed or measured elsewhere does not count', () => {
  const p = promote(about(setting('active'))), d = p.decisions[0]!.document, manifest = p.options.manifest as ReturnType<typeof stageManifest>, program = { sha256: PROGRAM, name: 'fixture', version: '1' };
  const against = (receipt: unknown, edit: Partial<StageDecision> = {}, o = {}): string => {
    const bytes = Buffer.from(typeof receipt === 'string' ? receipt : JSON.stringify(receipt)), digest = sha256(bytes);
    return evidenceDenials({ ...d, receiptSha256: digest, ...edit }, { receipts: (x) => (x === digest ? bytes : null), manifest, host: HOST, ...o }).map((x) => x.code).join(' ');
  };
  const with_ = (edit: Record<string, unknown>, more: Partial<Receipt> = {}): Receipt => stageReceipt(manifest, program, (r) => ({ ...r, ...edit }), more), good = with_({});
  assert.equal(against(good), '');
  const runs = Array.from({ length: 20 }, () => ({ ms: 1, failure: null })), elsewhere = { ...HOST, os: { ...HOST.os, arch: 'another' } };
  for (const [receipt, code] of [
    [with_({ runs: runs.slice(1) }), 'BENCHMARK_NOT_MET'], [with_({ runs: runs.map(() => ({ ms: 1000, failure: null })) }), 'BENCHMARK_NOT_MET'], [with_({ runs: runs.with(3, { ms: null, failure: 'wrong-answer' } as never) }), 'BENCHMARK_NOT_MET'], [with_({ verdict: 'met' }), 'BENCHMARK_NOT_MET'],
    [with_({ evidence: 'fixture' }), 'BENCHMARK_NOT_MET'], [with_({ evidence: 'model' }), 'MODEL_UNNAMED'], [with_({ inputSha256: OTHER }), 'BENCHMARK_NOT_MET'], [with_({ program: { ...program, sha256: OTHER } }), 'BENCHMARK_NOT_MET'], [with_({ program: { ...program, version: '2' } }), 'RUNTIME_MISMATCH'],
    [with_({}, { results: [] }), 'BENCHMARK_NOT_MET'], [with_({}, { clean: false }), 'BENCHMARK_NOT_MET'], [with_({}, { manifestSha256: OTHER }), 'MANIFEST_STALE'],
    [with_({ device: { kind: 'gpu', name: 'a claim' } }), 'HARDWARE_MISMATCH HARDWARE_MISMATCH'], [with_({}, { host: elsewhere }), 'RECEIPT_CHANGED'], [with_({}, { host: { ...elsewhere, fingerprint: digestJson((({ fingerprint: _, ...f }) => f)(elsewhere)) } }), 'HARDWARE_MISMATCH'],
    ['{}', 'MANIFEST_STALE'], ['not json', 'RECEIPT_UNREADABLE'], ['null', 'RECEIPT_UNREADABLE'], [`{"manifestSha256":"${d.manifestSha256}"}`, 'RECEIPT_UNREADABLE'], [JSON.stringify(good).replace('{', `{"clean":false,`), 'RECEIPT_UNREADABLE'],
  ] as const) assert.equal(against(receipt), code, JSON.stringify(receipt).slice(0, 200));
  // One byte more, and it is another receipt, whatever the program is.
  assert.equal(against(good, { receiptSha256: d.receiptSha256.replace(/^./, (c) => (c === '0' ? '1' : '0')) }), 'RECEIPT_MISSING');
  assert.equal(against(good, {}, { receipts: () => Buffer.from('{}') }), 'RECEIPT_MISSING');
  assert.equal(against(good, {}, { manifest: { ...manifest, version: '2.0.0' } }), 'MANIFEST_STALE');
  assert.equal(against(good, {}, { host: { ...elsewhere } }), 'HARDWARE_MISMATCH');
  // A channel meets its limits with a fixture. That still says nothing about a program.
  const channel = { ...manifest, workloads: manifest.workloads.map((w) => ({ ...w, class: 'channel' as const })) }, echo = stageReceipt(channel, program, (r) => ({ ...r, evidence: 'fixture' }));
  assert.equal(against(echo, { manifestSha256: echo.manifestSha256 }, { manifest: channel }), 'EVIDENCE_SYNTHETIC');
  assert.notEqual(hardwareClass(HOST, 'cpu'), hardwareClass(HOST, 'gpu'));
});

test('receipts are read from one folder, and only plain files in it', (t) => {
  const d = join(place(t), '..'), folder = join(d, 'receipts');
  mkdirSync(folder); mkdirSync(join(folder, 'x.json'));
  writeFileSync(join(folder, 'a.json'), 'one'); writeFileSync(join(folder, 'a.txt'), 'two');
  const find = receiptsIn(folder);
  assert.deepEqual([find(sha256('one'))?.toString(), find(sha256('two'))], ['one', null]);
  writeFileSync(join(folder, 'a.json'), 'changed');
  assert.equal(find(sha256('one'))?.toString(), 'one', 'what was checked is what counts');
  writeFileSync(join(d, 'outside'), 'three'); symlinkSync(join(d, 'outside'), join(folder, 'link.json'));
  assert.throws(() => receiptsIn(folder), { code: 'ELOOP' });
});

test('what the owner takes back ends at once, also for an answer on its way', async () => {
  const p = promote(about(setting('active'))), { r, ask, log } = route(p);
  assert.equal(await ask(7), 7);
  for (const [take, give, code] of [[() => p.authority.stop(true), () => p.authority.stop(false), 'STOPPED'], [() => p.authority.withdraw(p.decisions[0]!.document), () => p.authority.approve(digestJson(p.decisions[0]!.document)), 'DECISION_REVOKED']] as const) {
    take();
    assert.equal(why(r), `shadow ${code}`);
    give();
    assert.equal(why(r), 'active');
    const late = r.ask(op(() => 7), null, caller);
    take();
    assert.equal(await late, 1);
    assert.equal(brief(log).at(-1), 'active present skipped NO_LONGER_APPROVED');
    give();
  }
  p.authority.revoke();
  assert.equal(why(r), 'shadow DECISION_REVOKED');
  // An authority that cannot answer, or one from an older copy, has not said yes.
  let epoch = 1, down = false;
  const old = { keys: p.authority.keys, approved: () => true, stopped: () => { if (down) throw new Error('gone'); return false; }, epoch: () => epoch }, { registerSyntheticAuthority } = await import('../../src/admission/native-grant.ts');
  const e = new Eligibility({ ...p.options, authority: registerSyntheticAuthority(old) }), program = { sha256: PROGRAM, name: 'fixture', version: '1' }, codes = (): string[] => e.denials(p.settings[0]!, program).map((d) => d.code);
  assert.deepEqual(codes(), []);
  down = true; assert.deepEqual(codes(), ['AUTHORITY_UNAVAILABLE']); down = false;
  epoch = 2; assert.deepEqual(codes(), ['DECISION_REVOKED']);
  epoch = 1; assert.deepEqual(codes(), ['DECISION_REVOKED']);
  // And a clock that goes back brings no decision back.
  const clock = new ManualClock(Date.now()), aged = promote(about(setting('active')), { options: { clock }, now: clock.now() }), aging = (): number => aged.eligibility.denials(aged.settings[0]!, program).length;
  assert.equal(aging(), 0);
  clock.advance(2 * HOUR);
  assert.equal(aging(), 1);
  const back = new Eligibility({ ...aged.options, clock: { now: (() => { const times = [Date.now() + 2 * HOUR, Date.now()]; return () => times.shift() ?? Date.now(); })(), after: () => () => undefined } });
  assert.equal(back.denials(aged.settings[0]!, program).length, 1);
  assert.equal(back.denials(aged.settings[0]!, program).length, 1);
});

for (const cause of ['a difference', 'three failures', 'a person'] as const) test(`${cause}: it stays off after a restart and with a new program, until exactly this trip is reset`, async (t) => {
  const path = place(t), both = [setting('canary'), setting('canary', 'test.other')], first = promote(about(...both), { trips: await store(path) }), one = route(first);
  assert.deepEqual([await one.ask(), await one.ask(1, 'test.other')], [1, 1]);
  if (cause === 'a difference') assert.equal(await one.ask(7), 1);
  if (cause === 'three failures') for (let i = 0; i < 3; i++) assert.equal(await one.r.ask(op(() => { throw new Error('unreadable'); }), null, caller), 1);
  if (cause === 'a person') assert.equal(await one.r.switchOff('test.echo', 'a person said so'), true);
  assert.equal(why(one.r), 'off TRIPPED');
  assert.equal(why(one.r, 'test.other'), 'canary');
  await one.r.close(); await first.trips.close();

  // The same decision, then a newer program with a decision of its own.
  for (const programSha256 of [PROGRAM, OTHER]) {
    const trips = await store(path), p = promote({ ...about(...both.map((s) => ({ ...s, approval: { ...s.approval!, programSha256 } }))), programSha256 }, { trips }), { r, log, ask } = route(p, { programSha256 });
    assert.deepEqual([await ask(7), await ask(1, 'test.other')], [1, 1]);
    assert.deepEqual([why(r), why(r, 'test.other')], ['off TRIPPED', 'canary']);
    assert.deepEqual(log.map((e) => [e.capability, e.answeredBy]), [['test.other', 'native']], 'the tripped one did not even run');
    await r.close(); await trips.close();
  }

  const trips = await store(path), p = promote(about(...both), { trips }), { r, ask } = route(p), { id } = trips.get('test.echo')!, refused = (signed: unknown, codes: RegExp): Promise<void> => assert.rejects(r.reset(signed as never), (e: { code: string; problems: string[] }) => e.code === 'RESET_REFUSED' && codes.test(e.problems.join()));
  const good = p.reset('test.echo', id);
  await refused(p.reset('test.echo', OTHER), /RESET_MISMATCH/);
  await refused(p.reset('test.other', id), /no such trip/);
  await refused(p.reset('test.echo', id, { approvedBy: 'agent' }), /NOT_INDEPENDENT/);
  await refused(p.reset('test.echo', id, { environment: 'production' }), /ENVIRONMENT_MISMATCH/);
  await refused(p.reset('test.echo', id, { expiresAt: Date.now() - 1 }), /DECISION_STALE/);
  await refused({ ...good, document: { ...good.document, requestedBy: 'x' } }, /SIGNATURE_INVALID/);
  await refused(syntheticAuthority().attest(good.document, signedBytes(good.document)), /SIGNATURE_INVALID/);
  await refused(p.decisions[0], /DECISION_MALFORMED/);
  await refused(null, /no such trip/);
  assert.equal(why(r), 'off TRIPPED');
  await r.reset(good);
  assert.equal(why(r), 'canary');
  assert.equal(await ask(), 1);
  // The same paper does not work twice.
  await ask(7);
  await refused(good, /RESET_MISMATCH/);
  assert.equal(why(r), 'off TRIPPED');
  await r.close(); await trips.close();
  const last = await store(path);
  assert.notEqual(last.get('test.echo')?.id, id);
  assert.equal(last.get('test.other'), null);
  await last.close();
});

test('an answer from before a trip stays out, also when the trip was reset meanwhile', async () => {
  let release = (): void => undefined;
  const p = promote(about(setting('active'))), held = new Promise<void>((r) => { release = r; }), { r, log } = route(p, { start: answering(async () => { await held; return { response: { status: 'completed', error: null }, tensors: [] }; })! });
  const late = r.ask(op(() => 7), null, caller);
  await r.switchOff('test.echo', 'a person said so');
  await r.reset(p.reset('test.echo', p.trips.get('test.echo')!.id));
  release();
  assert.equal(await late, 1);
  assert.deepEqual(brief(log), ['active present skipped SWITCHED_OFF']);
  assert.equal(why(r), 'active');
});

test('two simultaneous resets produce one durable reset and a readable journal', async (t) => {
  const path = place(t), other = 'test.other', p = promote(about(setting('canary'), setting('canary', other)), { trips: await store(path) });
  const { r } = route(p);
  await r.switchOff('test.echo', 'review needed');
  await r.switchOff(other, 'separate review needed');
  const signed = p.reset('test.echo', p.trips.get('test.echo')!.id);
  const results = await Promise.allSettled([r.reset(signed), r.reset(signed)]);
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
  const rejected = results.find((result) => result.status === 'rejected');
  assert.equal(rejected?.reason.code, 'RESET_REFUSED');
  await r.close(); await p.trips.close();
  const reopened = await store(path);
  try {
    assert.equal(reopened.get('test.echo'), null);
    assert.equal(reopened.get(other)?.reason, 'switched-off');
  } finally { await reopened.close(); }
});

test('the trip is on disk before anybody reads that the present path took over', async (t) => {
  const path = place(t), p = promote(about(setting('canary')), { trips: await store(path) }), seen: boolean[] = [], onDisk = (): boolean => readFileSync(path, 'utf8').includes('"event":"tripped"');
  const { r } = route(p, { log: () => seen.push(onDisk()) });
  const answers = await Promise.all([r.ask(op(() => 7), null, caller).then((a) => [a, onDisk()]), r.ask(op(() => 7), null, caller)]);
  assert.deepEqual([answers[0], seen.includes(true)], [[1, true], true]);
  assert.equal(readFileSync(path, 'utf8').split('"event":"tripped"').length, 2, 'one trip, although two asked');
  await p.trips.close();
});

test('a store that cannot be written never allows a native answer, now or after a restart', async (t) => {
  let full = false;
  const path = place(t), ops: FileOps = { ...fileOps, write(fd, data) { if (full) throw new Error('no space'); fileOps.write(fd, data); } };
  const p = promote(about(setting('canary'), setting('canary', 'test.other')), { trips: await store(path, { ops }) }), { r, log, ask } = route(p);
  assert.equal(await ask(), 1);
  full = true;
  // The other one was not announced yet, and cannot be now.
  assert.equal(await ask(7, 'test.other'), 1);
  assert.equal(brief(log).at(-1), 'canary present skipped TRIP_STORE_DOWN');
  assert.deepEqual([why(r), why(r, 'test.other')], ['shadow TRIP_STORE_DOWN', 'shadow TRIP_STORE_DOWN']);
  assert.equal(await ask(7), 1);
  assert.equal(brief(log).at(-1), 'shadow present different TRIP_NOT_RECORDED');
  assert.equal(await r.switchOff('test.echo', 'again'), false);
  await r.close(); await p.trips.close();
  // The trip was lost with the disk. The process never said that it ended well, so what it served stays off.
  const next = await store(path);
  assert.deepEqual([next.get('test.echo')?.reason, next.get('test.other')], ['unclean-end', null]);
  await next.close();
});

test('a damaged, missing or foreign store does not open, and a clean end trips nothing', async (t) => {
  const path = place(t), p = promote(about(setting('canary')), { trips: await store(path) }), one = route(p);
  await one.ask();
  await one.r.close(); await p.trips.close();
  const trips = await store(path);
  assert.equal(trips.get('test.echo'), null);
  await trips.trip('test.echo', 'different', PROGRAM); await trips.close();
  const good = readFileSync(path, 'utf8');
  for (const [text, code] of [[good.replace('"different"', '"failures"'), 'STORE_DAMAGED'], [good.split('\n').toSpliced(1, 1).join('\n'), 'STORE_DAMAGED'], [good.replace('trips-v1', 'other'), 'STORE_FOREIGN'], ['', 'STORE_DAMAGED']] as const) {
    writeFileSync(path, text);
    await assert.rejects(store(path), { code }, text.slice(0, 80));
  }
  // A whole chain can still say something impossible: a reset of a trip that never was.
  const { project, environment } = TRIPS_NAME, start = { seq: 0, previous: firstLink(project, environment) }, line = { event: 'reset', at: 1, capability: 'test.echo', trip: OTHER, resetSha256: OTHER, ...start };
  writeFileSync(path, `${canonicalJson({ schema: JOURNAL_SCHEMA, project, environment, retired: 0, start })}\n${canonicalJson({ ...line, digest: digestJson(line) })}\n`);
  await assert.rejects(store(path), { code: 'STORE_DAMAGED' });
  rmSync(path);
  await assert.rejects(store(path, { create: false }), { code: 'STORE_MISSING' });
});

test('a process that is killed while the native path answers leaves it off', async (t) => {
  const path = place(t), child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '-e', `
    const { FileJournal } = await import(${JSON.stringify(new URL('../../src/cloudflare/identity/audit/journal.ts', import.meta.url).href)});
    const { Trips } = await import(${JSON.stringify(new URL('../../src/native-operations/promotion/trips.ts', import.meta.url).href)});
    const trips = await Trips.open({ store: new FileJournal(${JSON.stringify(path)}), create: true });
    await trips.serve('test.echo', '${PROGRAM}');
    process.kill(process.pid, 'SIGKILL');`], { stdio: 'ignore' });
  assert.equal(await new Promise((resolve) => { child.once('exit', (_c, s) => resolve(s)); }), 'SIGKILL');
  const trips = await store(path);
  assert.equal(trips.get('test.echo')?.reason, 'unclean-end');
  await trips.close();
});

test('the list stays short over many starts, and keeps every trip', async (t) => {
  const path = place(t);
  let trips = await store(path);
  await trips.trip('test.other', 'different', PROGRAM);
  const { id } = trips.get('test.other')!;
  // Each round adds two lines, as one start does.
  for (let i = 0; i < 520; i++) { await trips.serve(`test.n${i}`, PROGRAM); }
  await trips.close();
  trips = await store(path);
  for (let i = 0; i < 520; i++) { await trips.serve(`test.n${i}`, PROGRAM); }
  await trips.close();
  trips = await store(path);
  assert.equal(trips.get('test.other')?.id, id);
  await trips.close();
  assert.ok(readFileSync(path, 'utf8').split('\n').length < 5);
});

test('the command shows the stages, the trips and the reasons, and changes nothing', async (t) => {
  const path = place(t), trips = await store(path);
  await trips.trip('mesh.solid', 'different', PROGRAM); await trips.serve('boxes.ask', PROGRAM);
  const bytes = readFileSync(path), run = async (...args: string[]): Promise<[number, { data: { reviewedKeys: unknown; stages: { capability: string; stage: string; effective: string; why: string[]; trip: { reason: string } | null }[] } }]> => { const out: string[] = [], code = await main(['native-stages', ...args], { print: (x) => { out.push(x); } }); return [code, JSON.parse(out[0]!)]; };
  const [code, { data }] = await run('--offline', '--trips', path), by = (c: string) => data.stages.find((s) => s.capability === c)!;
  assert.deepEqual([code, data.reviewedKeys, by('mesh.solid').effective, by('mesh.solid').trip?.reason, by('mesh.topology').effective], [0, null, 'off', 'different', 'shadow']);
  assert.ok(data.stages.every((s) => s.effective === 'off' || s.effective === 'shadow'));
  assert.equal((await run('--offline'))[0], 0);
  for (const args of [[], ['--offline', '--trips', `${path}.none`], ['--offline', '--trips', fileURLToPath(import.meta.url)]]) assert.equal((await run(...args))[0], 2);
  assert.deepEqual(readFileSync(path), bytes);
  assert.equal(inspectTrips((await import('../../src/storage/chained-log.ts')).contentOf(bytes)).serving[0], 'boxes.ask');
  await trips.close();
  assert.ok(existsSync(path));
});
