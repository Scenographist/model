import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { ManualClock } from '../../src/core/clock.ts';
import { digestJson, sha256 } from '../../src/core/digest.ts';
import { Gateway } from '../../src/runtime/gateway.ts';
import { readRequest } from '../../src/service/contract.ts';
import { buildPrompt } from '../../src/service/service.ts';
import { fixtureBackend, fixtureGrant, fixtureProfile } from '../../src/testing/fixture-backend.ts';
import { ANSWER, cases, fresh, setup } from '../service/support.ts';

const vectors = JSON.parse(readFileSync(new URL('../../contracts/testing/prompt-budget/cases.v1.json', import.meta.url), 'utf8')) as {
  readonly templateOverhead: number;
  readonly examples: readonly { readonly id: string; readonly text: string; readonly inputTokens: number }[];
};
// A synthetic counter for the whole rendered turn, including five template tokens.
const count = (text: string): number => [...text].length + vectors.templateOverhead;
const output = { kind: 'text' } as const;

test('synthetic Unicode and template controls fit exactly and refuse one token over the window', async () => {
  for (const v of vectors.examples) {
    assert.equal(count(v.text), v.inputTokens, v.id);
    for (const headroom of [1, 0, -1]) {
      const p = fixtureProfile();
      const profile = fixtureProfile({ identity: { ...p.identity, contextTokens: v.inputTokens + 2 + headroom }, limits: { ...p.limits, maxOutputTokens: 2 } });
      const clock = new ManualClock(), backend = fixtureBackend(profile, { tokens: count, respond: () => 'ok' });
      const gateway = new Gateway({ profile, clock, deviceBytes: 8192, epoch: () => 1, backend, grant: fixtureGrant(digestJson(profile), clock.now()) });
      await gateway.load();
      const answer = await gateway.generate({ prompt: v.text, output, maxOutputTokens: 2 });
      assert.equal(answer.ok ? 'OK' : answer.code, headroom < 0 ? 'CONTEXT_EXCEEDED' : 'OK', v.id);
      assert.equal(backend.calls.includes('generate'), headroom >= 0, v.id);
      if (answer.ok) assert.deepEqual([answer.record.usage?.inputTokens, answer.record.evidence], [v.inputTokens, 'synthetic']);
    }
  }
});

test('the signed cumulative limit counts the complete tool round and preserves protected text', async () => {
  const instruction = 'Move café 漢字 🚀 and keep the supplied pin.';
  const instructionFields = [{ path: '/context/0/text', value: instruction }, { path: '/context/0/sha256', value: sha256(instruction) }];
  const base = readRequest(fresh(instructionFields));
  const input = '{"text":"ring"}', data = cases.tools.cases[1]!.result!;
  const first = count(buildPrompt(base, [])), second = count(buildPrompt(base, [{ tool: 'scene.find', input, result: data }]));
  assert.ok(second > first);
  for (const step of ['first', 'second']) for (const headroom of [1, 0, -1]) {
    const cap = first + (step === 'second' ? second : 0) + headroom;
    const body = fresh([...instructionFields, { path: '/budget/maxInputTokens', value: cap }]);
    const s = await setup(({ prompt }) => (JSON.parse(prompt) as { toolResults: unknown[] }).toolResults.length
      ? '{"answer":' + ANSWER + '}' : '{"tool":"scene.find","input":' + input + '}', { backend: { tokens: count } });
    const reply = await s.ask(body);
    const calls = step === 'first' && headroom < 0 ? 0 : step === 'first' || headroom < 0 ? 1 : 2;
    assert.deepEqual([s.prompts.length, reply.usage.inputTokens, reply.usage.toolCalls], [calls, [0, first, first + second][calls], calls > 0 ? 1 : 0]);
    assert.equal(reply.status, calls === 2 ? 'completed' : 'failed');
    assert.ok(reply.usage.inputTokens <= cap);
    assert.ok(s.prompts.every((p) => p.includes(instruction)));
    if (calls === 2) assert.ok(s.prompts[1]!.includes(JSON.stringify(data).slice(1, -1)));
  }
});

test('a backend cannot return a result or attributable usage when it disagrees with preflight', async () => {
  for (const [cap, observed] of [[20, 21], [25, 21], [25, 19]] as const) {
    const s = await setup(() => '{"answer":' + ANSWER + '}', { backend: { tokens: () => 20, usage: { inputTokens: observed } } });
    const reply = await s.ask(fresh([{ path: '/budget/maxInputTokens', value: cap }]));
    assert.equal(s.prompts.length, 1);
    assert.deepEqual([reply.status, reply.error?.code, reply.output, reply.usage.inputTokens], ['failed', 'PROTOCOL_ERROR', null, 0]);
    assert.equal(s.gateway.state, 'closed');
  }
});
