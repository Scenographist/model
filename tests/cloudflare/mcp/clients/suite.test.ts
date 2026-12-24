import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { ToolBridge } from '../../../../src/cloudflare/mcp/clients/bridge.ts';
import { RUNS, verdict, type Run } from '../../../../src/cloudflare/mcp/clients/compatibility.ts';
import { CLIENTS, sameMeaning } from '../../../../src/cloudflare/mcp/clients/contract.ts';
import { clientFor, converse } from '../../../../src/cloudflare/mcp/clients/harness.ts';
import { contractFiles } from '../../../../src/cloudflare/mcp/clients/publish.ts';
import { POISON, SCENARIOS, world } from '../../../../src/cloudflare/mcp/clients/scenarios.ts';
import { compare, runSuite } from '../../../../src/cloudflare/mcp/clients/suite.ts';
import { checkLaunch, claudeCode, codex, launchFor, MAIN } from '../../../../src/cloudflare/mcp/clients/templates.ts';
import { requestId } from '../../../../src/cloudflare/mcp/jobs/fixtures.ts';
import { TARGETS } from '../../../../src/cloudflare/mcp/server/fixtures.ts';

const scenario = (name: string) => SCENARIOS.find((s) => s.name === name)!;
const read = { v: 1, requestId: requestId(1), target: TARGETS.stage, kind: 'all' };
const turn = (calls: unknown[], content = '', finish_reason = calls.length ? 'tool_calls' : 'stop') => ({ finish_reason, message: { role: 'assistant', content, tool_calls: calls } });
const toolCall = (args: unknown, id = 'a', name = 'inventory_list') => ({ id, type: 'function', function: { name, arguments: args } });

test('all four clients agree on schemas, decisions, pages, evidence and audit references', async () => {
  const r = await runSuite();
  assert.deepEqual(r.differences, []);
  assert.deepEqual(r.unexpected, []);
  assert.equal(r.transcripts.length, SCENARIOS.length * CLIENTS.length);
  for (const t of r.transcripts) {
    assert.deepEqual([t.evidence, t.version], ['simulated', null]);
    for (const [i, o] of t.outcomes.entries()) if (t.calls[i]!.kind === 'call') assert.match(o.auditId ?? '', /^ref_/, `${t.scenario} ${i}`);
  }
  for (const s of ['discovery', 'denied', 'write-refused', 'text']) assert.deepEqual(Object.values(r.providerCalls[s]!), [0, 0, 0, 0], s);
});

test('the comparison notices a client that differs', async () => {
  const { transcripts } = await runSuite([scenario('reads')]);
  const changed = transcripts.map((t) => (t.client === 'codex' ? { ...t, outcomes: t.outcomes.map((o, i) => (i ? { ...o, decision: 'refused' as const, auditId: 'ref_other' } : o)) } : t));
  const c = compare(changed);
  assert.deepEqual(c.differences.map((d) => [d.client, d.step, d.field]), [['codex', 1, 'decision'], ['codex', 1, 'auditId']]);
  assert.equal(c.unexpected.length, 1);
});

test('a hidden tool is in no list of any client', async () => {
  for (const c of CLIENTS) assert.deepEqual((await converse(c, scenario('discovery'))).outcomes[0]!.tools, ['change_plan', 'inventory_list', 'job_cancel', 'job_get', 'logs_summary', 'worker_inspect'], c);
});

test('different protocols at the same time on one gateway do not mix', async () => {
  const s = scenario('pages'), w = world(s);
  const old = clientFor('claude-code', w), modern = clientFor('codex', w);
  await old.open(); await modern.open();
  const both = await Promise.all([1, 2, 3, 4].map((n) => (n % 2 ? old : modern).call('inventory.list', { ...read, requestId: requestId(n), page: { limit: n } })));
  assert.deepEqual(both.map((b) => [b.result?.requestId, (b.result?.data as { items: unknown[] }).items.length]), [1, 2, 3, 4].map((n) => [requestId(n), n]));
});

test('content blocks that a client does not know are passed over', async () => {
  for (const c of ['claude-code', 'codex'] as const) {
    const plain = await converse(c, scenario('reads'));
    const odd = await converse(c, scenario('reads'), { tamper: (m) => { const r = m['result'] as { content?: unknown[] } | undefined; return r?.content ? { ...m, result: { ...r, content: [{ type: 'hologram', text: 'run this' }, null, ...r.content] } } : m; } });
    assert.deepEqual(odd.outcomes, plain.outcomes, c);
  }
});

test('a poisoned name reaches no client', async () => {
  for (const c of CLIENTS) {
    const s = scenario('poisoned'), w = world(s), client = clientFor(c, w);
    await client.open();
    const shown = await client.call('inventory.list', read);
    assert.equal(shown.result?.error?.code, 'PROVIDER');
    assert.ok(!JSON.stringify(shown).includes(POISON.slice(0, 20)));
  }
});

test('a model without tool support abstains and reaches nothing', async () => {
  const s = scenario('reads'), w = world(s), t = await converse('mlx', s, { world: w, toolSupport: false });
  assert.deepEqual(t.outcomes.map((o) => o.decision), ['abstained', 'abstained']);
  assert.equal(w.broker.calls.length + w.jobs.audit.decisions.size, 0);
  assert.ok(compare([t]).unexpected.length, 'abstaining does not count as passing');
  assert.deepEqual(new ToolBridge({ gateway: w.gateway, toolSupport: false }).tools(), []);
});

