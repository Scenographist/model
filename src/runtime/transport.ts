// One bounded JSON request to a runtime on this machine. The fake and the
// socket client share the same checks, so a test against the fake exercises the
// limits a real server would meet.
import http from 'node:http';
import { Refusal } from '../core/refusal.ts';
import { BackendError } from './backend.ts';
import { type Endpoint, parseEndpoint } from './endpoint.ts';
import { parseStrictJson } from './strict-json.ts';

export interface HttpRequest { readonly method: 'GET' | 'POST'; readonly path: string; readonly body?: unknown }
export interface HttpResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string | undefined>>;
  readonly body: Iterable<Uint8Array | string> | AsyncIterable<Uint8Array | string>;
}
export interface TransportLimits { readonly requestBytes: number; readonly responseBytes: number }

/** Sends one request. There is no retry, redirect, proxy, name lookup or second endpoint. */
export interface Transport {
  readonly endpoint: string;
  json(request: HttpRequest, signal: AbortSignal): Promise<unknown>;
}

export const DEFAULT_LIMITS: TransportLimits = Object.freeze({ requestBytes: 4 * 1024 * 1024, responseBytes: 4 * 1024 * 1024 });

function encode({ path, body }: HttpRequest, limits: TransportLimits): Buffer | null {
  if (!/^\/[A-Za-z0-9/_-]{0,127}$/.test(path)) throw new BackendError('PROTOCOL_ERROR');
  if (body === undefined) return null;
  const payload = Buffer.from(JSON.stringify(body), 'utf8');
  if (payload.length > limits.requestBytes) throw new BackendError('REQUEST_TOO_LARGE');
  return payload;
}

async function decode(response: HttpResponse, limits: TransportLimits, signal: AbortSignal): Promise<unknown> {
  const { status, headers } = response;
  if (status >= 300 && status < 400) throw new BackendError('REDIRECT_REFUSED');
  if (status === 503) throw new BackendError('RUNTIME_UNAVAILABLE');
  if (status !== 200 || !/^application\/json\s*(;|$)/i.test(headers['content-type'] ?? '')) throw new BackendError('PROTOCOL_ERROR');
  if (headers['content-encoding'] !== undefined && headers['content-encoding'] !== 'identity') throw new BackendError('PROTOCOL_ERROR');
  if (Number(headers['content-length'] ?? 0) > limits.responseBytes) throw new BackendError('RESPONSE_TOO_LARGE');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    signal.throwIfAborted();
    const bytes = Buffer.from(chunk as string);
    size += bytes.length;
    if (size > limits.responseBytes) throw new BackendError('RESPONSE_TOO_LARGE');
    chunks.push(bytes);
  }
  signal.throwIfAborted();
  try {
    return parseStrictJson(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  } catch {
    throw new BackendError('PROTOCOL_ERROR');
  }
}

const fakes = new WeakSet<Transport>();
export const isFakeTransport = (transport: Transport): boolean => fakes.has(transport);

export type FakeHandler = (request: HttpRequest & { readonly bytes: number }, signal: AbortSignal) => HttpResponse | Promise<HttpResponse>;

/** Answers from a function in this process. The endpoint is checked, then never contacted. */
export function fakeTransport(endpoint: string, handler: FakeHandler, limits: TransportLimits = DEFAULT_LIMITS): Transport {
  parseEndpoint(endpoint);
  const transport: Transport = Object.freeze({
    endpoint,
    async json(request: HttpRequest, signal: AbortSignal) {
      signal.throwIfAborted();
      const payload = encode(request, limits);
      // The handler gets what would arrive over a socket, not the caller's object.
      const body: unknown = payload === null ? undefined : JSON.parse(payload.toString('utf8'));
      const sent = { method: request.method, path: request.path, bytes: payload?.length ?? 0, ...(body === undefined ? {} : { body }) };
      return decode(await handler(sent, signal), limits, signal);
    },
  });
  fakes.add(transport);
  return transport;
}

const socketOptions = (endpoint: Exclude<Endpoint, { kind: 'inproc' }>): http.RequestOptions =>
  (endpoint.kind === 'unix' ? { socketPath: endpoint.path } : { host: endpoint.host, port: endpoint.port });

/**
 * A client for a Unix socket or literal loopback address. node:http follows no
 * redirect and reads no proxy setting. It is tested against mock servers only:
 * activation refuses any backend that is not a registered fake.
 */
export function socketTransport(endpointText: string, limits: TransportLimits = DEFAULT_LIMITS): Transport {
  const endpoint = parseEndpoint(endpointText);
  if (endpoint.kind === 'inproc') throw new Refusal('ENDPOINT_REFUSED', 'an in-process endpoint has no socket');
  return {
    endpoint: endpointText,
    async json(request, signal) {
      signal.throwIfAborted();
      const payload = encode(request, limits);
      let req: http.ClientRequest | undefined;
      try {
        const res = await new Promise<http.IncomingMessage>((resolve, reject) => {
          req = http.request({
            ...socketOptions(endpoint), method: request.method, path: request.path, signal, agent: false, maxHeaderSize: 16 * 1024,
            headers: { accept: 'application/json', connection: 'close', ...(payload ? { 'content-type': 'application/json', 'content-length': payload.length } : {}) },
          }, resolve);
          req.on('error', reject);
          // Node reports neither a response nor an error when a server switches protocol.
          req.on('upgrade', (_res, socket) => { socket.destroy(); reject(new BackendError('PROTOCOL_ERROR')); });
          req.on('close', () => reject(new BackendError('RUNTIME_UNREACHABLE')));
          req.end(payload ?? undefined);
        });
        return await decode({ status: res.statusCode ?? 0, headers: res.headers as HttpResponse['headers'], body: res }, limits, signal);
      } catch (error) {
        signal.throwIfAborted();
        throw error instanceof BackendError ? error : new BackendError('RUNTIME_UNREACHABLE');
      } finally {
        req?.destroy();
      }
    },
  };
}
