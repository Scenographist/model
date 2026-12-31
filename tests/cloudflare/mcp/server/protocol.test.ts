import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import type { JsonObject } from '../../../../src/core/json-schema.ts';
import { TARGETS, fixtureWorld } from '../../../../src/cloudflare/mcp/server/fixtures.ts';
import { LineReader, frame, type Frame } from '../../../../src/cloudflare/mcp/server/framing.ts';
import { parseLaunch, serve } from '../../../../src/cloudflare/mcp/server/launch.ts';
import { McpServer } from '../../../../src/cloudflare/mcp/server/protocol.ts';

type Any = Record<string, any>;
const M = 'io.modelcontextprotocol/', meta = { [`${M}protocolVersion`]: '2026-07-28', [`${M}clientCapabilities`]: {} };
const args = (n: number, o: object = {}): object => ({ v: 1, requestId: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, target: TARGETS.stage, kind: 'all', ...o });
const init = (version = '2025-11-25', id: number | string = 'i'): JsonObject => ({ jsonrpc: '2.0', id, method: 'initialize', params: { protocolVersion: version, capabilities: {}, clientInfo: { name: 'test', version: '1' } } });
const tick = async (): Promise<void> => { for (let i = 0; i < 30; i++) await Promise.resolve(); };

function setup(o: Parameters<typeof fixtureWorld>[0] = {}, pageSize?: number, listChanged = true) {
  const w = fixtureWorld(o), sent: Any[] = [], server = new McpServer({ gateway: w.gateway, send: (m) => sent.push(m as Any), listChanged, ...(pageSize ? { pageSize } : {}) });
  const ask = async (m: unknown): Promise<Any | undefined> => { const from = sent.length; await server.receive(m); return sent[from]; };
  const modern = (id: number | string, method: string, params: object = {}): Promise<Any | undefined> => ask({ jsonrpc: '2.0', id, method, params: { ...params, _meta: meta } });
  const legacy = async (): Promise<void> => { await ask(init()); await ask({ jsonrpc: '2.0', method: 'notifications/initialized' }); };
  return { ...w, server, sent, ask, modern, legacy };
}

test('an older client opens with initialize and gets a version it can check', async () => {
  for (const [asked, given] of [['2025-11-25', '2025-11-25'], ['2025-06-18', '2025-06-18'], ['2024-11-05', '2025-11-25'], ['2099-01-01', '2025-11-25']]) {
    const s = setup(), r = await s.ask(init(asked));
    assert.equal(r?.['result'].protocolVersion, given);
    assert.deepEqual(r?.['result'].capabilities, { tools: { listChanged: true } });
  }
  const s = setup();
  assert.equal((await s.ask({ jsonrpc: '2.0', id: 1, method: 'tools/list' }))?.['error'].code, -32602, 'nothing works before a version is known');
  assert.equal((await s.ask({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }))?.['error'].code, -32602);
  await s.legacy();
  assert.equal((await s.ask(init()))?.['error'].code, -32600);
  assert.deepEqual((await s.ask({ jsonrpc: '2.0', id: 2, method: 'ping' }))?.['result'], {});
  assert.equal((await s.ask({ jsonrpc: '2.0', id: 3, method: 'resources/list' }))?.['error'].code, -32601);
});

test('a 2026-07-28 client states its version on each request and needs no opening', async () => {
  const s = setup(), d = (await s.modern('d', 'server/discover'))?.['result'];
  assert.deepEqual([d.resultType, d.supportedVersions, d.ttlMs, d.cacheScope], ['complete', ['2026-07-28'], 0, 'private']);
  const l = (await s.modern(1, 'tools/list'))?.['result'];
  assert.equal(l.resultType, 'complete');
  assert.equal(l._meta[`${M}serverInfo`].name, 'scenographist-cloudflare');
  assert.deepEqual((await s.ask({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: { _meta: { ...meta, [`${M}protocolVersion`]: '1900-01-01' } } }))?.['error'], { code: -32022, message: 'Unsupported protocol version', data: { supported: ['2026-07-28'], requested: '1900-01-01' } });
  assert.equal((await s.ask({ jsonrpc: '2.0', id: 3, method: 'tools/list', params: { _meta: { [`${M}protocolVersion`]: '2026-07-28' } } }))?.['error'].code, -32602);
  assert.equal((await s.ask({ jsonrpc: '2.0', id: 4, method: 'server/discover' }))?.['error'].code, -32602);
  assert.equal((await s.modern(5, 'ping'))?.['error'].code, -32601, 'removed in this revision');
  // One request does not set up the next.
  assert.equal((await s.ask({ jsonrpc: '2.0', id: 6, method: 'tools/list' }))?.['error'].code, -32602);
});

