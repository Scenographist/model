import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { tensor, type Tensor } from '../../src/native/frame.ts';
import { type Ask, NativeWorker, type WorkerSpec } from '../../src/native/worker.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));
const python = ['/usr/bin/python3', '/usr/local/bin/python3', '/opt/homebrew/bin/python3'].find((p) => existsSync(p));
const skip = python ? false : 'no python3 on this machine';
// The same tests run a program in another language when this names it: cargo build --example fixture.
const native = process.env['SCENO_NATIVE_FIXTURE'];
const capabilities = ['test.echo', 'test.wait', 'test.trouble'].map((name) => ({ name, version: 1 }));
const spec = (change: Partial<WorkerSpec> = {}): WorkerSpec => ({
  ...(native ? { command: native, args: [] } : { command: python as string, args: ['-s', '-B', 'tests/native/fixtures/worker.py'], env: { PYTHONPATH: `${root}ml/src` } }), cwd: root,
  runtime: { name: 'fixture', version: '1' }, capabilities, evidence: ['fixture'], graceMs: 300, ...change,
});
const sha = 'a'.repeat(64);
const ask = (name: string, input: unknown = {}, extra: Partial<Ask> = {}): Ask => ({
  caller: { accountId: 'a', projectId: null }, scene: null, capability: { name, version: 1 }, profile: { id: 'fixture', revision: '1', sha256: sha },
  budget: { maxWallMs: 5000, maxMemoryBytes: 2 ** 30, maxOutputBytes: 2 ** 24 }, input: { schemaId: 'in', schemaSha256: sha, text: JSON.stringify(input) }, output: { schemaId: 'out', schemaSha256: sha }, ...extra,
});
const gone = (pid: number | undefined): boolean => { try { process.kill(pid as number, 0); return false; } catch { return true; } };

let worker: NativeWorker;
before(async () => { if (!skip) worker = await NativeWorker.start(spec()); });
after(async () => { await worker?.close(); });

test('a process says what it is, and answers with what it was given', { skip }, async () => {
  assert.deepEqual(worker.ready.capabilities, [...capabilities].sort((a, b) => (a.name < b.name ? -1 : 1)));
  const x: Tensor = tensor('x', 'f64', [1000, 3], new Float64Array(3000).map((_, i) => i / 7));
  const { response, tensors } = await worker.ask(ask('test.echo', { note: 'Bühne 🎭' }, { tensors: [x, tensor('none', 'u8', [0], new Uint8Array(0))] }));
  assert.deepEqual([response.status, response.output?.text], ['completed', '{"note":"Bühne 🎭"}']);
  assert.deepEqual(tensors.map((t) => [t.name, t.shape]), [['x', [1000, 3]], ['none', [0]]]);
  assert.ok(Buffer.from(tensors[0]?.data as Uint8Array).equals(Buffer.from(x.data)));
  assert.ok((response.usage.peakMemoryBytes as number) > 2 ** 20);
});

test('the memory of the parent is not counted as memory of the process', { skip }, async () => {
  const large = Buffer.alloc(300 * 2 ** 20, 1), child = await NativeWorker.start(spec());
  const { response } = await child.ask(ask('test.echo'));
  await child.close();
  assert.ok((response.usage.peakMemoryBytes as number) < 200 * 2 ** 20, `${response.usage.peakMemoryBytes} of ${large.length}`);
});

test('a handler that refuses, fails, prints or says too much gives an answer, and the process goes on', { skip }, async () => {
  const seen = [];
  for (const kind of ['refuse', 'error', 'print', 'misshapen', 'large', 'long'])
    seen.push(await worker.ask(ask('test.trouble', { kind }, kind === 'large' ? { budget: { maxWallMs: 5000, maxMemoryBytes: 2 ** 30, maxOutputBytes: 4096 } } : {})).then(({ response: r }) => [r.status, r.error?.code, r.error?.message.includes('secret')]));
  assert.deepEqual(seen, [['refused', 'INPUT_REFUSED', false], ['failed', 'INTERNAL_ERROR', false], ['completed', undefined, undefined], ['failed', 'INTERNAL_ERROR', false], ['failed', 'OUTPUT_TOO_LARGE', false], ['failed', 'OUTPUT_TOO_LARGE', false]]);
  const other = await worker.ask({ ...ask('test.echo'), capability: { name: 'test.echo', version: 2 } });
  assert.equal(other.response.error?.code, 'CAPABILITY_NOT_SERVED');
  assert.equal(worker.problem, null);
});

