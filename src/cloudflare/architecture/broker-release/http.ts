// The one way out. Both the official SDK and the fixed REST adapter go through
// `singleOrigin`, so a wrong host, a redirect or a second request stops here.
import type { WireResponse } from '../transport/index.ts';
import { digestJson } from '../../../core/digest.ts';
import { Refusal } from '../../../core/refusal.ts';
import { type Activation, isActivation } from './activation.ts';

export interface HttpRequest { readonly method: string; readonly url: string; readonly headers: Readonly<Record<string, string>>; readonly body: string | null; readonly redirect: 'manual'; readonly signal: AbortSignal | undefined; readonly maxBytes: number }
/** The host's own client. This repository has none. */
export interface HttpPort { send(request: HttpRequest): Promise<WireResponse> }

export const ORIGIN = 'https://api.cloudflare.com';
/** Where a client sends to that was made without an activation. The name can never exist (RFC 2606). */
export const NOWHERE = 'https://provider.invalid';
export const baseFor = (activation: Activation | null): string => `${isActivation(activation) ? ORIGIN : NOWHERE}/client/v4`;
/** What the provider needs. Everything else that a client adds says something about this machine. */
const HEADERS: readonly string[] = ['accept', 'authorization', 'content-type'];

export function checkUrl(given: string, base: string = `${ORIGIN}/client/v4`): string {
  let url: URL;
  try { url = new URL(given); } catch { throw new Refusal('WRONG_ORIGIN', 'not an address'); }
  // The text must already be what it means: no user, port, dots, fragment or other spelling of the host.
  if (url.origin !== new URL(base).origin || url.href !== given || url.username || url.password || url.hash || !url.pathname.startsWith('/client/v4/') || /%2e|%2f|%5c|\/\//i.test(url.pathname)) throw new Refusal('WRONG_ORIGIN', 'only the reviewed provider address may be called');
  return url.href;
}

/** What the operation was compiled to. */
export interface Compiled { readonly method: string; readonly url: string; readonly body: string | null }
const meaning = (body: string | null): string => { try { return digestJson(body === null ? null : [JSON.parse(body)]); } catch { return ''; } };

/** Passes on exactly one request: the one that the operation was compiled to, whatever client made it. */
export function singleOrigin(http: HttpPort, bearer: string, compiled: Compiled, base: string): HttpPort {
  let sent = false;
  return {
    async send(request) {
      const url = checkUrl(request.url, base), method = request.method.toUpperCase();
      if (sent) throw new Refusal('NESTED_RETRY', 'a client tried to send more than once');
      const given = Object.entries(request.headers).map(([k, v]) => [k.toLowerCase(), v] as const);
      const headers = Object.fromEntries(given.filter(([k]) => HEADERS.includes(k)));
      if (headers['authorization'] !== `Bearer ${bearer}` || given.some(([k]) => k.startsWith('x-auth-'))) throw new Refusal('WRONG_CREDENTIAL', 'the request has another credential than the one that was leased');
      if (compiled.body !== null && !/^application\/json(;\s*charset=utf-8)?$/i.test(headers['content-type'] ?? '')) throw new Refusal('WRONG_REQUEST', 'the body is JSON and has to be sent as that');
      // A client may lay out a body in its own way, so its meaning is compared, and the compiled text is sent.
      if (method !== compiled.method || url !== compiled.url || meaning(request.body) !== meaning(compiled.body)) throw new Refusal('WRONG_REQUEST', 'the client wrote another request than the operation');
      sent = true;
      const response = await http.send(Object.freeze({ method, url, headers, body: compiled.body, redirect: 'manual', signal: request.signal, maxBytes: request.maxBytes }));
      return { status: response.status, headers: response.headers, body: response.body };
    },
  };
}
