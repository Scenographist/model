import assert from 'node:assert/strict';
import { test } from 'node:test';
import { main } from '../../../../src/cli/main.ts';
import { ManualClock } from '../../../../src/core/clock.ts';
import { digestJson, sha256 } from '../../../../src/core/digest.ts';
import { Refusal } from '../../../../src/core/refusal.ts';
import { deniedTargets } from '../../../../src/net/guard.ts';
import { llamaCppBackend } from '../../../../src/runtime/backends/llama-cpp/backend.ts';
import { sealSettings } from '../../../../src/runtime/backends/llama-cpp/settings.ts';
import { Gateway } from '../../../../src/runtime/gateway.ts';
import type { OutputSpec } from '../../../../src/runtime/output.ts';
import { type FakeHandler, socketTransport } from '../../../../src/runtime/transport.ts';
import { fixtureGrant } from '../../../../src/testing/fixture-backend.ts';
import { FAKE_BUILD, jsonResponse, llamaAttestation, llamaCompletion, llamaGateway, llamaProfile, llamaProps, llamaSettings, type LlamaSetup, promptOf } from '../../../../src/testing/fake-llama-server.ts';

const TEXT: OutputSpec = { kind: 'text' };
const JSON_OUT: OutputSpec = { kind: 'json', schema: { type: 'object', additionalProperties: false, required: ['a'], properties: { a: { type: 'integer' } } } };
const TOOL: OutputSpec = { kind: 'tool', tools: { move: { type: 'object', additionalProperties: false, required: ['x'], properties: { x: { type: 'integer' } } } } };
const profile = llamaProfile();
const refusal = async (p: Promise<unknown>): Promise<string> => p.then(() => 'OK', (e: unknown) => { assert.ok(e instanceof Refusal, String(e)); return e.code; });
const settle = async (): Promise<void> => { for (let i = 0; i < 100; i++) await Promise.resolve(); };
const says = (content: string, choice = {}, rest = {}): FakeHandler => ({ body }) => jsonResponse(llamaCompletion(profile, promptOf(body), content, choice, rest));
const chat = (handler: FakeHandler) => ({ '/v1/chat/completions': handler });

test('a request goes from handshake to release with the exact bounded body', async () => {
  const s = llamaGateway({ routes: chat(says('{"a":1}')) });
  assert.deepEqual(await s.gateway.load(), profile.identity);
  const r = await s.gateway.generate({ prompt: 'one two', output: JSON_OUT, maxOutputTokens: 9 });
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(r.output, { kind: 'json', value: { a: 1 } });
  assert.deepEqual(r.record.usage, { inputTokens: 2, outputTokens: 1 });
  await s.gateway.unload();
  assert.deepEqual([s.gateway.state, s.clock.pending], ['closed', 0]);
  assert.deepEqual(s.sent.map((q) => q.path), [
    '/health', '/props', '/v1/models', '/lora-adapters', '/tokenize', '/props', '/v1/models', '/lora-adapters',
    '/v1/chat/completions/input_tokens', '/v1/chat/completions', '/props', '/slots',
  ]);
  assert.deepEqual(s.sent[4]!.body, { content: 'fixture probe', add_special: false, parse_special: false });
  assert.deepEqual(s.sent[9]!.body, {
    model: 'fixture-echo', messages: [{ role: 'user', content: 'one two' }], stream: false, n: 1, max_tokens: 9, seed: 42, temperature: 0, stop: [],
    cache_prompt: false, reasoning_format: 'none', prompt_hints: false,
    response_format: { type: 'json_schema', json_schema: { name: 'output', strict: true, schema: (JSON_OUT as { schema: unknown }).schema } },
  });
});

