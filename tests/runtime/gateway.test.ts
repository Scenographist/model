import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { test } from 'node:test';
import { main } from '../../src/cli/main.ts';
import { ManualClock, systemClock } from '../../src/core/clock.ts';
import { digestJson, sha256 } from '../../src/core/digest.ts';
import { Refusal } from '../../src/core/refusal.ts';
import { deniedTargets } from '../../src/net/guard.ts';
import { type Backend, BackendError } from '../../src/runtime/backend.ts';
import { Gateway, type GatewayOptions } from '../../src/runtime/gateway.ts';
import type { OutputSpec } from '../../src/runtime/output.ts';
import type { RuntimeProfile } from '../../src/runtime/profile.ts';
import { fixtureBackend, type FixtureBackendOptions, fixtureGrant, fixtureProfile, type Step } from '../../src/testing/fixture-backend.ts';

const TEXT: OutputSpec = { kind: 'text' };
const TOOL: OutputSpec = { kind: 'tool', tools: { move: { type: 'object', additionalProperties: false, required: ['x'], properties: { x: { type: 'integer' } } } } };
const JSON_OUT: OutputSpec = { kind: 'json', schema: { type: 'object', additionalProperties: false, required: ['a'], properties: { a: { type: 'integer' } } } };

function setup({ profile = fixtureProfile(), backend: b = {}, ...options }: { profile?: RuntimeProfile; backend?: FixtureBackendOptions } & Partial<Omit<GatewayOptions, 'profile' | 'backend'>> = {}) {
  const clock = new ManualClock();
  const backend = fixtureBackend(profile, { clock, ...b });
  const gateway = new Gateway({ profile, backend, grant: fixtureGrant(digestJson(profile), clock.now()), epoch: () => 1, deviceBytes: 8192, clock, ...options });
  return { clock, backend, gateway };
}
const refusal = async (p: Promise<unknown>): Promise<string> => p.then(() => 'OK', (e: unknown) => { assert.ok(e instanceof Refusal, String(e)); return e.code; });
const states = (g: Gateway): string[] => g.history.map((h) => h.state);
/** Lets every settled promise run, without real time. */
const settle = async (): Promise<void> => { for (let i = 0; i < 50; i++) await Promise.resolve(); };

test('a fixture completes every lifecycle state and replays exactly', async () => {
  const replay = async () => {
    const { gateway, backend, clock } = setup({ backend: { respond: () => [{ work: 7 }, { text: '{"a"' }, { text: ':1}' }] } });
    await gateway.load();
    const r = await gateway.generate({ prompt: 'secret prompt', output: JSON_OUT });
    await gateway.unload();
    return { r, history: gateway.history, calls: backend.calls, pending: clock.pending };
  };
  const a = await replay();
  assert.deepEqual(a, await replay());
  assert.ok(a.r.ok);
  assert.deepEqual(a.r.output, { kind: 'json', value: { a: 1 } });
  assert.deepEqual(a.history.map((h) => h.state), ['idle', 'loading', 'ready', 'generating', 'ready', 'unloading', 'closed']);
  assert.deepEqual(a.calls, ['load', 'countTokens', 'generate', 'unload']);
  assert.equal(a.pending, 0, 'no timer is left behind');
  const { record } = a.r;
  assert.deepEqual([record.wallMs, record.usage, record.stopReason, record.outcome, record.evidence], [7, { inputTokens: 2, outputTokens: 1 }, 'stop', 'OK', 'synthetic']);
  assert.ok(!JSON.stringify(record).includes('secret'), 'the record is redacted');
});

