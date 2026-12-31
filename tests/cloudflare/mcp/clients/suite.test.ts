import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { sha256 } from '../../../../src/core/digest.ts';
import type { JsonObject } from '../../../../src/core/json-schema.ts';
import { ToolBridge } from '../../../../src/cloudflare/mcp/clients/bridge.ts';
import { CLAUDE_FILE, CODEX_FILE, clientRun, codexRun, REAL_RUNS, SDK_FILE, sdkRuns, simulatedRuns, verdict, type Run } from '../../../../src/cloudflare/mcp/clients/compatibility.ts';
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
  assert.deepEqual(r.notApplicable.map((n) => [n.scenario, n.client]), [['text', 'claude-code'], ['text', 'codex'], ['text', 'direct']], 'only the bridge reads text of a model');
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
  for (const c of CLIENTS) assert.deepEqual((await converse(c, scenario('discovery'))).outcomes[0]!.tools, ['change_plan', 'inventory_list', 'logs_summary', 'worker_inspect'], c);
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

test('an instruction in a name arrives as data, and an undeclared field drops the answer', async () => {
  for (const c of CLIENTS) for (const [name, code, seen] of [['poisoned', undefined, true], ['undeclared', 'PROVIDER', false]] as const) {
    const w = world(scenario(name)), client = clientFor(c, w);
    await client.open();
    const shown = await client.call('inventory.list', read), text = JSON.stringify(shown);
    assert.deepEqual([shown.result?.error?.code, text.includes(POISON), text.includes('\u202e')], [code, seen, false], `${c} ${name}`);
    assert.equal(w.jobs.provider.sends.length, 0);
  }
});

test('a stopped call is judged by the record of the server', async () => {
  for (const c of CLIENTS) {
    const s = scenario('cancelled-late'), w = world(s), t = await converse(c, s, { world: w });
    assert.deepEqual(t.outcomes.map((o) => [o.decision, o.status]), [['allowed', 'ok'], ['allowed', 'pending']], c);
    const early = await converse(c, scenario('cancelled'));
    assert.deepEqual([early.outcomes[0]!.decision, early.outcomes[0]!.code], ['cancelled', 'TIMEOUT'], c);
  }
});

test('a client that calls twice is noticed', async () => {
  const s = scenario('reads'), w = world(s), invoke = w.gateway.invoke.bind(w.gateway);
  w.gateway.invoke = async (...a) => { await invoke(...a); return invoke(...a); };
  const c = compare([await converse('direct', s), await converse('codex', s, { world: w })]);
  assert.deepEqual([...new Set(c.differences.map((d) => d.field))], ['decisionsStored', 'providerCalls']);
});

test('a client that shows another audit reference or other retry advice is noticed', async () => {
  const wrong = (m: JsonObject): JsonObject => (m['error'] ? { ...m, error: { ...(m['error'] as JsonObject), data: { code: 'DENIED', auditId: 'ref_wrong' } } } : m);
  await assert.rejects(converse('codex', scenario('unavailable'), { tamper: wrong }), /another audit reference/);
  const eager = (m: JsonObject): JsonObject => { const r = m['result'] as JsonObject | undefined, c = r?.['structuredContent'] as JsonObject | undefined; return c?.['error'] ? { ...m, result: { ...r, structuredContent: { ...c, error: { ...(c['error'] as JsonObject), retryable: true, retryAfterMs: 1 } } } } : m; };
  const c = compare([await converse('direct', scenario('denied')), await converse('codex', scenario('denied'), { tamper: eager })]);
  assert.deepEqual([...new Set(c.differences.map((d) => d.field))].sort(), ['faults', 'resultDigest', 'retryAfterMs', 'retryable'], 'the text no longer says the same');
});

const structured = (change: (r: JsonObject) => JsonObject, both = true) => (m: JsonObject): JsonObject => {
  const r = m['result'] as JsonObject | undefined;
  if (!r?.['structuredContent']) return m;
  const wrong = change(r['structuredContent'] as JsonObject);
  return { ...m, result: { ...r, structuredContent: wrong, ...(both ? { content: [{ type: 'text', text: JSON.stringify(wrong) }] } : {}) } };
};
const less = (o: JsonObject, ...names: string[]): JsonObject => Object.fromEntries(Object.entries(o).filter(([k]) => !names.includes(k)));

