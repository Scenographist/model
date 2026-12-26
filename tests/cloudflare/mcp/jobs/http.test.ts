import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ManualClock } from '../../../../src/core/clock.ts';
import { headerValue, HttpChannel, type HttpAnswer, type HttpConfig, type HttpRequest, type TokenClaims } from '../../../../src/cloudflare/mcp/jobs/http.ts';
import type { TrustedSession } from '../../../../src/cloudflare/mcp/server/contract.ts';
import { FixtureAudit, FixtureBroker, FixturePolicy, FIXTURE_OPERATIONS, FixtureSession, PROFILES, TARGETS } from '../../../../src/cloudflare/mcp/server/fixtures.ts';
import { Gateway } from '../../../../src/cloudflare/mcp/server/gateway.ts';
import { compileRegistry } from '../../../../src/cloudflare/mcp/server/registry.ts';

type Any = Record<string, any>;
const M = 'io.modelcontextprotocol/', TOKEN = 'synthetic.stage.bearer';
const config: HttpConfig = { mode: 'in-memory', resource: 'https://connector.example/mcp', issuer: 'https://issuer.example', origins: ['https://console.example'], hosts: ['connector.example'], scope: 'connector:read', metadataUrl: 'https://connector.example/.well-known/oauth-protected-resource' };

function setup(claim: Partial<TokenClaims> = {}, conf: Partial<HttpConfig> = {}) {
  const clock = new ManualClock(), session = new FixtureSession(PROFILES['fixture-stage']!, clock), policy = new FixturePolicy(PROFILES['fixture-stage']!.offered), broker = new FixtureBroker(), audit = new FixtureAudit(), registry = compileRegistry(FIXTURE_OPERATIONS);
  const claims: TokenClaims = { issuer: config.issuer, audience: [config.resource], subject: 'agent-stage', notBefore: clock.now(), expiresAt: clock.now() + 3_600_000, scopes: ['connector:read'], ...claim };
  const token = { good: true, hang: false }, seen = { verified: 0, gateways: 0, ids: 0 };
  const channel = new HttpChannel({ ...config, ...conf }, {
    clock, verify: async (t) => { seen.verified++; if (token.hang) return new Promise(() => {}); return token.good && t.startsWith(TOKEN) ? claims : null; }, session: () => session.value,
    gateway: (_s: TrustedSession, current) => { seen.gateways++; return new Gateway({ registry, session: { current }, policy, broker, audit, clock, newId: () => String(seen.ids++).padStart(32, '0') }); },
  });
  const request = (method: string, params: object = {}, o: { headers?: Record<string, string | undefined>; body?: string; http?: string; path?: string; signal?: AbortSignal } = {}): HttpRequest => {
    const name = (params as Any)['name'];
    return {
      method: o.http ?? 'POST', path: o.path ?? '/mcp', ...(o.signal ? { signal: o.signal } : {}),
      headers: { Host: 'connector.example', Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2026-07-28', 'Mcp-Method': method, ...(name ? { 'Mcp-Name': name } : {}), ...o.headers },
      body: Buffer.from(o.body ?? JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: { ...params, _meta: { [`${M}protocolVersion`]: '2026-07-28', [`${M}clientCapabilities`]: {} } } })),
    };
  };
  const call = { name: 'inventory_list', arguments: { v: 1, requestId: '00000000-0000-4000-8000-000000000001', target: TARGETS.stage, kind: 'all' } };
  return { token, clock, session, policy, broker, audit, channel, request, call, seen, claims };
}
const body = (a: HttpAnswer): Any => JSON.parse(a.body) as Any;

test('switched off, it looks like nothing is there', async () => {
  const s = setup({}, { mode: 'off' });
  assert.deepEqual(await s.channel.handle(s.request('tools/list')), { status: 404, headers: { 'cache-control': 'no-store' }, body: '' });
  assert.equal(s.seen.verified, 0);
});