test('a cancel and a deadline stop the work, and the process can be used again', { skip }, async () => {
  const abort = new AbortController(), begun = performance.now();
  const running = worker.ask(ask('test.wait', {}, { signal: abort.signal }));
  await assert.rejects(worker.ask(ask('test.echo')), { code: 'BUSY' });
  setTimeout(() => abort.abort(), 50);
  assert.deepEqual((await running).response.error?.code, 'CANCELLED');
  const late = await worker.ask(ask('test.wait', {}, { budget: { maxWallMs: 50, maxMemoryBytes: 2 ** 30, maxOutputBytes: 1 } }));
  assert.deepEqual([late.response.status, late.response.error?.code], ['failed', 'DEADLINE_EXCEEDED']);
  assert.ok(performance.now() - begun < 2000);
  await assert.rejects(worker.ask(ask('test.echo', {}, { signal: AbortSignal.abort() })), { name: 'AbortError' });
  assert.equal((await worker.ask(ask('test.echo'))).response.status, 'completed');
});

test('a request id stands for one request', { skip }, async () => {
  const requestId = randomUUID(), first = ask('test.echo', { n: 1 }, { requestId });
  assert.equal((await worker.ask(first)).response.status, 'completed');
  // The cancellation id is new each time, so these are never the same bytes.
  assert.equal((await worker.ask(first)).response.error?.code, 'REQUEST_ID_REUSED');
});

test('the process sees no environment of ours', { skip }, async () => {
  process.env['SCENO_TEST_SECRET'] = 'x';
  const own = await NativeWorker.start(spec());
  const names = (JSON.parse((await own.ask(ask('test.trouble', { kind: 'environment' }))).response.output?.text as string) as { names: string[] }).names;
  delete process.env['SCENO_TEST_SECRET'];
  await own.close();
  assert.deepEqual(names.filter((n) => !['LANG', 'LC_CTYPE', 'PATH', 'PYTHONPATH', 'TZ'].includes(n)), []);
  assert.ok(gone(own.pid));
});

test('a process that crashes, is deaf or writes rubbish is ended, and never used again', { skip }, async () => {
  const run = async (kind: string, extra: () => Partial<Ask>): Promise<(string | boolean | undefined)[]> => {
    const own = await NativeWorker.start(spec());
    const code = await own.ask(ask('test.trouble', { kind }, extra())).then(() => 'answered', (e: { code: string }) => e.code);
    const next = await own.ask(ask('test.echo')).then(() => 'answered', (e: { code: string }) => e.code);
    await own.close();
    return [kind, code, next, gone(own.pid)];
  };
  assert.deepEqual(await Promise.all([run('crash', () => ({})), run('rubbish', () => ({})), run('deaf', () => ({ signal: AbortSignal.timeout(50) })), run('deaf', () => ({ budget: { maxWallMs: 50, maxMemoryBytes: 1, maxOutputBytes: 1 } }))]), [
    ['crash', 'WORKER_ENDED', 'WORKER_ENDED', true], ['rubbish', 'BAD_MAGIC', 'BAD_MAGIC', true],
    ['deaf', 'WORKER_UNRESPONSIVE', 'WORKER_UNRESPONSIVE', true], ['deaf', 'WORKER_UNRESPONSIVE', 'WORKER_UNRESPONSIVE', true],
  ]);
});

test('a process that does not read holds a large request back, and is ended only when its time is over', { skip }, async () => {
  // Far more than a pipe holds. The process is stopped by a signal, so it cannot take the bytes.
  const data = new Uint8Array(32 * 2 ** 20).fill(7), large = (maxWallMs: number): Ask => ask('test.echo', {}, { tensors: [tensor('a', 'u8', [data.length], data)], budget: { maxWallMs, maxMemoryBytes: 2 ** 30, maxOutputBytes: 2 ** 26 } });
  const slow = await NativeWorker.start(spec()), stuck = await NativeWorker.start(spec());
  process.kill(slow.pid as number, 'SIGSTOP'); process.kill(stuck.pid as number, 'SIGSTOP');
  setTimeout(() => process.kill(slow.pid as number, 'SIGCONT'), 200);
  const [answer, code] = await Promise.all([slow.ask(large(20_000)), stuck.ask(large(100)).then(() => 'answered', (e: { code: string }) => e.code)]);
  assert.ok(Buffer.from((answer.tensors[0] as Tensor).data).equals(Buffer.from(data)));
  assert.equal(code, 'WORKER_UNRESPONSIVE');
  await Promise.all([slow.close(), stuck.close()]);
  assert.ok(gone(stuck.pid));
});

