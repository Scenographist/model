// A scripted runtime with no model behind it. Tokens are whitespace-separated
// words, as in the product's fixture adapter.
import { sha256 } from '../core/digest.ts';
import type { Clock } from '../core/clock.ts';
import { PRODUCT_SHA } from '../product/pin.ts';
import { FIXTURE_GRANT_SCHEMA, type FixtureGrant } from '../runtime/activation.ts';
import { type Backend, type GenerateRequest, registerSyntheticBackend, type StreamEvent } from '../runtime/backend.ts';
import type { ModelIdentity, RuntimeProfile } from '../runtime/profile.ts';

export type Step =
  | { readonly text: string }
  /** Moves a manual clock, as if the backend had worked for this long. */
  | { readonly work: number }
  /** Sends any value at all as an event. */
  | { readonly raw: unknown }
  | { readonly fail: Error }
  /** Never answers. `deaf` also ignores cancellation. */
  | { readonly hang: 'polite' | 'deaf' };

export interface FixtureBackendOptions {
  readonly clock?: Clock & { advance?(ms: number): void };
  /** The script for a prompt. A string is short for one text step. */
  readonly respond?: (request: GenerateRequest) => string | readonly Step[];
  readonly identity?: Partial<Record<keyof ModelIdentity, unknown>>;
  readonly info?: Partial<ReturnType<Backend['info']>>;
  /** Tokens of a prompt. One for each word when left out. */
  readonly tokens?: (text: string) => number;
  /** Runs before the tokens are counted. */
  readonly count?: () => Promise<void>;
  readonly load?: () => Promise<void>;
  readonly unload?: () => Promise<{ released: boolean }>;
  readonly usage?: { readonly inputTokens?: number; readonly outputTokens?: number };
}

export interface FixtureBackend extends Backend {
  /** Method names in the order they were called. */
  readonly calls: string[];
}

const words = (text: string): number => text.split(/\s+/).filter(Boolean).length;

const untilAborted = (signal: AbortSignal): Promise<never> => new Promise((_, reject) => {
  if (signal.aborted) reject(signal.reason as Error);
  else signal.addEventListener('abort', () => reject(signal.reason as Error), { once: true });
});

export function fixtureBackend(profile: RuntimeProfile, options: FixtureBackendOptions = {}): FixtureBackend {
  const calls: string[] = [];
  let loaded = false;
  const tokens = options.tokens ?? words;
  return registerSyntheticBackend<FixtureBackend>({
    calls,
    info: () => ({ name: profile.runtime.name, version: profile.runtime.version, endpoint: profile.endpoint, ...options.info }),
    async load(p) {
      calls.push('load');
      await options.load?.();
      loaded = true;
      return { ...p.identity, ...options.identity } as ModelIdentity;
    },
    async countTokens(text) {
      calls.push('countTokens');
      await options.count?.();
      return tokens(text);
    },
    async *generate(request, signal): AsyncGenerator<StreamEvent> {
      calls.push('generate');
      if (!loaded) throw new Error('nothing is loaded');
      const answer = options.respond?.(request) ?? sha256(`${request.seed}:${request.prompt}`).slice(0, 16);
      let output = '';
      let ended = false;
      for (const step of typeof answer === 'string' ? [{ text: answer }] : answer) {
        if ('text' in step) { output += step.text; yield { type: 'text', text: step.text }; }
        else if ('work' in step) options.clock?.advance?.(step.work);
        else if ('raw' in step) { ended = true; yield step.raw as StreamEvent; }
        else if ('fail' in step) throw step.fail;
        else await (step.hang === 'deaf' ? new Promise<never>(() => {}) : untilAborted(signal));
      }
      if (ended) return;
      const produced = words(output);
      const outputTokens = options.usage?.outputTokens ?? Math.min(produced, request.maxOutputTokens);
      yield { type: 'end', stopReason: produced > request.maxOutputTokens ? 'length' : 'stop', usage: { inputTokens: options.usage?.inputTokens ?? tokens(request.prompt), outputTokens } };
    },
    async unload() {
      calls.push('unload');
      loaded = false;
      return options.unload ? options.unload() : { released: true };
    },
  });
}

export const fixtureProfile = (overrides: Partial<RuntimeProfile> = {}): RuntimeProfile => ({
  schema: 'sceno.model.runtime-profile/v1',
  runtime: { name: 'fixture-runtime', version: '1', buildDigest: sha256('fixture build') },
  endpoint: 'inproc:fixture',
  format: 'fixture',
  identity: {
    modelId: 'fixture-echo', modelDigest: sha256('fixture weights'), tokenizerDigest: sha256('fixture tokenizer'),
    chatTemplateDigest: sha256('fixture template'), quantization: 'none', contextTokens: 64,
  },
  memory: { requiredBytes: 1024, limitBytes: 4096 },
  limits: { maxOutputTokens: 16, maxWallMs: 1000, maxResponseBytes: 4096, loadMs: 500, unloadMs: 200 },
  sampling: { seed: 42, temperature: 0, stop: [] },
  ...overrides,
});

export const fixtureGrant = (profileDigest: string, now: number, overrides: Partial<FixtureGrant> = {}): FixtureGrant =>
  ({ schema: FIXTURE_GRANT_SCHEMA, profileDigest, productSha: PRODUCT_SHA, epoch: 1, notBefore: now, expiresAt: now + 3_600_000, ...overrides });
