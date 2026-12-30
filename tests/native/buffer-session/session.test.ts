// Geometry that is sent once (#326), with the real program. What an answer has to be comes from a formula, or from the same question
// with the geometry sent along.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { frameAnswer, frameMesh } from '../../../src/bench/native/workloads.ts';
import { lattice, latticeBoxes, latticeHits } from '../../../src/bench/native/exercises.ts';
import { BufferSession, type HeldBuffer, type Scope, type SessionOptions } from '../../../src/native/buffer-session.ts';
import { tensor, type Tensor } from '../../../src/native/frame.ts';
import { callNative, nativeSpec, sectionsOf, sectionTensor } from '../../../src/native/program.ts';
import { type Ask, NativeWorker } from '../../../src/native/worker.ts';
import { askedOf, nativeScene, readAnswers, sceneQuestions, type SceneQuestion } from '../../../src/scene/query/native.ts';
import { openView } from '../../../src/scene/query/view.ts';
import { boxColumns, readFound } from '../../../src/spatial/geometry/native-boxes.ts';
import { exhibition, project, records } from '../../scene/graph/support.ts';
import { everything } from '../../scene/query/support.ts';
import { needsProduct } from '../../scene/support.ts';

const program = ['release', 'debug'].map((p) => fileURLToPath(new URL(`../../../native/target/${p}/sceno-native`, import.meta.url))).find(existsSync);
const native = program ? {} : { skip: 'native/target has no sceno-native; run "cargo build --locked" in native/' };

const scope = (change: Partial<Scope> = {}): Scope => ({ accountId: 'ann', projectId: 'stage', scene: { sceneId: 'scene', baseRevision: 3, snapshotSha256: 'a'.repeat(64) }, purpose: 'look', ...change });
const mesh = (outer = 11, inner = 3): Tensor[] => { const m = frameMesh(outer, inner); return [tensor('data_1', 'f64', [m.positions.length], m.positions), tensor('data_2', 'u32', [m.triangles.length], m.triangles)]; };
const counted = (reply: { tensors: readonly Tensor[] }): Record<string, unknown> => {
  const b = sectionsOf(reply.tensors).get(1)!.bytes, n = (i: number) => Number(b.readBigUInt64LE(8 * i));
  return { vertices: n(0), edges: n(1), faces: n(2), components: n(3), watertight: n(13) === 1, genus: n(15) };
};
const right = (outer = 11, inner = 3): Record<string, unknown> => { const { volume: _, ...rest } = frameAnswer(outer, inner); return rest; };

const open: BufferSession[] = [];
after(async () => { for (const s of open) await s.close(); });
/** A session, the process it started last, and an authority that a test can change. */
function made(change: Partial<SessionOptions> = {}) {
  const now: { epoch: number | null; worker: NativeWorker | null; asked: number; starts: number } = { epoch: 1, worker: null, asked: 0, starts: 0 };
  const session = new BufferSession({
    spec: nativeSpec(program!, '/'), programSha256: createHash('sha256').update(readFileSync(program!)).digest('hex'), authorize: () => { now.asked++; return now.epoch; },
    start: async (spec) => { now.starts++; return (now.worker = await NativeWorker.start(spec)); }, ...change,
  });
  open.push(session);
  return { session, now };
}
const raw = (name: string, version: number, input: unknown, change: Partial<Scope> = {}): Ask => {
  const s = scope(change), schema = { schemaId: 'x', schemaSha256: '0'.repeat(64) };
  return { caller: { accountId: s.accountId, projectId: s.projectId }, scene: s.scene, capability: { name, version }, profile: { id: 'kernel', revision: '1', sha256: '0'.repeat(64) }, budget: { maxWallMs: 5000, maxMemoryBytes: 2 ** 30, maxOutputBytes: 2 ** 26 }, input: { ...schema, text: JSON.stringify(input) }, output: schema };
};
const things = async (w: NativeWorker, change: Partial<Scope> = {}): Promise<number> => (JSON.parse((await w.ask(raw('buffers.held', 1, {}, change))).response.output!.text) as { things: number }).things;
const latch = () => {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => { release = resolve; });
  return { wait, release };
};