test('every denial happens before the backend is asked to load', async () => {
  const p = fixtureProfile();
  const grant = (o = {}, profile = p) => fixtureGrant(digestJson(profile), new ManualClock().now(), o);
  const cases: [string, Parameters<typeof setup>[0]][] = [
    ['ADMISSION_MISSING', { grant: null }],
    ['ADMISSION_INVALID', { grant: { ...grant(), extra: true } }],
    ['ADMISSION_INVALID', { grant: true }],
    ['ADMISSION_MISMATCH', { grant: grant({ profileDigest: 'a'.repeat(64) }) }],
    ['ADMISSION_STALE', { grant: grant({ productSha: 'a'.repeat(40) }) }],
    ['ADMISSION_STALE', { epoch: () => 2 }],
    ['ADMISSION_STALE', { grant: grant({ expiresAt: new ManualClock().now() }) }],
    ['ADMISSION_STALE', { grant: grant({ notBefore: new ManualClock().now() + 1 }) }],
    ['MEMORY_UNKNOWN', { deviceBytes: null }],
    ['INSUFFICIENT_MEMORY', { deviceBytes: 1279 }], // 80% of 1279 is 1023
    ['MEMORY_UNKNOWN', { deviceBytes: Number.NaN }],
    ['MEMORY_UNKNOWN', { deviceBytes: Infinity }],
    ['INSUFFICIENT_MEMORY', { profile: fixtureProfile({ memory: { requiredBytes: 5000, limitBytes: 4096 } }), deviceBytes: 1e9 }],
    ['REAL_MODEL_DISABLED', { profile: fixtureProfile({ format: 'gguf' }) }],
    ['REAL_MODEL_DISABLED', { profile: fixtureProfile({ format: 'safetensors', endpoint: 'http://127.0.0.1:8080' }) }],
    ['RUNTIME_MISMATCH', { backend: { info: { version: '2' } } }],
    ['RUNTIME_MISMATCH', { backend: { info: { endpoint: 'http://192.0.2.1:80' } } }],
  ];
  for (const [code, options] of cases) {
    const { gateway, backend } = setup(options);
    assert.equal(await refusal(gateway.load()), code);
    assert.deepEqual([backend.calls, gateway.state], [[], 'idle'], code);
  }
  assert.equal(await refusal(setup({ deviceBytes: 1280 }).gateway.load()), 'OK');
});

test('a backend that is not a registered fake is refused even with a valid grant', async () => {
  const profile = fixtureProfile();
  const clock = new ManualClock();
  const copy: Backend = { ...fixtureBackend(profile) };
  const gateway = new Gateway({ profile, backend: copy, grant: fixtureGrant(digestJson(profile), clock.now()), epoch: () => 1, deviceBytes: 8192, clock });
  assert.equal(await refusal(gateway.load()), 'LIVE_BACKEND_DISABLED');
});

test('a wrong or incomplete identity, a load failure and a load stall all unload', async () => {
  const oom = new BackendError('OUT_OF_MEMORY');
  const cases: [string, FixtureBackendOptions][] = [
    ['IDENTITY_MISMATCH', { identity: { modelDigest: 'a'.repeat(64) } }],
    ['IDENTITY_MISMATCH', { identity: { tokenizerDigest: 'a'.repeat(64) } }],
    ['IDENTITY_MISMATCH', { identity: { chatTemplateDigest: 'a'.repeat(64) } }],
    ['IDENTITY_MISMATCH', { identity: { contextTokens: 32 } }],
    ['IDENTITY_UNVERIFIED', { identity: { modelDigest: undefined } }],
    ['OUT_OF_MEMORY', { load: () => Promise.reject(oom) }],
    ['LOAD_FAILED', { load: () => Promise.reject(new Error('crash')) }],
  ];
  for (const [code, backend] of cases) {
    const s = setup({ backend });
    assert.equal(await refusal(s.gateway.load()), code);
    assert.deepEqual([s.gateway.state, s.backend.calls], ['closed', ['load', 'unload']], code);
  }
  const s = setup({ backend: { load: () => new Promise(() => {}) } });
  const loading = refusal(s.gateway.load());
  await settle();
  s.clock.advance(500);
  await settle();
  s.clock.advance(1_000);
  await settle();
  s.clock.advance(1_000);
  assert.deepEqual([await loading, s.gateway.state, s.clock.pending], ['LOAD_TIMEOUT', 'quarantined', 0], 'a load that never ends cannot be called released');
});

