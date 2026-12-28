// Geometry that a native process keeps between questions (#326), through the real program.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { afterEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { frameAnswer, frameMesh } from '../../../src/bench/native/workloads.ts';
import { countsOf } from '../../../src/native-operations/mesh.ts';
import { BufferSession, Geometry, type Rights, type Scope, type Told } from '../../../src/native/buffer-session.ts';
import { nativeSpec, sectionsOf, type Section } from '../../../src/native/program.ts';
import { type Ask, NativeWorker } from '../../../src/native/worker.ts';
import { boxColumns, readFound } from '../../../src/spatial/geometry/native-boxes.ts';

const program = ['release', 'debug'].map((p) => fileURLToPath(new URL(`../../../native/target/${p}/sceno-native`, import.meta.url))).find(existsSync);
const skip = program ? false : 'native/target has no sceno-native; run "cargo build --locked" in native/';
const sections = (outer: number, inner: number): Section[] => { const m = frameMesh(outer, inner); return [{ tag: 1, kind: 'f64', data: m.positions }, { tag: 2, kind: 'u32', data: m.triangles }]; };
const scope = (more: Partial<Scope> = {}, revision = 1): Scope => ({ accountId: 'a', projectId: 'p', purpose: 'check', scene: { sceneId: 's', baseRevision: revision, snapshotSha256: `${revision}`.repeat(64).slice(0, 64) }, ...more });
const open: BufferSession[] = [], workers: NativeWorker[] = [];
/** A session, the rights that a test can change, and what the processes were asked. */
function session(rights: { epoch: number; allowed: boolean; look?: () => void } = { epoch: 1, allowed: true }) {
  const seen: { name: string; bytes: number }[] = [], r: Rights = { epoch: () => { rights.look?.(); return rights.epoch; }, allows: () => rights.allowed };
  const s = new BufferSession({ rights: r, start: async () => {
    const w = await NativeWorker.start(nativeSpec(program!, '/')), ask = w.ask.bind(w);
    w.ask = (a: Ask) => { seen.push({ name: a.capability.name, bytes: (a.tensors ?? []).reduce((n, t) => n + t.data.length, 0) }); return ask(a); };
    workers.push(w);
    return w;
  } });
  open.push(s);
  return { s, seen, rights };
}
afterEach(async () => { await Promise.all(open.splice(0).map((s) => s.close())); workers.length = 0; });
const counts = (t: Told) => { assert.equal(t.reply.response.status, 'completed', JSON.stringify(t.reply.response.error)); return countsOf(sectionsOf(t.reply.tensors)); };
const paper = (outer: number, inner: number) => { const { volume: _, ...want } = frameAnswer(outer, inner); return want; };
const matches = (t: Told, outer = 11, inner = 3): void => { const got = counts(t); for (const [k, v] of Object.entries(paper(outer, inner))) assert.equal(got[k], v, k); };
type Sent = ReturnType<typeof Geometry.tensors>;
const said = (t: Told) => [t.reply.response.status, t.reply.response.error?.code];

test('the geometry goes over once, and each answer is the one on paper', { skip }, async () => {
  const { s, seen } = session(), data = sections(11, 3), mesh = new Geometry('mesh', data);
  // The caller may do with its own numbers what it likes.
  (data[0]!.data as Float64Array).fill(NaN);
  const first = await s.ask({ scope: scope(), geometry: mesh, op: 'mesh.topology' });
  matches(first);
  assert.deepEqual([first.sentBytes, first.reused], [mesh.bytes, false]);
  for (const op of ['mesh.topology', 'mesh.solid'] as const) {
    const next = await s.ask({ scope: scope(), geometry: mesh, op });
    matches(next);
    assert.deepEqual([next.sentBytes, next.reused], [0, true]);
  }
  assert.deepEqual(seen.map((x) => [x.name, x.bytes]), [['buffer.keep', mesh.bytes], ['mesh.topology', 0], ['mesh.topology', 0], ['mesh.solid', 0]]);
});

test('another revision with the same geometry sends nothing, and each name counts for its own revision only', { skip }, async () => {
  const { s, seen } = session(), mesh = new Geometry('mesh', sections(11, 3));
  for (const revision of [1, 2, 1]) matches(await s.ask({ scope: scope({}, revision), geometry: mesh, op: 'mesh.topology' }));
  assert.equal(seen.reduce((n, x) => n + x.bytes, 0), mesh.bytes);
  assert.equal(seen.filter((x) => x.name === 'buffer.keep').length, 2);
});

