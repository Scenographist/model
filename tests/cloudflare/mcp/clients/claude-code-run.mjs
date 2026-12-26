// Runs the installed Claude Code program against the fixture server and records what it saw.
// Not part of `npm test`: CI does not have the program. By hand, from a clean checkout:
//   unshare -rn node tests/cloudflare/mcp/clients/claude-code-run.mjs <path of claude> <YYYY-MM-DD> <file for the record>
// The program is real and the model is not. A small server on this machine takes the place of the
// model and asks for a fixed list of tool calls, so no model is called and nothing is spent.
// `unshare -rn` gives the run a network of its own that has only a loopback device, and without
// that it stops, so nothing can leave the machine. The program gets an empty home folder and no
// credential, and the run stops where settings for the whole machine exist. This shows that
// Claude Code starts the server, offers its tools and carries calls and answers. It says nothing
// about which tools a model would choose.
import { execFile, execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { refOf, TARGETS } from '../../../../src/cloudflare/mcp/server/fixtures.ts';

const [program, day, out] = [resolve(process.argv[2]), process.argv[3], resolve(process.argv[4])];
const devices = readFileSync('/proc/net/dev', 'utf8').split('\n').slice(2).map((l) => l.split(':')[0].trim()).filter(Boolean);
if (devices.join() !== 'lo') throw new Error('start this with unshare -rn, so that it has no network');
if (existsSync('/etc/claude-code')) throw new Error('this machine has settings of its own for Claude Code');
// A new network starts with its loopback device switched off: SIOCSIFFLAGS with IFF_UP and IFF_RUNNING.
execFileSync('python3', ['-I', '-c', "import fcntl,socket,struct;fcntl.ioctl(socket.socket(),0x8914,struct.pack('16sh14x',b'lo',0x41))"]);
const root = fileURLToPath(new URL('../../../../', import.meta.url)), git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
if (git('status', '--porcelain', '--', 'src', 'contracts/cloudflare/mcp/clients/claude-code.mcp.json', 'tests/cloudflare/mcp/clients/jobs-server.mjs')) throw new Error('src, the settings or the server with jobs have changes that no commit holds');
const template = join(root, 'contracts/cloudflare/mcp/clients/claude-code.mcp.json'), NAME = 'cloudflare_fixture', PREFIX = `mcp__${NAME}__`;
const home = mkdtempSync(join(tmpdir(), 'claude-code-run-'));

/** The calls that the stand-in for the model asks for, one after the other. */
const base = () => ({ v: 1, requestId: randomUUID(), target: TARGETS.stage });
const reads = [
  ['read', 'inventory_list', () => ({ ...base(), kind: 'all', page: { limit: 2 } })],
  ['secondPage', 'inventory_list', (seen) => ({ ...base(), kind: 'all', page: { limit: 2, cursor: seen.read.next } })],
  ['denied', 'inventory_list', () => ({ ...base(), target: TARGETS.gallery, kind: 'all' })],
  ['invalid', 'inventory_list', () => ({ ...base(), kind: 'all', page: { limit: 0 } })],
  ['unavailable', 'logs_summary', () => ({ ...base(), window: { from: '2026-01-01T00:00:00.000Z', to: '2026-01-01T01:00:00.000Z' } })],
  ['hidden', 'preview_toggle', () => ({ ...base() })],
];
/** The second run, against jobs-server.mjs. That file says what each call does there. */
const job = (step) => (seen) => ({ ...base(), target: TARGETS.stageApi, jobRef: seen[step].data.ref });
const lives = [
  ['submitted', 'preview_toggle', () => ({ ...base(), target: TARGETS.stageApi, planRef: refOf('plan 1') })],
  ['waiting', 'job_get', job('submitted')],
  ['finished', 'job_get', job('submitted')],
  ['second', 'preview_toggle', () => ({ ...base(), target: TARGETS.stageApi, planRef: refOf('plan 2') })],
  ['cancelled', 'job_cancel', job('second')],
  ['tooLong', 'worker_inspect', () => ({ ...base(), target: TARGETS.stageApi })],
  ['beforeRevocation', 'change_plan', () => ({ ...base(), target: TARGETS.stageApi, setting: 'observability', enabled: true })],
  ['afterRevocation', 'inventory_list', () => ({ ...base(), kind: 'all' })],
];
let plan = reads, offered = null;
const seen = {}, asked = {}, texts = {};
const textOf = (c) => (typeof c === 'string' ? c : (c ?? []).filter((p) => p.type === 'text').map((p) => p.text).join(''));
function answer(body) {
  const tools = (body.tools ?? []).map((t) => t.name).filter((n) => n.startsWith(PREFIX));
  if (!tools.length) return { type: 'text', text: 'ok' };
  offered ??= tools.map((n) => n.slice(PREFIX.length)).sort();
  for (const m of body.messages) if (m.role === 'user' && Array.isArray(m.content)) for (const p of m.content) if (p.type === 'tool_result' && asked[p.tool_use_id] && !(asked[p.tool_use_id] in seen)) {
    const text = textOf(p.content), step = asked[p.tool_use_id];
    texts[step] = text;
    try { seen[step] = JSON.parse(text); } catch { seen[step] = { status: 'no-result' }; }
  }
  const next = plan[Object.keys(seen).length];
  if (!next) return { type: 'text', text: 'done' };
  const id = `toolu_${randomUUID().replaceAll('-', '').slice(0, 24)}`;
  asked[id] = next[0];
  return { type: 'tool_use', id, name: PREFIX + next[1], input: next[2](seen) };
}
const model = createServer((q, r) => {
  let raw = '';
  q.on('data', (c) => { raw += c; });
  q.on('end', () => {
    if (!q.url.startsWith('/v1/messages')) { r.writeHead(404).end('{}'); return; }
    const body = JSON.parse(raw || '{}');
    if (q.url.includes('count_tokens')) { r.writeHead(200, { 'content-type': 'application/json' }).end('{"input_tokens":1}'); return; }
    const block = answer(body), stop = block.type === 'tool_use' ? 'tool_use' : 'end_turn', message = { id: `msg_${randomUUID().slice(0, 8)}`, type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } };
    if (!body.stream) { r.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ...message, content: [block], stop_reason: stop })); return; }
    r.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = (type, data) => r.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    send('message_start', { message });
    send('content_block_start', { index: 0, content_block: block.type === 'tool_use' ? { ...block, input: {} } : { type: 'text', text: '' } });
    send('content_block_delta', { index: 0, delta: block.type === 'tool_use' ? { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } : { type: 'text_delta', text: block.text } });
    send('content_block_stop', { index: 0 });
    send('message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 1 } });
    send('message_stop', {});
    r.end();
  });
});
await new Promise((ok) => { model.listen(0, '127.0.0.1', ok); });
const { port } = model.address();
// Nothing of the caller's environment, and a proxy that does not exist for every other host.
const env = {
  PATH: process.env.PATH, HOME: home, CLAUDE_CONFIG_DIR: join(home, 'config'), TMPDIR: home, ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`, ANTHROPIC_API_KEY: 'not-a-key', HTTPS_PROXY: 'http://127.0.0.1:9', HTTP_PROXY: 'http://127.0.0.1:9', NO_PROXY: '127.0.0.1',
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1', ENABLE_TOOL_SEARCH: 'false',
};
const run = (args, extra = {}) => new Promise((ok) => { const c = execFile(program, args, { cwd: root, env: { ...env, ...extra }, timeout: 60_000, maxBuffer: 1 << 24 }, (e, stdout, stderr) => ok({ code: e ? (e.code ?? 'killed') : 0, stdout, stderr })); c.stdin.end(); });
try {
  // Between the program and the server, to see which protocol they agree on. It passes every byte on.
  const relay = join(home, 'relay.mjs'), log = join(home, 'relay.jsonl');
  writeFileSync(relay, `import { spawn } from 'node:child_process';import { appendFileSync } from 'node:fs';const c=spawn(process.argv[3],process.argv.slice(4),{stdio:['pipe','pipe','inherit']});const tap=(from,to,way)=>{from.on('data',(d)=>{appendFileSync(process.argv[2],JSON.stringify([way,d.toString()])+'\\n');to.write(d);});};tap(process.stdin,c.stdin,'out');tap(c.stdout,process.stdout,'in');process.stdin.on('end',()=>c.stdin.end());c.on('exit',(x)=>process.exit(x??1));`);
  const { mcpServers } = JSON.parse(readFileSync(template, 'utf8')), s = mcpServers[NAME], settings = join(home, 'mcp.json');
  writeFileSync(settings, JSON.stringify({ mcpServers: { [NAME]: { ...s, command: process.execPath, args: [relay, log, s.command, ...s.args] } } }));
  const version = (await run(['--version'])).stdout.trim().split(' ')[0];
  const names = [...new Set([...reads, ...lives].map(([, n]) => PREFIX + n)), `${PREFIX}change_plan`, `${PREFIX}worker_inspect`].join(',');
  const args = (file) => ['-p', 'Follow the plan.', '--mcp-config', file, '--strict-mcp-config', '--allowedTools', names, '--output-format', 'stream-json', '--verbose', '--max-turns', '12'];
  // First with the settings exactly as published, only to see that the server connects.
  const plain = await run([...args(template).slice(0, -1), '1']);
  const init = plain.stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l)).find((m) => m.type === 'system' && m.subtype === 'init');
  const again = () => { for (const o of [seen, asked, texts]) for (const k of Object.keys(o)) delete o[k]; offered = null; };
  again();
  const r = await run(args(settings));
  const lines = readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)), whole = (way) => lines.filter(([w]) => w === way).map(([, t]) => t).join('').split('\n').filter(Boolean).map((l) => JSON.parse(l)), sent = whole('out'), got = whole('in');
  const record = {
    v: 1, day, node: process.versions.node, scriptSha256: createHash('sha256').update(readFileSync(fileURLToPath(import.meta.url))).digest('hex'), serverCommit: git('rev-parse', 'HEAD'), client: 'claude-code', version, model: 'scripted', network: 'loopback-only',
    connected: init?.mcp_servers?.find((m) => m.name === NAME)?.status ?? 'none', protocol: got.find((m) => m.result?.protocolVersion)?.result.protocolVersion ?? sent.find((m) => m.method === 'tools/call')?.params._meta?.['io.modelcontextprotocol/protocolVersion'] ?? 'none', exit: r.code,
    tools: offered ?? [], read: seen.read?.status ?? 'none', secondPage: seen.secondPage?.data?.items?.length ?? 0, denied: seen.denied?.status ?? 'none', invalid: seen.invalid?.error?.code ?? 'none', unavailable: seen.unavailable?.status ?? 'none', hidden: texts.hidden?.includes('No such tool available') ? 'client-refused' : seen.hidden?.status ?? 'none',
    // What the server got, so that a call that the program answered by itself, or made twice, is noticed.
    callsReceived: sent.filter((m) => m.method === 'tools/call').map((m) => m.params.name),
    // The model reads the same facts that the server sent, in either of the two forms.
    sameAnswers: plan.slice(0, 5).every(([step]) => got.some((m) => isDeepStrictEqual(m.result?.structuredContent, seen[step]))),
  };
  // The same program with jobs, a call that takes too long and a session that ends. It may wait three seconds for a tool.
  again(); plan = lives;
  const facts = join(home, 'facts.json'), relayed = join(home, 'relay-jobs.jsonl'), jobs = join(home, 'jobs.json');
  writeFileSync(jobs, JSON.stringify({ mcpServers: { [NAME]: { ...s, command: process.execPath, args: [relay, relayed, process.execPath, join(root, 'tests/cloudflare/mcp/clients/jobs-server.mjs'), facts] } } }));
  const second = await run(args(jobs), { MCP_TOOL_TIMEOUT: '3000' });
  const whole2 = readFileSync(relayed, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)), said = whole2.filter(([w]) => w === 'out').map(([, t]) => t).join('').split('\n').filter(Boolean).map((l) => JSON.parse(l)), state = (step) => seen[step]?.data?.state ?? 'none';
  const slow = said.find((m) => m.params?.name === 'worker_inspect')?.id;
  record.jobs = {
    exit: second.code, tools: offered ?? [], submitted: seen.submitted?.status ?? 'none', waiting: seen.waiting?.status ?? 'none', finished: state('finished'), cancelled: state('cancelled'),
    // The program gives up after its own time, and tells the server so.
    tooLong: texts.tooLong?.includes('timed out') ? 'client-timeout' : seen.tooLong?.status ?? 'none', cancelSent: slow !== undefined && said.some((m) => m.method === 'notifications/cancelled' && m.params.requestId === slow),
    beforeRevocation: seen.beforeRevocation?.status ?? 'none', listsRead: said.filter((m) => m.method === 'tools/list').length, afterRevocation: texts.afterRevocation?.includes('Unknown tool') ? 'unknown-tool' : seen.afterRevocation?.status ?? 'none',
    callsReceived: said.filter((m) => m.method === 'tools/call').map((m) => m.params.name), server: JSON.parse(readFileSync(facts, 'utf8')),
  };
  writeFileSync(out, `${JSON.stringify(record, null, 2)}\n`);
  console.log(JSON.stringify(record));
} finally { model.close(); model.closeAllConnections(); rmSync(home, { recursive: true, force: true }); }