test('bad answers are refused; the backend survives only when it behaved', async () => {
  const end = (usage: object, more = {}) => ({ raw: { type: 'end', stopReason: 'stop', usage, ...more } });
  const one = { inputTokens: 1, outputTokens: 1 };
  const cases: [string, OutputSpec, readonly Step[], 'ready' | 'closed', string?][] = [
    ['MALFORMED_JSON', JSON_OUT, [{ text: '{"a":' }], 'ready'],
    ['OUTPUT_SCHEMA', JSON_OUT, [{ text: '{"a":1,"b":2}' }], 'ready'],
    ['OUTPUT_TRUNCATED', JSON_OUT, [{ text: `{"a":1}${' x'.repeat(17)}` }], 'ready'],
    ['PROTOCOL_ERROR', TEXT, [{ raw: { type: 'text', text: 'x', extra: 1 } }], 'closed'],
    ['PROTOCOL_ERROR', TEXT, [{ raw: '{"type":"text"' }], 'closed'],
    ['PROTOCOL_ERROR', TEXT, [{ raw: { type: 'text', text: 'x' } }], 'closed'], // no end event
    ['PROTOCOL_ERROR', TEXT, [{ text: 'x' }, end({ inputTokens: 1, outputTokens: 0 })], 'closed'],
    ['PROTOCOL_ERROR', TEXT, [end({ inputTokens: 1, outputTokens: -1 })], 'closed'],
    ['PROTOCOL_ERROR', TEXT, [{ text: 'x' }, end({ inputTokens: 0, outputTokens: 1 })], 'closed'],
    ['PROTOCOL_ERROR', TEXT, Array.from({ length: 81 }, () => ({ text: '' })), 'closed'], // 4 x 16 + 16 events
    ['CONTEXT_EXCEEDED', TEXT, [{ text: 'x' }, end({ inputTokens: 64, outputTokens: 1 })], 'ready'],
    ['PROTOCOL_ERROR', TEXT, [{ fail: new Refusal('CANCELLED', '/secret/path') }], 'closed', 'BACKEND_FAILED'],
    ['UNKNOWN_TOOL', TOOL, [{ text: '{"tool":"rm","arguments":{}}' }], 'ready'],
    ['INVALID_TOOL_ARGUMENTS', TOOL, [{ text: '{"tool":"move","arguments":{"x":"1"}}' }], 'ready'],
    ['LATE_CHUNK', TEXT, [end(one), { text: 'late' }], 'closed'],
    ['LATE_CHUNK', TEXT, [end(one), end(one)], 'closed'],
    ['TOKEN_BUDGET_EXCEEDED', TEXT, [{ text: 'x' }, end({ inputTokens: 1, outputTokens: 17 })], 'closed'],
    ['RESPONSE_TOO_LARGE', TEXT, [{ text: 'é'.repeat(2048) }, { text: 'x' }], 'closed'],
    ['BACKEND_FAILED', TEXT, [{ text: 'x' }, { fail: new Error('crash at /secret/path') }], 'closed'],
    ['OUT_OF_MEMORY', TEXT, [{ fail: new BackendError('OUT_OF_MEMORY') }], 'closed'],
  ];
  for (const [name, output, steps, state, actual] of cases) {
    const code = actual ?? name;
    const { gateway, clock } = setup({ backend: { respond: () => steps } });
    await gateway.load();
    const r = await gateway.generate({ prompt: 'p', output });
    assert.ok(!r.ok);
    assert.deepEqual([r.code, r.record.outcome, gateway.state, clock.pending], [code, code, state, 0], JSON.stringify(steps).slice(0, 80));
    assert.ok(!JSON.stringify(r).includes('/secret'), 'backend text is not repeated');
  }
});