test('a mesh is sent once, and every answer is the counted one', native, async () => {
  const { session } = made(), buffer = session.freeze(scope(), 'mesh', mesh());
  const [once] = await callNative(program!, [{ op: 'mesh.solid', sections: [{ tag: 1, kind: 'f64', data: frameMesh(11, 3).positions }, { tag: 2, kind: 'u32', data: frameMesh(11, 3).triangles }] }]);
  for (let i = 0; i < 10; i++) assert.deepEqual(counted(await session.ask(buffer, 'mesh.topology')), right());
  const solid = sectionsOf((await session.ask(buffer, 'mesh.solid')).tensors);
  assert.deepEqual([...solid].map(([tag, s]) => [tag, s.bytes.toString('hex')]), [...once!.sections].map(([tag, s]) => [tag, s.bytes.toString('hex')]));
  assert.equal(solid.get(2)!.bytes.readDoubleLE(0), frameAnswer(11, 3).volume);
  assert.deepEqual(session.counts, { sent: 1, sentAgain: 0, asked: 11, geometryBytes: buffer.bytes, questionBytes: 0 });
});

test('boxes stay, the questions about them change', native, async () => {
  const { session } = made(), { boxes } = latticeBoxes(lattice({ side: 9, questions: 1 })), columns = boxColumns(boxes, []).map(sectionTensor), buffer = session.freeze(scope(), 'boxes', columns.slice(0, 2));
  for (const questions of [1, 7, 40]) {
    const l = lattice({ side: 9, questions }), found = readFound(sectionsOf((await session.ask(buffer, 'boxes.ask', boxColumns([], latticeBoxes(l).asked.map((box) => ({ ask: 'overlap', box }))).slice(2).map(sectionTensor))).tensors));
    assert.deepEqual(found.map((q) => q.map((f) => f.item)), latticeHits(l));
  }
  assert.equal(session.counts.geometryBytes, buffer.bytes);
});

test('a scene stays, and answers as one that is sent along; under another name it is not held', program ? needsProduct : native, async () => {
  const view = await openView(await project(records({ live: exhibition(3) })), 'reader-1', everything), asked = askedOf(view), ids = [...view.entities.values()].filter((e) => e.kind === 'object').map((e) => e.nativeKey);
  const whose = scope({ projectId: asked.projectId, scene: { sceneId: asked.sceneId, baseRevision: asked.revision, snapshotSha256: asked.sceneDigest } }), { session } = made(), columns = nativeScene(view, []).map(sectionTensor), buffer = session.freeze(whose, 'scene', columns);
  const questions = ids.flatMap((of): SceneQuestion[] => [{ ask: 'world', of }, { ask: 'lit-by', of }, { ask: 'cues', of }, { ask: 'rules', of }, ...ids.map((to) => ({ ask: 'clear-gap', of, to }) as const)]).concat({ ask: 'world', of: 'nobody' });
  assert.ok(questions.length > 30);
  const [once] = await callNative(program!, [{ op: 'scene.ask', sections: nativeScene(view, questions) }]);
  assert.deepEqual(readAnswers(sectionsOf((await session.ask(buffer, 'scene.ask', sceneQuestions(questions).map(sectionTensor))).tensors)), readAnswers(once!.sections));
  for (const q of questions.slice(0, 5)) assert.deepEqual(readAnswers(sectionsOf((await session.ask(buffer, 'scene.ask', sceneQuestions([q]).map(sectionTensor))).tensors)), [readAnswers(once!.sections)[questions.indexOf(q)]]);
  for (const other of [{ projectId: 'another' }, { scene: { ...whose.scene, baseRevision: asked.revision + 1 } }, { scene: { ...whose.scene, snapshotSha256: 'b'.repeat(64) } }]) await assert.rejects(session.ask(session.freeze({ ...whose, ...other }, 'scene', columns), 'scene.ask', sceneQuestions(questions).map(sectionTensor)), { code: 'MALFORMED_INPUT' });
});

