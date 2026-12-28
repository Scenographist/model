// Several gateways over one process, for a runtime that answers a batch of
// requests together. Every lane has the same grant and so the same project:
// two projects never share a process.
import { type Backend, BackendError, registerNativeBackend } from '../backend.ts';
import type { ModelIdentity, RuntimeProfile } from '../profile.ts';
import { digestJson } from '../../core/digest.ts';

export const MAX_LANES = 64;

/** The process starts with the first lane that loads and ends with the last one that unloads. */
export function lanes(shared: Backend, count: number): readonly Backend[] {
  if (!Number.isSafeInteger(count) || count < 1 || count > MAX_LANES) throw new RangeError(`lanes must be 1 to ${MAX_LANES}`);
  const open = new Set<number>();
  let loading: { digest: string; identity: Promise<ModelIdentity>; stop: AbortController } | null = null, ended = false;
  const lane = (i: number): Backend => {
    const live = (): Backend => { if (!open.has(i) || ended) throw new BackendError('RUNTIME_UNREACHABLE'); return shared; };
    return registerNativeBackend({
      info: () => shared.info(),
      async load(profile: RuntimeProfile, signal: AbortSignal) {
        if (ended || open.has(i)) throw new BackendError(ended ? 'RUNTIME_UNREACHABLE' : 'PROTOCOL_ERROR');
        const digest = digestJson(profile);
        if (loading && loading.digest !== digest) throw new BackendError('IDENTITY_MISMATCH');
        open.add(i);
        if (!loading) { const stop = new AbortController(); loading = { digest, stop, identity: shared.load(profile, stop.signal) }; loading.identity.catch(() => {}); }
        const { identity } = loading;
        // One lane that gives up must not take the start away from the others.
        return new Promise<ModelIdentity>((resolve, reject) => {
          const gone = (): void => reject(signal.reason as Error);
          if (signal.aborted) { gone(); return; }
          signal.addEventListener('abort', gone, { once: true });
          identity.then(resolve, reject).finally(() => signal.removeEventListener('abort', gone));
        });
      },
      async countTokens(text, signal) { return live().countTokens(text, signal); },
      async *generate(request, signal) { yield* live().generate(request, signal); },
      async unload(signal) {
        if (!open.delete(i) || open.size > 0) return { released: true };
        ended = true;
        loading?.stop.abort();
        await loading?.identity.catch(() => {});
        return shared.unload(signal);
      },
    });
  };
  return Array.from({ length: count }, (_, i) => lane(i));
}