test('context and budgets are checked before the prompt is sent', async () => {
  const { gateway, backend } = setup();
  await gateway.load();
  const long = await gateway.generate({ prompt: 'w '.repeat(49), output: TEXT }); // 49 + 16 > 64
  assert.deepEqual([long.ok, long.record.outcome, gateway.state], [false, 'CONTEXT_EXCEEDED', 'ready']);
  assert.ok(!backend.calls.includes('generate'));
  assert.equal((await gateway.generate({ prompt: 'w '.repeat(48), output: TEXT })).ok, true);
  for (const extra of [{ maxOutputTokens: 17 }, { maxOutputTokens: 0 }, { maxWallMs: 1001 }, { maxWallMs: 0.5 }]) {
    assert.equal(await refusal(gateway.generate({ prompt: 'p', output: TEXT, ...extra })), 'BUDGET_REFUSED');
  }
  assert.equal(await refusal(gateway.generate({ prompt: '\ud800', output: TEXT })), 'INVALID_REQUEST');
  assert.equal(await refusal(gateway.generate({ prompt: 'p', output: { kind: 'json', schema: { type: 'object' } } })), 'INVALID_REQUEST');
  assert.equal(await refusal(gateway.generate({ prompt: 'p', output: { kind: 'tool', tools: {} } })), 'INVALID_REQUEST');
});

test('cancellation keeps a polite backend and quarantines a deaf one', async () => {
  for (const [hang, state] of [['polite', 'ready'], ['deaf', 'quarantined']] as const) {
    for (const how of ['operator', 'signal'] as const) {
      const { gateway, clock } = setup({ backend: { respond: () => [{ text: 'partial' }, { hang }] } });
      await gateway.load();
      const controller = new AbortController();
      const running = gateway.generate({ prompt: 'p', output: TEXT, signal: controller.signal });
      await settle();
      assert.equal(await refusal(gateway.generate({ prompt: 'q', output: TEXT })), 'BUSY');
      if (how === 'operator') assert.equal(gateway.cancel(), true); else controller.abort();
      for (let i = 0; i < 3; i++) { await settle(); clock.advance(1_000); }
      const r = await running;
      assert.deepEqual([r.record.outcome, r.record.outputDigest, gateway.state, clock.pending], ['CANCELLED', null, state, 0], `${hang} ${how}`);
      assert.equal(gateway.cancel(), false);
    }
  }
  const { gateway, backend } = setup();
  await gateway.load();
  assert.equal((await gateway.generate({ prompt: 'p', output: TEXT, signal: AbortSignal.abort() })).record.outcome, 'CANCELLED');
  assert.ok(!backend.calls.includes('generate'), 'an aborted request is never sent');
});

test('a stalled stream hits the wall budget and the backend is released', async () => {
  const { gateway, clock, backend } = setup({ backend: { respond: () => [{ hang: 'deaf' }] } });
  await gateway.load();
  const running = gateway.generate({ prompt: 'p', output: TEXT, maxWallMs: 300 });
  await settle();
  clock.advance(300);
  for (let i = 0; i < 3; i++) { await settle(); clock.advance(1_000); }
  const r = await running;
  assert.deepEqual([r.record.outcome, r.record.wallMs, gateway.state, backend.calls.at(-1)], ['WALL_BUDGET_EXCEEDED', 300, 'quarantined', 'unload']);
});

test('work that finishes after its deadline is refused, not accepted late', async () => {
  const { gateway } = setup({ backend: { respond: () => [{ work: 5000 }, { text: 'late' }] } });
  await gateway.load();
  assert.equal((await gateway.generate({ prompt: 'p', output: TEXT })).record.outcome, 'WALL_BUDGET_EXCEEDED');
});

test('a grant that expires or is revoked while loaded stops the next request and unloads', async () => {
  let epoch = 1;
  const revoked = setup({ epoch: () => epoch });
  await revoked.gateway.load();
  epoch = 2;
  assert.equal(await refusal(revoked.gateway.generate({ prompt: 'p', output: TEXT })), 'ADMISSION_STALE');
  assert.equal(revoked.gateway.state, 'closed');
  const expired = setup();
  await expired.gateway.load();
  expired.clock.advance(3_600_000);
  assert.equal(await refusal(expired.gateway.generate({ prompt: 'p', output: TEXT })), 'ADMISSION_STALE');
  assert.ok(!expired.backend.calls.includes('countTokens'), 'the prompt never reached the backend');
});