test('what the caller does with its own memory afterwards reaches no answer', native, async () => {
  const { session } = made(), own = mesh(), buffer = session.freeze(scope(), 'mesh', own);
  own[1]!.data.fill(0);
  assert.deepEqual(counted(await session.ask(buffer, 'mesh.topology')), right());
  own[0]!.data.fill(255);
  assert.deepEqual(counted(await session.ask(buffer, 'mesh.topology')), right());
  assert.ok(Object.isFrozen(buffer) && Object.isFrozen(buffer.scope) && Object.isFrozen(buffer.scope.scene) && Object.isFrozen(buffer.capabilities));
  // Memory that changes hands is gone for the caller. Memory with something else in it is copied.
  const given = mesh(), room = new ArrayBuffer(given[0]!.data.byteLength + 8), part = new Uint8Array(room, 0, given[0]!.data.byteLength);
  part.set(given[0]!.data);
  const taken = session.freeze(scope({ purpose: 'taken' }), 'mesh', [{ ...given[0]!, data: part }, given[1]!], { take: true });
  assert.deepEqual([part.byteLength > 0, given[1]!.data.byteLength], [true, 0]);
  part.fill(255);
  assert.deepEqual(counted(await session.ask(taken, 'mesh.topology')), right());
  const both = new Float64Array(9), twice = [tensor('data_1', 'f64', [9], both), tensor('data_2', 'f64', [9], both)];
  session.freeze(scope(), 'mesh', twice, { take: true });
  assert.equal(both.length, 9, 'two tensors over the same memory are copied');
});

test('every use is allowed anew: before it, and again before anybody sees the answer', native, async () => {
  const { session, now } = made(), buffer = session.freeze(scope(), 'mesh', mesh());
  await session.ask(buffer, 'mesh.topology');
  assert.equal(now.asked, 2);
  now.epoch = null;
  await assert.rejects(session.ask(buffer, 'mesh.topology'), { code: 'NOT_AUTHORIZED' });
  now.epoch = 2;
  assert.deepEqual(counted(await session.ask(buffer, 'mesh.topology')), right());
  assert.deepEqual([session.counts.sent, session.counts.sentAgain, session.counts.asked], [1, 1, 2], 'a new epoch needs a new handle, and the old one is not even tried');
  // Allowed at first, and not any more when the answer is there.
  for (const later of [null, 3]) {
    let n = 0;
    const s = made({ authorize: () => (n++ % 2 ? later : 2) });
    await assert.rejects(s.session.ask(s.session.freeze(scope(), 'mesh', mesh()), 'mesh.topology'), { code: 'NOT_AUTHORIZED' });
  }
  for (const epoch of [-1, 0.5, Number.NaN]) { now.epoch = epoch; await assert.rejects(session.ask(buffer, 'mesh.topology'), { code: 'NOT_AUTHORIZED' }); }
});

test('a withdrawal at the same epoch ends what is held, what runs and what waits, and nothing of another project', native, async () => {
  const { session, now } = made(), other = scope({ projectId: 'other' }), theirs = session.freeze(other, 'mesh', mesh()), large = session.freeze(scope(), 'mesh', mesh(61, 11));
  await session.ask(theirs, 'mesh.topology');
  await session.ask(large, 'mesh.topology');
  assert.deepEqual([await things(now.worker!), await things(now.worker!, other)], [1, 1]);
  const running = session.ask(large, 'mesh.solid'), waiting = session.ask(large, 'mesh.topology'), fine = session.ask(theirs, 'mesh.topology');
  await new Promise((r) => setTimeout(r, 5));
  const stopped = { code: 'NOT_AUTHORIZED', message: /the right to this answer was withdrawn/ }, both = Promise.all([assert.rejects(running, stopped), assert.rejects(waiting, stopped)]);
  await session.withdraw('ann', 'stage', 1);
  await both;
  assert.deepEqual(counted(await fine), right());
  assert.deepEqual([await things(now.worker!), await things(now.worker!, other)], [0, 1]);
  await assert.rejects(session.ask(large, 'mesh.topology'), { code: 'NOT_AUTHORIZED' });
  assert.equal(session.bytes, theirs.bytes);
  await session.release(theirs);
  assert.deepEqual([session.bytes, await things(now.worker!, other)], [0, 0]);
});

