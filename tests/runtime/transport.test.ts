import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import { type AddressInfo, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { deniedTargets, installNetworkGuard } from '../../src/net/guard.ts';
import { BackendError } from '../../src/runtime/backend.ts';
import { fakeTransport, type HttpResponse, isFakeTransport, socketTransport, type Transport } from '../../src/runtime/transport.ts';

installNetworkGuard('local-only', { relax: true });

const LIMITS = { requestBytes: 100, responseBytes: 64 };
const JSON_TYPE = { 'content-type': 'application/json; charset=utf-8' };
const failure = (p: Promise<unknown>): Promise<string> => p.then(() => 'OK', (e: unknown) => (e instanceof BackendError ? e.failure : `other: ${String(e)}`));
const live = (): AbortSignal => new AbortController().signal;

/** The same answers, served in-process, over a Unix socket and over loopback. */
const ANSWERS: Record<string, () => { status: number; headers: Record<string, string>; body: (string | Buffer)[] }> = {
  '/ok': () => ({ status: 200, headers: JSON_TYPE, body: ['{"a"', ':1}'] }),
  '/redirect': () => ({ status: 302, headers: { ...JSON_TYPE, location: 'http://192.0.2.1/' }, body: ['{}'] }),
  '/loading': () => ({ status: 503, headers: JSON_TYPE, body: ['{}'] }),
  '/missing': () => ({ status: 404, headers: JSON_TYPE, body: ['{}'] }),
  '/html': () => ({ status: 200, headers: { 'content-type': 'text/html' }, body: ['{}'] }),
  '/gzip': () => ({ status: 200, headers: { ...JSON_TYPE, 'content-encoding': 'gzip' }, body: ['{}'] }),
  '/bad': () => ({ status: 200, headers: JSON_TYPE, body: ['{"a":1'] }),
  '/repeated': () => ({ status: 200, headers: JSON_TYPE, body: ['{"a":1,"a":2}'] }),
  '/utf8': () => ({ status: 200, headers: JSON_TYPE, body: [Buffer.from([0x22, 0xff, 0x22])] }),
  '/exact': () => ({ status: 200, headers: JSON_TYPE, body: ['"', 'x'.repeat(62), '"'] }),
  '/huge': () => ({ status: 200, headers: JSON_TYPE, body: ['"', 'x'.repeat(63), '"'] }),
  '/declared': () => ({ status: 200, headers: { ...JSON_TYPE, 'content-length': '1000' }, body: ['{}'] }),
};
const EXPECTED: Record<string, string> = {
  '/ok': 'OK', '/redirect': 'REDIRECT_REFUSED', '/loading': 'RUNTIME_UNAVAILABLE', '/missing': 'PROTOCOL_ERROR', '/html': 'PROTOCOL_ERROR', '/gzip': 'PROTOCOL_ERROR',
  '/bad': 'PROTOCOL_ERROR', '/repeated': 'PROTOCOL_ERROR', '/utf8': 'PROTOCOL_ERROR', '/exact': 'OK', '/huge': 'RESPONSE_TOO_LARGE', '/declared': 'RESPONSE_TOO_LARGE',
};

const dir = mkdtempSync(join(tmpdir(), 'sceno-tr-'));
const handler: http.RequestListener = (req, res) => {
  if (req.url === '/hang') return;
  if (req.url === '/half') { res.writeHead(200, JSON_TYPE); res.write('{"a"'); return; }
  if (req.url === '/cut') { res.writeHead(200, { ...JSON_TYPE, 'content-length': '50' }); res.write('{"a"', () => res.destroy()); return; }
  if (req.url === '/echo') { const parts: Buffer[] = []; req.on('data', (d: Buffer) => parts.push(d)); req.on('end', () => { res.writeHead(200, JSON_TYPE); res.end(Buffer.concat(parts)); }); return; }
  const a = ANSWERS[req.url ?? '']!();
  res.writeHead(a.status, a.headers);
  for (const part of a.body) res.write(part);
  res.end();
};
/** Switches protocol whatever was asked, which node:http reports as neither a response nor an error. */
const switching = createServer((socket) => { socket.on('error', () => {}); socket.once('data', () => socket.write('HTTP/1.1 101 Switching Protocols\r\nconnection: upgrade\r\nupgrade: x\r\n\r\n')); });
const unix = http.createServer(handler);
const tcp = http.createServer(handler);
const transports: [string, Transport][] = [];

before(async () => {
  const path = join(dir, 's.sock');
  await new Promise<void>((r) => unix.listen(path, r));
  await new Promise<void>((r) => tcp.listen(0, '127.0.0.1', r));
  transports.push(
    ['fake', fakeTransport('http://127.0.0.1:1', ({ path: p }) => ANSWERS[p]!() as HttpResponse, LIMITS)],
    ['unix', socketTransport(`unix:${path}`, LIMITS)],
    ['loopback', socketTransport(`http://127.0.0.1:${(tcp.address() as AddressInfo).port}`, LIMITS)],
  );
});
after(() => {
  for (const s of [unix, tcp]) { s.closeAllConnections(); s.close(); }
  rmSync(dir, { recursive: true, force: true });
});

test('the fake and both socket kinds give the same result for every answer', async () => {
  for (const [name, transport] of transports) {
    for (const [path, want] of Object.entries(EXPECTED)) assert.equal(await failure(transport.json({ method: 'GET', path }, live())), want, `${name} ${path}`);
  }
  assert.deepEqual(await transports[1]![1].json({ method: 'GET', path: '/ok' }, live()), { a: 1 });
  assert.deepEqual(deniedTargets(), [], 'the redirect target was never tried');
});

test('requests are bounded and arrive intact', async () => {
  const [, t] = transports[1]!;
  assert.deepEqual(await t.json({ method: 'POST', path: '/echo', body: { p: 'é' } }, live()), { p: 'é' });
  assert.equal(await failure(t.json({ method: 'POST', path: '/echo', body: 'x'.repeat(99) }, live())), 'REQUEST_TOO_LARGE');
  for (const path of ['http://192.0.2.1/', '//x?y', '/a b', '/a\r\nHost: x', 'ok']) assert.equal(await failure(t.json({ method: 'GET', path }, live())), 'PROTOCOL_ERROR');
});

test('cancelling closes the connection, before or during the answer', async () => {
  for (const [, t] of transports.slice(1)) {
    for (const path of ['/hang', '/half']) {
      const controller = new AbortController();
      const reason = new Error('stop');
      const running = t.json({ method: 'GET', path }, controller.signal);
      setTimeout(() => controller.abort(reason), 20);
      await assert.rejects(running, (e) => e === reason);
    }
    await assert.rejects(t.json({ method: 'GET', path: '/ok' }, AbortSignal.abort(new Error('early'))), /early/);
    assert.equal(await failure(t.json({ method: 'GET', path: '/cut' }, live())), 'RUNTIME_UNREACHABLE');
  }
  const open = await new Promise<number>((resolve) => { setTimeout(() => unix.getConnections((_, n) => resolve(n)), 20); });
  assert.equal(open, 0, 'no connection is left open');
});

test('a protocol switch is refused, not waited for', async () => {
  const path = join(dir, 'u.sock');
  await new Promise<void>((r) => switching.listen(path, r));
  try {
    assert.equal(await failure(socketTransport(`unix:${path}`, LIMITS).json({ method: 'GET', path: '/ok' }, live())), 'PROTOCOL_ERROR');
  } finally { await new Promise((r) => switching.close(r)); }
});

test('only local endpoints get a transport, and only a fake counts as one', async () => {
  for (const make of [socketTransport, (e: string) => fakeTransport(e, () => { throw new Error('x'); })]) {
    assert.throws(() => make('http://localhost:80'), /ENDPOINT_REFUSED/);
    assert.throws(() => make('https://example.invalid'), /ENDPOINT_REFUSED/);
  }
  assert.throws(() => socketTransport('inproc:x'), /no socket/);
  assert.deepEqual(transports.map(([, t]) => isFakeTransport(t)), [true, false, false]);
  assert.equal(isFakeTransport({ ...transports[0]![1] }), false);
  assert.equal(await failure(socketTransport(`unix:${dir}/none.sock`).json({ method: 'GET', path: '/ok' }, live())), 'RUNTIME_UNREACHABLE');
});
