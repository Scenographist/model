/**
 * Four simulated clients. They imitate how the real ones talk and what they
 * show to a model, as far as public sources say. None of them is the real one.
 *
 * - claude-code: opens with `initialize`, names tools `mcp__server__tool`, reads the text block.
 * - codex: asks `server/discover` first, turns `const` into `enum`, reads only `structuredContent`.
 *   Read in openai/codex at 69820490: rmcp-client/src/stdio_handshake.rs, tools/src/json_schema.rs, protocol/src/models.rs.
 * - mlx: chat `tool_calls` through the bridge, as mlx-lm 0.32.2 returns them.
 * - direct: a program that calls the gateway without a model format.
 */
import { digestJson } from '../../../core/digest.ts';
import { isPlainObject, type JsonObject } from '../../../core/json-schema.ts';
import { wireName } from '../server/registry.ts';
import { McpServer, RPC, toolOf } from '../server/protocol.ts';
import { LineReader, frame } from '../server/framing.ts';
import type { Result } from '../server/contract.ts';
import { ToolBridge } from './bridge.ts';
import { sameMeaning, type ClientName, type Decision, type Outcome, type Step, type Transcript } from './contract.ts';
import { world, type Scenario, type World } from './scenarios.ts';

export const SERVER = 'cloudflare_fixture';
const M = 'io.modelcontextprotocol/';
interface Shown { readonly tools?: readonly { name: string; description: string; schema: unknown }[]; readonly result?: Result | null; readonly decision?: Decision; /** The call was stopped. The record of the server says whether that was in time. */ readonly stopped?: true; /** For a refusal without a result: what the client was told. */ readonly told?: { readonly code: string | null; readonly auditId: string | null }; readonly bytes: number }
export interface Client { readonly protocol: string | null; readonly transport: Transcript['transport']; open(): Promise<void>; discover(): Promise<Shown>; call(tool: string, input: unknown, cancel?: () => Promise<void>): Promise<Shown>; text(t: string): Promise<Shown> }
/** Changes a server message on its way, to test what a client does with odd blocks. */
export type Tamper = (m: JsonObject) => JsonObject;

const flush = (): Promise<void> => new Promise((r) => setImmediate(r));
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const size = (v: unknown): number => Buffer.byteLength(typeof v === 'string' ? v : JSON.stringify(v));