test('a stolen handle is of no use to anybody else, and says nothing about itself', native, async () => {
  const { session, now } = made();
  await session.ask(session.freeze(scope(), 'mesh', mesh()), 'mesh.topology');
  const w = now.worker!, sent = mesh(), hold = await w.ask({ ...raw('buffers.hold', 1, { capabilities: ['mesh.solid', 'mesh.topology'], epoch: 1, kind: 'mesh', purpose: 'look', steps: 0 }), tensors: sent });
  const { handle, digest } = JSON.parse(hold.response.output!.text) as { handle: string; digest: string }, good = { digest, epoch: 1, handle, purpose: 'look', steps: 0 };
  assert.equal((await w.ask(raw('mesh.topology', 2, good))).response.status, 'completed');
  const scene = scope().scene, said = new Set<string>();
  for (const [input, whose] of [
    [good, { accountId: 'bob' }], [good, { projectId: 'other' }], [good, { scene: { ...scene, sceneId: 'other' } }], [good, { scene: { ...scene, baseRevision: 4 } }], [good, { scene: { ...scene, snapshotSha256: 'b'.repeat(64) } }],
    [{ ...good, purpose: 'export' }, {}], [{ ...good, digest: 'b'.repeat(64) }, {}], [{ ...good, handle: 'b'.repeat(64) }, {}], [{ ...good, epoch: 0 }, {}],
  ] as const) { const { error } = (await w.ask(raw('mesh.topology', 2, input, whose))).response; said.add(`${error!.code} ${error!.message}`); }
  assert.equal(said.size, 1);
  assert.match([...said][0]!, /^BUFFER_NOT_HELD /);
  assert.equal((await w.ask(raw('mesh.topology', 2, good))).response.status, 'completed', 'none of this ended it for its owner');
  assert.equal((await w.ask(raw('mesh.topology', 2, { ...good, path: '/dev/shm/x' }))).response.error!.code, 'MALFORMED_INPUT');
});

test('a new process knows no old handle, and gets the geometry once more', native, async () => {
  const { session, now } = made(), buffer = session.freeze(scope(), 'mesh', mesh());
  await session.ask(buffer, 'mesh.topology');
  const old = now.worker!;
  process.kill(old.pid!, 'SIGKILL');
  while (!old.problem) await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(counted(await session.ask(buffer, 'mesh.topology')), right());
  assert.deepEqual([now.starts, session.counts.sentAgain, session.counts.asked], [2, 1, 2], 'the old handle is not even tried');
  assert.notEqual(now.worker, old);

  const worker = now.worker!, ask = worker.ask;
  const accepted = latch(), proceed = latch();
  worker.ask = async (input) => {
    const reply = await ask.call(worker, input);
    if (input.capability.name === 'buffers.hold') {
      accepted.release();
      await proceed.wait;
    }
    return reply;
  };
  const pending = session.freeze(scope(), 'mesh', mesh(7, 1));
  const refused = assert.rejects(session.ask(pending, 'mesh.topology'), { code: 'NOT_AUTHORIZED' });
  await accepted.wait;
  const released = session.release(pending);
  proceed.release();
  await Promise.all([refused, released]);
  assert.equal(await things(worker), 1, 'release waits for the in-flight intake and frees its geometry only');

  const starting = latch(), started = latch();
  const fresh = made({ start: async (spec) => {
    starting.release();
    await started.wait;
    return NativeWorker.start(spec);
  } }).session;
  const queued = fresh.freeze(scope(), 'mesh', mesh());
  const declined = assert.rejects(fresh.ask(queued, 'mesh.topology'), { code: 'NOT_AUTHORIZED' });
  await starting.wait;
  await fresh.release(queued);
  started.release();
  await declined;
  assert.equal(fresh.counts.geometryBytes, 0, 'a release during startup prevents intake');
});