test('a backend that does not confirm release quarantines the gateway', async () => {
  const cases: (() => Promise<{ released: boolean }>)[] = [
    async () => ({ released: false }), () => Promise.reject(new Error('x')), () => new Promise(() => {}), async () => undefined as never,
  ];
  for (const unload of cases) {
    const { gateway, clock } = setup({ backend: { unload } });
    await gateway.load();
    const closing = gateway.unload();
    assert.equal(gateway.unload(), closing, 'one unload, however often it is asked for');
    await settle();
    clock.advance(200);
    await settle();
    clock.advance(1_000);
    await closing;
    assert.equal(gateway.state, 'quarantined');
    assert.equal(await refusal(gateway.load()), 'WRONG_STATE');
  }
});

test('unload during a load or a request ends both', async () => {
  const loading = setup({ backend: { load: () => new Promise(() => {}) } });
  const l = refusal(loading.gateway.load());
  await settle();
  const closing = loading.gateway.unload();
  for (let i = 0; i < 3; i++) { await settle(); loading.clock.advance(1_000); }
  await closing;
  assert.deepEqual([await l, loading.gateway.state, loading.gateway.info().identity], ['UNLOADED', 'quarantined', null]);

  const now = setup();
  const immediate = refusal(now.gateway.load());
  await now.gateway.unload();
  assert.deepEqual([await immediate, now.gateway.state, now.gateway.info().identity], ['UNLOADED', 'closed', null]);

  const busy = setup({ backend: { respond: () => [{ hang: 'polite' }] } });
  await busy.gateway.load();
  const g = busy.gateway.generate({ prompt: 'p', output: TEXT });
  await settle();
  await busy.gateway.unload();
  assert.deepEqual([(await g).record.outcome, busy.gateway.state], ['UNLOADED', 'closed']);
  assert.deepEqual(states(setup().gateway), ['idle']);
});

test('a load that finishes after its deadline is unloaded afterwards, not left resident', async () => {
  let finish = (): void => {};
  let resident = false;
  const s = setup({ backend: {
    load: () => new Promise((resolve) => { finish = () => { resident = true; resolve(); }; }),
    unload: async () => { resident = false; return { released: true }; },
  } });
  const loading = refusal(s.gateway.load());
  await settle();
  s.clock.advance(500);
  await settle();
  finish();
  assert.deepEqual([await loading, s.gateway.state, resident], ['LOAD_TIMEOUT', 'closed', false]);
});

test('a load that outlasts the first grace period cannot end as a clean release', async () => {
  let finish = (): void => {};
  let resident = false;
  const s = setup({ backend: {
    load: () => new Promise((resolve) => { finish = () => { resident = true; resolve(); }; }),
    unload: async () => { resident = false; return { released: true }; },
  } });
  const loading = refusal(s.gateway.load());
  await settle();
  s.clock.advance(500);
  await settle();
  s.clock.advance(1_000); // the backend now confirms a release, with the load still running
  await settle();
  finish();
  assert.deepEqual([await loading, s.gateway.state, resident], ['LOAD_TIMEOUT', 'quarantined', true]);
});

test('an event that changes after it was checked does not reach the record', async () => {
  const event = { type: 'end', stopReason: 'stop', usage: { inputTokens: 1, outputTokens: 1 } };
  const s = setup();
  const wrap = (next: () => unknown): void => {
    (s.backend as { generate: Backend['generate'] }).generate = () => ({ [Symbol.asyncIterator]: () => ({ next: async () => next() }) }) as never;
  };
  await s.gateway.load();
  let n = 0;
  wrap(() => {
    if (n++ === 0) return { done: false, value: { type: 'text', text: 'x' } };
    if (n === 2) return { done: false, value: event };
    Object.assign(event, { stopReason: 'SECRET' });
    Object.assign(event.usage, { outputTokens: 'SECRET' });
    return { done: true };
  });
  const r = await s.gateway.generate({ prompt: 'p', output: TEXT });
  assert.deepEqual([r.ok, r.record.stopReason, r.record.usage], [true, 'stop', { inputTokens: 1, outputTokens: 1 }]);
  wrap(() => ({ get done() { throw new Refusal('CANCELLED', 'SECRET /home'); } }));
  const bad = await s.gateway.generate({ prompt: 'p', output: TEXT });
  assert.ok(!bad.ok);
  assert.deepEqual([bad.code, s.gateway.state], ['BACKEND_FAILED', 'closed']);
  assert.ok(!JSON.stringify(bad).includes('SECRET'));
});

