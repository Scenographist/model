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
  /** The JSON values of an event stream, up to its `[DONE]`. Leaving the loop closes the connection. */
  events(request: HttpRequest, signal: AbortSignal): AsyncIterable<unknown>;
}

export const DEFAULT_LIMITS: TransportLimits = Object.freeze({ requestBytes: 4 * 1024 * 1024, responseBytes: 4 * 1024 * 1024 });

function encode({ path, body }: HttpRequest, limits: TransportLimits): Buffer | null {
  if (!/^\/[A-Za-z0-9/_-]{0,127}$/.test(path)) throw new BackendError('PROTOCOL_ERROR');
  if (body === undefined) return null;
  const payload = Buffer.from(JSON.stringify(body), 'utf8');
  if (payload.length > limits.requestBytes) throw new BackendError('REQUEST_TOO_LARGE');
  return payload;
}

function checkHead({ status, headers }: HttpResponse, type: RegExp): void {
  if (status >= 300 && status < 400) throw new BackendError('REDIRECT_REFUSED');
  if (status === 503) throw new BackendError('RUNTIME_UNAVAILABLE');
  if (status !== 200 || !type.test(headers['content-type'] ?? '')) throw new BackendError('PROTOCOL_ERROR');
  if (headers['content-encoding'] !== undefined && headers['content-encoding'] !== 'identity') throw new BackendError('PROTOCOL_ERROR');
}

