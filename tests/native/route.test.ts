import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { meshSolid, meshTopology, computeSpec } from '../../src/native/mesh-operations.ts';
import { type Approval, type Entry, NativeRoute, type Operation, readStages, type RouteOptions, type Setting } from '../../src/native/route.ts';
import { NativeWorker, type WorkerSpec } from '../../src/native/worker.ts';
import { TOPOLOGY_CASES } from '../../src/spatial/geometry/topology-cases.ts';

const root = fileURLToPath(new URL('../../', import.meta.url)), PROGRAM = 'a'.repeat(64), OTHER = 'b'.repeat(64);
const approval: Approval = { by: 'a person in a test', at: '2026-12-26', programSha256: PROGRAM, receiptSha256: 'c'.repeat(64), percent: 100 };
const setting = (stage: Setting['stage'], edit: Partial<Setting> = {}): Setting => ({ capability: 'test.echo', version: 1, stage, approval: stage === 'canary' || stage === 'active' ? approval : null, blockedBy: null, ...edit });
const python = { command: '/usr/bin/python3', args: ['-s', '-B', 'tests/native/fixtures/worker.py'], cwd: root, env: { PYTHONPATH: `${root}ml/src` }, runtime: { name: 'fixture', version: '1' }, capabilities: ['test.echo', 'test.trouble', 'test.wait'].map((name) => ({ name, version: 1 })), evidence: ['fixture' as const] };
const caller = { accountId: 'account', projectId: 'project' };
let presentRuns = 0;
/** The present path says 1. What the native path says is up to `native`. */
const op = (native: () => number, name = 'test.echo'): Operation<null, number> => ({ capability: { name, version: 1 }, present: () => { presentRuns++; return 1; }, tensors: () => [], read: native, same: (a, b) => a === b });
const open: NativeRoute[] = [];
function route(settings: readonly Setting[], more: Partial<RouteOptions> = {}): { r: NativeRoute; log: Entry[] } {
  const log: Entry[] = [], r = new NativeRoute({ settings, spec: python, programSha256: PROGRAM, log: (e) => log.push(e), ...more });
  open.push(r);
  return { r, log };
}
after(() => Promise.all(open.map((r) => r.close())));
const brief = (log: readonly Entry[]): string[] => log.map((e) => `${e.stage} ${e.answeredBy} ${e.outcome}${e.code ? ` ${e.code}` : ''}`);

test('the stages in the repository are valid, and none of them lets a native answer through', () => {
  const all = readStages(JSON.parse(readFileSync(`${root}contracts/native-compute/stages.v1.json`, 'utf8')));
  assert.deepEqual(all.map((s) => [s.capability, s.stage, s.approval]), [['mesh.topology', 'shadow', null], ['mesh.solid', 'shadow', null]]);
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
  const start = (): Promise<NativeWorker> => assert.fail('started');
  for (const s of [[], [setting('off')], [setting('active', { version: 2 })]]) assert.equal(await route(s, { start }).r.ask(op(() => 2), null, caller), 1);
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

const program = process.env['SCENO_COMPUTE'] ?? `${root}native/target/release/sceno-compute`, built = existsSync(program);
test('the Rust process gives the counted answers for every known mesh', { skip: built ? false : 'the Rust program is not built: cargo build --release -p sceno-compute in native/' }, async () => {
  const sha256 = createHash('sha256').update(readFileSync(program)).digest('hex');
  const { r, log } = route(['mesh.topology', 'mesh.solid'].map((capability) => setting('canary', { capability, approval: { ...approval, programSha256: sha256 } })), { spec: computeSpec(program, root), programSha256: sha256 });
  for (const c of TOPOLOGY_CASES) {
    const seen = await r.ask(meshTopology, c.mesh, caller) as unknown as Record<string, unknown>;
    for (const [k, v] of Object.entries(c.expected)) assert.deepEqual(seen[k], v, `${c.id} ${k}`);
    await r.ask(meshSolid, c.mesh, caller);
  }
  assert.equal(log.length, 2 * TOPOLOGY_CASES.length);
  assert.deepEqual([...new Set(brief(log))], ['canary native same']);
  assert.ok(log.some((e) => e.capability === 'mesh.solid'));
});
