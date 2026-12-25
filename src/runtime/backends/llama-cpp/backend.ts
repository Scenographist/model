// An adapter for a llama-server that somebody else installed and started. It
// never starts, installs or stops one. Only a fake transport works today: with
// any other, every method refuses and activation denies the backend as well.
import type { Clock } from '../../../core/clock.ts';
import { sha256 } from '../../../core/digest.ts';
import { validate } from '../../../core/json-schema.ts';
import { Refusal } from '../../../core/refusal.ts';
import { type Backend, BackendError, type GenerateRequest, registerSyntheticBackend, type StreamEvent } from '../../backend.ts';
import type { ModelIdentity, RuntimeProfile } from '../../profile.ts';
import { type HttpRequest, isFakeTransport, type Transport } from '../../transport.ts';
import { ATTESTATION_JSON_SCHEMA, type HostAttestation, LLAMA_CPP_RUNTIME, type LlamaCppSettings, sealSettings } from './settings.ts';

/** How often an unload asks again whether the server is idle. */
export const IDLE_POLL_MS = 50;

export interface LlamaCppOptions {
  readonly transport: Transport;
  readonly settings: unknown;
  /** The build this adapter expects; the server's `build_info`. */
  readonly buildInfo: string;
  /** Independent evidence of the files being served, or null when nobody measured them. */
  readonly attest: ((signal: AbortSignal) => Promise<unknown>) | null;
  readonly clock: Clock;
}

type Fields = Readonly<Record<string, unknown>>;
const isObject = (v: unknown): v is Fields => typeof v === 'object' && v !== null && !Array.isArray(v);
const object = (v: unknown): Fields => {
  if (!isObject(v)) throw new BackendError('PROTOCOL_ERROR');
  return v;
};
const isCount = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;