test('questions about held boxes find what questions with the boxes find', { skip }, async () => {
  const { s } = session(), boxes = Array.from({ length: 1000 }, (_, i) => { const p = [i % 10, Math.floor(i / 10) % 10, Math.floor(i / 100)] as const; return { min: p, max: [p[0] + 1, p[1] + 1, p[2] + 1] as const }; });
  const held = new Geometry('boxes', boxColumns(boxes, []).slice(0, 2));
  for (const n of [1, 10, 100]) {
    const inner = Array.from({ length: n }, (_, i) => boxes[111 + (i % 8)]!), asked = boxColumns(boxes, inner.map((box) => ({ ask: 'overlap' as const, box }))).slice(2);
    const told = await s.ask({ scope: scope(), geometry: held, op: 'boxes.ask', questions: asked }), found = readFound(sectionsOf(told.reply.tensors));
    assert.deepEqual(found.map((f) => f.map((x) => x.item)), inner.map((q) => boxes.flatMap((b, i) => ([0, 1, 2] as const).every((k) => b.min[k] <= q.max[k] && q.min[k] <= b.max[k]) ? [i] : [])));
    assert.equal(told.sentBytes, asked.reduce((sum, x) => sum + x.data.byteLength, 0) + (n === 1 ? held.bytes : 0));
  }
});

test('a name is no right: every other caller, revision, epoch, purpose or content is refused', { skip }, async () => {
  const w = await NativeWorker.start(nativeSpec(program!, '/'));
  try {
    const mesh = new Geometry('mesh', sections(5, 1)), sha = '0'.repeat(64), ref = { schemaId: 'x', schemaSha256: sha };
    const ask = async (name: string, s: Scope, input: object, tensors: Sent = []) => (await w.ask({ caller: { accountId: s.accountId, projectId: s.projectId }, scene: s.scene, capability: { name, version: 1 }, profile: { id: 'x', revision: '1', sha256: sha }, budget: { maxWallMs: 60_000, maxMemoryBytes: 2 ** 30, maxOutputBytes: 2 ** 20 }, input: { ...ref, text: JSON.stringify(input) }, output: ref, tensors })).response;
    const kept = await ask('buffer.keep', scope(), { kind: 'mesh', epoch: 5, purpose: 'check' }, Geometry.tensors(mesh)), { id, content } = JSON.parse(kept.output!.text) as { id: string; content: string };
    assert.equal(content, mesh.content);
    const use = async (s: Scope, more: object = {}, name = 'mesh.topology') => { const r = await ask(name, s, { held: { id, content, epoch: 5, purpose: 'check', ...more } }); return r.error?.code ?? r.status; };
    assert.equal(await use(scope()), 'completed');
    for (const s of [scope({ projectId: 'q' }), scope({ accountId: 'b' }), scope({ scene: { ...scope().scene, sceneId: 't' } })]) assert.equal(await use(s), 'NOT_FOUND');
    for (const more of [{ purpose: 'other' }, { id: `${id}1` }, { id: `${'0'.repeat(32)}-1` }, { id: '/etc/passwd' }, { id: '../x' }]) assert.equal(await use(scope(), more), 'NOT_FOUND', JSON.stringify(more));
    for (const more of [{ epoch: 4 }, { content: sha }]) assert.equal(await use(scope(), more), 'STALE', JSON.stringify(more));
    assert.equal(await use(scope({}, 2)), 'STALE');
    assert.equal(await use(scope({ scene: { ...scope().scene, snapshotSha256: 'f'.repeat(64) } })), 'STALE');
    for (const name of ['boxes.ask', 'scene.ask', 'layout.solve', 'glb.read', 'native.describe']) assert.equal(await use(scope(), {}, name), 'UNSUPPORTED', name);
    for (const more of [{ id: '' }, { id: 1 }, { epoch: -1 }, { epoch: 1.5 }, { epoch: null }, { content: 'x' }, { more: 1 }, { id: undefined }]) assert.equal(await use(scope(), more), 'MALFORMED_INPUT', JSON.stringify(more));
    // Without a project or a scene there is nothing that a right could belong to.
    for (const s of [{ ...scope(), projectId: null }, { ...scope(), scene: null }] as unknown as Scope[]) { assert.equal(await use(s), 'MALFORMED_INPUT'); assert.equal((await ask('buffer.keep', s, { kind: 'mesh', epoch: 5, purpose: 'check' }, Geometry.tensors(mesh))).error?.code, 'MALFORMED_INPUT'); }
    const keep = async (input: object, tensors: Sent = Geometry.tensors(mesh)) => (await ask('buffer.keep', scope(), { epoch: 5, purpose: 'check', ...input }, tensors)).error?.code;
    assert.deepEqual([await keep({ kind: 'file' }), await keep({ kind: 'boxes' }), await keep({ kind: 'mesh', content }), await keep({}), await keep({ content }), await keep({ content: sha }, []), await keep({ kind: 'mesh', path: '/tmp/x' })],
      ['UNSUPPORTED', 'MALFORMED_INPUT', 'MALFORMED_INPUT', 'MALFORMED_INPUT', 'MALFORMED_INPUT', 'NOT_FOUND', 'MALFORMED_INPUT']);
    // The geometry and a name for it: nobody could say which one was meant.
    assert.equal((await ask('mesh.topology', scope(), { held: { id, content, epoch: 5, purpose: 'check' } }, Geometry.tensors(mesh))).error?.code, 'MALFORMED_INPUT');
    // None of this did harm to what is held.
    assert.equal(await use(scope()), 'completed');
    // A newer epoch in any request ends the name, also for whoever comes with the old one again.
    assert.equal(await use(scope(), { epoch: 6 }), 'NOT_FOUND');
    assert.equal(await use(scope()), 'STALE');
  } finally { await w.close(); }
});