test('a server that is not provably the one in the profile is refused before any prompt', async () => {
  const props = (o: Record<string, unknown>): LlamaSetup => ({ routes: { '/props': () => jsonResponse(llamaProps(profile, o)) } });
  const models = (value: unknown): LlamaSetup => ({ routes: { '/v1/models': () => jsonResponse(value) } });
  const attest = (o: Record<string, unknown>): LlamaSetup => ({ attest: async () => ({ ...llamaAttestation(profile), ...o }) });
  const cases: [string, LlamaSetup][] = [
    ['IDENTITY_UNVERIFIED', { attest: null }],
    ['IDENTITY_UNVERIFIED', { attest: async () => null }],
    ['IDENTITY_UNVERIFIED', attest({ extra: 1 })],
    ['IDENTITY_UNVERIFIED', attest({ endpoint: 'http://127.0.0.1:9' })],
    ['IDENTITY_MISMATCH', attest({ buildDigest: 'a'.repeat(64) })],
    ['IDENTITY_MISMATCH', attest({ modelDigest: 'a'.repeat(64) })],
    ['IDENTITY_MISMATCH', attest({ tokenizerDigest: 'a'.repeat(64) })],
    ['IDENTITY_MISMATCH', attest({ launchDigest: 'a'.repeat(64) })],
    ['IDENTITY_MISMATCH', { routes: { '/lora-adapters': () => jsonResponse([{ id: 0, path: 'x.gguf', scale: 0 }]) } }],
    ['IDENTITY_UNVERIFIED', { routes: { '/lora-adapters': () => jsonResponse({}) } }],
    ['IDENTITY_UNVERIFIED', props({ is_sleeping: undefined })],
    ['IDENTITY_MISMATCH', attest({ quantization: 'Q4_K_M' })],
    ['LOAD_FAILED', { attest: () => Promise.reject(new Error('/secret')) }],
    ['IDENTITY_MISMATCH', props({ chat_template: 'other' })],
    ['IDENTITY_MISMATCH', props({ build_info: 'b2-other' })],
    ['IDENTITY_MISMATCH', props({ default_generation_settings: { n_ctx: 32 } })],
    ['IDENTITY_MISMATCH', props({ total_slots: 2 })],
    ['IDENTITY_UNVERIFIED', props({ chat_template: undefined })],
    ['IDENTITY_UNVERIFIED', props({ default_generation_settings: null })],
    ['RUNTIME_UNAVAILABLE', props({ is_sleeping: true })],
    ['IDENTITY_MISMATCH', models({ data: [{ id: 'unknown' }] })],
    ['IDENTITY_UNVERIFIED', models({ data: [] })],
    ['IDENTITY_UNVERIFIED', models({ data: [{ id: 'fixture-echo' }, { id: 'second' }] })],
    ['PROTOCOL_ERROR', models([])],
    ['IDENTITY_MISMATCH', { routes: { '/tokenize': () => jsonResponse({ tokens: [7, 6] }) } }],
    ['IDENTITY_MISMATCH', { routes: { '/tokenize': () => jsonResponse({ tokens: [7] }) } }],
    ['PROTOCOL_ERROR', { routes: { '/tokenize': () => jsonResponse({}) } }],
    ['RUNTIME_UNAVAILABLE', { routes: { '/health': () => jsonResponse({ error: {} }, 503) } }],
    ['RUNTIME_UNAVAILABLE', { routes: { '/health': () => jsonResponse({ status: 'loading model' }) } }],
    ['REDIRECT_REFUSED', { routes: { '/health': () => ({ status: 307, headers: { location: 'http://192.0.2.1/' }, body: [] }) } }],
    ['IDENTITY_MISMATCH', { settings: llamaSettings({ grammar: 'root ::= "x"' }), profile }], // settings the grant does not cover
  ];
  for (const [i, [code, options]] of cases.entries()) {
    const s = llamaGateway(options);
    assert.equal(await refusal(s.gateway.load()), code, `case ${i}`);
    assert.equal(s.gateway.state, 'closed', `case ${i}`);
    assert.ok(!s.sent.some((q) => q.path.includes('completions')), `case ${i}`);
    assert.equal(await refusal(s.gateway.generate({ prompt: 'private', output: TEXT })), 'WRONG_STATE');
  }
});

