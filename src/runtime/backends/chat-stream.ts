// Reads one streamed chat answer in the OpenAI form, which llama-server and
// vLLM both use: text parts, a part with the reason, a part with the usage and
// no choice, then the end of the stream. Anything else is a broken protocol.
import { BackendError, type StreamEvent } from '../backend.ts';

export type Fields = Readonly<Record<string, unknown>>;
export const isObject = (v: unknown): v is Fields => typeof v === 'object' && v !== null && !Array.isArray(v);
export const object = (v: unknown): Fields => {
  if (!isObject(v)) throw new BackendError('PROTOCOL_ERROR');
  return v;
};
export const isCount = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const absent = (v: unknown): boolean => v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);

export interface ChatExpectation {
  readonly modelId: string;
  /** What the prompt counted to before. Another count means that the server saw another prompt. */
  readonly inputTokens: number;
  /** The id that the answer must carry, when the server takes ours. */
  readonly id?: string;
  /** Gets the last part, which holds the server's own times. */
  readonly onEnd?: (part: Fields, usage: { readonly inputTokens: number; readonly outputTokens: number }) => void;
}

export async function* chatStream(events: AsyncIterable<unknown>, { modelId, inputTokens, id: wanted, onEnd }: ChatExpectation): AsyncGenerator<StreamEvent> {
  let id: unknown = wanted, reason: 'stop' | 'length' | null = null, ended = false;
  for await (const raw of events) {
    const part = object(raw);
    // After the first byte an error can only come as an event.
    if ('error' in part || ended || typeof part.id !== 'string' || part.id !== (id ??= part.id)) throw new BackendError('PROTOCOL_ERROR');
    if (part.model !== undefined && part.model !== modelId) throw new BackendError('IDENTITY_MISMATCH');
    if (!Array.isArray(part.choices) || part.choices.length > 1) throw new BackendError('PROTOCOL_ERROR');
    if (part.choices.length === 0) {
      const usage = object(part.usage), details = usage.prompt_tokens_details;
      if (reason === null || !isCount(usage.prompt_tokens) || !isCount(usage.completion_tokens) || usage.prompt_tokens !== inputTokens) throw new BackendError('PROTOCOL_ERROR');
      // Something of an earlier prompt was used again, which was forbidden.
      if (isObject(details) && !absent(details.cached_tokens) && details.cached_tokens !== 0) throw new BackendError('PROTOCOL_ERROR');
      ended = true;
      const used = { inputTokens: usage.prompt_tokens, outputTokens: usage.completion_tokens };
      onEnd?.(part, used);
      yield { type: 'end', stopReason: reason, usage: used };
      continue;
    }
    const choice = object(part.choices[0]), { content, role, ...rest } = object(choice.delta);
    if (choice.index !== 0 || reason !== null || (role !== undefined && role !== null && role !== 'assistant') || (content !== undefined && content !== null && typeof content !== 'string')) throw new BackendError('PROTOCOL_ERROR');
    // No tools were offered, and reasoning stays in the text. A tool call arrives as checked JSON in the text or not at all.
    if (!Object.values(rest).every(absent)) throw new BackendError('PROTOCOL_ERROR');
    if (content) yield { type: 'text', text: content };
    if (choice.finish_reason === null || choice.finish_reason === undefined) continue;
    if (choice.finish_reason !== 'stop' && choice.finish_reason !== 'length') throw new BackendError('PROTOCOL_ERROR');
    reason = choice.finish_reason;
  }
  if (!ended) throw new BackendError('PROTOCOL_ERROR');
}
