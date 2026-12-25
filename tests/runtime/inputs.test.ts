import assert from 'node:assert/strict';
import { test } from 'node:test';
import { digestJson } from '../../src/core/digest.ts';
import { Refusal } from '../../src/core/refusal.ts';
import { parseEndpoint } from '../../src/runtime/endpoint.ts';
import { parseOutput } from '../../src/runtime/output.ts';
import { sealProfile } from '../../src/runtime/profile.ts';
import { parseStrictJson } from '../../src/runtime/strict-json.ts';
import { fixtureProfile } from '../../src/testing/fixture-backend.ts';

const code = (fn: () => unknown): string => {
  try { fn(); return 'OK'; } catch (e) { assert.ok(e instanceof Refusal, String(e)); return e.code; }
};

test('only in-process names, plain Unix sockets and literal loopback are endpoints', () => {
  assert.deepEqual(parseEndpoint('inproc:fixture'), { kind: 'inproc', name: 'fixture' });
  assert.deepEqual(parseEndpoint('unix:/run/llm.sock'), { kind: 'unix', path: '/run/llm.sock' });
  assert.deepEqual(parseEndpoint('http://127.0.0.1:8080'), { kind: 'loopback', host: '127.0.0.1', port: 8080 });
  assert.deepEqual(parseEndpoint('http://[::1]:1'), { kind: 'loopback', host: '::1', port: 1 });
  for (const bad of [
    'http://localhost:80', 'http://10.0.0.5:80', 'http://127.0.0.1.nip.io:80', 'https://127.0.0.1:443', 'http://u:p@127.0.0.1:80', 'http://127.0.0.1',
    'http://127.0.0.1:0', 'http://127.0.0.1:65536', 'http://127.0.0.1:80/v1', 'http://127.0.0.1:80?x', 'http://127.0.0.1:80#x', 'http://127.0.0.1:80\n',
    // Spellings that a URL parser turns into 127.0.0.1.
    'http://127.1:80', 'http://0x7f.0.0.1:80', 'http://2130706433:80', 'http://[::ffff:127.0.0.1]:80', 'HTTP://127.0.0.1:80',
    'unix:run/x', 'unix:/a/../b', 'unix:/a//b', 'unix:/', `unix:/${'a'.repeat(120)}`, 'inproc:../x', 'inproc:', '', null, 1,
  ]) assert.equal(code(() => parseEndpoint(bad)), 'ENDPOINT_REFUSED', String(bad));
});

test('strict JSON refuses repeated keys, deep nesting and anything after the value', () => {
  assert.deepEqual(parseStrictJson('{"a":[{"a":1},{"a":"\\"}"}],"b":{"a":null}}'), { a: [{ a: 1 }, { a: '"}' }], b: { a: null } });
  for (const bad of ['{"a":1,"a":2}', '{"a":1,"\\u0061":2}', '{"x":{"b":1,"c":[],"b":2}}', '{', '{"a"', '"', '{"\\', '[1,]', '{} {}', '', 'NaN', '9007199254740993', '[-9007199254740992]', '9007199254740993.0', '9007199254740993e0', '1e999', '1-1', '['.repeat(33) + ']'.repeat(33), '['.repeat(100_000)]) {
    assert.equal(code(() => parseStrictJson(bad)), 'MALFORMED_JSON', bad.slice(0, 40));
  }
  assert.deepEqual(parseStrictJson('[-1.5e3,9007199254740991,0.1,"9007199254740993"]'), [-1500, 9007199254740991, 0.1, '9007199254740993']);
  assert.equal(code(() => parseStrictJson('['.repeat(32) + ']'.repeat(32))), 'OK');
});

test('a sealed profile is a frozen copy with an order-independent digest', () => {
  const input = structuredClone(fixtureProfile()) as { limits: { maxWallMs: number } };
  const { profile, digest } = sealProfile(input);
  input.limits.maxWallMs = 1;
  assert.equal(profile.limits.maxWallMs, 1000);
  assert.throws(() => { (profile.limits as { maxWallMs: number }).maxWallMs = 5; }, TypeError);
  assert.equal(digest, digestJson(Object.fromEntries(Object.entries(fixtureProfile()).reverse())));
  const p = fixtureProfile();
  for (const bad of [
    { ...p, url: 'x' }, { ...p, sampling: { ...p.sampling, temperature: 0.5 } }, { ...p, identity: { ...p.identity, tokenizerDigest: 'x' } },
    { ...p, limits: { ...p.limits, maxWallMs: 0 } }, { ...p, limits: { ...p.limits, maxOutputTokens: 64 } }, null,
  ]) assert.equal(code(() => sealProfile(bad)), 'INVALID_PROFILE');
  assert.equal(code(() => sealProfile({ ...p, endpoint: 'http://example.invalid:80' })), 'ENDPOINT_REFUSED');
});

test('tool calls are matched to an offered tool and its closed schema', () => {
  const tools = { move: { type: 'object', additionalProperties: false, required: ['x'], properties: { x: { type: 'integer' } } } };
  const parse = (text: string) => () => parseOutput({ kind: 'tool', tools }, text);
  assert.deepEqual(parse('{"tool":"move","arguments":{"x":1}}')(), { kind: 'tool', tool: 'move', arguments: { x: 1 } });
  assert.equal(code(parse('{"tool":"rm","arguments":{}}')), 'UNKNOWN_TOOL');
  assert.equal(code(parse('{"tool":"toString","arguments":{}}')), 'UNKNOWN_TOOL');
  assert.equal(code(parse('{"tool":"move","arguments":{"x":1,"force":true}}')), 'INVALID_TOOL_ARGUMENTS');
  assert.equal(code(parse('{"tool":"move","arguments":{"x":"1"}}')), 'INVALID_TOOL_ARGUMENTS');
  for (const bad of ['{"tool":"move"}', '{"tool":"move","arguments":{"x":1},"why":""}', '[]', 'null', '{"tool":1,"arguments":{}}']) assert.equal(code(parse(bad)), 'OUTPUT_SCHEMA', bad);
});
