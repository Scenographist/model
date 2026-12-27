import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sha256 } from '../../src/core/digest.ts';
import { checkSchema } from '../../src/core/json-schema.ts';
import { Refusal } from '../../src/core/refusal.ts';
import { CASES_SHA256, casesText, CONTRACT_SHA256, contractText, readRequest, readResponse, sign, signatureMatches } from '../../src/service/contract.ts';
import { callTool, readScene } from '../../src/service/scene-tools.ts';
import { apply, cases } from './support.ts';

const outcome = (work: () => unknown): string | null => {
  try { work(); return null; } catch (error) {
    if (error instanceof Refusal) return error.code;
    throw error;
  }
};

test('the contract and its cases are the ones both repositories pinned', () => {
  assert.equal(sha256(contractText()), CONTRACT_SHA256);
  assert.equal(sha256(casesText()), CASES_SHA256);
  assert.equal(sha256(cases.request.text), cases.request.sha256);
  for (const schema of Object.values((JSON.parse(contractText()) as { schemas: Record<string, unknown> }).schemas)) checkSchema(schema);
});

for (const c of cases.request.cases) test(`request: ${c.name}`, () => assert.equal(outcome(() => readRequest(apply(cases.request.text, c.changes))), c.code));
for (const c of cases.response.cases) {
  test(`response: ${c.name}`, () => assert.equal(outcome(() => readResponse(apply(cases.response.text, c.changes), readRequest(cases.request.text), cases.request.text)), c.code));
}

test('scene tools give the shared answers, and refuse other arguments', () => {
  const scene = readScene(readRequest(cases.request.text).context[1]?.text ?? '');
  for (const { tool, input, result } of cases.tools.cases) {
    if (result === null) assert.equal(outcome(() => callTool(scene, tool, input)), 'INVALID_TOOL_ARGUMENTS');
    else assert.equal(callTool(scene, tool, input), result, `${tool} ${JSON.stringify(input)}`);
  }
});

test('a scene that cannot be read is refused, not guessed', () => {
  const o = { id: 'a', name: 'A', kind: 'prop', position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, size: {} };
  for (const bad of ['', '[]', '{"objects":[]}', JSON.stringify({ bounds: {}, objects: [o, o] }), JSON.stringify({ bounds: {}, objects: [{ ...o, position: { x: 0, y: 0 } }] }), '{"bounds":{},"objects":[],"objects":[]}']) {
    assert.equal(outcome(() => readScene(bad)), 'SCENE_UNREADABLE', bad);
  }
});

test('signatures match the shared example and are bound to direction, path and body', () => {
  const s = cases.signature, key = Buffer.from(s.keyHex, 'hex');
  assert.equal(sign(key, 'request', s.path, s, s.body), s.request);
  assert.equal(sign(key, 'response', s.path, s, s.body), s.response);
  assert.equal(signatureMatches(key, 'request', s.path, { ...s, signature: s.request }, s.body), true);
  assert.equal(signatureMatches(key, 'response', s.path, { ...s, signature: s.request }, s.body), false);
  assert.equal(signatureMatches(key, 'request', '/v1/cancellations', { ...s, signature: s.request }, s.body), false);
  assert.equal(signatureMatches(key, 'request', s.path, { ...s, signature: s.request }, '{ }'), false);
  assert.equal(outcome(() => sign(Buffer.alloc(31), 'request', s.path, s, '')), 'KEY_TOO_SHORT');
});
