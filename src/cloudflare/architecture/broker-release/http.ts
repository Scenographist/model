// The one way out. Both the official SDK and the fixed REST adapter go through
// `singleOrigin`, so a wrong host, a redirect or a second request stops here.
import type { WireResponse } from '../transport/index.ts';
import { Refusal } from '../../../core/refusal.ts';

export interface HttpRequest { readonly method: string; readonly url: string; readonly headers: Readonly<Record<string, string>>; readonly body: string | null; readonly redirect: 'manual'; readonly signal: AbortSignal | undefined; readonly maxBytes: number }
/** The host's own client. This repository has none. */
export interface HttpPort { send(request: HttpRequest): Promise<WireResponse> }

export const ORIGIN = 'https://api.cloudflare.com';
export const BASE = `${ORIGIN}/client/v4`;
/** What the provider needs. Everything else that a client adds says something about this machine. */
const HEADERS: readonly string[] = ['accept', 'authorization', 'content-type'];
const METHODS: readonly string[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];

export function checkUrl(given: string): string {
  let url: URL;
  try { url = new URL(given); } catch { throw new Refusal('WRONG_ORIGIN', 'not an address'); }
  // The text must already be what it means: no user, port, dots, fragment or other spelling of the host.
  if (url.origin !== ORIGIN || url.href !== given || url.username || url.password || url.hash || !url.pathname.startsWith('/client/v4/') || /%2e|%2f|%5c|\/\//i.test(url.pathname)) throw new Refusal('WRONG_ORIGIN', 'only the reviewed provider address may be called');
  return url.href;
}

/** Passes on exactly one request. The one that the operation was compiled to, whatever client made it. */
export function singleOrigin(http: HttpPort, bearer: string): HttpPort {
  let sent = false;
  return {
    async send(request) {
      const url = checkUrl(request.url), method = request.method.toUpperCase();
      if (sent) throw new Refusal('NESTED_RETRY', 'a client tried to send more than once');
      if (!METHODS.includes(method)) throw new Refusal('WRONG_REQUEST', 'not a reviewed method');
      const given = Object.entries(request.headers).map(([k, v]) => [k.toLowerCase(), v] as const);
      const headers = Object.fromEntries(given.filter(([k]) => HEADERS.includes(k)));
      if (headers['authorization'] !== `Bearer ${bearer}` || given.some(([k]) => k.startsWith('x-auth-'))) throw new Refusal('WRONG_CREDENTIAL', 'the request has another credential than the one that was leased');
      sent = true;
      const response = await http.send(Object.freeze({ method, url, headers, body: request.body, redirect: 'manual', signal: request.signal, maxBytes: request.maxBytes }));
      return { status: response.status, headers: response.headers, body: response.body };
    },
  };
}
