/**
 * The contract of an optional Streamable HTTP channel. It is switched off, and
 * this file cannot listen: it turns one request object into one answer object.
 * A host would need a decision of its own before it connects this to a port.
 *
 * Only the 2026-07-28 revision is served. It has no protocol session, so there
 * is no session id that could be stolen or trusted by mistake.
 */
import type { Clock } from '../../../core/clock.ts';
import { digestJson } from '../../../core/digest.ts';
import { isPlainObject, type JsonObject } from '../../../core/json-schema.ts';
import { Refusal } from '../../../core/refusal.ts';
import type { TrustedSession } from '../server/contract.ts';
import type { Gateway } from '../server/gateway.ts';
import { within } from '../server/within.ts';
import { McpServer, MODERN_VERSIONS, RPC } from '../server/protocol.ts';

export interface HttpRequest { readonly method: string; readonly path: string; readonly headers: Readonly<Record<string, string | undefined>>; readonly body: Uint8Array; /** Aborted when the client goes away. */ readonly signal?: AbortSignal }
export interface HttpAnswer { readonly status: number; readonly headers: Readonly<Record<string, string>>; readonly body: string }
/** What a verifier reads from a token whose signature it has checked. */
export interface TokenClaims { readonly issuer: string; readonly audience: readonly string[]; readonly subject: string; /** Milliseconds since the epoch. */ readonly notBefore: number; readonly expiresAt: number; readonly scopes: readonly string[] }
export interface HttpConfig {
  /** `off` in every profile. `in-memory` is for tests. There is no third value. */
  readonly mode: 'off' | 'in-memory';
  /** The exact address of this resource, which a token must name as its audience. */
  readonly resource: string;
  readonly issuer: string;
  readonly origins: readonly string[];
  readonly hosts: readonly string[];
  readonly scope: string;
  readonly metadataUrl: string;
}
export interface HttpDeps {
  readonly clock: Clock;
  /** null for a token whose signature, form or revocation state is not good. */
  readonly verify: (token: string) => Promise<TokenClaims | null>;
  /** The connector session for a verified caller, or null. Asked on every request. */
  readonly session: (claims: TokenClaims) => TrustedSession | null;
  /** One gateway for each session, so that budgets are not shared. */
  readonly gateway: (session: TrustedSession, current: () => TrustedSession | null) => Gateway;
}
const MAX_BODY = 131_072, MAX_ACTIVE = 32, MAX_GATEWAYS = 64, VERIFY_MS = 5_000, HEADER_MISMATCH = -32020, META = 'io.modelcontextprotocol/';
const json = (status: number, body: JsonObject | null, headers: Record<string, string> = {}): HttpAnswer => ({ status, headers: { 'cache-control': 'no-store', ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : '' });
const rpc = (code: number, message: string, id?: unknown, data?: JsonObject): JsonObject => ({ jsonrpc: '2.0', ...(typeof id === 'string' || typeof id === 'number' ? { id } : {}), error: { code, message, ...(data ? { data } : {}) } });

/** `=?base64?…?=` carries names that are not plain ASCII. */
export function headerValue(raw: string): string | null {
  const m = /^=\?base64\?([A-Za-z0-9+/]*={0,2})\?=$/.exec(raw);
  if (!m) return /^[\x20-\x7e]*$/.test(raw) ? raw : null;
  try { return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(m[1]!, 'base64')); } catch { return null; }
}