test('unusable answers are refused, and only an honest server stays in use', async () => {
  const cases: [string, string, OutputSpec, FakeHandler][] = [
    ['MALFORMED_JSON', 'ready', JSON_OUT, says('{"a":')],
    ['OUTPUT_SCHEMA', 'ready', JSON_OUT, says('{"a":1,"b":2}')],
    ['OUTPUT_TRUNCATED', 'ready', JSON_OUT, says('{"a":1}', { finish_reason: 'length' })],
    ['UNKNOWN_TOOL', 'ready', TOOL, says('{"tool":"rm","arguments":{}}')],
    ['INVALID_TOOL_ARGUMENTS', 'ready', TOOL, says('{"tool":"move","arguments":{"x":"1"}}')],
    ['PROTOCOL_ERROR', 'closed', TOOL, says('', { finish_reason: 'tool_calls', message: { role: 'assistant', content: '', tool_calls: [{ function: { name: 'move', arguments: '{"x":1}' } }] } })],
    ['PROTOCOL_ERROR', 'closed', TEXT, says('x', { message: { role: 'assistant', content: 'x', tool_calls: [{}] } })],
    ['PROTOCOL_ERROR', 'closed', TEXT, says('x', { message: { role: 'assistant', content: 'x', reasoning_content: 'hidden' } })],
    ['PROTOCOL_ERROR', 'closed', TEXT, says('x', { message: { role: 'assistant', content: null } })],
    ['PROTOCOL_ERROR', 'closed', TEXT, says('x', {}, { choices: [] })],
    ['PROTOCOL_ERROR', 'closed', TEXT, says('x', {}, { choices: [0, 1].map((index) => ({ index, finish_reason: 'stop', message: { role: 'assistant', content: 'x' } })) })],
    ['PROTOCOL_ERROR', 'closed', TEXT, says('x', { message: { role: 'user', content: 'x' } })],
    ['PROTOCOL_ERROR', 'closed', TEXT, says('x', { finish_reason: 'content_filter' })],
    ['PROTOCOL_ERROR', 'closed', TEXT, says('x', {}, { usage: undefined })],
    ['PROTOCOL_ERROR', 'closed', TEXT, says('x', {}, { usage: { prompt_tokens: 2, completion_tokens: 1 } })],
    ['TOKEN_BUDGET_EXCEEDED', 'closed', TEXT, says('w '.repeat(17))],
    ['IDENTITY_MISMATCH', 'closed', TEXT, says('x', {}, { model: 'unknown' })],
    ['PROTOCOL_ERROR', 'closed', TEXT, () => ({ status: 200, headers: { 'content-type': 'application/json' }, body: ['{"choices":'] })],
    ['REDIRECT_REFUSED', 'closed', TEXT, () => ({ status: 302, headers: { location: 'http://192.0.2.1/' }, body: [] })],
    ['PROTOCOL_ERROR', 'closed', TEXT, () => jsonResponse({ error: { code: 500, message: 'out of memory at /srv/private', type: 'server_error' } }, 500)],
  ];
  for (const [i, [code, state, output, handler]] of cases.entries()) {
    const s = llamaGateway({ routes: chat(handler) });
    await s.gateway.load();
    const r = await s.gateway.generate({ prompt: 'p', output });
    assert.ok(!r.ok, `case ${i}`);
    assert.deepEqual([r.code, s.gateway.state], [code, state], `case ${i}`);
    assert.ok(!JSON.stringify(r).includes('private'));
  }
});

test('request and response sizes are bounded', async () => {
  const limits = { requestBytes: 2048, responseBytes: 2048 };
  const huge = llamaGateway({ limits, routes: chat(says('é'.repeat(1024))) });
  await huge.gateway.load();
  assert.equal((await huge.gateway.generate({ prompt: 'p', output: TEXT })).record.outcome, 'RESPONSE_TOO_LARGE');
  const long = llamaGateway({ limits });
  await long.gateway.load();
  assert.equal((await long.gateway.generate({ prompt: 'p'.repeat(2048), output: TEXT })).record.outcome, 'REQUEST_TOO_LARGE');
  assert.ok(!long.sent.some((q) => q.path.includes('completions')));
});