test('the caller cannot change a request that is running, or leave the gateway stuck', async () => {
  let release = (): void => {};
  const { gateway } = setup({ backend: { count: () => new Promise((r) => { release = r; }) } });
  await gateway.load();
  const input = { prompt: 'first', output: TEXT };
  const running = gateway.generate(input);
  await settle();
  input.prompt = 'second';
  release();
  assert.equal((await running).record.promptDigest, sha256('first'));
  assert.equal(await refusal(gateway.generate({ prompt: 'p', output: TEXT, signal: {} as AbortSignal })), 'INVALID_REQUEST');
  assert.equal(gateway.state, 'ready');
});

test('a backend that cannot describe itself is refused without repeating its error', async () => {
  const { gateway, backend } = setup();
  (backend as unknown as { info: () => never }).info = () => { throw new Error('/secret/path'); };
  await assert.rejects(gateway.load(), (e: unknown) => e instanceof Refusal && e.code === 'RUNTIME_MISMATCH' && !e.message.includes('secret'));
});

test('unusable token counts are refused before the prompt is generated', async () => {
  for (const count of [-1, 1.5, Number.NaN, 0, '3']) {
    const s = setup();
    (s.backend as unknown as { countTokens: () => Promise<unknown> }).countTokens = async () => count;
    await s.gateway.load();
    const r = await s.gateway.generate({ prompt: 'p', output: TEXT });
    assert.deepEqual([r.record.outcome, s.gateway.state, s.backend.calls.includes('generate')], ['PROTOCOL_ERROR', 'closed', false], String(count));
  }
});

test('a request that ended leaves no listener, and an unloaded gateway names no identity', async () => {
  const { gateway } = setup();
  await gateway.load();
  const controller = new AbortController();
  await gateway.generate({ prompt: 'p', output: TEXT, signal: controller.signal });
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  await gateway.unload();
  assert.equal(gateway.info().identity, null);
});

test('a backend cannot change the schema its answer is checked against', async () => {
  const { gateway } = setup({ backend: { respond: (request) => {
    ((request.outputSchema as { properties: Record<string, unknown> }).properties)['evil'] = { type: 'string' };
    return '{"a":1,"evil":"x"}';
  } } });
  await gateway.load();
  assert.equal((await gateway.generate({ prompt: 'p', output: JSON_OUT })).record.outcome, 'OUTPUT_SCHEMA');
  assert.equal(await refusal(gateway.generate({ prompt: 'p', output: { kind: 'json', schema: { type: 'null', title: undefined } } })), 'INVALID_REQUEST');
  assert.equal(gateway.state, 'ready');
});

test('work that blocks the thread past its budget is refused on the real clock', async () => {
  const profile = fixtureProfile();
  const backend = fixtureBackend(profile, { respond: () => { const end = Date.now() + 40; while (Date.now() < end); return 'late'; } });
  const gateway = new Gateway({ profile, backend, grant: fixtureGrant(digestJson(profile), Date.now()), epoch: () => 1, deviceBytes: 8192, clock: systemClock });
  await gateway.load();
  assert.equal((await gateway.generate({ prompt: 'p', output: TEXT, maxWallMs: 10 })).record.outcome, 'WALL_BUDGET_EXCEEDED');
  assert.equal(gateway.state, 'closed');
});

test('on a shared model, a limit that the caller chose ends the request and not the model', async () => {
  const profile = fixtureProfile({ limits: { ...fixtureProfile().limits, maxWallMs: 50 } }), after = async (shared: boolean, hang: 'polite' | 'deaf', maxWallMs?: number): Promise<string> => {
    const backend = fixtureBackend(profile, { respond: () => [{ hang }] });
    const gateway = new Gateway({ profile, backend, grant: fixtureGrant(digestJson(profile), Date.now()), epoch: () => 1, deviceBytes: 8192, clock: systemClock, shared });
    await gateway.load();
    assert.equal((await gateway.generate({ prompt: 'p', output: TEXT, ...(maxWallMs ? { maxWallMs } : {}) })).record.outcome, 'WALL_BUDGET_EXCEEDED');
    return gateway.state;
  };
  // Without other callers, at the limit of the profile, or when it does not stop, the runtime counts as hung.
  assert.deepEqual(await Promise.all([after(true, 'polite', 10), after(false, 'polite', 10), after(true, 'polite'), after(true, 'deaf', 10)]), ['ready', 'closed', 'closed', 'quarantined']);
});

