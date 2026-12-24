// Presents the gateway as the adapter that the product's local-runtime.mjs
// runner expects: info, load, generate, unload. The product keeps its own checks;
// this only lets a gateway stand where its fixture adapter does.
import { Refusal } from '../core/refusal.ts';
import type { Gateway } from './gateway.ts';

export interface ProductModel { readonly id: string; readonly format: string; readonly weights: { readonly sha256: string } }
export interface ProductGenerate {
  readonly prompt: string;
  readonly seed: number;
  readonly maxTokens: number;
  readonly temperature: number;
  readonly assistance?: unknown;
  readonly signal?: AbortSignal;
}

export interface ProductAdapter {
  info(): { name: string; version: string; endpoint: string };
  load(model: ProductModel): Promise<void>;
  generate(request: ProductGenerate): Promise<{ text: string; outputTokens: number }>;
  unload(): Promise<void>;
}

export function productAdapter(gateway: Gateway): ProductAdapter {
  const { runtime, endpoint, identity, format, sampling } = gateway.profile;
  return {
    info: () => ({ name: runtime.name, version: runtime.version, endpoint }),
    async load(model) {
      if (model.id !== identity.modelId || model.weights.sha256 !== identity.modelDigest || model.format !== format) {
        throw new Refusal('IDENTITY_MISMATCH', 'the product registry entry is not the model in the profile');
      }
      await gateway.load();
    },
    async generate({ prompt, seed, maxTokens, temperature, assistance = null, signal }) {
      if (temperature !== 0 || seed !== sampling.seed) throw new Refusal('INVALID_REQUEST', 'the sampling is not the one in the profile');
      if (assistance !== null) throw new Refusal('INVALID_REQUEST', 'retrieval and tool assistance are not supported');
      const r = await gateway.generate({ prompt, output: { kind: 'text' }, maxOutputTokens: maxTokens, ...(signal ? { signal } : {}) });
      if (!r.ok) throw new Refusal(r.code, r.problems);
      if (r.output.kind !== 'text' || !r.record.usage) throw new Error('unreachable: a text request returned something else');
      return { text: r.output.text, outputTokens: r.record.usage.outputTokens };
    },
    async unload() {
      await gateway.unload();
      if (gateway.state !== 'closed') throw new Refusal('RELEASE_UNCONFIRMED', 'the backend did not confirm that it was released');
    },
  };
}
