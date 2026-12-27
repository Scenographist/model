// The three native programs that do not speak `scenographist.native-compute/v1`: the index, the search and the job
// worker. The same questions as for the one protocol, asked of the real programs. docs/native-migration/protocol.md
// says why they stay apart, and what each of them leaves to its caller.
import assert from 'node:assert/strict';
import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { NativeIndexProcess } from '../../src/index/native.ts';

const at = (name: string): string => fileURLToPath(new URL(`../../native/target/release/${name}`, import.meta.url));
const needs = (name: string) => existsSync(at(name)) ? {} : { skip: `blocked: build native/ first (cargo build --release -p ${name})` };

/** Everything that the program says to these bytes, and that it ended by itself. */
function say(name: string, ...parts: (string | Uint8Array)[]): Record<string, unknown>[] {
  const r = spawnSync(at(name), [], { input: Buffer.concat(parts.map((p) => Buffer.from(p))), env: {}, cwd: '/', timeout: 20_000, maxBuffer: 2 ** 26 });
  assert.equal(r.status, 0, `${name} ended with ${r.status ?? r.signal}`);
  return r.stdout.toString().split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);
}
const line = (v: unknown): string => `${JSON.stringify(v)}\n`;
const HELLO = line({ op: 'hello' });
const codes = (said: Record<string, unknown>[]) => said.map((r) => r['ok'] === true ? 'ok' : r['code']);

for (const [name, contract, unreadable, lineLimit] of [
  ['sceno-index', 'scenographist-model.native-index/v1', 'invalid-request', 16], ['sceno-retrieval', 'scenographist-model.native-retrieval/v1', 'malformed-request', 64],
] as const) {
  test(`${name}: says its contract, and an unreadable line ends the channel`, needs(name), () => {
    assert.equal(say(name, HELLO)[0]!['contract'], contract);
    assert.deepEqual(say(name), []);
    // What follows a line that is no request could be anything, so nothing after it is answered.
    for (const bad of ['{"op":"launch"}\n', '{"op":"hello","more":1}\n', '{}\n', '\n', Buffer.from([0xff, 0xfe, 10]), '{"op":"hello"\n'])
      assert.deepEqual(codes(say(name, HELLO, bad, HELLO)), ['ok', unreadable], String(bad));
  });
  test(`${name}: a last line without its end is no request`, needs(name), () => {
    assert.deepEqual(codes(say(name, HELLO, HELLO.trimEnd())), ['ok', unreadable]);
  });
  test(`${name}: a line over its limit is refused without waiting for its end`, needs(name), () => {
    const said = codes(say(name, HELLO, Buffer.alloc(lineLimit * 2 ** 20 + 2, 32)));
    assert.deepEqual(said, ['ok', name === 'sceno-index' ? 'line-too-long' : unreadable]);
  });
}

const FILE = 'def lamp():\n    return 1\n', gitId = (s: string) => createHash('sha1').update(`blob ${Buffer.byteLength(s)}\0${s}`).digest('hex');
const put = (over: object = {}) => line({ op: 'put', project: 'project-1', epoch: 4, path: 'a.py', blob: gitId(FILE), bytes: Buffer.byteLength(FILE), ...over });
const claim = { scope: 's1', project: 'project-1', principal: 'reader-1', commit: 'a'.repeat(40), epoch: 4 };

