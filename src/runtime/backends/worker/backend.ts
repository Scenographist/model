// The protocol for runtimes that this repository starts from its own worker
// program: HTTP over the private socket, JSON in, server-sent events out. The
// MLX worker and the no-weight worker speak it. It is internal; the service
// contract in ../../../service is a different and public one.
import { randomUUID } from 'node:crypto';
import type { Clock } from '../../../core/clock.ts';
import { digestJson } from '../../../core/digest.ts';
import { validate } from '../../../core/json-schema.ts';
import { Refusal } from '../../../core/refusal.ts';
import { type Backend, BackendError, type GenerateRequest, registerSyntheticBackend, type StreamEvent } from '../../backend.ts';
import { IDENTITY_JSON_SCHEMA, type ModelIdentity, type RuntimeProfile } from '../../profile.ts';
import { isFakeTransport, isOwnedTransport, type Transport } from '../../transport.ts';

export const WORKER_PROTOCOL = 'sceno.model.worker/v1';
const IDLE_MS = 25;

const closed = (properties: Record<string, unknown>, optional: string[] = []) => ({ type: 'object', additionalProperties: false, required: Object.keys(properties).filter((k) => !optional.includes(k)), properties });
const count = { type: 'integer', minimum: 0 }, schema = { const: WORKER_PROTOCOL }, id = { type: 'string', minLength: 36, maxLength: 36 };
const HEALTH = closed({ schema, state: { enum: ['loading', 'ready', 'failed'] }, failure: { oneOf: [{ type: 'null' }, { enum: ['OUT_OF_MEMORY', 'HARDWARE_UNSUPPORTED', 'ARTIFACT_REFUSED', 'PROTOCOL_ERROR'] }] } });
export interface WorkerCapabilities { readonly structuredOutput: boolean; readonly images: boolean; readonly kvBytesPerToken: number }
const IDENTITY = closed({
  schema, runtime: closed({ name: { type: 'string', maxLength: 128 }, version: { type: 'string', maxLength: 128 } }), identity: IDENTITY_JSON_SCHEMA,
  capabilities: closed({ structuredOutput: { type: 'boolean' }, images: { type: 'boolean' }, kvBytesPerToken: count }), launch: { type: 'string', maxLength: 128 },
}, ['launch']);
const COUNTED = closed({ schema, id, inputTokens: count });
const IDLE = closed({ schema, active: count });
/** `n` counts the events of one answer from zero, so that a lost, repeated or late one is seen. */
const EVENT = {
  oneOf: [
    closed({ id, n: count, type: { const: 'text' }, text: { type: 'string' } }),
    closed({ id, n: count, type: { const: 'end' }, stopReason: { enum: ['stop', 'length'] }, usage: closed({ inputTokens: count, outputTokens: count }), timing: closed({ firstTokenMs: { type: 'number', minimum: 0 }, prefillMs: { type: 'number', minimum: 0 }, decodeMs: { type: 'number', minimum: 0 }, peakBytes: count }) }, ['timing']),
    closed({ id, n: count, type: { const: 'failed' }, failure: { enum: ['OUT_OF_MEMORY', 'HARDWARE_UNSUPPORTED', 'PROTOCOL_ERROR', 'REQUEST_TOO_LARGE'] } }),
  ],
};
export interface WorkerTiming { readonly firstTokenMs: number; readonly prefillMs: number; readonly decodeMs: number; readonly peakBytes: number }
type WorkerEvent =
  | { readonly id: string; readonly n: number; readonly type: 'text'; readonly text: string }
  | { readonly id: string; readonly n: number; readonly type: 'end'; readonly stopReason: 'stop' | 'length'; readonly usage: { readonly inputTokens: number; readonly outputTokens: number }; readonly timing?: WorkerTiming }
  | { readonly id: string; readonly n: number; readonly type: 'failed'; readonly failure: 'OUT_OF_MEMORY' | 'HARDWARE_UNSUPPORTED' | 'PROTOCOL_ERROR' | 'REQUEST_TOO_LARGE' };

function checked<T>(shape: unknown, value: unknown): T {
  if (!validate(shape, value).valid) throw new BackendError('PROTOCOL_ERROR');
  return value as T;
}

