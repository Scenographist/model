// Listens on this machine only: a Unix socket or a literal loopback address. A
// caller on another machine reaches it through a program that runs beside it,
// so the model process itself never has an open port.
import { chmodSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Refusal } from '../core/refusal.ts';
import { parseEndpoint } from '../runtime/endpoint.ts';
import { MAX_BODY_BYTES } from './contract.ts';
import type { HttpOut, ModelService } from './service.ts';

export interface Listening { readonly endpoint: string; close(): Promise<void> }

function readBody(req: http.IncomingMessage): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) { req.pause(); resolve(null); } else chunks.push(chunk);
    });
    req.on('end', () => { try { resolve(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))); } catch { resolve(null); } });
    req.on('error', reject);
  });
}

/** Port 0 picks a free one, for tests. */
export async function listen(service: ModelService, endpointText: string): Promise<Listening> {
  const anyPort = endpointText === 'http://127.0.0.1:0';
  const endpoint = anyPort ? { kind: 'loopback' as const, host: '127.0.0.1' as const, port: 0 } : parseEndpoint(endpointText);
  if (endpoint.kind === 'inproc' || endpoint.kind === 'owned') throw new Refusal('ENDPOINT_REFUSED', 'this endpoint has no socket to listen on');
  const server = http.createServer({ maxHeaderSize: 16 * 1024, requestTimeout: 30_000, headersTimeout: 10_000 }, (req, res) => {
    const gone = new AbortController();
    res.on('close', () => { if (!res.writableFinished) gone.abort(); });
    const send = (out: HttpOut): void => { if (!res.destroyed) res.writeHead(out.status, { ...out.headers, connection: 'close' }).end(out.body); };
    void (async () => {
      const body = await readBody(req);
      if (body === null) return send({ status: 413, headers: { 'content-type': 'application/json' }, body: '{"error":{"code":"BODY_TOO_LARGE"}}' });
      const headers = Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, Array.isArray(v) ? undefined : v]));
      send(await service.handle({ method: req.method ?? '', path: req.url ?? '', headers, body }, gone.signal));
    })().catch(() => send({ status: 500, headers: { 'content-type': 'application/json' }, body: '{"error":{"code":"INTERNAL_ERROR"}}' }));
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    const done = (): void => { server.off('error', reject); resolve(); };
    if (endpoint.kind === 'unix') server.listen(endpoint.path, done); else server.listen(endpoint.port, endpoint.host, done);
  });
  if (endpoint.kind === 'unix') chmodSync(endpoint.path, 0o600);
  return {
    endpoint: anyPort ? `http://127.0.0.1:${(server.address() as AddressInfo).port}` : endpointText,
    close: () => new Promise((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }),
  };
}
