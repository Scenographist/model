import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import dns, { lookup } from 'node:dns';
import { Resolver } from 'node:dns/promises';
import http from 'node:http';
import http2 from 'node:http2';
import https from 'node:https';
import net from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import tls from 'node:tls';
import { deniedTargets, installNetworkGuard, networkPolicy } from '../../src/net/guard.ts';

const code = (e: unknown): unknown => (e as NodeJS.ErrnoException)?.code ?? ((e as Error)?.cause as NodeJS.ErrnoException | undefined)?.code;
const failure = (start: (done: (e: unknown) => void) => void): Promise<unknown> => new Promise((resolve) => start(resolve));

test('the runner preloads the guard with nothing allowed', () => {
  assert.equal(networkPolicy(), 'deny-all');
});

test('TCP, TLS, HTTP, fetch, DNS and UDP are all denied', async () => {
  const outcomes = {
    tcp: await failure((done) => net.connect(9, '192.0.2.1').on('error', done)),
    loopback: await failure((done) => net.connect(9, '127.0.0.1').on('error', done)),
    tls: await failure((done) => tls.connect({ host: '192.0.2.1', port: 443 }).on('error', done)),
    http: await failure((done) => http.get('http://192.0.2.1/').on('error', done)),
    https: await failure((done) => https.get('https://example.invalid/').on('error', done)),
    http2: await failure((done) => http2.connect('http://192.0.2.1').on('error', done)),
    fetch: await fetch('http://192.0.2.1/').then(() => null, (e: unknown) => e),
    lookup: await failure((done) => lookup('example.invalid', done)),
    resolve: await failure((done) => dns.resolve4('example.invalid', done)),
    resolver: await new Resolver().resolve('example.invalid').then(() => null, (e: unknown) => e),
  };
  for (const [name, error] of Object.entries(outcomes)) assert.equal(code(error), 'NETWORK_DENIED', name);
  const socket = dgram.createSocket('udp4');
  assert.throws(() => socket.send('x', 9, '192.0.2.1'), /NETWORK_DENIED/);
  assert.ok(deniedTargets().includes('tcp:192.0.2.1:9'));
});

test('local-only opens Unix sockets and loopback literals, never names, and must be asked for', async () => {
  assert.throws(() => installNetworkGuard('local-only'), /cannot be relaxed/);
  installNetworkGuard('local-only', { relax: true });
  const dir = mkdtempSync(join(tmpdir(), 'sceno-net-'));
  const server = net.createServer((s) => s.end());
  const tcp = net.createServer((s) => s.end());
  try {
    const path = join(dir, 's.sock');
    await new Promise<void>((r) => server.listen(path, r));
    await new Promise<void>((r) => tcp.listen(0, '127.0.0.1', r));
    const { port } = tcp.address() as net.AddressInfo;
    for (const target of [{ path }, { host: '127.0.0.1', port }]) {
      const s = net.connect(target as net.NetConnectOpts);
      await new Promise((resolve, reject) => { s.on('connect', resolve); s.on('error', reject); });
      s.destroy();
    }
    for (const host of ['localhost', '192.0.2.1', '127.0.0.2']) {
      assert.equal(code(await failure((done) => net.connect({ host, port }).on('error', done))), 'NETWORK_DENIED', host);
    }
    // Forms Node reads as TCP although they look like a path.
    assert.equal(code(await failure((done) => net.connect({ path: '', host: '127.0.0.2', port } as net.NetConnectOpts).on('error', done))), 'NETWORK_DENIED');
    const hex = new net.Socket() as net.Socket & { connect(port: string, host: string): net.Socket };
    assert.equal(code(await failure((done) => hex.on('error', done).connect(`0x${port.toString(16)}`, '127.0.0.2'))), 'NETWORK_DENIED');
  } finally {
    server.close(); tcp.close();
    rmSync(dir, { recursive: true, force: true });
    installNetworkGuard('deny-all');
  }
});