test('rights that go back are no rights: neither here, nor in a new process, nor after a withdrawal', native, async () => {
  const { session, now } = made(), buffer = session.freeze(scope(), 'mesh', mesh()), ask = () => session.ask(buffer, 'mesh.topology'), refused = { code: 'NOT_AUTHORIZED' };
  now.epoch = 2;
  await ask();
  now.epoch = 1;
  await assert.rejects(ask(), refused);
  const old = now.worker!;
  process.kill(old.pid!, 'SIGKILL');
  while (!old.problem) await new Promise((r) => setTimeout(r, 5));
  await assert.rejects(ask(), refused);
  assert.equal(now.starts, 1, 'no process is started for it');
  now.epoch = 2;
  assert.deepEqual(counted(await ask()), right());
  // The epoch of a withdrawal counts at once, also when `authorize` has not heard of it yet.
  await session.withdraw('ann', 'stage', 3);
  const again = session.freeze(scope(), 'mesh', mesh());
  await assert.rejects(session.ask(again, 'mesh.topology'), refused);
  now.epoch = 3;
  assert.deepEqual(counted(await session.ask(again, 'mesh.topology')), right());
  await session.withdraw('ann', 'stage', 1);
  now.epoch = 2;
  await assert.rejects(session.ask(session.freeze(scope(), 'mesh', mesh()), 'mesh.topology'), refused);
});

test('a session that knows too many projects takes no new one, and forgets none', native, async () => {
  const { session, now } = made({ maxProjects: 2 }), of = (projectId: string) => session.freeze(scope({ projectId }), 'mesh', mesh()), [a, b, c] = [of('a'), of('b'), of('c')];
  now.epoch = 5;
  await session.ask(a, 'mesh.topology');
  await session.ask(b, 'mesh.topology');
  await assert.rejects(session.ask(c, 'mesh.topology'), { code: 'LIMIT_EXCEEDED' });
  assert.deepEqual(counted(await session.ask(a, 'mesh.topology')), right());
  now.epoch = 4;
  await assert.rejects(session.ask(a, 'mesh.topology'), { code: 'NOT_AUTHORIZED' });
  // A withdrawal is never refused, and what it could not note is refused in any case.
  await session.withdraw('ann', 'c', 9);
  assert.equal(session.bytes, a!.bytes + b!.bytes);
  await assert.rejects(session.ask(of('c'), 'mesh.topology'), { code: 'LIMIT_EXCEEDED' });
});

test('a process that ends during a question, or does not confirm a withdrawal, is replaced', native, async () => {
  const { session, now } = made(), large = session.freeze(scope(), 'mesh', mesh(161, 31)), other = session.freeze(scope({ projectId: 'other' }), 'mesh', mesh(7, 1));
  await session.ask(large, 'mesh.topology');
  const running = assert.rejects(session.ask(large, 'mesh.solid'), { code: 'WORKER_ENDED' });
  process.kill(now.worker!.pid!, 'SIGKILL');
  await running;
  assert.deepEqual(counted(await session.ask(large, 'mesh.topology')), right(161, 31));
  const w = now.worker!, ask = w.ask;
  w.ask = (a) => (a.capability.name === 'buffers.withdraw' ? Promise.reject(new Error('lost')) : ask.call(w, a));
  await session.withdraw('ann', 'stage', 1);
  assert.ok(w.problem, 'it could not be told, so it holds nothing any more');
  assert.deepEqual(counted(await session.ask(other, 'mesh.topology')), right(7, 1));
  assert.deepEqual([now.starts, await things(now.worker!)], [3, 0]);
  const next = now.worker!, nextAsk = next.ask;
  next.ask = (a) => nextAsk.call(next, a.capability.name === 'buffers.withdraw'
    ? { ...a, input: { ...a.input, text: '{}' } }
    : a);
  await session.withdraw('ann', 'other', 1);
  assert.ok(next.problem, 'a refusal is not confirmation of withdrawal');
});

