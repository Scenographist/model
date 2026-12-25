// A llama-server that is a function in this process. Its answers follow the
// shapes in the upstream server README; it has never been compared with a
// running server. Tokens are whitespace-separated words.
import { ManualClock } from '../core/clock.ts';
import { digestJson, sha256 } from '../core/digest.ts';
import type { Backend } from '../runtime/backend.ts';
import { llamaCppBackend } from '../runtime/backends/llama-cpp/backend.ts';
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
    '/v1/chat/completions': ({ body }) => jsonResponse(llamaCompletion(profile, promptOf(body), 'fixture answer')),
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

export const llamaCompletion = (profile: RuntimeProfile, prompt: string, content: string, choice: Record<string, unknown> = {}, rest: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'chatcmpl-fixture', object: 'chat.completion', created: 0, model: profile.identity.modelId,
  choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content }, ...choice }],
  usage: { prompt_tokens: words(prompt), completion_tokens: words(content), total_tokens: words(prompt) + words(content) }, ...rest,
});

export interface LlamaSetup {
  readonly settings?: LlamaCppSettings;
  readonly profile?: RuntimeProfile;
  readonly routes?: Readonly<Record<string, FakeHandler>>;
  readonly attest?: ((signal: AbortSignal) => Promise<unknown>) | null;
  readonly limits?: TransportLimits;
  readonly gateway?: Partial<GatewayOptions>;
}

/** A gateway over the adapter over the fake server. */
export function llamaGateway(options: LlamaSetup = {}): { clock: ManualClock; gateway: Gateway; backend: Backend; sent: SentRequest[]; profile: RuntimeProfile } {
  const clock = new ManualClock();
  const settings = options.settings ?? llamaSettings();
  const profile = options.profile ?? llamaProfile(settings);
  const { handler, sent } = fakeLlamaServer(profile, options.routes);
  const backend = llamaCppBackend({
    transport: fakeTransport(profile.endpoint, handler, options.limits ?? DEFAULT_LIMITS), settings, buildInfo: FAKE_BUILD, clock,
    attest: options.attest === undefined ? async () => llamaAttestation(profile) : options.attest,
  });
  const gateway = new Gateway({ profile, backend, grant: fixtureGrant(digestJson(profile), clock.now()), epoch: () => 1, deviceBytes: 8192, clock, ...options.gateway });
  return { clock, gateway, backend, sent, profile };
}
