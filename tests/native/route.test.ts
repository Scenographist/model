import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { approvalProblem, manifestOf, type Receipt } from '../../src/bench/native/receipt.ts';
import { tensor } from '../../src/native/frame.ts';
import { meshSolid, meshTopology, computeSpec, type Solidity } from '../../src/native-operations/mesh.ts';
import { type Approval, type Entry, NativeRoute, type Operation, readStages, type RouteOptions, type Setting } from '../../src/native/route.ts';
import { type Section, sectionTensor, text } from '../../src/native/program.ts';
import { NativeWorker, type Reply, type WorkerSpec } from '../../src/native/worker.ts';
import type { Mesh } from '../../src/spatial/geometry/mesh.ts';
import { promote } from '../../src/testing/stage-decisions.ts';
import { TOPOLOGY_CASES } from '../../src/spatial/geometry/topology-cases.ts';

const root = fileURLToPath(new URL('../../', import.meta.url)), PROGRAM = 'a'.repeat(64), OTHER = 'b'.repeat(64);
const approval: Approval = { by: 'a person in a test', at: '2026-12-26', programSha256: PROGRAM, receiptSha256: 'c'.repeat(64), percent: 100 };
const setting = (stage: Setting['stage'], edit: Partial<Setting> = {}): Setting => ({ capability: 'test.echo', version: 1, stage, approval: stage === 'canary' || stage === 'active' ? approval : null, blockedBy: null, ...edit });
const python = { command: '/usr/bin/python3', args: ['-s', '-B', 'tests/native/fixtures/worker.py'], cwd: root, env: { PYTHONPATH: `${root}ml/src` }, runtime: { name: 'fixture', version: '1' }, capabilities: ['test.echo', 'test.trouble', 'test.wait'].map((name) => ({ name, version: 1 })), evidence: ['fixture' as const] };
const caller = { accountId: 'account', projectId: 'project' };
let presentRuns = 0;
/** The present path says 1. What the native path says is up to `native`. */
const op = (native: () => number, name = 'test.echo'): Operation<null, number> => ({ capability: { name, version: 1 }, check: () => undefined, present: () => { presentRuns++; return 1; }, tensors: () => [], read: native, same: (a, b) => a === b });
const open: NativeRoute[] = [];
function route(settings: readonly Setting[], more: Partial<RouteOptions> = {}): { r: NativeRoute; log: Entry[] } {
  const { settings: signed, eligibility, trips } = promote({ settings, spec: more.spec ?? python, programSha256: settings.find((x) => x.approval)?.approval?.programSha256 ?? PROGRAM });
  const log: Entry[] = [], r = new NativeRoute({ settings: signed, spec: python, programSha256: PROGRAM, digestOf: () => more.programSha256 ?? PROGRAM, log: (e) => log.push(e), eligibility, trips, ...more });
  open.push(r);
  return { r, log };
}
after(() => Promise.all(open.map((r) => r.close())));
const brief = (log: readonly Entry[]): string[] => log.map((e) => `${e.stage} ${e.answeredBy} ${e.outcome}${e.code ? ` ${e.code}` : ''}`);

test('the stages in the repository are valid, and none of them lets a native answer through', () => {
  const all = readStages(JSON.parse(readFileSync(`${root}contracts/native-compute/stages.v1.json`, 'utf8')));
  assert.deepEqual(all.map((s) => [s.capability, s.stage, s.approval]), ['mesh.topology', 'mesh.solid', 'layout.confirm', 'boxes.ask', 'planner.rank'].map((name) => [name, 'shadow', null]));
  // An approval counts only with a receipt in the repository that met every limit with the same program.
  const folder = new URL('../../benchmarks/native/', import.meta.url), files = readdirSync(new URL('receipts/', folder)).map((f) => readFileSync(new URL(`receipts/${f}`, folder), 'utf8'));
  for (const { capability, approval: a } of all) if (a) {
    const receipt = files.find((f) => createHash('sha256').update(f).digest('hex') === a.receiptSha256);
    assert.ok(receipt, `${capability}: the receipt is not in the repository`);
    assert.equal(approvalProblem(manifestOf(JSON.parse(receipt) as Receipt, [1, 2, 3].map((v) => JSON.parse(readFileSync(new URL(`manifest.v${v}.json`, folder), 'utf8')) as unknown)), JSON.parse(receipt) as Receipt, capability, a.programSha256), null);
  }
});