test('revocation while the prompt is being counted stops it from being generated', async () => {
  let epoch = 1;
  const { gateway, backend } = setup({ epoch: () => epoch, backend: { count: async () => { epoch = 2; } } });
  await gateway.load();
  assert.equal((await gateway.generate({ prompt: 'p', output: TEXT })).record.outcome, 'ADMISSION_STALE');
  assert.deepEqual([backend.calls, gateway.state], [['load', 'countTokens', 'unload'], 'closed']);
});

test('no second request starts while a cancelled count is still running', async () => {
  const { gateway, clock } = setup({ backend: { count: () => new Promise(() => {}) } });
  await gateway.load();
  const running = gateway.generate({ prompt: 'p', output: TEXT });
  await settle();
  gateway.cancel();
  await settle();
  assert.equal(await refusal(gateway.generate({ prompt: 'q', output: TEXT })), 'BUSY');
  for (let i = 0; i < 3; i++) { clock.advance(1_000); await settle(); }
  assert.deepEqual([(await running).record.outcome, gateway.state], ['CANCELLED', 'quarantined']);
});

test('output that runs past a stop string is refused', async () => {
  const base = fixtureProfile();
  const { gateway } = setup({ profile: fixtureProfile({ sampling: { ...base.sampling, stop: ['END'] } }), backend: { respond: () => 'a END b' } });
  await gateway.load();
  assert.equal((await gateway.generate({ prompt: 'p', output: TEXT })).record.outcome, 'PROTOCOL_ERROR');
});

test('the CLI replays the fixture and refuses anything real', async () => {
  const run = async (argv: string[]) => {
    let text = '';
    const exit = await main(argv, { print: (t) => { text = t; }, env: {} });
    return { exit, text, result: JSON.parse(text) };
  };
  const a = await run(['runtime', '--offline', '--fixture']);
  assert.equal(a.text, (await run(['runtime', '--offline', '--fixture'])).text);
  assert.deepEqual([a.exit, a.result.fixture, a.result.data.records.map((r: { outcome: string }) => r.outcome)], [0, true, ['OK', 'WALL_BUDGET_EXCEEDED']]);
  const real = await run(['runtime', '--offline']);
  assert.deepEqual([real.exit, real.result.code], [2, 'REAL_MODEL_DISABLED']);
});

test('nothing in this file tried to open a socket', () => {
  assert.deepEqual(deniedTargets(), []);
});

test('an input budget is checked against the backend count before it generates', async () => {
  const profile = fixtureProfile(), clock = new ManualClock(), backend = fixtureBackend(profile, { clock });
  const gateway = new Gateway({ profile, backend, grant: fixtureGrant(digestJson(profile), clock.now()), epoch: () => 1, deviceBytes: 8192, clock });
  await gateway.load();
  const r = await gateway.generate({ prompt: 'three words here', output: TEXT, maxInputTokens: 2 });
  assert.equal(r.ok ? 'OK' : r.code, 'INPUT_BUDGET_EXCEEDED');
  assert.equal(backend.calls.includes('generate'), false);
  assert.equal((await gateway.generate({ prompt: 'three words here', output: TEXT, maxInputTokens: 3 })).ok, true);
  await assert.rejects(gateway.generate({ prompt: 'x', output: TEXT, maxInputTokens: 0 }), { code: 'BUDGET_REFUSED' });
});

test('without an input budget, a prompt longer than the whole context is CONTEXT_EXCEEDED, which the assistant knows', async () => {
  const { gateway } = setup();
  await gateway.load();
  const over = await gateway.generate({ prompt: 'w '.repeat(65), output: TEXT }); // the context holds 64
  assert.deepEqual([over.ok, over.record.outcome, gateway.state], [false, 'CONTEXT_EXCEEDED', 'ready']);
});
