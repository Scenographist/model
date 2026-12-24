// Two adapters for the transport's `Wire`. They send the same requests, so an
// operation can move from one to the other without a change that anyone sees.
import type { Wire, WireContext, WireRequest, WireResponse } from '../transport/index.ts';
import { Refusal } from '../../../core/refusal.ts';
import { type Activation, isActivation } from './activation.ts';
import { baseFor, type Compiled, type HttpPort, singleOrigin } from './http.ts';

// RFC 3986, as the client does it.
const encode = (v: string | number): string => encodeURIComponent(v).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const query = (q: WireRequest['query']): string => (q && Object.keys(q).length ? `?${Object.entries(q).map(([k, v]) => `${encode(k)}=${encode(v)}`).join('&')}` : '');

const reaching = new WeakMap<Wire, Activation>();
/** The activation that a client was made with, or null if it cannot reach the provider. */
export const activationOf = (wire: Wire): Activation | null => reaching.get(wire) ?? null;
const marked = (wire: Wire, activation: Activation | null): Wire => { if (activation !== null && isActivation(activation)) reaching.set(wire, activation); return Object.freeze(wire); };

const compiled = (r: WireRequest, base: string): Compiled => ({ method: r.method, url: `${base}${r.path}${query(r.query)}`, body: r.body === undefined ? null : JSON.stringify(r.body) });

/**
 * Fixed REST and persisted GraphQL. It only writes down what the operation was compiled to.
 * Without an activation every request goes to an address that cannot exist.
 */
export const fixedWire = (http: HttpPort, activation: Activation | null = null): Wire => {
  const base = baseFor(activation);
  return marked({
    async send(r, c) {
      const one = compiled(r, base);
      return singleOrigin(http, c.credential.secret, one, base).send({
        ...one, redirect: 'manual', signal: c.signal, maxBytes: c.maxBytes,
        headers: { accept: 'application/json', authorization: `Bearer ${c.credential.secret}`, ...(one.body === null ? {} : { 'content-type': 'application/json' }) },
      });
    },
  }, activation);
};

type SdkInit = { readonly method?: string; readonly headers?: unknown; readonly body?: unknown; readonly signal?: AbortSignal | null };
/** Every option is given. One that is left out would be read from the environment of the process. */
export interface SdkOptions { readonly apiToken: string; readonly apiKey: null; readonly apiEmail: null; readonly userServiceKey: null; readonly baseURL: string; readonly maxRetries: 0; readonly timeout: number; readonly fetch: (url: unknown, init?: SdkInit) => Promise<Response> }
type Call = (path: string, options: { readonly query?: WireRequest['query']; readonly body?: unknown; readonly signal?: AbortSignal; readonly maxRetries: 0 }) => PromiseLike<unknown>;
/** The part of the official client that is used: its general methods, with reviewed paths only. */
export interface SdkClient { readonly get: Call; readonly post: Call; readonly put: Call; readonly patch: Call; readonly delete: Call }

/** The official SDK as a request writer. Its answer, its errors and its retries are not used. */
export const sdkWire = (create: (options: SdkOptions) => SdkClient, http: HttpPort, activation: Activation | null = null): Wire => {
  if (isActivation(activation) && !activation.client) throw new Refusal('NOT_ACTIVATED', 'the package does not pin the official client');
  const base = baseFor(activation);
  return marked({
  async send(r: WireRequest, c: WireContext): Promise<WireResponse> {
    const out = singleOrigin(http, c.credential.secret, compiled(r, base), base);
    let answer: WireResponse | null = null, fault: unknown = null;
    const send: SdkOptions['fetch'] = async (url, init = {}) => {
      try {
        if (init.body !== undefined && init.body !== null && typeof init.body !== 'string') throw new Refusal('WRONG_REQUEST', 'a body has to be text');
        answer = await out.send({ method: init.method ?? 'GET', url: String(url), headers: Object.fromEntries(new Headers(init.headers as Record<string, string>)), body: init.body ?? null, redirect: 'manual', signal: c.signal, maxBytes: c.maxBytes });
      } catch (e) { fault ??= e; throw new Error('not sent'); }
      // The client only learns that it is over. The answer itself could end up in one of its errors or logs.
      return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
    };
    try {
      const client = create({ apiToken: c.credential.secret, apiKey: null, apiEmail: null, userServiceKey: null, baseURL: base, maxRetries: 0, timeout: Math.max(1, c.timeoutMs ?? 30_000), fetch: send });
      const verb = r.method.toLowerCase() as keyof SdkClient;
      await client[verb](r.path, { ...(r.query ? { query: r.query } : {}), ...(r.body === undefined ? {} : { body: r.body }), ...(c.signal ? { signal: c.signal } : {}), maxRetries: 0 });
    } catch (e) { if (answer === null) throw fault ?? new Error('the client sent nothing', { cause: undefined }); void e; }
    if (fault !== null || answer === null) throw fault ?? new Error('the client sent nothing');
    return answer;
  },
  }, activation);
};