test('both eras list the same tools and give the same result', async () => {
  const a = setup(), b = setup();
  await b.legacy();
  const la = (await a.modern(1, 'tools/list'))?.['result'].tools, lb = (await b.ask({ jsonrpc: '2.0', id: 1, method: 'tools/list' }))?.['result'].tools;
  assert.deepEqual(la, lb);
  assert.deepEqual(la.map((t: Any) => t['name']), ['change_plan', 'inventory_list', 'logs_summary', 'worker_inspect']);
  const p = { name: 'inventory_list', arguments: args(1) };
  const ra = (await a.modern(2, 'tools/call', p))?.['result'], rb = (await b.ask({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: p }))?.['result'];
  assert.deepEqual(ra.structuredContent, rb.structuredContent);
  assert.equal(rb.resultType, undefined);
  assert.deepEqual(JSON.parse(ra.content[0].text), ra.structuredContent);
  assert.equal(ra.isError, false);
});

test('refusals are tool results, and hidden names answer like unknown ones', async () => {
  const s = setup();
  const denied = (await s.modern(1, 'tools/call', { name: 'inventory_list', arguments: args(1, { target: TARGETS.gallery }) }))?.['result'];
  assert.deepEqual([denied.isError, denied.structuredContent.status], [true, 'denied']);
  const hidden = (await s.modern(2, 'tools/call', { name: 'preview_toggle', arguments: args(2) }))?.['error'], unknown = (await s.modern(3, 'tools/call', { name: 'rm -rf', arguments: args(2) }))?.['error'];
  assert.deepEqual([hidden.code, hidden.message, hidden.data.code], [-32602, 'Unknown tool', 'DENIED']);
  assert.deepEqual({ ...unknown, data: { ...unknown.data, auditId: 0 } }, { ...hidden, data: { ...hidden.data, auditId: 0 } });
  for (const params of [{}, { name: 1 }]) assert.equal((await s.modern(4, 'tools/call', params))?.['error'].code, -32602);
  for (const bad of [[], 'x', 7, null]) {
    const held = s.audit.decisions.size, r = (await s.modern(5, 'tools/call', { name: 'inventory_list', arguments: bad }))?.['result'];
    assert.deepEqual([r.isError, r.structuredContent.error.code, r.structuredContent.requestId, s.audit.decisions.size > held], [true, 'INVALID', '00000000-0000-4000-8000-000000000000', true], 'recorded like any other refusal');
  }
});

test('pages of tools use a cursor that dies with the list', async () => {
  const s = setup({}, 3), one = (await s.modern(1, 'tools/list'))?.['result'];
  assert.equal(one.tools.length, 3);
  const two = (await s.modern(2, 'tools/list', { cursor: one.nextCursor }))?.['result'];
  assert.deepEqual([two.tools.length, two.nextCursor], [1, undefined]);
  s.policy.set(['inventory.list', 'worker.inspect', 'change.plan', 'preview.toggle']);
  for (const cursor of [one.nextCursor, 'lst_0', '', 3]) assert.equal((await s.modern(3, 'tools/list', { cursor }))?.['error'].code, -32602);
});

test('a cancelled request gets no answer, and late or unknown cancels are ignored', async () => {
  const s = setup();
  let signal: AbortSignal | undefined;
  s.broker.override = (_e, _s, sig) => { signal = sig; return new Promise(() => {}); };
  const call = s.modern(7, 'tools/call', { name: 'inventory_list', arguments: args(1) });
  await tick();
  assert.equal(s.server.inFlight, 1);
  await s.ask({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: '7' } });
  assert.equal(signal?.aborted, false, 'the text "7" is another id');
  await s.ask({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 7 } });
  await call;
  assert.equal(signal?.aborted, true);
  assert.equal(s.sent.length, 0);
  assert.equal([...s.audit.outcomes.values()][0]?.status, 'unavailable', 'the record is still closed');
  for (const params of [{ requestId: 7 }, { requestId: 99 }, {}, undefined]) assert.equal(await s.ask({ jsonrpc: '2.0', method: 'notifications/cancelled', ...(params ? { params } : {}) }), undefined);
  s.broker.override = null;
  assert.equal((await s.modern(7, 'tools/call', { name: 'inventory_list', arguments: args(2) }))?.['result'].isError, false);
});

