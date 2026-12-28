// Speaks to one vLLM server that the supervisor started (./native.ts). It can
// answer several requests at once, all of them under one grant.
import { randomUUID } from 'node:crypto';
import { sha256 } from '../../../core/digest.ts';
import { Refusal } from '../../../core/refusal.ts';
import { type Backend, BackendError, type StreamEvent } from '../../backend.ts';
import type { ModelIdentity, RuntimeProfile } from '../../profile.ts';
import { isOwnedTransport, type Transport } from '../../transport.ts';
import { chatStream, type Fields, isCount, isObject, object } from '../chat-stream.ts';

export interface VllmTiming { readonly queueMs: number | null; readonly firstTokenMs: number | null; readonly outputMs: number | null; readonly outputTokens: number }
export interface VllmOptions {
  readonly transport: Transport;
  readonly runtime: { readonly name: string; readonly version: string };
  /** What was found in the files that the process got. The server itself cannot be asked for digests. */
  readonly identity: (profile: RuntimeProfile) => ModelIdentity;
  /** Kept apart by project and grant, in case something does share a prefix after all. */
  readonly cacheSalt: string;
  readonly onTiming?: (timing: VllmTiming) => void;
}

/** Far more than there are lanes, so an entry that is still needed is never dropped. */
const MAX_COUNTED = 1024;
const time = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);

export function vllmBackend({ transport, runtime, identity, cacheSalt, onTiming }: VllmOptions): Backend {
  if (!isOwnedTransport(transport)) throw new Refusal('LIVE_BACKEND_DISABLED', 'only a supervised server may be used');
  let session: RuntimeProfile | null = null;
  /** Tokens of the last prompts that were counted, by digest. Several lanes count at once, and a counted prompt may never be sent. */
  const counted = new Map<string, number>();
  const messages = (prompt: string): Fields => ({ messages: [{ role: 'user', content: prompt }] });

  return {
    info: () => ({ ...runtime, endpoint: transport.endpoint }),
    async load(profile, signal) {
      if (object(await transport.json({ method: 'GET', path: '/version' }, signal)).version !== runtime.version) throw new BackendError('IDENTITY_MISMATCH');
      const { data } = object(await transport.json({ method: 'GET', path: '/v1/models' }, signal));
      // A second entry would be an adapter, which changes the answers.
      if (!Array.isArray(data) || data.length !== 1) throw new BackendError('IDENTITY_MISMATCH');
      const card = object(data[0]);
      if (card.id !== profile.identity.modelId || card.max_model_len !== profile.identity.contextTokens) throw new BackendError('IDENTITY_MISMATCH');
      session = profile;
      return identity(profile);
    },
    async countTokens(text, signal) {
      if (!session) throw new BackendError('PROTOCOL_ERROR');
      const { count, max_model_len: context } = object(await transport.json({ method: 'POST', path: '/tokenize', body: { model: session.identity.modelId, ...messages(text), add_generation_prompt: true } }, signal));
      if (!isCount(count) || count < 1) throw new BackendError('PROTOCOL_ERROR');
      if (context !== session.identity.contextTokens) throw new BackendError('IDENTITY_MISMATCH');
      const key = sha256(text);
      if ((counted.get(key) ?? count) !== count) throw new BackendError('PROTOCOL_ERROR');
      counted.delete(key);
      counted.set(key, count);
      if (counted.size > MAX_COUNTED) counted.delete(counted.keys().next().value!);
      return count;
    },
    async *generate(request, signal): AsyncGenerator<StreamEvent> {
      const inputTokens = counted.get(sha256(request.prompt));
      if (!session || inputTokens === undefined) throw new BackendError('PROTOCOL_ERROR');
      const id = randomUUID(), { modelId } = session.identity;
      // Closing the connection makes vLLM abort the request.
      yield* chatStream(transport.events({
        method: 'POST', path: '/v1/chat/completions',
        body: {
          model: modelId, ...messages(request.prompt), request_id: id, stream: true, stream_options: { include_usage: true }, n: 1,
          max_completion_tokens: request.maxOutputTokens, seed: request.seed, temperature: request.temperature, stop: request.stop, cache_salt: cacheSalt,
          ...(request.outputSchema ? { response_format: { type: 'json_schema', json_schema: { name: 'output', strict: true, schema: request.outputSchema } } } : {}),
        },
      }, signal), {
        modelId, inputTokens, id: `chatcmpl-${id}`,
        onEnd: ({ metrics, usage }) => { if (isObject(metrics)) onTiming?.({ queueMs: time(metrics.queue_time_ms), firstTokenMs: time(metrics.time_to_first_token_ms), outputMs: time(metrics.generation_time_ms), outputTokens: object(usage).completion_tokens as number }); },
      });
    },
    /** The supervisor ends the process, and with it everything it holds. */
    async unload() { session = null; counted.clear(); return { released: true }; },
  };
}
