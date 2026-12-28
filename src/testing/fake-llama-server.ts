// A llama-server that is a function in this process. Its answers follow the
// upstream source at the revision in runtimes/llama-cpp/runtime.v1.json; no
// answer of a running server with a model was ever compared with it. Tokens are whitespace-separated words.
import { ManualClock } from '../core/clock.ts';
import { digestJson, sha256 } from '../core/digest.ts';
import type { Backend } from '../runtime/backend.ts';
import { llamaCppBackend, type LlamaTiming } from '../runtime/backends/llama-cpp/backend.ts';
import { ATTESTATION_SCHEMA, type HostAttestation, LLAMA_CPP_RUNTIME, LLAMA_CPP_SETTINGS_SCHEMA, type LlamaCppSettings } from '../runtime/backends/llama-cpp/settings.ts';
import { Gateway, type GatewayOptions } from '../runtime/gateway.ts';
import type { RuntimeProfile } from '../runtime/profile.ts';
import { DEFAULT_LIMITS, fakeTransport, type FakeHandler, type HttpResponse, type TransportLimits } from '../runtime/transport.ts';
import { fixtureGrant, fixtureProfile } from './fixture-backend.ts';

export const FAKE_BUILD = 'b1-fixture';
const TEMPLATE = '{{ fixture template }}';
const words = (text: string): number => text.split(/\s+/).filter(Boolean).length;

export const jsonResponse = (value: unknown, status = 200): HttpResponse => ({ status, headers: { 'content-type': 'application/json; charset=utf-8' }, body: [JSON.stringify(value)] });

export const llamaSettings = (overrides: Partial<LlamaCppSettings> = {}): LlamaCppSettings =>
  ({ schema: LLAMA_CPP_SETTINGS_SCHEMA, launchDigest: sha256('fixture arguments'), grammar: null, tokenizerProbes: [{ text: 'fixture probe', tokens: [7, 5] }], ...overrides });

/** `format` stays `fixture`: a profile that names a GGUF file is refused before anything is called. */
export function llamaProfile(settings: LlamaCppSettings = llamaSettings(), overrides: Partial<RuntimeProfile> = {}): RuntimeProfile {
  const base = fixtureProfile();
  return {
    ...base,
    runtime: { name: LLAMA_CPP_RUNTIME, version: FAKE_BUILD, buildDigest: sha256('fixture llama-server') },
    endpoint: 'http://127.0.0.1:8080',
    identity: { ...base.identity, chatTemplateDigest: sha256(TEMPLATE) },
    backendDigest: digestJson(settings),
    ...overrides,
  };
}

export const llamaAttestation = (profile: RuntimeProfile): HostAttestation => ({
  schema: ATTESTATION_SCHEMA, endpoint: profile.endpoint, buildDigest: profile.runtime.buildDigest, launchDigest: sha256('fixture arguments'), modelDigest: profile.identity.modelDigest,
  tokenizerDigest: profile.identity.tokenizerDigest, quantization: profile.identity.quantization,
});

export interface SentRequest { readonly path: string; readonly body: unknown }

/** Default answers for every route. `routes` replaces some of them. */
export function fakeLlamaServer(profile: RuntimeProfile, routes: Readonly<Record<string, FakeHandler>> = {}): { handler: FakeHandler; sent: SentRequest[] } {
  const sent: SentRequest[] = [];
  const defaults: Record<string, FakeHandler> = {
    '/health': () => jsonResponse({ status: 'ok' }),
    '/v1/models': () => jsonResponse({ object: 'list', data: [{ id: profile.identity.modelId, object: 'model', owned_by: 'llamacpp', meta: { n_ctx_train: 4096 } }] }),
    '/props': () => jsonResponse(llamaProps(profile)),
    '/lora-adapters': () => jsonResponse([]),
    '/tokenize': ({ body }) => jsonResponse({ tokens: (body as { content: string }).content.split(' ').map((w) => w.length) }),
    '/v1/chat/completions/input_tokens': ({ body }) => jsonResponse({ object: 'response.input_tokens', input_tokens: words(promptOf(body)) }),
    '/v1/chat/completions': ({ body }) => llamaCompletion(profile, promptOf(body), 'fixture answer'),
    '/slots': () => jsonResponse([{ id: 0, is_processing: false }]),
  };
  return {
    sent,
    handler(request, signal) {
      sent.push({ path: request.path, body: request.body });
      const route = routes[request.path] ?? defaults[request.path];
      return route ? route(request, signal) : jsonResponse({ error: { code: 404, message: 'File Not Found', type: 'not_found_error' } }, 404);
    },
  };
}