export function llamaCppBackend({ transport, settings: given, buildInfo, attest, clock }: LlamaCppOptions): Backend {
  const { settings, digest: settingsDigest } = sealSettings(given);
  const synthetic = isFakeTransport(transport);
  /** The profile of the open session. */
  let session: RuntimeProfile | null = null;
  let counted: number | null = null;
  /** Whether the server was ever asked to generate, so that there is work to wait for. */
  let generated = false;

  const requireFake = (): void => {
    if (!synthetic) throw new Refusal('LIVE_BACKEND_DISABLED', 'only a fake transport may be used under the current contract');
  };
  const call = (request: HttpRequest, signal: AbortSignal): Promise<unknown> => { requireFake(); return transport.json(request, signal); };

  /** What the server says about itself, compared with the profile. It sees no prompt. */
  async function checkServer(profile: RuntimeProfile, signal: AbortSignal): Promise<void> {
    const { identity } = profile;
    // First, because this route does not wake a sleeping server.
    const props = object(await call({ method: 'GET', path: '/props' }, signal));
    if (typeof props.is_sleeping !== 'boolean') throw new BackendError('IDENTITY_UNVERIFIED');
    // Asleep, it has dropped the model and would load it again unasked.
    if (props.is_sleeping) throw new BackendError('RUNTIME_UNAVAILABLE');
    const template = props.chat_template;
    const context = isObject(props.default_generation_settings) ? props.default_generation_settings.n_ctx : undefined;
    if (typeof template !== 'string' || typeof props.build_info !== 'string' || !isCount(context) || !isCount(props.total_slots)) throw new BackendError('IDENTITY_UNVERIFIED');
    if (props.build_info !== profile.runtime.version || sha256(template) !== identity.chatTemplateDigest || context !== identity.contextTokens) throw new BackendError('IDENTITY_MISMATCH');
    // One slot, so that an idle server is proof that our request has stopped.
    if (props.total_slots !== 1) throw new BackendError('IDENTITY_MISMATCH');

    const { data } = object(await call({ method: 'GET', path: '/v1/models' }, signal));
    if (!Array.isArray(data) || data.length !== 1) throw new BackendError('IDENTITY_UNVERIFIED');
    if (object(data[0]).id !== identity.modelId) throw new BackendError('IDENTITY_MISMATCH');
    // An adapter changes the answers without changing the model file.
    const adapters = await call({ method: 'GET', path: '/lora-adapters' }, signal);
    if (!Array.isArray(adapters)) throw new BackendError('IDENTITY_UNVERIFIED');
    if (adapters.length) throw new BackendError('IDENTITY_MISMATCH');
  }

  async function checkFiles(profile: RuntimeProfile, signal: AbortSignal): Promise<HostAttestation> {
    if (!attest) throw new BackendError('IDENTITY_UNVERIFIED');
    const report: unknown = structuredClone(await attest(signal));
    signal.throwIfAborted();
    if (!validate(ATTESTATION_JSON_SCHEMA, report).valid) throw new BackendError('IDENTITY_UNVERIFIED');
    const found = report as HostAttestation;
    if (found.endpoint !== transport.endpoint) throw new BackendError('IDENTITY_UNVERIFIED');
    const { modelDigest, tokenizerDigest, quantization } = profile.identity;
    if (found.buildDigest !== profile.runtime.buildDigest || found.launchDigest !== settings.launchDigest || found.modelDigest !== modelDigest
      || found.tokenizerDigest !== tokenizerDigest || found.quantization !== quantization) throw new BackendError('IDENTITY_MISMATCH');
    return found;
  }

  async function checkTokenizer({ tokenizerProbes }: LlamaCppSettings, signal: AbortSignal): Promise<void> {
    for (const { text, tokens } of tokenizerProbes) {
      const got = object(await call({ method: 'POST', path: '/tokenize', body: { content: text, add_special: false, parse_special: false } }, signal)).tokens;
      if (!Array.isArray(got)) throw new BackendError('PROTOCOL_ERROR');
      if (got.length !== tokens.length || got.some((t, i) => t !== tokens[i])) throw new BackendError('IDENTITY_MISMATCH');
    }
  }

  /** Waits until the server works on nothing. False when it does not say. */
  async function idle(signal: AbortSignal): Promise<boolean> {
    for (;;) {
      // Asking for the slots could wake a sleeping server, and a sleeping one has no work.
      const { is_sleeping: sleeping } = object(await call({ method: 'GET', path: '/props' }, signal));
      if (sleeping === true) return true;
      const slots = await call({ method: 'GET', path: '/slots' }, signal);
      if (sleeping !== false || !Array.isArray(slots) || slots.length !== 1) return false;
      const busy = object(slots[0]).is_processing;
      if (typeof busy !== 'boolean') return false;
      if (!busy) return true;
      await new Promise<void>((resolve, reject) => {
        const stop = (): void => { cancel(); reject(signal.reason as Error); };
        const cancel = clock.after(IDLE_POLL_MS, () => { signal.removeEventListener('abort', stop); resolve(); });
        signal.addEventListener('abort', stop, { once: true });
      });
    }
  }

  const messages = (prompt: string): Fields => ({ messages: [{ role: 'user', content: prompt }] });

  const backend: Backend = {
    info: () => ({ name: LLAMA_CPP_RUNTIME, version: buildInfo, endpoint: transport.endpoint }),

    /** Opens a session with a model that is already loaded. It cannot make the server load one. */
    async load(profile, signal) {
      if (profile.backendDigest !== settingsDigest) throw new BackendError('IDENTITY_MISMATCH');
      const health = object(await call({ method: 'GET', path: '/health' }, signal));
      if (health.status !== 'ok') throw new BackendError('RUNTIME_UNAVAILABLE');
      await checkServer(profile, signal);
      const files = await checkFiles(profile, signal);
      await checkTokenizer(settings, signal);
      session = profile;
      const { modelId, chatTemplateDigest, contextTokens } = profile.identity;
      const { modelDigest, tokenizerDigest, quantization } = files;
      return { modelId, modelDigest, tokenizerDigest, chatTemplateDigest, quantization, contextTokens } satisfies ModelIdentity;
    },

    async countTokens(text, signal) {
      requireFake();
      if (!session) throw new BackendError('PROTOCOL_ERROR');
      counted = null;
      // A cancelled request may still be running there.
      if (generated && !await idle(signal)) throw new BackendError('PROTOCOL_ERROR');
      // The server may have been restarted with another model since the last request.
      await checkServer(session, signal);
      const answer = object(await call({ method: 'POST', path: '/v1/chat/completions/input_tokens', body: { model: session.identity.modelId, ...messages(text) } }, signal));
      if (!isCount(answer.input_tokens)) throw new BackendError('PROTOCOL_ERROR');
      counted = answer.input_tokens;
      return counted;
    },

    async *generate(request: GenerateRequest, signal: AbortSignal): AsyncGenerator<StreamEvent> {
      requireFake();
      if (!session || counted === null) throw new BackendError('PROTOCOL_ERROR');
      const expectedInput = counted;
      counted = null;
      generated = true;
      const answer = object(await call({
        method: 'POST', path: '/v1/chat/completions',
        body: {
          model: session.identity.modelId, ...messages(request.prompt), stream: false, n: 1,
          max_tokens: request.maxOutputTokens, seed: request.seed, temperature: request.temperature, stop: request.stop,
          cache_prompt: false, // so that a repeat does not depend on the request before it
          reasoning_format: 'none', // reasoning stays in the text, where it is counted and checked
          prompt_hints: false, // the server must not add to the prompt
          ...(request.outputSchema ? { response_format: { type: 'json_schema', json_schema: { name: 'output', strict: true, schema: request.outputSchema } } }
            : settings.grammar === null ? {} : { grammar: settings.grammar }),
        },
      }, signal));

      if (answer.model !== undefined && answer.model !== session.identity.modelId) throw new BackendError('IDENTITY_MISMATCH');
      if (!Array.isArray(answer.choices) || answer.choices.length !== 1) throw new BackendError('PROTOCOL_ERROR');
      const choice = object(answer.choices[0]);
      const message = object(choice.message);
      const usage = object(answer.usage);
      const { finish_reason: reason } = choice;
      const hidden = message.reasoning_content;
      const toolCalls = message.tool_calls;
      if ((reason !== 'stop' && reason !== 'length') || typeof message.content !== 'string' || message.role !== 'assistant') throw new BackendError('PROTOCOL_ERROR');
      // No tools were offered. A tool call arrives as checked JSON in the text or not at all.
      if ((toolCalls !== undefined && !(Array.isArray(toolCalls) && toolCalls.length === 0)) || (hidden !== undefined && hidden !== null && hidden !== '')) throw new BackendError('PROTOCOL_ERROR');
      // Another count means that the server saw another prompt than the one that was checked.
      if (!isCount(usage.prompt_tokens) || !isCount(usage.completion_tokens) || usage.prompt_tokens !== expectedInput) throw new BackendError('PROTOCOL_ERROR');
      if (message.content !== '') yield { type: 'text', text: message.content };
      yield { type: 'end', stopReason: reason, usage: { inputTokens: usage.prompt_tokens, outputTokens: usage.completion_tokens } };
    },

    /**
     * Ends our session. `released` means that the server has no work of ours
     * left. The weights are not ours to unload: whoever started it owns them.
     */
    async unload(signal) {
      requireFake();
      session = null;
      counted = null;
      return { released: !generated || await idle(signal) };
    },
  };
  return synthetic ? registerSyntheticBackend(backend) : backend;
}