test('a verified caller gets the same answers as over standard input', async () => {
  const s = setup(), list = await s.channel.handle(s.request('tools/list'));
  assert.equal(list.status, 200);
  assert.equal(body(list)['result'].tools.length, 4);
  const r = await s.channel.handle(s.request('tools/call', s.call));
  assert.equal(body(r)['result'].structuredContent.status, 'ok');
  assert.deepEqual(body(await s.channel.handle(s.request('server/discover')))['result'].capabilities, { tools: {} }, 'no list changes without a stream');
  assert.equal(s.seen.gateways, 1, 'one budget for one session');
  assert.ok(!JSON.stringify([s.broker.calls, [...s.audit.decisions.values()], list, r]).includes(TOKEN), 'the token goes nowhere');
});

test('issuer, audience, subject, times and scope must all fit', async () => {
  const at = new ManualClock().now();
  for (const claim of [{ issuer: 'https://other.example' }, { issuer: `${config.issuer}/` }, { audience: ['https://connector.example'] }, { audience: ['https://api.example/mcp'] }, { audience: [] }, { expiresAt: at }, { notBefore: at + 1 }, { subject: '' }, { subject: 'agent-gallery' }]) {
    const s = setup(claim), r = await s.channel.handle(s.request('tools/call', s.call));
    assert.equal(r.status, 401, JSON.stringify(claim));
    assert.match(r.headers['www-authenticate']!, /resource_metadata=/);
    assert.equal(r.body, '');
    assert.equal(s.broker.calls.length, 0);
  }
  const s = setup({ scopes: ['scene:read'] }), r = await s.channel.handle(s.request('tools/list'));
  assert.deepEqual([r.status, r.headers['www-authenticate']!.includes('insufficient_scope')], [403, true]);
});

test('a missing, foreign or misplaced token is refused', async () => {
  const s = setup();
  for (const authorization of [undefined, '', 'Bearer', 'Basic abc', 'Bearer other', `Bearer ${TOKEN} x`, `Bearer ${'a'.repeat(9_000)}`]) assert.equal((await s.channel.handle(s.request('tools/list', {}, { headers: { Authorization: authorization } }))).status, 401);
  assert.equal((await s.channel.handle(s.request('tools/list', {}, { headers: { Authorization: undefined }, path: `/mcp?access_token=${TOKEN}` }))).status, 404);
});

test('a page on another site learns nothing, not even whether a token is good', async () => {
  const s = setup();
  for (const headers of [{ Origin: 'https://evil.example' }, { Origin: 'null' }, { Origin: 'https://console.example.evil.example' }, { Origin: '' }, { Host: '127.0.0.1' }, { Host: undefined }]) assert.equal((await s.channel.handle(s.request('tools/list', {}, { headers }))).status, 403);
  assert.equal(s.seen.verified, 0);
  assert.equal((await s.channel.handle(s.request('tools/list', {}, { headers: { Origin: 'https://console.example' } }))).status, 200);
});

test('the headers must say what the body says', async () => {
  const s = setup(), code = async (headers: Record<string, string | undefined>): Promise<unknown[]> => { const r = await s.channel.handle(s.request('tools/call', s.call, { headers })); return [r.status, body(r)['error'].code]; };
  assert.deepEqual(await code({ 'MCP-Protocol-Version': undefined }), [400, -32020]);
  assert.deepEqual(await code({ 'MCP-Protocol-Version': '2025-11-25' }), [400, -32022]);
  assert.deepEqual(await code({ 'Mcp-Method': 'tools/list' }), [400, -32020]);
  assert.deepEqual(await code({ 'Mcp-Name': 'worker_inspect' }), [400, -32020]);
  assert.deepEqual(await code({ 'Mcp-Name': undefined }), [400, -32020]);
  assert.equal(s.broker.calls.length, 0);
  assert.equal((await s.channel.handle(s.request('tools/call', s.call, { headers: { 'Mcp-Name': `=?base64?${Buffer.from('inventory_list').toString('base64')}?=` } }))).status, 200);
  assert.deepEqual([headerValue('=?base64?/w==?='), headerValue('é'), headerValue('plain')], [null, null, 'plain']);
});