test('nothing is asked without the right, and no answer is given out when it ended meanwhile', { skip }, async () => {
  const { s, seen, rights } = session(), mesh = new Geometry('mesh', sections(11, 3)), ask = () => s.ask({ scope: scope(), geometry: mesh, op: 'mesh.topology' });
  rights.allowed = false;
  await assert.rejects(ask(), { code: 'NOT_ALLOWED' });
  assert.equal(seen.length, 0);
  rights.allowed = true;
  matches(await ask());
  // The second look comes after the answer.
  let looks = 0;
  rights.look = () => { if (++looks === 2) rights.epoch = 2; };
  await assert.rejects(ask(), { code: 'STALE_RIGHTS' });
  delete rights.look;
  // In the new epoch the geometry goes over again: what was allowed before is not taken over.
  const told = await ask();
  matches(told);
  assert.equal(told.sentBytes, mesh.bytes);
  rights.epoch = 1;
  await assert.rejects(ask(), { code: 'STALE_RIGHTS' });
  rights.epoch = NaN;
  await assert.rejects(ask(), { code: 'NOT_ALLOWED' });
});

test('withdrawn content stays out for the epoch, also as a new copy and in a new process', { skip }, async () => {
  const { s, rights } = session(), make = () => new Geometry('mesh', sections(11, 3)), mesh = make(), other = new Geometry('mesh', sections(9, 3)), ask = (geometry: Geometry, more: Partial<Scope> = {}) => s.ask({ scope: scope(more), geometry, op: 'mesh.topology' });
  matches(await ask(mesh)); matches(await ask(other), 9, 3);
  await s.withdraw(scope(), 1, mesh.content);
  for (const g of [mesh, make()]) await assert.rejects(ask(g), { code: 'WITHDRAWN' });
  const still = await ask(other);
  assert.deepEqual([still.sentBytes, still.reused], [0, true]);
  matches(await ask(mesh, { projectId: 'q' }));
  workers[0]!.close();
  await workers[0]!.close();
  await assert.rejects(ask(make()), { code: 'WITHDRAWN' });
  matches(await ask(other), 9, 3);
  assert.equal(workers.length, 2);
  await s.withdraw(scope(), 1, null);
  await assert.rejects(ask(other), { code: 'WITHDRAWN' });
  rights.epoch = 2;
  matches(await ask(mesh));
  // An older epoch does not come back.
  rights.epoch = 1;
  await assert.rejects(ask(other), { code: 'STALE_RIGHTS' });
});

test('a withdrawal stops the question that is running', { skip }, async () => {
  const { s } = session(), mesh = new Geometry('mesh', sections(161, 31)), ask = () => s.ask({ scope: scope(), geometry: mesh, op: 'mesh.solid' });
  matches(await s.ask({ scope: scope(), geometry: mesh, op: 'mesh.topology' }), 161, 31);
  const running = assert.rejects(ask(), { code: 'WITHDRAWN' });
  await assert.rejects(ask(), { code: 'BUSY' });
  await Promise.all([s.withdraw(scope(), 1, mesh.content), s.withdraw(scope({ projectId: 'q' }), 1, null), running]);
  await assert.rejects(ask(), { code: 'WITHDRAWN' });
  assert.equal(workers[0]!.problem, null, 'the process goes on');
});

