import type { ModelIdentity, RuntimeProfile } from './profile.ts';

export type StopReason = 'stop' | 'length';

export interface GenerateRequest {
  readonly prompt: string;
  readonly maxOutputTokens: number;
  readonly seed: number;
  readonly temperature: 0;
  readonly stop: readonly string[];
  /** A schema the backend may use to constrain decoding. The gateway validates again regardless. */
  readonly outputSchema: Readonly<Record<string, unknown>> | null;
}

/** Zero or more text events, then exactly one end event. */
export type StreamEvent =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'end'; readonly stopReason: StopReason; readonly usage: { readonly inputTokens: number; readonly outputTokens: number } };

/**
 * One runtime. Nothing it returns is trusted: the gateway checks identity,
 * events, sizes and usage itself. Every method must stop when `signal` aborts.
 */
export interface Backend {
  info(): { readonly name: string; readonly version: string; readonly endpoint: string };
  load(profile: RuntimeProfile, signal: AbortSignal): Promise<ModelIdentity>;
  countTokens(text: string, signal: AbortSignal): Promise<number>;
  generate(request: GenerateRequest, signal: AbortSignal): AsyncIterable<StreamEvent>;
  /** `released` is false when the backend cannot confirm that it gave the session back. */
  unload(signal: AbortSignal): Promise<{ readonly released: boolean }>;
}

/** The failures a backend may name. The gateway supplies the wording, so no backend text gets out. */
export const BACKEND_FAILURES = Object.freeze({
  OUT_OF_MEMORY: 'the backend ran out of memory',
  RUNTIME_UNREACHABLE: 'the runtime could not be reached',
  RUNTIME_UNAVAILABLE: 'the runtime is not ready',
  START_TIMEOUT: 'the runtime was not ready in time',
  REDIRECT_REFUSED: 'the runtime answered with a redirect',
  RESPONSE_TOO_LARGE: 'the runtime sent too much data',
  REQUEST_TOO_LARGE: 'the request is too large for the runtime',
  PROTOCOL_ERROR: 'the runtime broke its protocol',
  IDENTITY_UNVERIFIED: 'the runtime could not prove which model it serves',
  IDENTITY_MISMATCH: 'the runtime serves something other than the profile names',
  NOT_AUTHORIZED: 'the authority for this model is missing or was taken back',
  ARTIFACT_REFUSED: 'a file of the model or the runtime is not the approved one',
  ISOLATION_UNAVAILABLE: 'this machine has no sandbox that was proven to hold',
  HARDWARE_UNSUPPORTED: 'this machine cannot run the approved runtime',
});
export type BackendFailure = keyof typeof BACKEND_FAILURES;

export class BackendError extends Error {
  readonly failure: BackendFailure;
  constructor(failure: BackendFailure) {
    super(failure);
    this.name = 'BackendError';
    this.failure = failure;
  }
}

const synthetic = new WeakSet<Backend>();

/** Marks a backend that cannot reach a model. Only the fakes here, and adapters over a fake transport, call it. */
export function registerSyntheticBackend<T extends Backend>(backend: T): T {
  synthetic.add(backend);
  return backend;
}
export const isSyntheticBackend = (backend: Backend): boolean => synthetic.has(backend);

const native = new WeakSet<Backend>();

/** Marks a backend whose process this program started, confined and owns. Only adapters over the supervisor call it. It permits nothing by itself. */
export function registerNativeBackend<T extends Backend>(backend: T): T {
  native.add(backend);
  return backend;
}
export const isNativeBackend = (backend: Backend): boolean => native.has(backend);