test('an id in use is refused without touching the first request', async () => {
  const s = setup();
  let release!: () => void;
  s.broker.override = (e, sess, sig) => new Promise((r) => { release = () => { s.broker.override = null; r(s.broker.call(e, sess, sig)); }; });
  const first = s.modern(1, 'tools/call', { name: 'inventory_list', arguments: args(1) });
  await tick();
  const second = await s.modern(1, 'tools/list');
  assert.deepEqual([second?.['error'].code, 'id' in second!], [-32600, false]);
  release();
  await first;
  assert.equal(s.sent.filter((m) => m['id'] === 1).length, 1);
});

test('malformed messages are answered safely', async () => {
  const s = setup();
  for (const m of [null, 1, [], [init()], { id: 1 }, { jsonrpc: '1.0', id: 1, method: 'ping' }]) { const r = await s.ask(m); assert.equal(r?.['error'].code, -32600); assert.ok(!('id' in r!)); }
  for (const id of [null, 1.5, {}, true, 'x'.repeat(300)]) assert.equal((await s.ask({ jsonrpc: '2.0', id, method: 'ping' }))?.['error'].code, -32600);
  assert.equal(await s.ask({ jsonrpc: '2.0', id: 1, result: {} }), undefined);
  assert.equal(await s.ask({ jsonrpc: '2.0', method: 'whatever' }), undefined);
  assert.equal((await s.ask({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: [] }))?.['error'].code, -32602);
});

test('list changes reach only those who asked, and only when the list differs', async () => {
  const s = setup();
  await s.modern('a', 'subscriptions/listen', { notifications: { toolsListChanged: true } });
  await s.modern('b', 'subscriptions/listen', { notifications: { resourcesListChanged: true } });
  assert.deepEqual(s.sent.map((m) => [m['method'], m['params']._meta[`${M}subscriptionId`], m['params'].notifications]), [['notifications/subscriptions/acknowledged', 'a', { toolsListChanged: true }], ['notifications/subscriptions/acknowledged', 'b', {}]]);
  s.sent.length = 0;
  s.policy.set(s.policy.offered);
  assert.equal(s.sent.length, 0);
  s.policy.set(['inventory.list']);
  assert.deepEqual(s.sent.map((m) => [m['method'], m['params']._meta[`${M}subscriptionId`]]), [['notifications/tools/list_changed', 'a']]);
  await s.ask({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 'a' } });
  s.policy.set([]);
  assert.equal(s.sent.length, 1);
  s.server.close();
  assert.deepEqual(s.sent.slice(1).map((m) => [m['id'], m['result'].resultType]), [['b', 'complete']]);
  const ended = setup();
  await ended.modern('a', 'subscriptions/listen', { notifications: { toolsListChanged: true } });
  ended.sent.length = 0;
  ended.session.value = null;
  assert.equal(ended.sent[0]!['method'], 'notifications/tools/list_changed', 'a revoked session has no tools');
  const old = setup();
  await old.legacy();
  old.sent.length = 0;
  old.policy.set([]);
  assert.deepEqual(old.sent, [{ jsonrpc: '2.0', method: 'notifications/tools/list_changed' }]);
});