test('sceno-index: bytes are checked against their Git id, and too many or too few end it', needs('sceno-index'), () => {
  assert.deepEqual(codes(say('sceno-index', put(), FILE, HELLO)), ['ok', 'ok']);
  assert.deepEqual(codes(say('sceno-index', put(), FILE.replace('1', '2'), HELLO)), ['blob-mismatch', 'ok']);
  assert.deepEqual(codes(say('sceno-index', put({ bytes: 2 ** 40 }), HELLO)), ['fatal-too-many-bytes']);
  assert.deepEqual(codes(say('sceno-index', put(), FILE.slice(0, 5))), ['fatal-short-read']);
});
test('sceno-index: a scope answers its own project, reader, commit and epoch only', needs('sceno-index'), () => {
  const open = line({ op: 'open', claim, files: [{ path: 'a.py', blob: gitId(FILE) }] }), look = (over: object) => line({ op: 'lookup', claim: { ...claim, ...over }, name: 'lamp', path: null, kind: null, limit: 5 });
  const said = say('sceno-index', put(), FILE, open, look({}), look({ project: 'project-2' }), look({ principal: 'reader-2' }), look({ commit: 'b'.repeat(40) }), look({ epoch: 3 }), line({ op: 'revoke', project: 'project-1', epoch: 5 }), look({}));
  assert.deepEqual(codes(said).slice(0, 3), ['ok', 'ok', 'ok']);
  assert.ok(codes(said).slice(3, 7).every((c) => c !== 'ok') && codes(said).at(-1) !== 'ok', JSON.stringify(codes(said)));
});

const document = { id: 'd1', path: 'a.py', name: 'lamp', kind: 'function', note: '', header: '', text: 'def lamp(): return 1' };
const vector = (...v: number[]) => new Uint8Array(new Float32Array(v).buffer), sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
/** The line that opens a scope, and the bytes that follow it. */
const openSearch = (dimension: number, bytes: Uint8Array, sha256: string | undefined = sha(bytes)): [string, Uint8Array] => [line({ op: 'open', claim, glossary: { ideas: [], everyday: [] }, documents: [document], vectors: { encoder: 'e1', dimension, documents: ['d1'], sha256 } }), bytes];
const search = (over: object = {}, bytes = vector(1, 0), sha256 = sha(bytes)): [string, Uint8Array] => [line({ op: 'search', claim: { ...claim, ...over }, text: 'lamp', limit: 1, judged: 1, vector: { encoder: 'e1', dimension: 2, sha256 }, least: null }), bytes];

test('sceno-retrieval: announced vectors have to be whole, finite and not too many', needs('sceno-retrieval'), () => {
  assert.deepEqual(codes(say('sceno-retrieval', ...openSearch(2, vector(1, 0)), ...search())), ['ok', 'ok']);
  assert.deepEqual(codes(say('sceno-retrieval', ...openSearch(2, vector(1)))), ['truncated']);
  assert.deepEqual(codes(say('sceno-retrieval', openSearch(2 ** 40, vector())[0], HELLO)), ['vectors-too-large']);
  assert.notEqual(codes(say('sceno-retrieval', ...openSearch(2, vector(NaN, 0)), HELLO))[0], 'ok');
});
test('sceno-retrieval: vectors with another digest are refused, and the channel goes on', needs('sceno-retrieval'), () => {
  const other = sha(vector(0, 1));
  assert.deepEqual(codes(say('sceno-retrieval', ...openSearch(2, vector(1, 0), other), HELLO)), ['vector-digest', 'ok']);
  assert.deepEqual(codes(say('sceno-retrieval', ...openSearch(2, vector(1, 0)), ...search({}, vector(1, 0), other), ...search())), ['ok', 'vector-digest', 'ok']);
  assert.notEqual(codes(say('sceno-retrieval', openSearch(2, vector(1, 0))[0].replace(/,"sha256":"\w+"/, ''), vector(1, 0)))[0], 'ok');
});
test('sceno-retrieval: a scope answers its own project, reader, commit and epoch only', needs('sceno-retrieval'), () => {
  const said = codes(say('sceno-retrieval', ...openSearch(2, vector(1, 0)), ...search({ project: 'project-2' }), ...search({ principal: 'reader-2' }), ...search({ commit: 'b'.repeat(40) }), ...search({ epoch: 3 }), line({ op: 'revoke', project: 'project-1', epoch: 5 }), ...search()));
  assert.equal(said[0], 'ok');
  assert.ok(said.slice(1, 5).every((c) => c !== 'ok') && said.at(-1) !== 'ok', JSON.stringify(said));
});