test('an older or malformed opening is refused with the supported versions', async () => {
  const s = setup(), raw = async (text: string, headers: Record<string, string> = {}): Promise<HttpAnswer> => s.channel.handle(s.request('initialize', {}, { body: text, headers }));
  assert.deepEqual(body(await raw(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }), { 'MCP-Protocol-Version': '2025-11-25' }))['error'].data.supported, ['2026-07-28']);
  assert.equal((await raw(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }))).status, 400);
  for (const text of ['{', '[]', '1', '{"jsonrpc":"2.0"}']) assert.equal((await raw(text)).status, 400);
  assert.equal((await raw('x'.repeat(131_073))).status, 413);
  assert.equal((await raw('{}', { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await raw('{}', { Accept: 'application/json' })).status, 406);
  assert.equal((await s.channel.handle(s.request('tools/list', {}, { http: 'GET' }))).status, 405);
  assert.equal((await s.channel.handle(s.request('subscriptions/listen', { notifications: {} }))).status, 404);
  assert.equal((await s.channel.handle(s.request('notifications/cancelled', {}, { body: '{"jsonrpc":"2.0","method":"notifications/cancelled"}' }))).status, 202);
});

test('access that ends during a call withholds the result', async () => {
  for (const end of [(s: ReturnType<typeof setup>) => { s.session.value = null; }, (s: ReturnType<typeof setup>) => { s.clock.advance(3_600_000); }]) {
    const s = setup();
    s.broker.override = async (e, t, sig) => { s.broker.override = null; const r = await s.broker.call(e, t, sig); end(s); return r; };
    const r = await s.channel.handle(s.request('tools/call', s.call));
    assert.deepEqual([r.status, r.body], [401, '']);
    assert.equal((await s.channel.handle(s.request('tools/call', s.call))).status, 401);
  }
});

test('a client that goes away stops its call, and calls at once are bounded', async () => {
  const s = setup(), gone = new AbortController();
  let signal: AbortSignal | undefined;
  s.broker.override = (_e, _s, sig) => { signal = sig; return new Promise(() => {}); };
  const first = s.channel.handle(s.request('tools/call', s.call, { signal: gone.signal }));
  await new Promise((r) => setImmediate(r));
  gone.abort();
  assert.equal((await first).status, 499);
  assert.equal(signal?.aborted, true);
  const t = setup(), many = Array.from({ length: 33 }, () => { t.policy.override = () => new Promise(() => {}); return t.channel.handle(t.request('tools/call', t.call)); });
  assert.equal((await many[32]!).status, 503);
  // The calls have to set their timers first.
  for (let i = 0; i < 5; i++) { await new Promise((r) => setImmediate(r)); t.clock.advance(30_000); }
  await Promise.all(many);
  assert.equal(t.channel.active, 0);
});

test('a loose configuration does not start', () => {
  for (const bad of [{ mode: 'on' as never }, { origins: ['*'] }, { origins: ['http://console.example'] }, { hosts: [] }, { hosts: ['*'] }, { resource: 'https://connector.example/mcp?x' }, { issuer: 'http://issuer.example' }]) assert.throws(() => setup({}, bad), /HTTP_CONFIG/);
});

test('a token that is revoked during a call loses the result', async () => {
  const s = setup();
  s.broker.override = async (e, t, sig) => { s.broker.override = null; const r = await s.broker.call(e, t, sig); s.token.good = false; return r; };
  assert.equal((await s.channel.handle(s.request('tools/call', s.call))).status, 401);
});

test('a hung verifier does not use up the channel', async () => {
  const s = setup();
  s.token.hang = true;
  const all = Array.from({ length: 32 }, () => s.channel.handle(s.request('tools/list')));
  await new Promise((r) => setImmediate(r));
  s.clock.advance(5_000);
  assert.ok((await Promise.all(all)).every((r) => r.status === 401));
  assert.equal(s.channel.active, 0);
});