export class HttpChannel {
  readonly #c: HttpConfig;
  readonly #d: HttpDeps;
  readonly #gateways = new Map<string, { gateway: Gateway; session: TrustedSession; claims: TokenClaims }>();
  #active = 0;
  constructor(config: HttpConfig, deps: HttpDeps) {
    const e: string[] = [];
    if (config.mode !== 'off' && config.mode !== 'in-memory') e.push('mode must be off or in-memory');
    for (const o of config.origins) if (!/^https:\/\/[a-z0-9.-]+(:\d+)?$/.test(o)) e.push('an origin must be one exact https origin');
    for (const [what, u] of [['resource', config.resource], ['issuer', config.issuer], ['metadataUrl', config.metadataUrl]] as const) if (!/^https:\/\/[^\s?#*]+$/.test(u)) e.push(`${what} must be one exact https address`);
    if (!config.hosts.length || config.hosts.some((h) => !/^[a-z0-9.-]+(:\d+)?$/.test(h))) e.push('hosts must be exact names');
    if (e.length) throw new Refusal('HTTP_CONFIG', e);
    this.#c = structuredClone(config); this.#d = deps;
  }
  get active(): number { return this.#active; }

  async handle(r: HttpRequest): Promise<HttpAnswer> {
    const c = this.#c;
    // Off looks like nothing is here.
    if (c.mode !== 'in-memory') return json(404, null);
    if (this.#active >= MAX_ACTIVE) return json(503, null, { 'retry-after': '1' });
    this.#active++;
    try { return await this.#answer(r); } catch { return json(500, rpc(RPC.internal, 'Internal error')); } finally { this.#active--; }
  }

  async #answer(r: HttpRequest): Promise<HttpAnswer> {
    const c = this.#c, h = Object.fromEntries(Object.entries(r.headers).map(([k, v]) => [k.toLowerCase(), v]));
    // A query could hold a token, so it is part of the path and matches nothing.
    if (r.path !== new URL(c.resource).pathname) return json(404, null);
    // Host and origin first: a web page must learn nothing, not even whether a token would do.
    if (!c.hosts.includes(h['host'] ?? '') || (h['origin'] !== undefined && !c.origins.includes(h['origin']))) return json(403, null);
    if (r.method !== 'POST') return json(405, null, { allow: 'POST' });

    const challenge = (extra = ''): Record<string, string> => ({ 'www-authenticate': `Bearer resource_metadata="${c.metadataUrl}", scope="${c.scope}"${extra}` });
    const token = /^Bearer ([A-Za-z0-9._~+/-]+=*)$/i.exec(h['authorization'] ?? '')?.[1];
    if (!token || token.length > 8_192) return json(401, null, challenge());
    const verify = (): Promise<TokenClaims | null> => within(this.#d.clock, VERIFY_MS, () => this.#d.verify(token)).catch(() => null);
    const claims = await verify(), now = this.#d.clock.now();
    if (!claims || claims.issuer !== c.issuer || !claims.audience.includes(c.resource) || !claims.subject || !(claims.notBefore <= now && now < claims.expiresAt)) return json(401, null, challenge(', error="invalid_token"'));
    if (!claims.scopes.includes(c.scope)) return json(403, null, challenge(', error="insufficient_scope"'));
    const session = this.#d.session(claims);
    // The session must be of the same person as the token, whoever supplies it.
    if (!session || session.subject !== claims.subject || session.expiresAt <= now) return json(401, null, challenge(', error="invalid_token"'));

    if (!/^application\/json\s*(;|$)/i.test(h['content-type'] ?? '')) return json(415, null);
    const accept = (h['accept'] ?? '').toLowerCase();
    if (!accept.includes('application/json') || !accept.includes('text/event-stream')) return json(406, null);
    if (r.body.length > MAX_BODY) return json(413, null);
    let m: unknown;
    try { m = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(r.body)); } catch { return json(400, rpc(RPC.parse, 'Unreadable message')); }
    if (!isPlainObject(m) || m['jsonrpc'] !== '2.0' || typeof m['method'] !== 'string') return json(400, rpc(RPC.invalid, 'Not a single JSON-RPC 2.0 request'));

    const id = m['id'], params = isPlainObject(m['params']) ? m['params'] : {}, meta = isPlainObject(params['_meta']) ? params['_meta'] : {}, asked = h['mcp-protocol-version'];
    const mismatch = (what: string): HttpAnswer => json(400, rpc(HEADER_MISMATCH, `Header mismatch: ${what}`, id));
    if (asked === undefined) return mismatch('MCP-Protocol-Version is missing');
    if (!(MODERN_VERSIONS as readonly string[]).includes(asked)) return json(400, rpc(RPC.version, 'Unsupported protocol version', id, { supported: MODERN_VERSIONS, requested: asked.replace(/[^\w.-]/g, '').slice(0, 32) }));
    if (headerValue(h['mcp-method'] ?? '') !== m['method']) return mismatch('Mcp-Method');
    if (m['method'] === 'tools/call' && (h['mcp-name'] === undefined || headerValue(h['mcp-name']) !== params['name'])) return mismatch('Mcp-Name');
    if (!('id' in m)) return json(202, null);
    if (meta[`${META}protocolVersion`] === undefined || !isPlainObject(meta[`${META}clientCapabilities`])) return json(400, rpc(RPC.params, `_meta needs ${META}protocolVersion and ${META}clientCapabilities`, id));
    if (meta[`${META}protocolVersion`] !== asked) return mismatch('MCP-Protocol-Version');

    const gateway = this.#gateway(session, claims);
    if (!gateway) return json(503, null, { 'retry-after': '60' });
    const out: JsonObject[] = [], server = new McpServer({ gateway, send: (x) => { out.push(x); }, listChanged: false });
    const gone = (): void => { server.close(); };
    if (r.signal?.aborted) gone(); else r.signal?.addEventListener('abort', gone, { once: true });
    try { await server.receive(m); } finally { r.signal?.removeEventListener('abort', gone); server.close(); }
    // The client left, so nobody reads this. 499 never travels.
    if (!out[0]) return json(499, null);
    // Access can end while the call runs, by time or by revocation.
    const after = await verify();
    if (!after || after.expiresAt <= this.#d.clock.now() || this.#d.session(after) !== session) return json(401, null, challenge(', error="invalid_token"'));
    const code = isPlainObject(out[0]['error']) ? out[0]['error']['code'] : null;
    return json(code === RPC.method ? 404 : code === RPC.invalid || code === RPC.version ? 400 : 200, out[0]);
  }

  /**
   * The token stays here. A gateway belongs to a session, so that a new token
   * brings no new budget. null when too many sessions are open: removing one
   * would reset its budget.
   */
  #gateway(session: TrustedSession, claims: TokenClaims): Gateway | null {
    const now = this.#d.clock.now(), key = digestJson(session);
    for (const [k, g] of this.#gateways) if (g.session.expiresAt <= now) this.#gateways.delete(k);
    const held = this.#gateways.get(key);
    if (held && held.session === session) {
      // A renewed token carries the session on. An older one that is still valid must not shorten it again.
      if (claims.expiresAt > held.claims.expiresAt || this.#d.session(held.claims) !== session) held.claims = claims;
      return held.gateway;
    }
    if (!held && this.#gateways.size >= MAX_GATEWAYS) return null;
    const open = { session, claims } as { gateway: Gateway; session: TrustedSession; claims: TokenClaims };
    open.gateway = this.#d.gateway(session, () => this.#d.session(open.claims));
    this.#gateways.set(key, open);
    return open.gateway;
  }
}