test('a process that is not the expected one does not start', { skip }, async () => {
  const start = (change: { [K in keyof WorkerSpec]?: WorkerSpec[K] | undefined }): Promise<string> => NativeWorker.start(spec(change as Partial<WorkerSpec>)).then(async (w) => { await w.close(); return 'started'; }, (e: { code: string }) => e.code);
  assert.deepEqual(await Promise.all([
    start({ runtime: { name: 'fixture', version: '2' } }), start({ capabilities: [{ name: 'test.other', version: 1 }] }), start({ command: '/nowhere/program' }), start({ command: 'python3' }),
    start({ command: python, args: ['-c', 'import time; time.sleep(60)'], startMs: 100 }), start({ command: python, args: ['-c', 'pass'] }), start({ command: python, args: ['-c', 'print("hello" * 20)'] }),
  ]), ['RUNTIME_MISMATCH', 'CAPABILITY_MISSING', 'WORKER_NOT_STARTED', 'WORKER_NOT_STARTED', 'WORKER_NOT_READY', 'WORKER_ENDED', 'BAD_MAGIC']);
});

test('a process cannot call its answer a model when only fixtures are allowed', { skip }, async () => {
  const own = await NativeWorker.start(spec({ args: [...spec().args, 'model'] }));
  await assert.rejects(own.ask(ask('test.echo')), { code: 'EVIDENCE_REFUSED' });
  await own.close();
});

test('the process ends when its parent goes, also during work', { skip }, async () => {
  const own = await NativeWorker.start(spec({ graceMs: 5000 }));
  const running = own.ask(ask('test.trouble', { kind: 'deaf' })).catch((e: { code: string }) => e.code);
  const begun = performance.now();
  await new Promise((r) => { setTimeout(r, 50); });
  await own.close();
  assert.ok(performance.now() - begun < 2000, 'it did not wait to be killed');
  assert.equal(await running, 'WORKER_CLOSED');
});

const liar = (): Promise<NativeWorker> => NativeWorker.start({ command: python as string, args: ['-s', '-B', 'tests/native/fixtures/liar.py'], env: { PYTHONPATH: `${root}ml/src` }, cwd: root, runtime: { name: 'liar', version: '1' }, capabilities: [{ name: 'test.lie', version: 1 }], evidence: ['computed'], graceMs: 300 });
const lie = (kind: string): Ask => ask('test.lie', { kind }, { budget: { maxWallMs: 5000, maxMemoryBytes: 2 ** 30, maxOutputBytes: 1000 } });
test('an answer that does not belong to the question ends the process', { skip }, async () => {
  const run = async (kind: string): Promise<string[]> => {
    const own = await liar(), from = performance.now();
    const code = await own.ask(lie(kind)).then((r) => `answered ${r.response.output?.text}`, (e: { code: string }) => e.code);
    // Too much output is refused from the document: this process never sends the bytes themselves.
    assert.ok(performance.now() - from < 2000, kind);
    await new Promise((r) => { setTimeout(r, 150); });
    const after = own.problem?.code ?? 'usable';
    await own.close();
    return [kind, code, after];
  };
  const kinds = ['nothing', 'another request', 'another digest', 'another profile', 'another build', 'another device', 'another schema', 'large', 'two answers', 'ready again', 'unasked'];
  assert.deepEqual(await Promise.all(kinds.map(run)), [
    ['nothing', 'answered 1', 'usable'], ['another request', 'WORKER_PROTOCOL', 'WORKER_PROTOCOL'], ['another digest', 'RESPONSE_FOR_ANOTHER_REQUEST', 'RESPONSE_FOR_ANOTHER_REQUEST'],
    ['another profile', 'PROFILE_MISMATCH', 'PROFILE_MISMATCH'], ['another build', 'RUNTIME_MISMATCH', 'RUNTIME_MISMATCH'], ['another device', 'DEVICE_MISMATCH', 'DEVICE_MISMATCH'],
    ['another schema', 'OUTPUT_SCHEMA_MISMATCH', 'OUTPUT_SCHEMA_MISMATCH'], ['large', 'OUTPUT_TOO_LARGE', 'OUTPUT_TOO_LARGE'], ['two answers', 'WORKER_PROTOCOL', 'WORKER_PROTOCOL'],
    ['ready again', 'WORKER_PROTOCOL', 'WORKER_PROTOCOL'], ['unasked', 'answered 1', 'WORKER_PROTOCOL'],
  ]);
});

test('a child that a process left behind holds nobody up', { skip }, async () => {
  const own = await liar(), from = performance.now();
  await assert.rejects(own.ask(lie('child')), { code: 'WORKER_ENDED' });
  await own.close();
  assert.ok(performance.now() - from < 2000);
});