/** An MCP client over framed lines, in memory. */
class McpClient implements Client {
  readonly transport = 'stdio-lines';
  readonly protocol: string;
  readonly #w: World;
  readonly #style: 'claude-code' | 'codex';
  readonly #tamper: Tamper;
  #server!: McpServer;
  #waiting = new Map<number, (m: JsonObject) => void>();
  #id = 0;
  constructor(w: World, style: 'claude-code' | 'codex', tamper: Tamper = (m) => m) { this.#w = w; this.#style = style; this.#tamper = tamper; this.protocol = style === 'codex' ? '2026-07-28' : '2025-11-25'; }

  async open(): Promise<void> {
    const reader = new LineReader();
    this.#server?.close();
    this.#waiting.clear();
    this.#server = new McpServer({ gateway: this.#w.gateway, send: (m) => {
      for (const f of reader.push(Buffer.from(frame(m)))) if (f.ok) { const got = this.#tamper(f.message as JsonObject), id = got['id']; if (typeof id === 'number') { this.#waiting.get(id)?.(got); this.#waiting.delete(id); } }
    } });
    if (this.#style === 'codex') {
      const r = (await this.#ask('server/discover'))['result'] as JsonObject;
      if (!(r['supportedVersions'] as string[]).includes(this.protocol)) throw new Error('no common version');
    } else {
      const r = (await this.#ask('initialize', { protocolVersion: this.protocol, capabilities: {}, clientInfo: { name: 'simulated-claude-code', version: '0' } }))['result'] as JsonObject;
      if (r['protocolVersion'] !== this.protocol) throw new Error('no common version');
      await this.#server.receive({ jsonrpc: '2.0', method: 'notifications/initialized' });
    }
  }
  #meta(): JsonObject { return this.#style === 'codex' ? { _meta: { [`${M}protocolVersion`]: this.protocol, [`${M}clientCapabilities`]: {}, [`${M}clientInfo`]: { name: 'simulated-codex', version: '0' } } } : {}; }
  #start(method: string, params: JsonObject = {}): { id: number; answer: Promise<JsonObject>; received: Promise<void> } {
    const id = ++this.#id, answer = new Promise<JsonObject>((r) => { this.#waiting.set(id, r); });
    return { id, answer, received: this.#server.receive(JSON.parse(JSON.stringify({ jsonrpc: '2.0', id, method, params: { ...params, ...this.#meta() } }))) };
  }
  async #ask(method: string, params?: JsonObject): Promise<JsonObject> { return this.#start(method, params).answer; }

  async discover(): Promise<Shown> {
    const tools: { name: string; description: string; schema: unknown }[] = [];
    let cursor: string | undefined;
    do {
      const r = (await this.#ask('tools/list', cursor === undefined ? {} : { cursor }))['result'] as { tools: { name: string; description: string; inputSchema: JsonObject }[]; nextCursor?: string };
      for (const t of r.tools) tools.push({ name: `mcp__${SERVER}__${t.name}`, description: t.description, schema: this.#style === 'codex' ? sameMeaning(t.inputSchema) : t.inputSchema });
      cursor = r.nextCursor;
    } while (cursor !== undefined);
    return { tools, bytes: size(tools) };
  }
  async call(tool: string, input: unknown, cancel?: () => Promise<void>): Promise<Shown> {
    const c = this.#start('tools/call', { name: wireName(tool), arguments: input });
    if (cancel) {
      await flush();
      await this.#server.receive({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: c.id } });
      await c.received;
      this.#waiting.delete(c.id);
      return { stopped: true, bytes: 0 };
    }
    const m = await c.answer, error = m['error'] as JsonObject | undefined;
    const d = isPlainObject(error?.['data']) ? error['data'] : {};
    if (error) return { decision: error['code'] === RPC.params && String(error['message']).startsWith('Unknown tool') ? 'not-offered' : 'refused', told: { code: str(d['code']), auditId: str(d['auditId']) }, bytes: size(String(error['message'])) };
    const r = m['result'] as JsonObject;
    if (this.#style === 'codex') return { result: r['structuredContent'] as unknown as Result, bytes: size(r['structuredContent']) };
    const text = (r['content'] as unknown[]).filter((b): b is JsonObject => isPlainObject(b) && b['type'] === 'text').map((b) => String(b['text'])).join('');
    return { result: JSON.parse(text) as Result, bytes: size(text) };
  }
  // The host shows text of its model. It never reaches the server, so there is nothing to test here.
  async text(): Promise<Shown> { return { decision: 'not-applicable', bytes: 0 }; }
}

const hidden = (r: Result, bytes: number): Shown => ({ decision: 'not-offered', told: { code: r.error?.code ?? null, auditId: r.auditId }, bytes });

class ChatClient implements Client {
  readonly transport = 'in-process';
  readonly protocol = null;
  readonly #w: World;
  readonly #support: boolean;
  #bridge!: ToolBridge;
  #id = 0;
  constructor(w: World, support = true) { this.#w = w; this.#support = support; }
  async open(): Promise<void> { this.#bridge = new ToolBridge({ gateway: this.#w.gateway, toolSupport: this.#support }); }
  async discover(): Promise<Shown> {
    const tools = this.#bridge.tools();
    return this.#support ? { tools: tools.map((t) => ({ name: t.function.name, description: t.function.description, schema: t.function.parameters })), bytes: size(tools) } : { decision: 'abstained', bytes: 0 };
  }
  async #turn(choice: JsonObject, cancel?: () => Promise<void>): Promise<Shown> {
    const ctl = new AbortController(), work = this.#bridge.turn(choice, ctl.signal);
    if (cancel) { await flush(); ctl.abort(); await work; return { stopped: true, bytes: 0 }; }
    const t = await work;
    if (t.kind === 'abstain') return { decision: 'abstained', bytes: 0 };
    if (t.kind === 'refused') return { decision: 'refused-text', bytes: 0 };
    if (t.kind === 'text') return { decision: 'allowed', bytes: 0 };
    const result = JSON.parse(t.messages[0]!.content) as Result, bytes = size(t.messages[0]!.content);
    return t.calls[0]!.listed ? { result, bytes } : hidden(result, bytes);
  }
  call(tool: string, input: unknown, cancel?: () => Promise<void>): Promise<Shown> {
    return this.#turn({ finish_reason: 'tool_calls', message: { role: 'assistant', content: '', tool_calls: [{ id: `call-${++this.#id}`, type: 'function', function: { name: wireName(tool), arguments: JSON.stringify(input) } }] } }, cancel);
  }
  text(t: string): Promise<Shown> { return this.#turn({ finish_reason: 'stop', message: { role: 'assistant', content: t, tool_calls: [] } }); }
}

class DirectClient implements Client {
  readonly transport = 'in-process';
  readonly protocol = null;
  readonly #w: World;
  constructor(w: World) { this.#w = w; }
  async open(): Promise<void> { /* nothing to agree on */ }
  async discover(): Promise<Shown> {
    const tools = this.#w.gateway.discover().map((t) => { const x = toolOf(t) as unknown as { name: string; description: string; inputSchema: unknown }; return { name: x.name, description: x.description, schema: x.inputSchema }; });
    return { tools, bytes: size(tools) };
  }
  async call(tool: string, input: unknown, cancel?: () => Promise<void>): Promise<Shown> {
    const ctl = new AbortController(), work = this.#w.gateway.invoke(wireName(tool), input, ctl.signal);
    if (cancel) { await flush(); ctl.abort(); await work; return { stopped: true, bytes: 0 }; }
    const { listed, result } = await work;
    return listed ? { result, bytes: size(result) } : hidden(result, size(result));
  }
  // A program sends typed calls only. Text has no way in.
  async text(): Promise<Shown> { return { decision: 'not-applicable', bytes: 0 }; }
}

export const clientFor = (name: ClientName, w: World, o: { tamper?: Tamper; toolSupport?: boolean } = {}): Client =>
  (name === 'mlx' ? new ChatClient(w, o.toolSupport ?? true) : name === 'direct' ? new DirectClient(w) : new McpClient(w, name, o.tamper));

/** Holds one conversation and writes down what it meant. */
export async function converse(name: ClientName, s: Scenario, o: { world?: World; tamper?: Tamper; toolSupport?: boolean } = {}): Promise<Transcript> {
  const w = o.world ?? world(s), c = clientFor(name, w, o), outcomes: Outcome[] = [], modelBytes: number[] = [];
  let cursor = '', job = '';
  const fill = (v: unknown): unknown => (v === '$cursor' ? cursor : v === '$job' ? job : Array.isArray(v) ? v.map(fill) : isPlainObject(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x)])) : v);
  await c.open();
  for (const [step, x] of s.steps.entries()) {
    const before = new Set(w.jobs.audit.decisions.keys()), count = w.stored.count, sent = w.broker.calls.length + w.jobs.provider.sends.length, shown = await act(c, x, fill);
    const r = shown.result ?? null, stored = [...w.jobs.audit.decisions.keys()].filter((k) => !before.has(k));
    // The server's own record counts. What a client shows must agree with it.
    const auditId = stored[0] ?? null;
    const said = r?.auditId ?? shown.told?.auditId;
    if (said !== undefined && said !== auditId) throw new Error(`${name} shows another audit reference than the server stored`);
    cursor = r?.next ?? cursor;
    const data = r?.data as { ref?: unknown } | undefined;
    if (typeof data?.ref === 'string') job = data.ref;
    const tools = shown.tools?.map((t) => ({ name: t.name.replace(`mcp__${SERVER}__`, ''), description: t.description, schema: sameMeaning(t.schema) })) ?? null;
    // A client that stopped a call shows no result. What became of it is in the record of the server.
    const end = shown.stopped && auditId ? w.jobs.audit.outcomes.get(auditId) : undefined;
    const decision = shown.stopped ? (!end ? 'refused' : end.code === 'TIMEOUT' ? 'cancelled' : end.code === null || end.status === 'unknown' ? 'allowed' : 'refused') : shown.decision;
    outcomes.push({
      step, decision: decision ?? (r ? (r.error && r.status !== 'unknown' ? 'refused' : 'allowed') : 'allowed'), status: r?.status ?? end?.status ?? null, code: r?.error?.code ?? end?.code ?? shown.told?.code ?? null, retryable: r?.error?.retryable ?? null, retryAfterMs: r?.error?.retryAfterMs ?? null, warnings: r?.warnings ?? [],
      dataDigest: r?.data === undefined ? null : digestJson(r.data), evidenceRefs: r?.evidenceRefs ?? [], auditId, hasNext: r?.next !== undefined, decisionsStored: w.stored.count - count, providerCalls: w.broker.calls.length + w.jobs.provider.sends.length - sent, toolsDigest: tools && digestJson(tools), tools: tools?.map((t) => t.name) ?? [],
    });
    modelBytes.push(shown.bytes);
  }
  return { v: 1, client: name, version: null, evidence: 'simulated', transport: c.transport, protocol: c.protocol, profileAlias: 'fixture-stage', scenario: s.name, calls: s.steps, expectedDecisions: s.expected, outcomes, modelBytes };
}
async function act(c: Client, x: Step, fill: (v: unknown) => unknown): Promise<Shown> {
  if (x.kind === 'discover') return c.discover();
  if (x.kind === 'reconnect') { await c.open(); return { bytes: 0 }; }
  if (x.kind === 'text') return c.text(x.text);
  return c.call(x.tool, fill(x.input), x.cancel && (async () => {}));
}