test('a new token brings no new budget', async () => {
  const s = setup();
  let ok = 0;
  for (let i = 0; i < 130; i++) {
    const r = await s.channel.handle(s.request('tools/call', { ...s.call, arguments: { ...s.call.arguments, requestId: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}` } }, { headers: { Authorization: `Bearer ${TOKEN}.${i % 2}` } }));
    if (body(r)['result'].structuredContent.status === 'ok') ok++;
  }
  assert.equal(ok, 120);
  assert.equal(s.seen.gateways, 1);
});

test('too many sessions are refused, and none loses its budget', async () => {
  const s = setup();
  for (let i = 0; i < 64; i++) { s.session.value = { ...s.session.value!, policyRevision: `r${i}` }; assert.equal((await s.channel.handle(s.request('tools/list'))).status, 200); }
  s.session.value = { ...s.session.value!, policyRevision: 'one more' };
  assert.equal((await s.channel.handle(s.request('tools/list'))).status, 503);
  assert.equal(s.seen.gateways, 64);
});

test('the version in the body must equal the header, and a message must be JSON-RPC', async () => {
  const s = setup(), send = (o: object): Promise<HttpAnswer> => s.channel.handle(s.request('tools/list', {}, { body: JSON.stringify(o) }));
  assert.equal(body(await send({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: { _meta: { [`${M}protocolVersion`]: '2025-11-25', [`${M}clientCapabilities`]: {} } } }))['error'].code, -32020);
  assert.equal((await send({ method: 'tools/list' })).status, 400);
});

test('a renewed token carries the session on, and an older or withdrawn one does not end it', async () => {
  const clock = new ManualClock(), session = new FixtureSession(PROFILES['fixture-stage']!, clock), start = clock.now(), registry = compileRegistry(FIXTURE_OPERATIONS), withdrawn = new Set<number>();
  // As a real one does, this port knows nothing for claims that have ended.
  const live = (c: TokenClaims): TrustedSession | null => (c.expiresAt > clock.now() && !withdrawn.has(c.expiresAt) ? session.value : null);
  let gateways = 0;
  const channel = new HttpChannel(config, {
    clock, session: live,
    verify: async (t) => { const expiresAt = start + Number(t.split('.').at(-1)) * 1000; return withdrawn.has(expiresAt) ? null : { issuer: config.issuer, audience: [config.resource], subject: 'agent-stage', notBefore: start, expiresAt, scopes: ['connector:read'] }; },
    gateway: (_s, current) => { gateways++; let n = 0; return new Gateway({ registry, session: { current }, policy: new FixturePolicy(PROFILES['fixture-stage']!.offered), broker: new FixtureBroker(), audit: new FixtureAudit(), clock, newId: () => String(n++).padStart(32, '0') }); },
  });
  const s = setup(), ask = async (seconds: number): Promise<string> => { const r = await channel.handle(s.request('tools/call', s.call, { headers: { Authorization: `Bearer ${TOKEN}.${seconds}` } })); return r.status === 200 ? body(r)['result']?.structuredContent.status ?? body(r)['error'].message : String(r.status); };
  assert.equal(await ask(60), 'ok');
  clock.advance(50_000);
  assert.deepEqual([await ask(120), await ask(60)], ['ok', 'ok'], 'both are valid, and the older one is used last');
  clock.advance(11_000);
  assert.deepEqual([await ask(60), await ask(120)], ['401', 'ok']);
  // The longest one is withdrawn while a shorter one is still good.
  assert.equal(await ask(300), 'ok');
  withdrawn.add(start + 300_000);
  assert.deepEqual([await ask(300), await ask(120)], ['401', 'ok']);
  clock.advance(60_000);
  assert.deepEqual([await ask(120), gateways], ['401', 1], 'and all of them share one budget');
});
