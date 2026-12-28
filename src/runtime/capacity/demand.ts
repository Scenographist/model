// What a piece of work needs while it runs. Every number is the most it may take, so that work which fits on paper
// cannot run out of memory by growing. A number that nobody knows is a refusal and never a zero.
import { Refusal } from '../../core/refusal.ts';
import type { RuntimeProfile } from '../profile.ts';

/** The memory of the machine itself, beside that of its devices. */
export const HOST = 'host';
/** `interactive`: a person waits for it. */
export type WorkClass = 'interactive' | 'background';

export interface ModelRoom {
  /** `NativeAdmission.cacheKey()`: one grant, so one project. */
  readonly key: string;
  readonly device: string;
  /** Weights, cache and workspace of the whole process. The pool takes it once, however many requests share it. */
  readonly bytes: number;
  readonly lanes: number;
  /** Tokens that fit into the cache over all lanes. Less than lanes times context where lanes share one cache. */
  readonly cacheTokens: number;
  readonly contextTokens: number;
}
export interface Demand {
  /** Bytes for each device and for `host`, beside what a loaded model holds. */
  readonly bytes: Readonly<Record<string, number>>;
  readonly cpus: number;
  readonly model: { readonly room: ModelRoom; readonly tokens: number } | null;
}

const whole = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
const known = (n: number | null, what: string): number => { if (n === null || !whole(n)) throw new Refusal('DEMAND_UNKNOWN', `nobody knows its ${what}`); return n; };

/** Facts from the header of the model and from a measurement. Null is what nobody read or measured. */
export interface ModelFacts { readonly weightsBytes: number | null; readonly kvBytesPerToken: number | null; readonly workspaceBytes: number | null }
/** Throws when the parts are more than the profile lets the process hold: it would be stopped in the middle of an answer. */
export function modelRoom(key: string, device: string, profile: RuntimeProfile, facts: ModelFacts, lanes: number, cacheTokens = lanes * profile.identity.contextTokens): ModelRoom {
  const { contextTokens } = profile.identity, parts = known(facts.weightsBytes, 'weights') + known(facts.kvBytesPerToken, 'cache') * cacheTokens + known(facts.workspaceBytes, 'workspace');
  if (!whole(lanes) || lanes < 1 || !whole(cacheTokens) || cacheTokens < contextTokens) throw new Refusal('DEMAND_UNKNOWN', 'a model needs a lane, and a cache for one whole context');
  if (!Number.isSafeInteger(parts) || parts > profile.memory.limitBytes) throw new Refusal('NEVER_FITS', 'weights, cache and workspace are more than the profile allows');
  return Object.freeze({ key, device, bytes: profile.memory.limitBytes, lanes, cacheTokens, contextTokens });
}

/** One request to a model. The whole answer is reserved, because nobody can take tokens back in the middle of one. */
export function requestDemand(room: ModelRoom, inputTokens: number, maxOutputTokens: number): Demand {
  const tokens = known(inputTokens, 'input') + known(maxOutputTokens, 'output');
  if (tokens > room.contextTokens) throw new Refusal('NEVER_FITS', `${tokens} tokens; the context holds ${room.contextTokens}`);
  return Object.freeze({ bytes: Object.freeze({}), cpus: 0, model: Object.freeze({ room, tokens }) });
}

/** Geometry, embeddings or a render: a job in a process of its own. */
export function jobDemand(bytes: Readonly<Record<string, number | null>>, cpus: number): Demand {
  const known_ = Object.fromEntries(Object.entries(bytes).map(([device, n]) => [device, known(n, `memory on ${device}`)]));
  if (!Number.isFinite(cpus) || cpus < 0 || !(HOST in known_)) throw new Refusal('DEMAND_UNKNOWN', 'a job names its processors and the memory of the machine that it takes');
  return Object.freeze({ bytes: Object.freeze(known_), cpus, model: null });
}