test('a server that changed since the load gets no prompt', async () => {
  let template = llamaProps(profile).chat_template;
  const s = llamaGateway({ routes: { '/props': () => jsonResponse(llamaProps(profile, { chat_template: template })) } });
  await s.gateway.load();
  template = 'swapped';
  assert.equal((await s.gateway.generate({ prompt: 'p', output: TEXT })).record.outcome, 'IDENTITY_MISMATCH');
  assert.ok(!s.sent.some((q) => q.path.includes('completions')));
  assert.equal(s.gateway.state, 'closed');
});

test('a cancelled request aborts the connection, and release waits for the slot to be idle', async () => {
  let busy = true;
  let aborted = false;
  const s = llamaGateway({ routes: {
    ...chat((_, signal) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => { aborted = true; reject(signal.reason as Error); }))),
    '/slots': () => jsonResponse([{ id: 0, is_processing: busy }]),
  } });
  await s.gateway.load();
  const running = s.gateway.generate({ prompt: 'p', output: TEXT });
  await settle();
  assert.equal(s.gateway.cancel(), true);
  assert.deepEqual([(await running).record.outcome, aborted, s.gateway.state], ['CANCELLED', true, 'ready']);
  const unloading = s.gateway.unload();
  await settle();
  assert.equal(s.gateway.state, 'unloading');
  busy = false;
  s.clock.advance(50);
  await unloading;
  assert.deepEqual([s.gateway.state, s.clock.pending], ['closed', 0]);
});

test('a release the server does not confirm quarantines the gateway', async () => {
  const cases: FakeHandler[] = [
    () => jsonResponse([{ id: 0, is_processing: true }]),
    () => jsonResponse([{ id: 0 }]),
    () => jsonResponse([]),
    () => jsonResponse([{ is_processing: false }, { is_processing: false }]),
    () => jsonResponse({ error: {} }, 501), // slots disabled
  ];
  for (const [i, slots] of cases.entries()) {
    const s = llamaGateway({ routes: { '/slots': slots } });
    await s.gateway.load();
    assert.ok((await s.gateway.generate({ prompt: 'p', output: TEXT })).ok);
    const unloading = s.gateway.unload();
    for (let t = 0; t < 5; t++) { await settle(); s.clock.advance(50); }
    await unloading;
    assert.deepEqual([s.gateway.state, s.clock.pending], ['quarantined', 0], `case ${i}`);
  }
});

test('the next prompt waits until a cancelled one has left the slot', async () => {
  let busy = false;
  let stall = true;
  const s = llamaGateway({ routes: {
    ...chat((request, signal) => {
      if (!stall) return says('x')(request, signal);
      busy = true;
      return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason as Error)));
    }),
    '/slots': () => jsonResponse([{ id: 0, is_processing: busy }]),
  } });
  await s.gateway.load();
  const first = s.gateway.generate({ prompt: 'p', output: TEXT });
  await settle();
  s.gateway.cancel();
  await first;
  stall = false;
  const second = s.gateway.generate({ prompt: 'q', output: TEXT });
  await settle();
  assert.ok(!s.sent.some((q) => JSON.stringify(q).includes('"q"')));
  busy = false;
  s.clock.advance(50);
  assert.equal((await second).ok, true);
  // Cancelling while it waits leaves nothing behind either.
  busy = true;
  const third = s.gateway.generate({ prompt: 'r', output: TEXT });
  await settle();
  s.gateway.cancel();
  assert.equal((await third).record.outcome, 'CANCELLED');
  assert.equal(s.clock.pending, 0);
});

test('a release does not wake a sleeping server or bother one that did no work', async () => {
  let sleeping = false;
  const s = llamaGateway({ routes: { '/props': () => jsonResponse(llamaProps(profile, { is_sleeping: sleeping })) } });
  await s.gateway.load();
  await s.gateway.generate({ prompt: 'p', output: TEXT });
  sleeping = true;
  await s.gateway.unload();
  assert.deepEqual([s.gateway.state, s.sent.some((q) => q.path === '/slots')], ['closed', false]);
  const unused = llamaGateway();
  await unused.gateway.load();
  const before = unused.sent.length;
  await unused.gateway.unload();
  assert.deepEqual([unused.gateway.state, unused.sent.length], ['closed', before]);
});