async function decode(response: HttpResponse, limits: TransportLimits, signal: AbortSignal): Promise<unknown> {
  checkHead(response, /^application\/json\s*(;|$)/i);
  const { headers } = response;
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

/** One event may hold many tokens, but never this much. */
const MAX_EVENT_BYTES = 1024 * 1024;

/** Reads server-sent events. Only `data:` lines count; anything unusual ends the stream with an error. */
async function* decodeEvents(response: HttpResponse, limits: TransportLimits, signal: AbortSignal): AsyncGenerator<unknown> {
  checkHead(response, /^text\/event-stream\s*(;|$)/i);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0, rest = '', data: string[] = [];
  for await (const chunk of response.body) {
    signal.throwIfAborted();
    const bytes = Buffer.from(chunk as string);
    size += bytes.length;
    if (size > limits.responseBytes) throw new BackendError('RESPONSE_TOO_LARGE');
    try { rest += decoder.decode(bytes, { stream: true }); } catch { throw new BackendError('PROTOCOL_ERROR'); }
    const lines = rest.split('\n');
    rest = lines.pop()!;
    for (const raw of lines) {
      const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
      if (line.startsWith('data:')) { data.push(line.slice(line[5] === ' ' ? 6 : 5)); continue; }
      if (line.startsWith(':')) continue; // a comment that keeps the connection open
      if (line !== '') throw new BackendError('PROTOCOL_ERROR');
      if (!data.length) continue;
      const text = data.join('\n');
      data = [];
      if (text === '[DONE]') return;
      if (text.length > MAX_EVENT_BYTES) throw new BackendError('RESPONSE_TOO_LARGE');
      let value: unknown;
      try { value = parseStrictJson(text); } catch { throw new BackendError('PROTOCOL_ERROR'); }
      yield value;
      signal.throwIfAborted();
    }
    if (rest.length + data.reduce((n, d) => n + d.length, 0) > MAX_EVENT_BYTES) throw new BackendError('RESPONSE_TOO_LARGE');
  }
  signal.throwIfAborted();
  throw new BackendError('PROTOCOL_ERROR'); // cut off before the end marker
}

const fakes = new WeakSet<Transport>();
const owned = new WeakSet<Transport>();
/** Whether the supervisor made it, to a process that it started and confined. */
export const isOwnedTransport = (transport: Transport): boolean => owned.has(transport);
export const isFakeTransport = (transport: Transport): boolean => fakes.has(transport);

export type FakeHandler = (request: HttpRequest & { readonly bytes: number }, signal: AbortSignal) => HttpResponse | Promise<HttpResponse>;

/** Answers from a function in this process. The endpoint is checked, then never contacted. */
export function fakeTransport(endpoint: string, handler: FakeHandler, limits: TransportLimits = DEFAULT_LIMITS): Transport {
  parseEndpoint(endpoint);
  const answer = async (request: HttpRequest, signal: AbortSignal): Promise<HttpResponse> => {
    signal.throwIfAborted();
    const payload = encode(request, limits);
    // The handler gets what would arrive over a socket, not the caller's object.
    const body: unknown = payload === null ? undefined : JSON.parse(payload.toString('utf8'));
    return handler({ method: request.method, path: request.path, bytes: payload?.length ?? 0, ...(body === undefined ? {} : { body }) }, signal);
  };
  const transport: Transport = Object.freeze({
    endpoint,
    json: async (request: HttpRequest, signal: AbortSignal) => decode(await answer(request, signal), limits, signal),
    async *events(request: HttpRequest, signal: AbortSignal) { yield* decodeEvents(await answer(request, signal), limits, signal); },
  });
  fakes.add(transport);
  return transport;
}

/** Sends one request over one connection. node:http follows no redirect and reads no proxy setting. */
async function open(where: () => http.RequestOptions, request: HttpRequest, limits: TransportLimits, signal: AbortSignal): Promise<{ response: HttpResponse; close(): void }> {
  signal.throwIfAborted();
  const payload = encode(request, limits);
  let req: http.ClientRequest | undefined;
  try {
    const res = await new Promise<http.IncomingMessage>((resolve, reject) => {
      req = http.request({
        ...where(), method: request.method, path: request.path, signal, agent: false, maxHeaderSize: 16 * 1024,
        headers: { accept: 'application/json', connection: 'close', ...(payload ? { 'content-type': 'application/json', 'content-length': payload.length } : {}) },
      }, resolve);
      req.on('error', reject);
      // Node reports neither a response nor an error when a server switches protocol.
      req.on('upgrade', (_res, socket) => { socket.destroy(); reject(new BackendError('PROTOCOL_ERROR')); });
      req.on('close', () => reject(new BackendError('RUNTIME_UNREACHABLE')));
      req.end(payload ?? undefined);
    });
    return { response: { status: res.statusCode ?? 0, headers: res.headers as HttpResponse['headers'], body: res }, close: () => { req?.destroy(); } };
  } catch (error) {
    req?.destroy();
    throw error;
  }
}

function overSocket(endpoint: string, where: () => http.RequestOptions, limits: TransportLimits, explain: (error: unknown) => Promise<unknown> = async (e) => e): Transport {
  const named = async (error: unknown, signal: AbortSignal): Promise<unknown> => {
    if (signal.aborted) return signal.reason;
    return explain(error instanceof BackendError ? error : new BackendError('RUNTIME_UNREACHABLE'));
  };
  return Object.freeze({
    endpoint,
    async json(request: HttpRequest, signal: AbortSignal) {
      let close = (): void => {};
      try {
        const opened = await open(where, request, limits, signal);
        close = opened.close;
        return await decode(opened.response, limits, signal);
      } catch (error) { throw await named(error, signal); } finally { close(); }
    },
    async *events(request: HttpRequest, signal: AbortSignal) {
      let close = (): void => {};
      try {
        const opened = await open(where, request, limits, signal);
        close = opened.close;
        yield* decodeEvents(opened.response, limits, signal);
      } catch (error) { throw await named(error, signal); } finally { close(); }
    },
  });
}

const socketOptions = (endpoint: Exclude<Endpoint, { kind: 'inproc' | 'owned' }>): http.RequestOptions =>
  (endpoint.kind === 'unix' ? { socketPath: endpoint.path } : { host: endpoint.host, port: endpoint.port });

/**
 * A client for a Unix socket or literal loopback address that somebody else
 * listens on. It is tested against mock servers only: activation refuses any
 * backend that is neither a registered fake nor supervised.
 */
export function socketTransport(endpointText: string, limits: TransportLimits = DEFAULT_LIMITS): Transport {
  const endpoint = parseEndpoint(endpointText);
  if (endpoint.kind === 'inproc' || endpoint.kind === 'owned') throw new Refusal('ENDPOINT_REFUSED', 'this endpoint has no socket that can be named');
  return overSocket(endpointText, () => socketOptions(endpoint), limits);
}

/** For the supervisor only. `path` is asked for every connection and throws when the process is gone. */
export function ownedTransport(name: string, path: () => string, limits: TransportLimits, explain?: (error: unknown) => Promise<unknown>): Transport {
  const endpoint = `owned:${name}`;
  parseEndpoint(endpoint);
  const transport = overSocket(endpoint, () => ({ socketPath: path() }), limits, explain);
  owned.add(transport);
  return transport;
}