export const promptOf = (body: unknown): string => (body as { messages: { content: string }[] }).messages[0]!.content;

export const llamaProps = (profile: RuntimeProfile, overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  default_generation_settings: { id: 0, n_ctx: profile.identity.contextTokens, is_processing: false }, total_slots: 1,
  model_path: '/srv/private/fixture.gguf', chat_template: TEMPLATE, modalities: { vision: false }, build_info: FAKE_BUILD, is_sleeping: false, ...overrides,
});

export const sse = (events: readonly unknown[], end = 'data: [DONE]\n\n'): HttpResponse => ({ status: 200, headers: { 'content-type': 'text/event-stream' }, body: [...events.map((e) => `data: ${JSON.stringify(e)}\n\n`), end] });

export interface CompletionChanges {
  readonly finish?: unknown;
  /** Merged into the first part that carries text. */
  readonly delta?: Readonly<Record<string, unknown>>;
  readonly choice?: Readonly<Record<string, unknown>>;
  readonly usage?: Readonly<Record<string, unknown>> | null;
  readonly timings?: Readonly<Record<string, unknown>>;
  /** Merged into every part. */
  readonly rest?: Readonly<Record<string, unknown>>;
}

/** The parts of one streamed answer, in the order and shape of server_task_result_cmpl_final::to_json_oaicompat_chat_stream. */
export function llamaParts(profile: RuntimeProfile, prompt: string, content: string, { finish = 'stop', delta = {}, choice = {}, usage = {}, timings = {}, rest = {} }: CompletionChanges = {}): Record<string, unknown>[] {
  const part = (choices: unknown[], more = {}): Record<string, unknown> => ({ choices, created: 0, id: 'chatcmpl-fixture', model: profile.identity.modelId, system_fingerprint: FAKE_BUILD, object: 'chat.completion.chunk', ...more, ...rest });
  const one = (d: unknown, finish_reason: unknown = null, more = {}): Record<string, unknown> => part([{ finish_reason, index: 0, delta: d, ...more }]);
  const half = Math.ceil(content.length / 2), counts = { prompt_tokens: words(prompt), completion_tokens: words(content), total_tokens: words(prompt) + words(content), prompt_tokens_details: { cached_tokens: 0 } };
  return [
    one({ role: 'assistant', content: null }), one({ content: content.slice(0, half), ...delta }, null, choice), ...(content.length > 1 ? [one({ content: content.slice(half) })] : []), one({}, finish),
    ...(usage === null ? [] : [part([], { usage: { ...counts, ...usage }, timings: { cache_n: 0, prompt_n: words(prompt), prompt_ms: 2, predicted_n: words(content), predicted_ms: 4, ...timings } })]),
  ];
}
export const llamaCompletion = (profile: RuntimeProfile, prompt: string, content: string, changes: CompletionChanges = {}): HttpResponse => sse(llamaParts(profile, prompt, content, changes));

export interface LlamaSetup {
  readonly settings?: LlamaCppSettings;
  readonly profile?: RuntimeProfile;
  readonly routes?: Readonly<Record<string, FakeHandler>>;
  readonly attest?: ((signal: AbortSignal) => Promise<unknown>) | null;
  readonly limits?: TransportLimits;
  readonly gateway?: Partial<GatewayOptions>;
  readonly onTiming?: (timing: LlamaTiming) => void;
}

/** A gateway over the adapter over the fake server. */
export function llamaGateway(options: LlamaSetup = {}): { clock: ManualClock; gateway: Gateway; backend: Backend; sent: SentRequest[]; profile: RuntimeProfile } {
  const clock = new ManualClock();
  const settings = options.settings ?? llamaSettings();
  const profile = options.profile ?? llamaProfile(settings);
  const { handler, sent } = fakeLlamaServer(profile, options.routes);
  const backend = llamaCppBackend({
    transport: fakeTransport(profile.endpoint, handler, options.limits ?? DEFAULT_LIMITS), settings, buildInfo: FAKE_BUILD, clock,
    attest: options.attest === undefined ? async () => llamaAttestation(profile) : options.attest, ...(options.onTiming ? { onTiming: options.onTiming } : {}),
  });
  const gateway = new Gateway({ profile, backend, grant: fixtureGrant(digestJson(profile), clock.now()), epoch: () => 1, deviceBytes: 8192, clock, ...options.gateway });
  return { clock, gateway, backend, sent, profile };
}
