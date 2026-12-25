// What must be resident at once. A component nobody measured or declared stays
// unknown: the total is then only a lower bound and can rule a device out but
// never in.
import { available, type Observed, unavailable } from './observation.ts';

export type KvCache =
  /** Full attention: 2 x layers x kvHeads x headDim x bytesPerElement for every token. */
  | { readonly kind: 'full-attention'; readonly layers: number; readonly kvHeads: number; readonly headDim: number; readonly bytesPerElement: number }
  /** Hybrid, sliding-window or latent attention: use figures the runtime reported for this file. */
  | { readonly kind: 'declared'; readonly bytesPerToken: number; readonly fixedBytesPerSequence: number };

export interface MemoryInput {
  /** Size of the weights as stored, for example the GGUF file. Mixture models keep every expert resident. */
  readonly residentWeightsBytes: number;
  readonly kvCache: Observed<KvCache>;
  /** Input plus output tokens for one sequence: both stay in the cache. */
  readonly contextTokens: number;
  readonly concurrency: number;
  readonly visionEncoderBytes: Observed;
  /** Compute graph, batch and other temporary buffers at this batch size. */
  readonly temporaryBuffersBytes: Observed;
  /** Other loads on the same memory, such as an editor or a renderer. */
  readonly coResidentBytes: Observed;
}

export interface MemoryEstimate {
  readonly components: Readonly<Record<'residentWeights' | 'kvCache' | 'visionEncoder' | 'temporaryBuffers' | 'coResident', Observed>>;
  /** Sum of the known components. */
  readonly lowerBoundBytes: number;
  /** Available only when every component is. */
  readonly totalBytes: Observed;
}

const count = (name: string, n: number, min = 1): number => {
  if (!Number.isSafeInteger(n) || n < min) throw new RangeError(`${name} must be an integer of at least ${min}`);
  return n;
};
const safe = (n: number): number => {
  if (!Number.isSafeInteger(n)) throw new RangeError('memory estimate exceeds safe integer precision');
  return n;
};

export function kvCacheBytes(kv: KvCache, contextTokens: number, concurrency: number): number {
  const tokens = count('contextTokens', contextTokens) * count('concurrency', concurrency);
  if (kv.kind === 'declared') return safe(tokens * count('bytesPerToken', kv.bytesPerToken, 0) + concurrency * count('fixedBytesPerSequence', kv.fixedBytesPerSequence, 0));
  return safe(2 * count('layers', kv.layers) * count('kvHeads', kv.kvHeads) * count('headDim', kv.headDim) * count('bytesPerElement', kv.bytesPerElement) * tokens);
}

export function estimateMemory(input: MemoryInput): MemoryEstimate {
  const checked = (name: string, o: Observed): Observed => (o.state === 'available' ? available(count(name, o.value, 0)) : o);
  const components = {
    residentWeights: available(count('residentWeightsBytes', input.residentWeightsBytes)),
    kvCache: input.kvCache.state === 'available' ? available(kvCacheBytes(input.kvCache.value, input.contextTokens, input.concurrency)) : input.kvCache,
    visionEncoder: checked('visionEncoderBytes', input.visionEncoderBytes),
    temporaryBuffers: checked('temporaryBuffersBytes', input.temporaryBuffersBytes),
    coResident: checked('coResidentBytes', input.coResidentBytes),
  };
  const entries = Object.entries(components) as [string, Observed][];
  const lowerBoundBytes = safe(entries.reduce((sum, [, o]) => sum + (o.state === 'available' ? o.value : 0), 0));
  const missing = entries.filter(([, o]) => o.state === 'unavailable').map(([k]) => k);
  return { components, lowerBoundBytes, totalBytes: missing.length ? unavailable(`unknown: ${missing.join(', ')}`) : available(lowerBoundBytes) };
}

export interface Fit { readonly verdict: 'fits' | 'does-not-fit' | 'unknown'; readonly usableBytes: number | null; readonly reason: string }

/** `headroomFraction` is kept free for the operating system and everything else on the machine. */
export function fitMemory(estimate: MemoryEstimate, capacityBytes: Observed, headroomFraction = 0.2): Fit {
  if (!(headroomFraction >= 0 && headroomFraction < 1)) throw new RangeError('headroomFraction must be in [0, 1)');
  if (capacityBytes.state === 'unavailable') return { verdict: 'unknown', usableBytes: null, reason: `capacity: ${capacityBytes.reason}` };
  const usableBytes = Math.floor(count('capacityBytes', capacityBytes.value) * (1 - headroomFraction));
  if (estimate.lowerBoundBytes > usableBytes) return { verdict: 'does-not-fit', usableBytes, reason: `needs at least ${estimate.lowerBoundBytes} bytes; ${usableBytes} are usable` };
  if (estimate.totalBytes.state === 'unavailable') return { verdict: 'unknown', usableBytes, reason: estimate.totalBytes.reason };
  return { verdict: 'fits', usableBytes, reason: `needs ${estimate.totalBytes.value} of ${usableBytes} usable bytes` };
}
