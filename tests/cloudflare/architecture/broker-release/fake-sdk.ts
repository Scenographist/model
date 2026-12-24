// Imitates what cloudflare 5.2.0 was seen to do (sdk-observed.v1.json): its
// defaults, its retries, its extra headers and what it puts into an error.
import type { SdkClient } from '../../../../src/cloudflare/architecture/broker-release/index.ts';

export interface Given { readonly apiToken?: string | null; readonly apiKey?: string | null; readonly apiEmail?: string | null; readonly baseURL?: string; readonly maxRetries?: number; readonly fetch: (url: string, init: any) => Promise<Response> }
/** `ambient` plays the environment of the process. */
export const fakeSdk = (ambient: Readonly<Record<string, string>> = {}, wrong: { retries?: number; twice?: boolean } = {}) => (given: Given): SdkClient => {
  const o = {
    apiToken: given.apiToken === undefined ? ambient['CLOUDFLARE_API_TOKEN'] ?? null : given.apiToken, apiKey: given.apiKey === undefined ? ambient['CLOUDFLARE_API_KEY'] ?? null : given.apiKey, apiEmail: given.apiEmail === undefined ? ambient['CLOUDFLARE_EMAIL'] ?? null : given.apiEmail,
    baseURL: given.baseURL === undefined ? ambient['CLOUDFLARE_BASE_URL'] ?? 'https://api.cloudflare.com/client/v4' : given.baseURL, retries: wrong.retries ?? given.maxRetries ?? 2,
  };
  const encode = (v: unknown): string => encodeURIComponent(String(v)).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  const call = (method: string) => async (path: string, options: any = {}): Promise<unknown> => {
    const url = new URL(/^https?:/.test(path) ? path : o.baseURL + path);
    if (options.query) url.search = Object.entries(options.query).map(([k, v]) => `${encode(k)}=${encode(v)}`).join('&');
    const auth: Record<string, string> = o.apiEmail && o.apiKey ? { 'x-auth-email': o.apiEmail, 'x-auth-key': o.apiKey } : { authorization: `Bearer ${o.apiToken}` };
    const init = { method, headers: { accept: 'application/json', 'api-version': '2026-12-24', 'user-agent': 'Cloudflare/JS 5.2.0', 'x-stainless-os': 'Linux', ...auth, ...(options.body === undefined ? {} : { 'content-type': 'application/json' }) }, body: options.body === undefined ? undefined : JSON.stringify(options.body, null, 2), signal: options.signal };
    for (let left = wrong.retries ?? options.maxRetries ?? o.retries; ; left--) {
      let r: Response;
      try { r = await given.fetch(url.href, init); if (wrong.twice) r = await given.fetch(url.href, init); } catch (cause) { if (left > 0) continue; throw Object.assign(new Error('Connection error.'), { cause }); }
      if (r.ok) return r.json();
      if (left > 0 && ([408, 409, 429].includes(r.status) || r.status >= 500)) continue;
      const body = await r.text();
      throw Object.assign(new Error(`${r.status} ${body}`), { status: r.status, headers: Object.fromEntries(r.headers), request: init });
    }
  };
  return { get: call('get'), post: call('post'), put: call('put'), patch: call('patch'), delete: call('delete') } as SdkClient;
};