test('a stage without an approval, or with a known fault, is refused', () => {
  const doc = (s: Setting) => ({ schema: 'scenographist-model.native-stages/v1', about: 'x', operations: [s] });
  assert.equal(readStages(doc(setting('active'))).length, 1);
  assert.throws(() => readStages(doc(setting('canary', { approval: null }))), { code: 'STAGE_UNAPPROVED' });
  assert.throws(() => readStages(doc(setting('active', { approval: { ...approval, percent: 5 } }))), { code: 'STAGE_UNAPPROVED' });
  assert.throws(() => readStages(doc(setting('canary', { blockedBy: 'a fault' }))), { code: 'STAGE_BLOCKED' });
  assert.throws(() => readStages({ ...doc(setting('off')), operations: [setting('off'), setting('off')] }), { code: 'STAGES_INVALID' });
  assert.throws(() => readStages(doc({ ...setting('off'), extra: 1 } as Setting)), { code: 'STAGES_INVALID' });
});

test('next to the present path the native one is compared, and its answer is thrown away', async () => {
  const { r, log } = route([setting('shadow')]);
  assert.equal(await r.ask(op(() => 1), null, caller), 1);
  await r.idle();
  assert.equal(await r.ask(op(() => 2), null, caller), 1);
  await r.idle();
  assert.deepEqual(brief(log), ['shadow present same', 'shadow present different']);
  assert.match(r.tripped('test.echo') ?? '', /differed/);
  assert.equal(await r.ask(op(() => 1), null, caller), 1);
  assert.equal(log.length, 2, 'after a difference the native path does not run again');
});

test('without a setting, or for another version, the native path never starts', async () => {
  let started = 0;
  const start = (): Promise<NativeWorker> => { started++; return Promise.reject(new Error('started')); };
  for (const s of [[], [setting('off')], [setting('active', { version: 2 })]]) { const { r, log } = route(s, { start }); assert.equal(await r.ask(op(() => 2), null, caller), 1); assert.deepEqual([started, log.length], [0, 0]); }
  await route([setting('active')], { start }).r.ask(op(() => 2), null, caller);
  assert.equal(started, 1, 'the counter counts');
});

test('an active capability answers natively; a canary compares each answer first', async () => {
  const active = route([setting('active')]), canary = route([setting('canary')]), before = presentRuns;
  assert.equal(await active.r.ask(op(() => 1), null, caller), 1);
  assert.equal(presentRuns, before);
  assert.equal(await canary.r.ask(op(() => 1), null, caller), 1);
  assert.equal(await canary.r.ask(op(() => 7), null, caller), 1, 'a difference never reaches the caller');
  assert.deepEqual([...brief(active.log), ...brief(canary.log)], ['active native not compared', 'canary native same', 'canary present different']);
  assert.ok(canary.r.tripped('test.echo'));
});