test('a wrong answer of the server is never agreement', async () => {
  for (const c of ['claude-code', 'codex'] as const) {
    const with_ = async (name: string, tamper: (m: JsonObject) => JsonObject) => compare([await converse('direct', scenario(name)), await converse(c, scenario(name), { tamper })]);
    const fields = async (name: string, tamper: (m: JsonObject) => JsonObject) => { const r = await with_(name, tamper); return [...new Set([...r.differences, ...r.unexpected].map((d) => d.field))].sort(); };
    await assert.rejects(converse(c, scenario('reads'), { tamper: structured((r) => less(r, 'auditId')) }), /another audit reference/);
    await assert.rejects(converse(c, scenario('unavailable'), { tamper: (m) => (m['error'] ? { ...m, error: { ...(m['error'] as JsonObject), data: { code: 'DENIED' } } } : m) }), /another audit reference/);
    assert.deepEqual(await fields('reads', structured((r) => ({ ...r, requestId: requestId(9) }))), ['requestId', 'resultDigest'], c);
    assert.deepEqual(await fields('reads', structured((r) => ({ ...r, v: 9 }))), ['faults', 'resultDigest'], c);
    assert.deepEqual(await fields('reads', structured((r) => ({ ...r, observedAt: '2020-01-01T00:00:00.000Z' }))), ['resultDigest'], c);
    assert.deepEqual(await fields('denied', structured((r) => less(r, 'evidenceRefs', 'warnings'))), ['faults', 'resultDigest'], c);
    assert.deepEqual(await fields('reads', (m) => { const r = m['result'] as JsonObject | undefined; return r && 'isError' in r ? { ...m, result: { ...r, isError: !r['isError'] } } : m; }), ['faults'], c);
    const list = (change: (t: JsonObject) => JsonObject) => (m: JsonObject): JsonObject => { const r = m['result'] as JsonObject | undefined; return Array.isArray(r?.['tools']) ? { ...m, result: { ...r, tools: (r['tools'] as JsonObject[]).map(change) } } : m; };
    assert.deepEqual(await fields('discovery', list((t) => ({ ...t, annotations: { readOnlyHint: false, destructiveHint: true } }))), ['faults'], c);
    assert.deepEqual(await fields('discovery', list((t) => less(t, 'outputSchema'))), ['faults'], c);
  }
  // Each style reads one form. A difference between the two forms shows for both.
  for (const c of ['claude-code', 'codex'] as const) assert.ok(compare([await converse(c, scenario('reads'), { tamper: structured((r) => ({ ...r, warnings: [] }), false) })]).unexpected.some((u) => u.field === 'faults'), c);
});

test('an answer to another request is wrong also when all clients get it', async () => {
  const s = scenario('reads'), all = [];
  for (const c of CLIENTS) {
    const w = world(s), invoke = w.gateway.invoke.bind(w.gateway);
    w.gateway.invoke = async (...a) => { const r = await invoke(...a); return { ...r, result: { ...r.result, requestId: requestId(99) } }; };
    all.push(await converse(c, s, { world: w }));
  }
  const r = compare(all);
  assert.deepEqual(r.differences, []);
  assert.deepEqual(r.unexpected.map((u) => [u.client, u.step, u.field]), CLIENTS.flatMap((c) => [0, 1].map((n) => [c, n, 'requestId'])));
});

test('the client that is alone is named, also when it is the direct one', async () => {
  const { transcripts } = await runSuite([scenario('reads')]);
  for (const odd of CLIENTS) {
    const changed = transcripts.map((t) => (t.client === odd ? { ...t, outcomes: t.outcomes.map((o) => ({ ...o, status: 'partial' })) } : t));
    assert.deepEqual(compare(changed).differences.map((d) => [d.client, d.step, d.field]), [[odd, 0, 'status'], [odd, 1, 'status']]);
  }
});

test('where models read different fields, the published record says so', async () => {
  const { modelReads } = JSON.parse((await contractFiles())['transcripts.json']!) as { modelReads: { scenario: string; step: number; reads: Record<string, string[]> }[] };
  assert.deepEqual(modelReads.map((m) => [m.scenario, m.step]), [['unavailable', 1], ['unavailable', 2]], 'only for a tool that is not offered');
  for (const { reads } of modelReads) {
    assert.deepEqual([reads['claude-code'], reads['codex']], [['message'], ['message']]);
    for (const c of ['mlx', 'direct']) assert.ok(reads[c]!.includes('status') && reads[c]!.includes('error'), c);
  }
});