test('a single-response channel refreshes discovery without sending change notifications', async () => {
  const s = setup({}, undefined, false);
  assert.deepEqual((await s.ask(init()))?.['result'].capabilities, { tools: {} });
  await s.ask({ jsonrpc: '2.0', method: 'notifications/initialized' });
  assert.equal((await s.modern('listen', 'subscriptions/listen', { notifications: { toolsListChanged: true } }))?.['error'].code, -32601);
  s.sent.length = 0;
  s.policy.set(['inventory.list']);
  assert.deepEqual(s.sent, []);
  const refreshed = await s.ask({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert.deepEqual(refreshed?.['result'].tools.map((tool: Any) => tool['name']), ['inventory_list']);
});

test('framing holds a bounded amount and survives any split', () => {
  const text = frame({ a: 'é漢\n' }) + '\r\n' + frame({ b: 2 }), all = Buffer.from(text);
  for (let cut = 0; cut <= all.length; cut++) {
    const r = new LineReader(), out: Frame[] = [...r.push(all.subarray(0, cut)), ...r.push(all.subarray(cut))];
    assert.deepEqual(out, [{ ok: true, message: { a: 'é漢\n' } }, { ok: true, message: { b: 2 } }]);
  }
  const r = new LineReader(10);
  assert.deepEqual(r.push(Buffer.from('x'.repeat(1_000))), [{ ok: false, problem: 'too-long' }]);
  assert.equal(r.held, 0);
  assert.deepEqual(r.push(Buffer.from('yy\n{"a":1}\n')), [{ ok: true, message: { a: 1 } }]);
  assert.deepEqual(r.push(Buffer.from([0xff, 0x0a, 0x7b, 0x0a])).map((f) => !f.ok && f.problem), ['not-utf8', 'not-json']);
  r.push(Buffer.from('{"cut'));
  assert.equal(r.end(), true);
});

test('the launcher takes one known profile and no provider credential', () => {
  assert.equal(parseLaunch(['--profile', 'fixture-stage'], { PATH: '/bin' }), 'fixture-stage');
  for (const a of [[], ['--profile'], ['--profile', 'fixture-stage', '--allow-all'], ['--profile', 'production'], ['--profile', '__proto__']]) assert.throws(() => parseLaunch(a, {}));
  const value = 'never-shown';
  for (const k of ['CLOUDFLARE_API_TOKEN', 'CF_API_KEY', 'CLOUDFLARE_ACCOUNT_ID']) assert.throws(() => parseLaunch(['--profile', 'fixture-stage'], { [k]: value }), (e: Error) => e.message.includes(k) && !e.message.includes(value));
});

test('the real process speaks only the protocol on standard output', async () => {
  const run = (input: string, extra: string[] = ['--profile', 'fixture-stage'], env: NodeJS.ProcessEnv = {}): Promise<{ out: string; err: string; code: number | null }> => new Promise((done) => {
    const c = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/cloudflare/mcp/server/main.ts', ...extra], { env: { PATH: process.env['PATH'], ...env } });
    let out = '', err = '';
    c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { err += d; });
    c.on('close', (code) => done({ out, err, code }));
    c.stdin.end(input);
  });
  const [ok, noProfile, credential] = await Promise.all([
    run(['garbage\n', frame(init()), frame({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'inventory_list', arguments: args(1) } })].join('')),
    run('', []), run('', undefined, { CLOUDFLARE_API_TOKEN: 'x' }),
  ]);
  const lines = ok.out.trimEnd().split('\n').map((l) => JSON.parse(l) as Any);
  assert.deepEqual([ok.code, ok.err, lines.length], [0, '', 3]);
  assert.deepEqual([lines[0]!['error'].code, lines[2]!['result'].structuredContent.status], [-32700, 'ok']);
  assert.deepEqual([noProfile.code, noProfile.out, credential.code, credential.out], [2, '', 2, '']);
});

test('requests in progress and subscriptions are bounded', async () => {
  const s = setup();
  s.broker.override = () => new Promise(() => {});
  s.policy.override = () => new Promise(() => {});
  const all = Array.from({ length: 65 }, (_, i) => s.server.receive({ jsonrpc: '2.0', id: i, method: 'tools/call', params: { name: 'inventory_list', arguments: args(i), _meta: meta } }));
  await tick();
  assert.match(s.sent.find((m) => m['id'] === 64)?.['error'].message, /Too many requests/);
  s.server.close();
  await Promise.all(all);
  assert.equal(s.server.inFlight, 0);
  const t = setup();
  for (let i = 0; i < 4; i++) await t.modern(i, 'subscriptions/listen', { notifications: {} });
  assert.match((await t.modern(4, 'subscriptions/listen', { notifications: {} }))?.['error'].message, /Too many subscriptions/);
});

test('a client that does not read stops the intake', async () => {
  const input = new PassThrough(), output = new PassThrough({ highWaterMark: 100 }), done = serve('fixture-stage', input, output);
  const line = (id: number): string => `${JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/list', params: { _meta: meta } })}\n`;
  for (let i = 0; i < 50; i++) { input.write(line(i)); await new Promise((r) => setImmediate(r)); }
  assert.ok(input.isPaused());
  const held = output.readableLength + output.writableLength;
  let text = '';
  output.on('data', (c: Buffer) => { text += c.toString(); });
  input.end();
  await done;
  assert.equal(text.trim().split('\n').length, 50, 'and nothing is lost once it reads');
  assert.ok(held <= (text.length / 50) * 3, 'at most a few answers wait');
});