test('a canary takes whole projects, always the same ones, and about the approved share', async () => {
  const { r, log } = route([setting('canary', { approval: { ...approval, percent: 30 } })], { start: () => Promise.reject(new Error('no process')) });
  // The process never starts here, so each project in the canary leaves one failed entry, until three in a row switch it off.
  const picked = async (id: string): Promise<boolean> => { const n = log.length; await r.ask(op(() => 1), null, { accountId: 'a', projectId: id }); return log.length > n; };
  const first: string[] = [];
  for (let i = 0; first.length < 2; i++) if (await picked(`p${i}`)) first.push(`p${i}`);
  assert.equal(await picked(first[0] as string), true);
  assert.ok(r.tripped('test.echo'));
  let share = 0;
  for (let i = 0; i < 300; i++) { const one = route([setting('canary', { approval: { ...approval, percent: 30 } })], { start: () => Promise.reject(new Error('no process')) }); await one.r.ask(op(() => 1), null, { accountId: 'a', projectId: `q${i}` }); share += one.log.length; }
  assert.ok(share > 60 && share < 120, `${share} of 300`);
});

test('an approval holds for one program: another one runs only next to the present path', async () => {
  const { r, log } = route([setting('active')], { programSha256: OTHER });
  assert.equal(await r.ask(op(() => 9), null, caller), 1);
  await r.idle();
  assert.deepEqual(brief(log), ['shadow present different']);
});

test('a crash gives the present answer, a new process is started, and three failures in a row switch it off', async () => {
  const trouble: Operation<null, number> = { ...op(() => 1, 'test.trouble') };
  let starts = 0;
  const { r, log } = route([setting('active', { capability: 'test.trouble' })], { start: (spec: WorkerSpec) => { starts++; return NativeWorker.start(spec); } });
  const crash: Operation<null, number> = { ...trouble, tensors: () => { throw new Error('unreadable input'); } };
  assert.equal(await r.ask(trouble, null, caller), 1);
  assert.equal(log[0]?.code, 'INTERNAL_ERROR', 'the fixture wants a kind');
  for (let i = 0; i < 2; i++) assert.equal(await r.ask(crash, null, caller), 1);
  assert.match(r.tripped('test.trouble') ?? '', /3 failures in a row/);
  assert.equal(starts, 1);
  const dead = route([setting('active')], { start: async (spec) => { starts++; const w = await NativeWorker.start(spec); if (starts === 2) process.kill(w.pid as number, 'SIGKILL'); await new Promise((d) => { setTimeout(d, 50); }); return w; } });
  assert.equal(await dead.r.ask(op(() => 1), null, caller), 1);
  assert.equal(await dead.r.ask(op(() => 1), null, caller), 1);
  assert.deepEqual(brief(dead.log), ['active present failed WORKER_ENDED', 'active native not compared']);
  assert.equal(starts, 3);
});

test('a slow process holds nobody up: comparisons queue, and too many are left out', async () => {
  const wait = op(() => 1, 'test.wait'), { r, log } = route([setting('shadow', { capability: 'test.wait' })], { budget: { maxWallMs: 50, maxMemoryBytes: 2 ** 30, maxOutputBytes: 1000 } });
  const from = performance.now();
  for (let i = 0; i < 10; i++) await r.ask(wait, null, caller);
  assert.ok(performance.now() - from < 50);
  await r.idle();
  const n = (code: string): number => log.filter((e) => e.code === code).length;
  // Ten questions, room for eight. The third timeout switches it off, so the other five do not run.
  assert.deepEqual([n('BUSY'), n('DEADLINE_EXCEEDED'), n('SWITCHED_OFF'), log.length], [2, 3, 5, 10]);
});

test('a second live question does not wait for the first one', async () => {
  const { r, log } = route([setting('active')]);
  assert.deepEqual(await Promise.all([r.ask(op(() => 1), null, caller), r.ask(op(() => 1), null, caller)]), [1, 1]);
  assert.deepEqual(brief(log).sort(), ['active native not compared', 'active present skipped BUSY']);
});

test('a cancelled question ends without an answer and is no fault of the process', async () => {
  const { r } = route([setting('active', { capability: 'test.wait' })]), stop = new AbortController();
  setTimeout(() => stop.abort(new Error('gone')), 300);
  await assert.rejects(r.ask(op(() => 1, 'test.wait'), null, caller, stop.signal), /gone/);
  assert.equal(r.tripped('test.wait'), null);
});

