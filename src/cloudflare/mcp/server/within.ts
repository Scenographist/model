import type { Clock } from '../../../core/clock.ts';

/** Waits for a port, but not forever. What the port does later is ignored. */
export async function within<T>(clock: Clock, ms: number, work: () => T | Promise<T>): Promise<T> {
  let cancel = (): void => {};
  const late = new Promise<never>((_, reject) => { cancel = clock.after(ms, () => { reject(new Error('time is up')); }); });
  late.catch(() => {});
  try { return await Promise.race([Promise.resolve().then(work), late]); } finally { cancel(); }
}
