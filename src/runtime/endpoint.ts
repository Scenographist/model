// The only places a model runtime may live. This is narrower than the product's
// endpointProblem(): the text must already be in literal form, so spellings a
// URL parser would normalise to loopback (127.1, 0x7f.1) are refused too.
import { Refusal } from '../core/refusal.ts';

export type Endpoint =
  | { readonly kind: 'inproc'; readonly name: string }
  /** A private socket of a process that the supervisor starts. Its real path is new every time and is never written down. */
  | { readonly kind: 'owned'; readonly name: string }
  | { readonly kind: 'unix'; readonly path: string }
  | { readonly kind: 'loopback'; readonly host: '127.0.0.1' | '::1'; readonly port: number };

const refuse = (why: string): Refusal => new Refusal('ENDPOINT_REFUSED', why);

export function parseEndpoint(text: unknown): Endpoint {
  if (typeof text !== 'string' || text.length > 256) throw refuse('an endpoint must be a short string');
  const inproc = /^inproc:([A-Za-z0-9_-][A-Za-z0-9._-]{0,63})$/.exec(text);
  if (inproc) return { kind: 'inproc', name: inproc[1] as string };
  const owned = /^owned:([a-z0-9][a-z0-9-]{0,63})$/.exec(text);
  if (owned) return { kind: 'owned', name: owned[1] as string };
  if (text.startsWith('unix:')) {
    const path = text.slice('unix:'.length);
    // 107 bytes is the longest socket path Linux can bind.
    const plain = path.length <= 107 && path.startsWith('/') && path.slice(1).split('/').every((s) => /^(?!\.{1,2}$)[A-Za-z0-9._-]+$/.test(s));
    if (!plain) throw refuse('a Unix socket path must be absolute and plain');
    return { kind: 'unix', path };
  }
  const http = /^http:\/\/(127\.0\.0\.1|\[::1\]):([1-9]\d{0,4})$/.exec(text);
  const port = Number(http?.[2]);
  if (!http || port > 65535) throw refuse('an endpoint must be inproc:<name>, owned:<name>, unix:/<path>, http://127.0.0.1:<port> or http://[::1]:<port>');
  return { kind: 'loopback', host: http[1] === '127.0.0.1' ? '127.0.0.1' : '::1', port };
}