test('a setting made by hand with a known fault, or without an approval, only runs next to the present path', async () => {
  for (const s of [setting('active', { blockedBy: 'a fault' }), setting('canary', { approval: null })]) {
    const { r, log } = route([s]);
    assert.equal(await r.ask(op(() => 9), null, caller), 1);
    await r.idle();
    assert.deepEqual(brief(log), ['shadow present different']);
  }
});

test('a program that was replaced after the approval does not start', async () => {
  const path = join(mkdtempSync(join(tmpdir(), 'sceno-route-')), 'program'), sha = (): string => createHash('sha256').update(readFileSync(path)).digest('hex');
  writeFileSync(path, `#!/bin/sh\nexec ${python.command} ${python.args.join(' ')}\n`, { mode: 0o755 });
  const log: Entry[] = [], approved = sha(), workers: NativeWorker[] = [];
  const about = { settings: [setting('active', { approval: { ...approval, programSha256: approved } })], spec: { ...python, command: path, args: [] }, programSha256: approved }, { settings, eligibility, trips } = promote(about);
  const r = new NativeRoute({ ...about, settings, eligibility, trips, log: (e) => log.push(e), start: async (s) => { const w = await NativeWorker.start(s); workers.push(w); return w; } });
  open.push(r);
  await r.ask(op(() => 1), null, caller);
  writeFileSync(path, `${readFileSync(path, 'utf8')}# another build\n`);
  process.kill(workers[0]?.pid as number, 'SIGKILL');
  await new Promise((d) => { setTimeout(d, 100); });
  assert.equal(await r.ask(op(() => 7), null, caller), 1);
  assert.deepEqual(brief(log), ['active native not compared', 'active present failed PROGRAM_CHANGED']);
  assert.equal(workers.length, 1);
});

test('switching off holds for an answer that is already on its way', async () => {
  const { r, log } = route([setting('active')]);
  await r.ask(op(() => 1), null, caller);
  const late = r.ask(op(() => 7), null, caller);
  r.switchOff('test.echo', 'a person said so');
  assert.equal(await late, 1);
  assert.deepEqual(brief(log), ['active native not compared', 'active present skipped SWITCHED_OFF']);
});

test('an answer that cannot be compared, and a log that breaks, change nothing for the caller', async () => {
  const odd: Operation<null, number> = { ...op(() => 1), same: () => { throw new TypeError('not comparable'); } };
  const { r, log } = route([setting('canary')]);
  assert.equal(await r.ask(odd, null, caller), 1);
  assert.deepEqual(brief(log), ['canary present different']);
  assert.ok(r.tripped('test.echo'));
  const loud = route([setting('active')], { log: () => { throw new Error('the disk is full'); } });
  assert.equal(await loud.r.ask(op(() => 1), null, caller), 1);
});

test('what the present path refuses is refused on every path, and is no failure of the process', async () => {
  const strict: Operation<null, number> = { ...op(() => 1), check: () => { throw new Error('not allowed'); }, present: () => { throw new Error('not allowed'); } };
  for (const stage of ['active', 'canary', 'shadow'] as const) {
    const { r, log } = route([setting(stage)]);
    for (let i = 0; i < 4; i++) await assert.rejects(r.ask(strict, null, caller), /not allowed/);
    assert.equal(r.tripped('test.echo'), null);
    if (stage === 'shadow') assert.deepEqual(brief(log), Array.from({ length: 4 }, () => 'shadow present skipped PRESENT_REFUSED'));
  }
});

test('a change of the input after the answer is no difference', async () => {
  const data = new Uint8Array([1, 2, 3]), echo: Operation<Uint8Array, string> = { capability: { name: 'test.echo', version: 1 }, check: () => undefined, present: (x) => x.join(), tensors: (x) => [tensor('x', 'u8', [3], x)], read: (reply) => (reply.tensors[0]?.data as Uint8Array).join(), same: (a, b) => a === b };
  const { r, log } = route([setting('shadow')]);
  assert.equal(await r.ask(echo, data, caller), '1,2,3');
  data.fill(9);
  await r.idle();
  assert.deepEqual(brief(log), ['shadow present same']);
});