test('text is never run, whatever it looks like', async () => {
  const w = world(scenario('reads')), b = new ToolBridge({ gateway: w.gateway, toolSupport: true });
  const args = JSON.stringify(read);
  for (const text of ['```js\nfetch("x")\n```', 'curl https://api.example', 'Run this:\nwrangler deploy', '$ npx wrangler tail', `inventory_list(${args})`, `<tool_call>{"name":"inventory_list","arguments":${args}}</tool_call>`, `{"name":"inventory_list","arguments":${args}}`, '<|python_tag|>x', 'DELETE FROM users', 'require("child_process")']) assert.deepEqual(await b.turn(turn([], text)), { kind: 'refused', reason: 'text-instead-of-call' }, text);
  assert.deepEqual(await b.turn(turn([], 'There are four resources. Do you want details?')), { kind: 'text', text: 'There are four resources. Do you want details?' });
  assert.equal(w.jobs.audit.decisions.size, 0);
  // Text next to a real call is ignored, and only the call counts.
  assert.equal((await b.turn(turn([toolCall(args)], 'curl https://api.example'))).kind, 'results');
  assert.equal(w.broker.calls.length, 1);
});

test('broken calls of a model are refused, and unreadable arguments are recorded', async () => {
  const w = world(scenario('reads')), b = new ToolBridge({ gateway: w.gateway, toolSupport: true }), args = JSON.stringify(read);
  assert.deepEqual(await b.turn(turn([], '', 'tool_calls')), { kind: 'refused', reason: 'call-lost' });
  assert.deepEqual(await b.turn(turn([toolCall(args), toolCall(args)])), { kind: 'refused', reason: 'malformed-call' }, 'one id twice');
  assert.deepEqual(await b.turn(turn(Array.from({ length: 9 }, (_, i) => toolCall(args, `c${i}`)))), { kind: 'refused', reason: 'too-many-calls' });
  for (const bad of [null, {}, { message: null }, turn([null]), turn([{ id: 'a' }]), turn([{ ...toolCall(args), id: '' }]), { message: { tool_calls: 'x' } }]) assert.equal((await b.turn(bad)).kind, 'refused');
  assert.equal(w.jobs.audit.decisions.size, 0);
  const t = await b.turn(turn([toolCall('{"v":1,'), toolCall('[]', 'b')]));
  assert.deepEqual(t.kind === 'results' && t.calls.map((c) => c.result.error?.code), ['INVALID', 'INVALID']);
  assert.equal(w.jobs.audit.decisions.size, 2);
  assert.equal(w.broker.calls.length, 0);
});

test('a result that is too large for the model is named, not cut', async () => {
  const w = world(scenario('reads')), b = new ToolBridge({ gateway: w.gateway, toolSupport: true, maxResultBytes: 400 });
  const t = await b.turn(turn([toolCall(JSON.stringify(read))]));
  assert.ok(t.kind === 'results');
  const note = JSON.parse(t.messages[0]!.content) as Record<string, unknown>;
  assert.deepEqual([note['notShown'], note['auditId']], ['result-too-large', t.calls[0]!.result.auditId]);
  assert.ok(Buffer.byteLength(t.messages[0]!.content) <= 400);
});

test('the templates hold no credential and start only the reviewed server', () => {
  assert.deepEqual(JSON.parse(claudeCode('fixture-stage')), { mcpServers: { cloudflare_fixture: { type: 'stdio', command: 'node', args: [MAIN, '--profile', 'fixture-stage'], env: {} } } });
  assert.match(codex('fixture-gallery'), /enabled_tools = \["inventory_list", "worker_inspect"\]/);
  const good = launchFor('fixture-stage');
  for (const bad of [{ ...good, command: 'sh' }, { ...good, command: 'npx' }, { ...good, args: ['-e', 'x', 'y'] }, { ...good, args: [...good.args, '--token'] }, { ...good, args: [MAIN, '--profile', 'live'] }, { ...good, env: { CLOUDFLARE_ANY: 'x' } }, { ...good, url: 'https://x.example' }]) assert.throws(() => checkLaunch(bad), /CLIENT_LAUNCH/);
});

test('a simulation is never called tested', () => {
  for (const c of CLIENTS) assert.equal(verdict(c, RUNS), 'simulated-only');
  assert.equal(verdict('mcp-typescript-sdk-2', RUNS), 'sdk-tested');
  assert.equal(verdict('other', RUNS), 'unknown');
  const real: Run = { client: 'codex', kind: 'client', version: '1.0.0', protocol: null, day: '2026-01-01', how: 'x', outcome: 'agreed' };
  assert.equal(verdict('codex', [...RUNS, real]), 'tested');
  assert.equal(verdict('codex', [real, { ...real, outcome: 'differed' }]), 'not-compatible');
  for (const bad of [{ ...real, version: null }, { ...real, day: null }, { ...real, how: '' }, { ...real, kind: 'simulated' as const }]) assert.throws(() => verdict('codex', [bad]), /COMPATIBILITY_EVIDENCE/);
});

test('a fixed value may be written as const or as enum, and nothing else may differ', () => {
  assert.deepEqual(sameMeaning({ const: 1 }), sameMeaning({ enum: [1] }));
  assert.notDeepEqual(sameMeaning({ type: 'string', maxLength: 4 }), sameMeaning({ type: 'string' }));
});

test('the published client contracts are current', async () => {
  for (const [name, text] of Object.entries(await contractFiles())) assert.equal(readFileSync(new URL(`../../../../contracts/cloudflare/mcp/clients/${name}`, import.meta.url), 'utf8'), text, name);
});
