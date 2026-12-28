// Runs work inside a ticket. The governor says when, and the pool keeps the memory of the devices for both sides. So
// the line of the pool stays empty, and a ticket is never followed by a second wait.
import { Refusal } from '../../core/refusal.ts';
import type { GenerateInput, GenerateResult } from '../gateway.ts';
import { sealProfile } from '../profile.ts';
import type { WarmPool } from '../scheduler/pool.ts';
import type { RuntimeOption } from '../scheduler/select.ts';
import { HOST, type ModelRoom, requestDemand } from './demand.ts';
import type { Ask, CapacityGovernor } from './governor.ts';

export type Request = Omit<Ask, 'demand' | 'denied'>;

/** The most that `options` may promise. A governor with more lanes than the pool has would give tickets that wait again. */
export const roomFits = (option: RuntimeOption, room: ModelRoom): boolean =>
  room.key === option.admission.cacheKey() && room.lanes <= option.lanes && room.bytes === option.profile.memory.limitBytes && room.device === option.admission.grant?.machine.device && room.contextTokens === option.profile.identity.contextTokens;

/** One request to a model. Its deadline becomes its time limit, and its tokens are the ones that were reserved. */
export async function generateWithin(governor: CapacityGovernor, pool: WarmPool, option: RuntimeOption, room: ModelRoom, request: Request, input: GenerateInput & { readonly maxInputTokens: number }): Promise<GenerateResult> {
  if (!roomFits(option, room)) throw new RangeError('the room describes another model');
  const { profile, digest } = sealProfile(option.profile), { limits } = profile, maxOutputTokens = input.maxOutputTokens ?? limits.maxOutputTokens;
  const denied = (): string | null => option.admission.denials(profile, digest)[0]?.code ?? null;
  const ticket = await governor.enter({ ...request, demand: requestDemand(room, input.maxInputTokens, maxOutputTokens), denied, ...(input.signal ? { signal: input.signal } : {}) });
  let kept = false;
  try {
    const lease = await pool.lease(option, input.signal);
    try {
      const maxWallMs = Math.min(input.maxWallMs ?? limits.maxWallMs, Math.max(1, Math.floor(ticket.remainingMs)));
      return await lease.gateway.generate({ ...input, maxOutputTokens, maxWallMs });
    } finally {
      await lease.release();
      kept = lease.gateway.state === 'quarantined';
    }
  } finally { ticket.release({ kept }); }
}

/** `released` is false when the process did not confirm that it ended. Work that throws instead has confirmed nothing. */
export type JobEnd<T> = { readonly released: boolean } & ({ readonly value: T } | { readonly error: Error });
/** Work in a process of its own: geometry, embeddings, a render. `work` gets a signal that ends it at its deadline. */
export async function jobWithin<T>(governor: CapacityGovernor, pool: WarmPool, ask: Ask, work: (signal: AbortSignal, remainingMs: number) => Promise<JobEnd<T>>, after: (ms: number, fn: () => void) => () => void): Promise<T> {
  const ticket = await governor.enter(ask), stop = new AbortController(), back: (() => void)[] = [];
  const cancel = (): void => stop.abort(ask.signal?.reason);
  let kept = false;
  try {
    for (const [device, bytes] of Object.entries(ask.demand.bytes)) if (device !== HOST && bytes) back.push(await pool.reserve(device, bytes));
    // Making room took time, and the caller or the permission may be gone.
    ask.signal?.throwIfAborted();
    const denied = ask.denied();
    if (denied) throw new Refusal(denied, 'the permission is gone');
    ask.signal?.addEventListener('abort', cancel, { once: true });
    const clear = after(Math.max(1, ticket.remainingMs), () => stop.abort(new DOMException('the deadline has passed', 'TimeoutError')));
    kept = true;
    try {
      const end = await work(stop.signal, ticket.remainingMs);
      kept = !end.released;
      if ('error' in end) throw end.error;
      return end.value;
    } finally { clear(); ask.signal?.removeEventListener('abort', cancel); }
  } finally {
    if (!kept) for (const give of back) give();
    ticket.release({ kept });
  }
}