test('the control side refuses another contract, and a program that stays silent is ended once and for all', needs('sceno-index'), async () => {
  await assert.rejects(NativeIndexProcess.start(at('sceno-index'), { contract: 'scenographist-model.native-index/v2' }), { code: 'native-contract' });
  await assert.rejects(NativeIndexProcess.start(at('sceno-index'), { sha256: '0'.repeat(64) }), { code: 'native-build-mismatch' });
  await assert.rejects(NativeIndexProcess.start('/bin/true'), { code: 'native-stopped' });
  const p = await NativeIndexProcess.start(at('sceno-index'), { timeoutMs: 300 });
  // It waits for bytes that nobody sends.
  await assert.rejects(p.ask({ op: 'put', project: 'project-1', epoch: 4, path: 'a.py', blob: gitId(FILE), bytes: 24 }), { code: 'native-timeout' });
  await assert.rejects(p.ask({ op: 'hello' }), { code: 'native-timeout' });
});

const job = (...args: string[]) => spawnSync(at('sceno-job'), args, { env: {}, encoding: 'utf8', timeout: 20_000 });
test('sceno-job: refuses by exit code, writes a whole answer or none, and the same one each time', needs('sceno-job'), async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'sceno-job-')), input = join(dir, 'in.json'), output = join(dir, 'out.json');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const light = { points: [[0, 0, 0]], normals: [[0, 1, 0]], lights: [[0, 2, 0, 100]], triangles: [] };
  const run = (value: unknown, ...args: string[]) => { writeFileSync(input, typeof value === 'string' ? value : JSON.stringify(value)); return job(...(args.length ? args : ['light', 'cpu', '1', input, output])); };
  for (const [value, code, ...args] of [
    ['{', 'BAD_INPUT'], [{ ...light, more: [] }, 'BAD_INPUT'], [{ ...light, points: [[0, 0]] }, 'BAD_INPUT'], [{ ...light, points: [[0, 0, null]] }, 'BAD_INPUT'],
    [light, 'BAD_INPUT', 'light', 'cpu', '0', input, output], [light, 'BAD_INPUT', 'paint', 'cpu', '1', input, output], [light, 'UNSUPPORTED', 'light', 'hardware', '1', input, output],
    [light, 'BAD_INPUT', 'light', 'cpu', '1', join(dir, 'none'), output], [`${' '.repeat(2 ** 26)}{}`, 'OVER_LIMIT'], [light, 'NOT_WRITTEN', 'light', 'cpu', '1', input, join(dir, 'none', 'x')],
  ] as [unknown, string, ...string[]][]) {
    const r = run(value, ...args);
    assert.deepEqual([r.status, r.stdout, r.stderr.split(':')[0]], [2, '', `refused ${code}`]);
    assert.deepEqual(readdirSync(dir), ['in.json']);
  }
  // By hand: 100 candela straight above at 2 m give 100 / 2² = 25 lux.
  assert.equal(run(light).status, 0);
  const first = readFileSync(output, 'utf8');
  assert.deepEqual(JSON.parse(first), { lux: [[25]] });
  assert.equal(run(light).status, 0);
  assert.equal(readFileSync(output, 'utf8'), first);

  // Nobody can tell a running job to stop except by ending it. Then there is no answer, not half of one.
  rmSync(output);
  writeFileSync(input, JSON.stringify({ points: Array.from({ length: 4000 }, (_, i) => [i / 1000, 0, 0]), normals: Array.from({ length: 4000 }, () => [0, 1, 0]), lights: Array.from({ length: 1000 }, (_, i) => [i / 100, 2, 1, 100]), triangles: Array.from({ length: 200 }, (_, i) => [i, 1, 0, i + 1, 1, 0, i, 1, 1]) }));
  const child: ChildProcess = spawn(at('sceno-job'), ['light', 'cpu', '1', input, output], { env: {}, stdio: 'ignore' }), ended = new Promise<string | null>((r) => child.on('close', (_, signal) => r(signal)));
  setTimeout(() => child.kill('SIGKILL'), 50);
  assert.equal(await ended, 'SIGKILL');
  assert.equal(existsSync(output), false);
});