/** One question to a worker that may still be reading its model. A failure that it names itself ends the wait. */
export async function workerReady(transport: Transport, signal: AbortSignal): Promise<boolean> {
  const { state, failure } = checked<{ state: string; failure: 'OUT_OF_MEMORY' | null }>(HEALTH, await transport.json({ method: 'GET', path: '/v1/health' }, signal));
  if (state === 'failed') throw new BackendError(failure ?? 'RUNTIME_UNAVAILABLE');
  return state === 'ready';
}

export interface WorkerOptions {
  readonly transport: Transport;
  readonly runtime: { readonly name: string; readonly version: string };
  readonly clock: Clock;
  readonly onTiming?: (timing: WorkerTiming) => void;
}

export function workerBackend({ transport, runtime, clock, onTiming }: WorkerOptions): Backend {
  const fake = isFakeTransport(transport);
  if (!fake && !isOwnedTransport(transport)) throw new Refusal('LIVE_BACKEND_DISABLED', 'only a fake or a supervised worker may be used');
  let session: { profile: RuntimeProfile; capabilities: WorkerCapabilities } | null = null;
  let busy = false;

  async function idle(signal: AbortSignal): Promise<void> {
    while (checked<{ active: number }>(IDLE, await transport.json({ method: 'GET', path: '/v1/idle' }, signal)).active > 0) {
      await new Promise<void>((resolve, reject) => {
        const stop = (): void => { cancel(); reject(signal.reason as Error); };
        const cancel = clock.after(IDLE_MS, () => { signal.removeEventListener('abort', stop); resolve(); });
        signal.addEventListener('abort', stop, { once: true });
      });
    }
    busy = false;
  }
  const identify = async (signal: AbortSignal): Promise<{ runtime: unknown; identity: ModelIdentity; capabilities: WorkerCapabilities }> => checked(IDENTITY, await transport.json({ method: 'GET', path: '/v1/identity' }, signal));

  const backend: Backend = {
    info: () => ({ ...runtime, endpoint: transport.endpoint }),
    async load(profile, signal) {
      if (!await workerReady(transport, signal)) throw new BackendError('RUNTIME_UNAVAILABLE');
      const found = await identify(signal);
      if (digestJson(found.runtime) !== digestJson(runtime)) throw new BackendError('IDENTITY_MISMATCH');
      session = { profile, capabilities: found.capabilities };
      return found.identity; // the gateway compares it field for field
    },
    async countTokens(text, signal) {
      if (!session) throw new BackendError('PROTOCOL_ERROR');
      if (busy) await idle(signal); // a cancelled answer may still be running
      if (digestJson((await identify(signal)).identity) !== digestJson(session.profile.identity)) throw new BackendError('IDENTITY_MISMATCH');
      const id = randomUUID(), answer = checked<{ id: string; inputTokens: number }>(COUNTED, await transport.json({ method: 'POST', path: '/v1/count', body: { schema: WORKER_PROTOCOL, id, prompt: text } }, signal));
      if (answer.id !== id) throw new BackendError('PROTOCOL_ERROR');
      return answer.inputTokens;
    },
    async *generate(request: GenerateRequest, signal: AbortSignal): AsyncGenerator<StreamEvent> {
      if (!session) throw new BackendError('PROTOCOL_ERROR');
      const id = randomUUID();
      let n = 0, ended = false;
      busy = true;
      for await (const raw of transport.events({ method: 'POST', path: '/v1/generate', body: { schema: WORKER_PROTOCOL, id, ...request } }, signal)) {
        const event = checked<WorkerEvent>(EVENT, raw);
        if (event.id !== id || event.n !== n++ || ended) throw new BackendError('PROTOCOL_ERROR');
        if (event.type === 'failed') throw new BackendError(event.failure);
        if (event.type === 'text') { yield { type: 'text', text: event.text }; continue; }
        ended = true;
        if (event.timing) onTiming?.(event.timing);
        yield { type: 'end', stopReason: event.stopReason, usage: event.usage };
      }
      if (ended) busy = false;
    },
    async unload(signal) {
      session = null;
      if (busy) await idle(signal);
      return { released: true };
    },
  };
  return fake ? registerSyntheticBackend(backend) : backend;
}