test('a process that does not confirm a withdrawal is ended', { skip }, async () => {
  const { s } = session(), mesh = new Geometry('mesh', sections(5, 1)), other = new Geometry('mesh', sections(7, 1));
  await s.ask({ scope: scope(), geometry: other, op: 'mesh.topology' });
  const w = workers[0]!, ask = w.ask;
  w.ask = (a) => (a.capability.name === 'buffer.withdraw' ? Promise.reject(new Error('lost')) : ask(a));
  await s.withdraw(scope(), 1, mesh.content);
  assert.ok(w.problem);
  const told = await s.ask({ scope: scope(), geometry: other, op: 'mesh.topology' });
  matches(told, 7, 1);
  assert.deepEqual([told.sentBytes, workers.length], [other.bytes, 2]);
});

test('after a crash the geometry goes to the next process', { skip }, async () => {
  const { s } = session(), mesh = new Geometry('mesh', sections(161, 31)), ask = () => s.ask({ scope: scope(), geometry: mesh, op: 'mesh.topology' });
  matches(await ask(), 161, 31);
  const running = assert.rejects(s.ask({ scope: scope(), geometry: mesh, op: 'mesh.solid' }), { code: 'WORKER_ENDED' });
  process.kill(workers[0]!.pid!, 'SIGKILL');
  await running;
  const told = await ask();
  matches(told, 161, 31);
  assert.deepEqual([told.sentBytes, told.reused, workers.length], [mesh.bytes, false, 2]);
});

test('a cancel ends the question or the transfer, and the session goes on', { skip }, async () => {
  const { s } = session(), mesh = new Geometry('mesh', sections(161, 31)), stop = new AbortController();
  matches(await s.ask({ scope: scope(), geometry: new Geometry('mesh', sections(5, 1)), op: 'mesh.topology' }), 5, 1);
  const running = s.ask({ scope: scope(), geometry: mesh, op: 'mesh.topology', signal: stop.signal });
  setImmediate(() => stop.abort());
  assert.deepEqual(await running.then(said, (e: Error) => e.name), ['cancelled', 'CANCELLED']);
  await assert.rejects(s.ask({ scope: scope(), geometry: mesh, op: 'mesh.topology', signal: AbortSignal.abort() }), { name: 'AbortError' });
  matches(await s.ask({ scope: scope(), geometry: mesh, op: 'mesh.topology' }), 161, 31);
  assert.equal(workers.length, 1);
});

test('what had to make room goes over again, once and without a wrong answer', { skip }, async () => {
  const { s, seen } = session(), all = Array.from({ length: 65 }, (_, i) => { const m = sections(5, 1); (m[0]!.data as Float64Array)[0] = -i / 8; return new Geometry('mesh', m); });
  assert.equal(new Set(all.map((g) => g.content)).size, 65);
  for (const geometry of all) matches(await s.ask({ scope: scope(), geometry, op: 'mesh.topology' }), 5, 1);
  seen.length = 0;
  const [first, last] = [await s.ask({ scope: scope(), geometry: all[0]!, op: 'mesh.topology' }), await s.ask({ scope: scope(), geometry: all[64]!, op: 'mesh.topology' })];
  matches(first, 5, 1); matches(last, 5, 1);
  assert.deepEqual([first.sentBytes, last.sentBytes], [all[0]!.bytes, 0]);
  assert.deepEqual(seen.map((x) => x.name), ['mesh.topology', 'buffer.keep', 'mesh.topology', 'mesh.topology']);
});

test('geometry that is wrong is refused at the start and never held', { skip }, async () => {
  const { s, seen } = session(), bad = sections(5, 1);
  (bad[0]!.data as Float64Array)[4] = Infinity;
  const geometry = new Geometry('mesh', bad), ask = () => s.ask({ scope: scope(), geometry, op: 'mesh.topology' });
  assert.deepEqual([said(await ask()), said(await ask())], [['refused', 'NON_FINITE'], ['refused', 'NON_FINITE']]);
  assert.deepEqual(seen.map((x) => x.name), ['buffer.keep', 'buffer.keep']);
});