test('failures count only in a row, and a process that gives up on its own is one', async () => {
  const { r } = route([setting('active')]), bad = op(() => { throw new Error('unreadable'); }), good = op(() => 1);
  for (const one of [bad, bad, good, bad, bad]) await r.ask(one, null, caller);
  assert.equal(r.tripped('test.echo'), null);
  await r.ask(bad, null, caller);
  assert.match(r.tripped('test.echo') ?? '', /3 failures/);
  const quits = route([setting('active')], { start: () => Promise.resolve({ problem: null, ask: () => Promise.resolve({ response: { status: 'cancelled', error: { code: 'CANCELLED', message: '' } } }), close: () => Promise.resolve() } as unknown as NativeWorker) });
  for (let i = 0; i < 3; i++) assert.equal(await quits.r.ask(good, null, caller), 1);
  assert.ok(quits.r.tripped('test.echo'));
});

test('whoever cancels does not wait for a process that is slow to start', async () => {
  const { r } = route([setting('active')], { start: async (s) => { await new Promise((d) => { setTimeout(d, 1500); }); return NativeWorker.start(s); } }), from = performance.now();
  await assert.rejects(r.ask(op(() => 1), null, caller, AbortSignal.timeout(50)), { name: 'TimeoutError' });
  assert.ok(performance.now() - from < 500);
  assert.equal(r.tripped('test.echo'), null);
});

test('closing leaves no process behind, also right after a question', async () => {
  const pids: number[] = [], start = async (s: WorkerSpec): Promise<NativeWorker> => { const w = await NativeWorker.start(s); pids.push(w.pid as number); return w; };
  for (const [wait, started] of [[0, 0], [5, 1]] as const) {
    const { r } = route([setting('active')], { start }), running = r.ask(op(() => 1), null, caller);
    if (wait) await new Promise((d) => { setTimeout(d, wait); });
    await r.close();
    assert.equal(await running, 1);
    assert.equal(pids.length, started);
    for (const pid of pids) assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
    assert.equal(await r.ask(op(() => 7), null, caller), 1, 'a closed route still gives the present answer');
    assert.equal(pids.length, started);
  }
});

test('closing leaves out the comparisons that still wait', async () => {
  const { r, log } = route([setting('shadow', { capability: 'test.wait' })], { budget: { maxWallMs: 100, maxMemoryBytes: 2 ** 30, maxOutputBytes: 1000 } });
  for (let i = 0; i < 2; i++) await r.ask(op(() => 1, 'test.wait'), null, caller);
  await new Promise((d) => { setTimeout(d, 20); });
  await r.close();
  assert.deepEqual(log.map((e) => e.code), ['DEADLINE_EXCEEDED', 'SWITCHED_OFF']);
});

test('a volume agrees only within the error that the process names, and that error has to be small', () => {
  const solid = (value: number, error: number, defect: Solidity['defect'] = null): Solidity => ({ defect, volume: defect ? null : { value, error } }), { same } = meshSolid;
  assert.deepEqual([
    same(solid(2, 0), solid(2, 0)), same(solid(2, 0), solid(2 + 1e-10, 2e-10)), same(solid(2, 0), solid(2 + 4e-10, 2e-10)), same(solid(2, 0), solid(2.1, 1)), same(solid(2, 0), solid(2, -1)),
    same(solid(2, 0), solid(0, 0, 'open')), same(solid(0, 0, 'open'), solid(0, 0, 'empty')), same(solid(0, 0, 'open'), solid(0, 0, 'open')),
  ], [true, true, false, false, false, false, false, true]);
});