test('used directly, the adapter needs a session and a fresh count for each prompt', async () => {
  const { backend, sent } = llamaGateway();
  const { signal } = new AbortController();
  const request = { prompt: 'p', maxOutputTokens: 4, seed: 1, temperature: 0, stop: [], outputSchema: null } as const;
  const generate = async (): Promise<void> => { for await (const event of backend.generate(request, signal)) assert.ok(event); };
  await assert.rejects(backend.countTokens('p', signal), /PROTOCOL_ERROR/);
  await backend.load(profile, signal);
  await assert.rejects(generate(), /PROTOCOL_ERROR/);
  await backend.countTokens('p', signal);
  await generate();
  await assert.rejects(generate(), /PROTOCOL_ERROR/, 'a count is used once');
  await backend.unload(signal);
  await assert.rejects(backend.countTokens('p', signal), /PROTOCOL_ERROR/);
  assert.equal(sent.filter((q) => q.path === '/v1/chat/completions').length, 1);
});

test('a grammar is used only when no schema is given', async () => {
  const settings = llamaSettings({ grammar: 'root ::= "x"' });
  const s = llamaGateway({ settings, routes: chat(says('{"a":1}')) });
  await s.gateway.load();
  await s.gateway.generate({ prompt: 'p', output: TEXT });
  await s.gateway.generate({ prompt: 'p', output: JSON_OUT });
  const bodies = s.sent.filter((q) => q.path === '/v1/chat/completions').map((q) => q.body as Record<string, unknown>);
  assert.deepEqual(bodies.map((b) => ['grammar' in b, 'response_format' in b]), [[true, false], [false, true]]);
  assert.throws(() => sealSettings({ ...settings, tokenizerProbes: [] }), /INVALID_PROFILE/);
});

test('memory pressure is refused before the server is called', async () => {
  const s = llamaGateway({ gateway: { deviceBytes: 1000 } });
  assert.equal(await refusal(s.gateway.load()), 'INSUFFICIENT_MEMORY');
  assert.deepEqual([s.gateway.state, s.sent], ['idle', []]);
});

test('a live server stays denied, through the gateway and directly', async () => {
  const clock = new ManualClock();
  const live = llamaCppBackend({ transport: socketTransport(profile.endpoint), settings: llamaSettings(), buildInfo: FAKE_BUILD, attest: async () => llamaAttestation(profile), clock });
  const gateway = new Gateway({ profile, backend: live, grant: fixtureGrant(digestJson(profile), clock.now()), epoch: () => 1, deviceBytes: 8192, clock });
  assert.equal(await refusal(gateway.load()), 'LIVE_BACKEND_DISABLED');
  const { signal } = new AbortController();
  for (const act of [live.load(profile, signal), live.countTokens('p', signal), live.unload(signal), live.generate({} as never, signal)[Symbol.asyncIterator]().next()]) assert.equal(await refusal(act), 'LIVE_BACKEND_DISABLED');
  const gguf = llamaGateway({ profile: llamaProfile(llamaSettings(), { format: 'gguf' }) });
  assert.equal(await refusal(gguf.gateway.load()), 'REAL_MODEL_DISABLED');
  assert.deepEqual(gguf.sent, []);
});

test('the CLI replays success, a bad answer and a timeout, and refuses to go live', async () => {
  const run = async (argv: string[]) => {
    let text = '';
    const exit = await main(argv, { print: (t) => { text = t; }, env: {} });
    return { exit, result: JSON.parse(text) };
  };
  const { exit, result: { data } } = await run(['runtime-llama-cpp', '--offline', '--fixture']);
  assert.deepEqual([exit, data.state, data.records.map((r: { outcome: string }) => r.outcome), data.withoutAttestation], [0, 'closed', ['OK', 'MALFORMED_JSON', 'WALL_BUDGET_EXCEEDED'], 'IDENTITY_UNVERIFIED']);
  assert.equal(data.records[0].promptDigest, sha256('question'));
  const live = await run(['runtime-llama-cpp', '--offline']);
  assert.deepEqual([live.exit, live.result.code], [2, 'LIVE_BACKEND_DISABLED']);
  assert.deepEqual(deniedTargets(), [], 'nothing tried to open a socket');
});
