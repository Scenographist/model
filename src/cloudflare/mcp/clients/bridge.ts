/**
 * Lets a local model behind an OpenAI-style chat endpoint, such as the server
 * of mlx-lm, use the connector. It turns `tool_calls` into gateway calls.
 *
 * Text is never turned into a call. A model that writes a command, a script or
 * a tool call as text gets a refusal, and nothing in the text is run or parsed.
 */
import { isPlainObject, type JsonObject } from '../../../core/json-schema.ts';
import type { Result } from '../server/contract.ts';
import type { Gateway } from '../server/gateway.ts';
import { toolOf } from '../server/protocol.ts';

export interface ChatTool { readonly type: 'function'; readonly function: { readonly name: string; readonly description: string; readonly parameters: JsonObject } }
export interface ToolMessage { readonly role: 'tool'; readonly tool_call_id: string; readonly content: string }
export type TurnRefusal = 'text-instead-of-call' | 'call-lost' | 'too-many-calls' | 'malformed-call';
export type Turn =
  | { readonly kind: 'abstain'; readonly reason: 'no-tool-support' }
  | { readonly kind: 'refused'; readonly reason: TurnRefusal }
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'results'; readonly messages: readonly ToolMessage[]; readonly calls: readonly { readonly listed: boolean; readonly result: Result }[] };
export interface BridgeOptions {
  readonly gateway: Gateway;
  /** Whether the chat template of the model has tool calls. mlx-lm only logs a warning if not. */
  readonly toolSupport: boolean;
  /** Room for one result in the context of the model, at least 512 bytes. */
  readonly maxResultBytes?: number;
}
const MAX_CALLS = 8, MIN_RESULT_BYTES = 512, LONGEST_TEXT = 20_000;
/** A fence, a call marker, a script, or a shell or HTTP command. Each takes time in proportion to the text. */
const EXECUTABLE = [
  /```/, /<\/?(tool_call|function|invoke|python_tag)|<\|(tool|python)/i, /(^|\n)[ \t]*import\s+[\w{*'"]|\brequire\(|\bfetch\(|\beval\(|\bsubprocess\b/,
  /(^|\n|`|\$\s?|&&\s*|;\s*)(curl|wget|wrangler|npx|npm|node|python3?|bash|sh|sudo|git)\s+\S/,
];
/** One thing and later another: a SQL verb and its object, or a name and arguments. */
const PAIRS: readonly (readonly [RegExp, RegExp])[] = [[/\b(SELECT|INSERT|UPDATE|DELETE|DROP|ALTER)\b/, /\b(FROM|INTO|SET|TABLE)\b/], [/"(name|function|tool)"\s*:/, /"(arguments|parameters|input)"\s*:/]];

export class ToolBridge {
  readonly #o: BridgeOptions;
  constructor(o: BridgeOptions) {
    if ((o.maxResultBytes ?? MIN_RESULT_BYTES) < MIN_RESULT_BYTES) throw new RangeError(`maxResultBytes must be at least ${MIN_RESULT_BYTES}`);
    this.#o = o;
  }

  tools(): readonly ChatTool[] {
    if (!this.#o.toolSupport) return [];
    return this.#o.gateway.discover().map((t) => { const { name, description, inputSchema } = toolOf(t) as unknown as { name: string; description: string; inputSchema: JsonObject }; return { type: 'function', function: { name, description, parameters: inputSchema } }; });
  }

  /** Only the first part of a very long text is read. Nothing of it is run either way. */
  looksExecutable(all: string): boolean {
    const text = all.slice(0, LONGEST_TEXT), after = (a: RegExp, b: RegExp): boolean => { const i = text.search(a); return i >= 0 && b.test(text.slice(i)); };
    return PAIRS.some(([a, b]) => after(a, b)) || EXECUTABLE.some((r) => r.test(text)) || this.#o.gateway.discover().some((t) => new RegExp(`\\b${t.wire.name}\\s*[({]`).test(text));
  }

  /** `choice` is `choices[0]` of the answer: `{finish_reason, message}`. */
  async turn(choice: unknown, signal?: AbortSignal): Promise<Turn> {
    if (!this.#o.toolSupport) return { kind: 'abstain', reason: 'no-tool-support' };
    const message = isPlainObject(choice) && isPlainObject(choice['message']) ? choice['message'] : null;
    if (!message) return { kind: 'refused', reason: 'malformed-call' };
    const calls = message['tool_calls'] ?? [], text = typeof message['content'] === 'string' ? message['content'] : '';
    // An older form of call, or content in parts, is not read. Passing it on as empty text would hide it.
    if (message['function_call'] != null || (message['content'] != null && typeof message['content'] !== 'string')) return { kind: 'refused', reason: 'malformed-call' };
    if (!Array.isArray(calls)) return { kind: 'refused', reason: 'malformed-call' };
    if (!calls.length) {
      // mlx-lm drops a call that it cannot parse and still reports `tool_calls`.
      if ((choice as JsonObject)['finish_reason'] === 'tool_calls') return { kind: 'refused', reason: 'call-lost' };
      return this.looksExecutable(text) ? { kind: 'refused', reason: 'text-instead-of-call' } : { kind: 'text', text };
    }
    if (calls.length > MAX_CALLS) return { kind: 'refused', reason: 'too-many-calls' };
    const parsed: { id: string; name: string; input: unknown }[] = [];
    for (const c of calls as unknown[]) {
      const f = isPlainObject(c) && c['type'] === 'function' && isPlainObject(c['function']) ? c['function'] : null, id = isPlainObject(c) ? c['id'] : null;
      if (!f || typeof f['name'] !== 'string' || typeof id !== 'string' || !id || parsed.some((p) => p.id === id)) return { kind: 'refused', reason: 'malformed-call' };
      let input: unknown = f['arguments'];
      // Unreadable arguments go on as they are. The gateway refuses and records them.
      if (typeof input === 'string') try { input = JSON.parse(input); } catch { /* stays text */ }
      parsed.push({ id, name: f['name'], input });
    }
    // One after the other, in the order the model gave.
    const done = [];
    for (const p of parsed) done.push(await this.#o.gateway.invoke(p.name, p.input, signal));
    return { kind: 'results', calls: done, messages: done.map((d, i) => ({ role: 'tool', tool_call_id: parsed[i]!.id, content: this.#content(d.result) })) };
  }

  /** The whole result, or a note with its state and job. Half a JSON object would invite guessing. */
  #content(r: Result): string {
    const text = JSON.stringify(r), size = Buffer.byteLength(text), max = this.#o.maxResultBytes ?? 65_536;
    if (size <= max) return text;
    const job = isPlainObject(r.data) && typeof r.data['ref'] === 'string' && typeof r.data['state'] === 'string' ? { ref: r.data['ref'], state: r.data['state'] } : null;
    return JSON.stringify({ v: 1, requestId: r.requestId, status: r.status, ...(r.error ? { code: r.error.code } : {}), auditId: r.auditId, notShown: 'result-too-large', bytes: size, limit: max, ...(job ? { job } : { advice: 'ask for a smaller page or a narrower kind' }) });
  }
}
