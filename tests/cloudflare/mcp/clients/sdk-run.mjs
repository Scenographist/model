// Runs the official MCP TypeScript clients against the fixture server and records what they saw.
// Not part of `npm test`: it needs packages that this repository does not have. By hand, in an empty folder:
//   npm install @modelcontextprotocol/sdk@1.32.3 @modelcontextprotocol/client@2.6.0 ajv@8 ajv-formats@3
//   cp <repository>/tests/cloudflare/mcp/clients/sdk-run.mjs .
//   node sdk-run.mjs <repository> <checkout of modelcontextprotocol/modelcontextprotocol> <YYYY-MM-DD>
// The repository must be clean. It needs no network, no account and no credential.
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { Client as Client1 } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport as Transport1 } from '@modelcontextprotocol/sdk/client/stdio.js';
import Ajv from 'ajv/dist/2020.js';
import formats from 'ajv-formats';

const [root, spec] = [resolve(process.argv[2]), resolve(process.argv[3])], day = process.argv[4];
const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
if (git(root, 'status', '--porcelain', '--', 'src')) throw new Error('src has changes that no commit holds');
const { TARGETS } = await import(pathToFileURL(join(root, 'src/cloudflare/mcp/server/fixtures.ts')).href);
const launch = JSON.parse(readFileSync(join(root, 'contracts/cloudflare/mcp/clients/claude-code.mcp.json'), 'utf8')).mcpServers.cloudflare_fixture;
const server = { command: launch.command, args: launch.args, env: launch.env, cwd: root, stderr: 'ignore' };
const kinds = { initialize: 'InitializeResult', 'tools/list': 'ListToolsResult', 'tools/call': 'CallToolResult', 'server/discover': 'DiscoverResult' };
const checkers = Object.fromEntries(['2026-07-28', '2025-11-25', '2025-06-18'].map((v) => {
  const a = new Ajv({ strict: false, validateSchema: false });
  formats.default(a);
  a.addSchema(JSON.parse(readFileSync(join(spec, 'schema', v, 'schema.json'), 'utf8')), 's');
  return [v, (kind, value) => (a.getSchema(`s#/$defs/${kind}`) ?? a.getSchema(`s#/definitions/${kind}`))(value)];
}));

async function run(client, mode, make, transport) {
  const log = [], send = transport.send.bind(transport);
  transport.send = (m, o) => { log.push(['out', m]); return send(m, o); };
  let handler;
  Object.defineProperty(transport, 'onmessage', { get: () => handler && ((m, x) => { log.push(['in', m]); handler(m, x); }), set: (f) => { handler = f; } });
  await make.connect(transport);
  const answered = () => log.filter(([way, m]) => way === 'in' && m.result).map(([, m]) => [log.find(([way, q]) => way === 'out' && q.id === m.id && q.method)[1].method, m.result]);
  const protocol = answered().find(([, r]) => r.protocolVersion)?.[1].protocolVersion ?? make.getNegotiatedProtocolVersion();
  const tools = (await make.listTools()).tools.map((t) => t.name);
  const call = (name, input) => make.callTool({ name, arguments: { v: 1, requestId: randomUUID(), target: TARGETS.stage, ...(name === 'inventory_list' ? { kind: 'all' } : {}), ...input } }).then((r) => r.structuredContent, (e) => ({ status: `rpc ${e.code}` }));
  const read = await call('inventory_list', { page: { limit: 2 } }), second = await call('inventory_list', { page: { limit: 2, cursor: read.next } });
  const out = {
    client, mode, protocol, tools, read: read.status, secondPage: second.data?.items.length ?? 0,
    denied: (await call('inventory_list', { target: TARGETS.gallery })).status, invalid: (await call('inventory_list', { page: { limit: 0 } })).error?.code ?? 'none',
    unavailable: (await call('logs_summary', { window: { from: '2026-01-01T00:00:00.000Z', to: '2026-01-01T01:00:00.000Z' } })).status, hidden: (await call('preview_toggle', {})).status,
  };
  await make.close();
  const all = answered();
  return { ...out, answersChecked: all.length, schemaErrors: all.filter(([method, r]) => !checkers[protocol](kinds[method], r)).length };
}

const info = { name: 'conformance-check', version: '0' }, old = 'mcp-typescript-sdk-1', now = 'mcp-typescript-sdk-2';
const runs = [
  await run(old, 'default', new Client1(info), new Transport1(server)),
  await run(now, 'default', new Client(info), new StdioClientTransport(server)),
  await run(now, 'auto', new Client(info, { versionNegotiation: { mode: 'auto' } }), new StdioClientTransport(server)),
  await run(now, 'pinned', new Client(info, { versionNegotiation: { mode: { pin: '2026-07-28' } } }), new StdioClientTransport(server)),
];
const lock = JSON.parse(readFileSync('package-lock.json', 'utf8')).packages;
const packages = [[old, '@modelcontextprotocol/sdk'], [now, '@modelcontextprotocol/client']].map(([client, name]) => { const { version, integrity } = lock[`node_modules/${name}`]; return { client, name, version, integrity }; });
const scriptSha256 = createHash('sha256').update(readFileSync(fileURLToPath(import.meta.url))).digest('hex');
const record = { v: 1, day, node: process.versions.node, scriptSha256, serverCommit: git(root, 'rev-parse', 'HEAD'), schemaCommit: git(spec, 'rev-parse', 'HEAD'), packages, runs };
writeFileSync('sdk-runs.v1.json', `${JSON.stringify(record, null, 2)}\n`);