test('what was used longest ago is thrown out of a full process, and comes back when it is asked about', native, async () => {
  const { session, now } = made(), all: HeldBuffer[] = [];
  for (let i = 0; i < 65; i++) { const [p, t] = mesh(5, 1); new Float64Array(p!.data.buffer)[2] = 1 + i / 64; all.push(session.freeze(scope(), 'mesh', [p!, t!])); }
  for (const b of all) await session.ask(b, 'mesh.topology');
  assert.deepEqual([await things(now.worker!), session.counts.sent, session.counts.sentAgain], [64, 65, 0]);
  await session.ask(all[1]!, 'mesh.topology');
  assert.equal(session.counts.geometryBytes, 65 * all[0]!.bytes, 'the second one is still there');
  assert.deepEqual(counted(await session.ask(all[0]!, 'mesh.topology')), right(5, 1));
  assert.deepEqual([session.counts.sent, session.counts.sentAgain, session.counts.geometryBytes], [65, 1, 66 * all[0]!.bytes], 'and this is counted as sent again');
  assert.equal(await things(now.worker!), 64);
});

test('a cancel, a full line, too much memory and a wrong question are refusals, and the session goes on', native, async () => {
  const { session } = made({ maxWaiting: 2, maxBytes: 2_000_000 }), large = session.freeze(scope(), 'mesh', mesh(121, 11)), small = session.freeze(scope(), 'mesh', mesh(), { capabilities: ['mesh.topology'] });
  assert.throws(() => session.freeze(scope(), 'mesh', mesh(121, 11)), { code: 'LIMIT_EXCEEDED' });
  const stop = new AbortController(), running = session.ask(large, 'mesh.solid', [], stop.signal), waiting = session.ask(small, 'mesh.topology');
  await assert.rejects(session.ask(small, 'mesh.topology'), { code: 'BUSY' });
  setTimeout(() => stop.abort(new Error('enough')), 20);
  await assert.rejects(running, { message: 'enough' });
  assert.deepEqual(counted(await waiting), right());
  await assert.rejects(session.ask(small, 'mesh.solid'), { code: 'CAPABILITY_MISSING' });
  assert.throws(() => session.freeze(scope(), 'mesh', mesh(), { capabilities: [] }), { code: 'CAPABILITY_MISSING' });
  await assert.rejects(session.ask(small, 'mesh.topology', [], AbortSignal.abort(new Error('before'))), { message: 'before' });
  const damaged = mesh(); new Uint32Array(damaged[1]!.data.buffer)[0] = 4_000_000;
  await assert.rejects(session.ask(session.freeze(scope(), 'mesh', damaged), 'mesh.topology'), { code: 'MALFORMED_INPUT' });
  // A buffer of another session, and one after the end.
  const { session: other } = made();
  await assert.rejects(session.ask(other.freeze(scope(), 'mesh', mesh()), 'mesh.topology'), { code: 'NOT_AUTHORIZED' });
  await session.close();
  await assert.rejects(session.ask(small, 'mesh.topology'), { code: 'NOT_AUTHORIZED' });
  assert.throws(() => session.freeze(scope(), 'mesh', mesh()), { code: 'SESSION_CLOSED' });
  // The byte limit alone cannot bound even valid empty box columns.
  const bounded = made({ maxBuffers: 1 }).session;
  const empty = boxColumns([], []).slice(0, 2).map(sectionTensor);
  const first = bounded.freeze(scope(), 'boxes', empty);
  assert.equal(first.bytes, 0);
  assert.throws(() => bounded.freeze(scope(), 'boxes', empty), { code: 'LIMIT_EXCEEDED' });
  await bounded.release(first);
  assert.equal(bounded.freeze(scope(), 'boxes', empty).bytes, 0);
});

test('another file than the named program is not started', native, async () => {
  const { session, now } = made({ programSha256: '0'.repeat(64) });
  await assert.rejects(session.ask(session.freeze(scope(), 'mesh', mesh()), 'mesh.topology'), { code: 'PROGRAM_CHANGED' });
  assert.equal(now.starts, 0);
});
