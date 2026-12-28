// Rules of the server that could be broken without any other test noticing. Each test fails when its rule is damaged.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FIXTURE_OPERATIONS, fixtureWorld } from '../../../../src/cloudflare/mcp/server/fixtures.ts';
import { registryProblems } from '../../../../src/cloudflare/mcp/server/registry.ts';
import { McpServer } from '../../../../src/cloudflare/mcp/server/protocol.ts';

type Any = Record<string, any>;
function server() {
  const w = fixtureWorld({}), sent: Any[] = [], s = new McpServer({ gateway: w.gateway, send: (m) => sent.push(m as Any) });
  return { w, ask: async (method: string, params: object): Promise<Any> => { await s.receive({ jsonrpc: '2.0', id: sent.length, method, params }); return sent.at(-1)!; } };
}

test('a client that leaves out any part of its introduction does not get in, and may try again', async () => {
  const good = { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } }, { ask } = server();
  const wrong = [{ ...good, protocolVersion: 1 }, { ...good, capabilities: null }, { ...good, capabilities: [] }, { ...good, clientInfo: null }, { ...good, clientInfo: { version: '1' } }, { ...good, clientInfo: { name: 'test' } }, { ...good, clientInfo: { name: 7, version: '1' } }, {}];
  for (const params of wrong) assert.equal((await ask('initialize', params))['error']?.code, -32602, JSON.stringify(params));
  assert.equal((await ask('initialize', good))['result'].protocolVersion, '2025-11-25');
});

test('a call without the name of a tool never gets as far as a decision', async () => {
  const { w, ask } = server(), M = 'io.modelcontextprotocol/', _meta = { [`${M}protocolVersion`]: '2026-07-28', [`${M}clientCapabilities`]: {} };
  for (const name of [undefined, 7, null, ['inventory_list']]) assert.equal((await ask('tools/call', { name, _meta }))['error']?.code, -32602, String(name));
  assert.equal(w.audit.decisions.size, 0);
});

test('an operation has a deadline between a tenth of a second and half a minute', () => {
  const base = FIXTURE_OPERATIONS[0]!, problems = (deadlineMs: unknown) => registryProblems([{ ...base, variants: base.variants.map((v) => ({ ...v, deadlineMs: deadlineMs as number })) }]).filter((p) => p.includes('the deadline must be')).length;
  for (const good of [100, 5_000, 30_000]) assert.equal(problems(good), 0, String(good));
  for (const bad of [99, 30_001, 0, -1, 1_000.5, NaN, Infinity, '5000', null, undefined]) assert.equal(problems(bad), base.variants.length, String(bad));
});

test('the name of a tool is a group and an action, and short', () => {
  const problems = (name: string) => registryProblems([{ ...FIXTURE_OPERATIONS[0]!, name }]).filter((p) => p.includes('must look like group.action')).length;
  assert.equal(problems('inventory.list'), 0);
  for (const bad of ['', 'inventory', 'Inventory.list', 'inventory.list now', 'inventory..list', `inventory.${'l'.repeat(48)}`]) assert.equal(problems(bad), 1, bad);
});