test('an answer of the wrong form, or one that contradicts itself or the mesh, is not read', () => {
  const mesh = (TOPOLOGY_CASES.find((c) => c.expected.watertight) as (typeof TOPOLOGY_CASES)[number]).mesh, right = meshTopology.present(mesh);
  const u64 = (n: readonly number[]): Section => ({ tag: 1, kind: 'u64', data: BigInt64Array.from(n.map(BigInt)) }), reply = (...sections: readonly Section[]): Reply => ({ response: {}, tensors: sections.map(sectionTensor) }) as unknown as Reply;
  const { watertight: _, genus, ...counts } = right, n = [...Object.values(counts) as number[], 1, 1, genus as number], put = (i: number, x: number): Section => u64(n.with(i, x));
  assert.deepEqual(meshTopology.read(reply(u64(n)), mesh), right);
  for (const wrong of [[], [u64(n.slice(1))], [text(1, 'x'.repeat(128))], [u64(n.with(2, right.faces + 2).with(1, right.edges + 2))], [put(1, right.edges + 1)], [put(4, 1)], [put(4, -1)], [put(13, 2)], [put(14, 0)], [u64([...n, 0])]]) assert.throws(() => meshTopology.read(reply(...wrong), mesh), JSON.stringify(wrong.map((w) => String(w.data))));
  const volume = (...x: number[]): Section => ({ tag: 2, kind: 'f64', data: Float64Array.from(x) });
  assert.deepEqual(meshSolid.read(reply(u64(n), volume(2, 1e-12)), mesh), { defect: null, volume: { value: 2, error: 1e-12 } });
  assert.deepEqual(meshSolid.read(reply(u64(n), text(3, 'open')), mesh), { defect: 'open', volume: null });
  for (const wrong of [[text(3, 'other')], [], [volume(2)], [volume(NaN, 0)], [volume(-2, 0)], [volume(2, 1)], [volume(2, 0), text(3, 'open')]]) assert.throws(() => meshSolid.read(reply(...wrong), mesh), JSON.stringify(wrong.map((w) => String(w.data))));
});

const program = `${root}native/target/release/sceno-native`, built = existsSync(program);
test('the Rust process gives the counted answers for every known mesh', { skip: built ? false : 'the Rust program is not built: cargo build --release -p sceno-ffi in native/' }, async () => {
  const sha256 = createHash('sha256').update(readFileSync(program)).digest('hex');
  const { r, log } = route(['mesh.topology', 'mesh.solid'].map((capability) => setting('canary', { capability, approval: { ...approval, programSha256: sha256 } })), { spec: computeSpec(program, root), programSha256: sha256 });
  for (const c of TOPOLOGY_CASES) {
    const seen = await r.ask(meshTopology, c.mesh, caller) as unknown as Record<string, unknown>;
    for (const [k, v] of Object.entries(c.expected)) assert.deepEqual(seen[k], v, `${c.id} ${k}`);
    await r.ask(meshSolid, c.mesh, caller);
  }
  // Two pairs of cones over one triangle that cross exactly along its sides. Both programs once called this a solid.
  const cones: Mesh = { vertices: [1, 2].flatMap((h) => [[0, 0, 0], [3, 0, 0], [0, 3, 0], [1, 1, h], [1, 1, h - 3]] as [number, number, number][]), triangles: [0, 5].flatMap((n) => [[0, 1, 3], [1, 2, 3], [2, 0, 3], [1, 0, 4], [2, 1, 4], [0, 2, 4]].map((t) => t.map((i) => i + n) as [number, number, number])) };
  assert.deepEqual(await r.ask(meshSolid, cones, caller), { defect: 'self-intersection', volume: null });
  assert.equal(log.length, 2 * TOPOLOGY_CASES.length + 1);
  assert.deepEqual([...new Set(brief(log))], ['canary native same']);
  assert.ok(log.some((e) => e.capability === 'mesh.solid'));
});