test('the server that the templates start holds the published conversations that need nothing more', async () => {
  const published = JSON.parse(readFileSync(new URL('../../../../contracts/cloudflare/mcp/clients/transcripts.json', import.meta.url), 'utf8')) as { profileAlias: string; scenarios: { name: string; needs: string[]; steps: { kind: string; tool?: string; input?: unknown; cancel?: true }[]; outcomes: { decision: string; status: string | null; code: string | null; tools: string[]; hasNext: boolean }[] }[] };
  const l = launchFor(published.profileAlias), free = published.scenarios.filter((s) => !s.needs.length && s.steps.every((x) => x.kind !== 'text'));
  assert.deepEqual(free.map((s) => s.name), ['discovery', 'reads', 'pages', 'invalid', 'unavailable']);
  for (const s of free) {
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', ...l.args], { env: { PATH: process.env['PATH'] }, stdio: ['pipe', 'pipe', 'ignore'] }), waiting = new Map<number, (m: JsonObject) => void>();
    let rest = '', id = 0, cursor = '';
    child.stdout.on('data', (b: Buffer) => { const lines = (rest + b.toString()).split('\n'); rest = lines.pop()!; for (const line of lines) { const m = JSON.parse(line) as JsonObject; waiting.get(m['id'] as number)?.(m); } });
    const ask = (method: string, params: JsonObject): Promise<JsonObject> => new Promise((done) => { waiting.set(++id, done); child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`); });
    try {
      await ask('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
      child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
      for (const [i, x] of s.steps.entries()) {
        const want = s.outcomes[i]!;
        // A cursor belongs to a session, and this server starts a new one with each process, so the connection stays.
        if (x.kind === 'reconnect') continue;
        if (x.kind === 'discover') { const r = (await ask('tools/list', {}))['result'] as { tools: { name: string }[] }; assert.deepEqual(r.tools.map((t) => t.name), want.tools); continue; }
        const m = await ask('tools/call', { name: x.tool!.replaceAll('.', '_'), arguments: JSON.parse(JSON.stringify(x.input).replace('$cursor', cursor)) as unknown });
        if (want.decision === 'not-offered') { assert.match(String((m['error'] as JsonObject)['message']), /^Unknown tool/); continue; }
        const r = (m['result'] as JsonObject)['structuredContent'] as { status: string; error?: { code: string }; next?: string };
        cursor = r.next ?? cursor;
        assert.deepEqual([r.status, r.error?.code ?? null, r.next !== undefined], [want.status, want.code, want.hasNext], `${s.name} ${i}`);
      }
    } finally { child.stdin.end(); child.kill(); }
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
  assert.equal((await b.turn(turn([], 'You can import resources later.'))).kind, 'text');
  // Text that made the older patterns take seconds.
  const t0 = performance.now();
  for (const part of ['SELECT ', '"name": ', '\n \t', '; ', 'inventory_list ']) b.looksExecutable(part.repeat(200_000));
  assert.ok(performance.now() - t0 < 2_000);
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
  for (const bad of [null, {}, { message: null }, turn([null]), turn([{ id: 'a' }]), turn([{ ...toolCall(args), id: '' }]), turn([{ ...toolCall(args), type: 'code_interpreter' }]), { finish_reason: 'function_call', message: { content: null, function_call: { name: 'inventory_list', arguments: args } } }, { message: { content: [{ type: 'text', text: '```sh\nwrangler deploy\n```' }] } }, { message: { tool_calls: 'x' } }]) assert.equal((await b.turn(bad)).kind, 'refused');
  assert.equal(w.jobs.audit.decisions.size, 0);
  const t = await b.turn(turn([toolCall('{"v":1,'), toolCall('[]', 'b')]));
  assert.deepEqual(t.kind === 'results' && t.calls.map((c) => c.result.error?.code), ['INVALID', 'INVALID']);
  assert.equal(w.jobs.audit.decisions.size, 2);
  assert.equal(w.broker.calls.length, 0);
});

test('a result that is too large for the model is named, not cut', async () => {
  const w = world(scenario('reads')), b = new ToolBridge({ gateway: w.gateway, toolSupport: true, maxResultBytes: 512 });
  const t = await b.turn(turn([toolCall(JSON.stringify(read))]));
  assert.ok(t.kind === 'results');
  const note = JSON.parse(t.messages[0]!.content) as Record<string, unknown>;
  assert.deepEqual([note['notShown'], note['auditId']], ['result-too-large', t.calls[0]!.result.auditId]);
  assert.ok(Buffer.byteLength(t.messages[0]!.content) <= 512);
  assert.throws(() => new ToolBridge({ gateway: w.gateway, toolSupport: true, maxResultBytes: 100 }), RangeError);
});

test('the templates hold no credential and start only the reviewed server', () => {
  assert.deepEqual(JSON.parse(claudeCode('fixture-stage')), { mcpServers: { cloudflare_fixture: { type: 'stdio', command: 'node', args: [MAIN, '--profile', 'fixture-stage'], env: {} } } });
  assert.match(codex('fixture-gallery'), /enabled_tools = \["inventory_list", "worker_inspect"\]/);
  const good = launchFor('fixture-stage');
  for (const bad of [{ ...good, command: 'sh' }, { ...good, command: 'npx' }, { ...good, args: ['-e', 'x', 'y'] }, { ...good, args: [...good.args, '--token'] }, { ...good, args: [MAIN, '--profile', 'live'] }, { ...good, env: { CLOUDFLARE_ANY: 'x' } }, { ...good, url: 'https://x.example' }]) assert.throws(() => checkLaunch(bad), /CLIENT_LAUNCH/);
});

test('a simulation is never called tested', async () => {
  const report = await runSuite([scenario('reads')]), sims = simulatedRuns(report), RUNS = [...sims, ...REAL_RUNS];
  for (const c of CLIENTS) assert.equal(verdict(c, RUNS), c === 'claude-code' || c === 'codex' ? 'tested-without-model' : 'simulated-only');
  assert.equal(verdict('claude-code', sims), 'simulated-only', 'without the recorded run of the program');
  assert.equal(verdict('codex', sims), 'simulated-only');
  const odd = simulatedRuns({ ...report, differences: [{ scenario: 'reads', step: 0, client: 'codex', field: 'code' }] });
  assert.deepEqual([verdict('codex', odd), verdict('mlx', odd)], ['simulated-differs', 'simulated-only'], 'a simulation says nothing about the real program, also when it fails');
  assert.equal(verdict('mcp-typescript-sdk-2', RUNS), 'sdk-tested');
  assert.equal(verdict('other', RUNS), 'unknown');
  const evidence = { file: 'x.json', serverCommit: 'a'.repeat(40), scriptSha256: 'b'.repeat(64), resultsSha256: 'c'.repeat(64) };
  const real: Run = { client: 'codex', kind: 'client', version: '1.0.0', protocol: '2025-11-25', day: '2026-01-01', how: 'x', outcome: 'agreed', evidence };
  assert.equal(verdict('codex', [...RUNS, real]), 'tested');
  assert.equal(verdict('codex', [real, { ...real, outcome: 'differed' }]), 'not-compatible');
  for (const bad of [{ ...real, version: null }, { ...real, day: null }, { ...real, how: '' }, less(real as unknown as JsonObject, 'evidence') as unknown as Run, ...Object.keys(evidence).map((k) => ({ ...real, evidence: { ...evidence, [k]: '' } })), { ...real, kind: 'simulated' as const }]) assert.throws(() => verdict('codex', [bad]), /COMPATIBILITY_EVIDENCE/);
});

test('an SDK run counts as far as its record goes', () => {
  const at = (f: string) => readFileSync(new URL(`../../../../${f}`, import.meta.url), 'utf8'), source = at(SDK_FILE);
  const e = JSON.parse(source) as { scriptSha256: string; runs: JsonObject[]; packages: JsonObject[] };
  assert.equal(e.scriptSha256, sha256(at('tests/cloudflare/mcp/clients/sdk-run.mjs')), 'the script is the one that ran');
  assert.deepEqual(sdkRuns(source).map((r) => r.outcome), ['agreed', 'agreed']);
  for (const [k, v] of Object.entries({ read: 'partial', secondPage: 0, denied: 'ok', invalid: 'none', unavailable: 'ok', hidden: 'ok', schemaErrors: 1, tools: ['inventory_list'] })) {
    assert.deepEqual(sdkRuns(JSON.stringify({ ...e, runs: e.runs.map((r, i) => (i === 3 ? { ...r, [k]: v } : r)) })).map((r) => r.outcome), ['agreed', 'differed'], k);
  }
  for (const bad of [{ ...e, note: 'x' }, { ...e, serverCommit: 'main' }, { ...e, runs: e.runs.slice(1) }]) assert.throws(() => sdkRuns(JSON.stringify(bad)), /COMPATIBILITY_EVIDENCE/);
});

test('the run of the real Claude Code counts as far as its record goes', () => {
  const at = (f: string) => readFileSync(new URL(`../../../../${f}`, import.meta.url), 'utf8'), source = at(CLAUDE_FILE), e = JSON.parse(source) as JsonObject;
  assert.equal(e['scriptSha256'], sha256(at('tests/cloudflare/mcp/clients/claude-code-run.mjs')), 'the script is the one that ran');
  const run = clientRun(source);
  assert.deepEqual([run.kind, run.outcome, run.version, run.protocol], ['client', 'agreed', '2.1.358', '2026-07-28']);
  assert.match(run.how, /took the place of the model/);
  for (const r of REAL_RUNS) assert.ok(Date.parse(r.day!) <= Date.now(), 'nobody ran it in the future');
  for (const bad of [{ day: '9999-99-99' }, { day: '2026-02-30' }, { protocol: 'none' }, { evidence: { ...run.evidence!, scriptSha256: '0'.repeat(64) } }, { evidence: { ...run.evidence!, serverCommit: '0'.repeat(40) } }]) assert.throws(() => verdict('claude-code', [{ ...run, ...bad }]), /COMPATIBILITY_EVIDENCE/);
  for (const [k, v] of Object.entries({ connected: 'failed', exit: 1, read: 'partial', secondPage: 0, denied: 'ok', invalid: 'none', unavailable: 'ok', hidden: 'ok', tools: ['inventory_list'], callsReceived: ['inventory_list'], sameAnswers: false })) assert.equal(clientRun(JSON.stringify({ ...e, [k]: v })).outcome, 'differed', k);
  const jobs = e['jobs'] as JsonObject, server = jobs['server'] as JsonObject;
  for (const [k, v] of Object.entries({ exit: 1, tools: ['job_get'], submitted: 'ok', waiting: 'ok', finished: 'unknown', cancelled: 'done', tooLong: 'ok', cancelSent: false, beforeRevocation: 'denied', listsRead: 1, afterRevocation: 'ok', callsReceived: ['job_get'] })) assert.equal(clientRun(JSON.stringify({ ...e, jobs: { ...jobs, [k]: v } })).outcome, 'differed', k);
  for (const [k, v] of Object.entries({ sends: 2, effects: 2, stopped: 0, revoked: false })) assert.equal(clientRun(JSON.stringify({ ...e, jobs: { ...jobs, server: { ...server, [k]: v } } })).outcome, 'differed', k);
  for (const bad of [{ ...e, jobs: {} }, { ...e, note: 'x' }, { ...e, model: 'hosted' }, { ...e, client: 'codex' }, { ...e, serverCommit: 'main' }, { ...e, protocol: 'none' }, { ...e, network: 'open' }]) assert.throws(() => clientRun(JSON.stringify(bad)), /COMPATIBILITY_EVIDENCE/);
});

test('the real Codex record qualifies only its observed fixture calls without a model', () => {
  const at = (f: string) => readFileSync(new URL(`../../../../${f}`, import.meta.url), 'utf8');
  const source = at(CODEX_FILE), e = JSON.parse(source) as { scriptSha256: string; calls: JsonObject[] };
  assert.equal(e.scriptSha256, sha256(at('tests/cloudflare/mcp/clients/codex-run.py')));
  const real = codexRun(source);
  assert.deepEqual([real.kind, real.model, real.outcome, real.protocol], ['client', 'scripted', 'agreed', '2025-06-18']);
  assert.equal(verdict('codex', [real]), 'tested-without-model');
  for (const wrong of [
    { calls: e.calls.slice(0, 1) },
    { callsReceived: ['inventory_list', 'inventory_list', 'inventory_list'] },
    { calls: [e.calls[0], { status: 'ok', code: null, sameAnswers: true }] },
    { calls: [{ ...e.calls[0], sameAnswers: false }, e.calls[1]] },
  ]) assert.equal(codexRun(JSON.stringify({ ...e, ...wrong })).outcome, 'differed');
  for (const bad of [{ network: 'open' }, { model: 'hosted' }, { unexpected: true }]) assert.throws(() => codexRun(JSON.stringify({ ...e, ...bad })), /COMPATIBILITY_EVIDENCE/);
});

test('a fixed value may be written as const or as enum, and nothing else may differ', () => {
  assert.deepEqual(sameMeaning({ const: 1 }), sameMeaning({ enum: [1] }));
  assert.notDeepEqual(sameMeaning({ type: 'string', maxLength: 4 }), sameMeaning({ type: 'string' }));
});

test('the published client contracts are current', async () => {
  for (const [name, text] of Object.entries(await contractFiles())) assert.equal(readFileSync(new URL(`../../../../contracts/cloudflare/mcp/clients/${name}`, import.meta.url), 'utf8'), text, name);
});
