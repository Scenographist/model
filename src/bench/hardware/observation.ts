// A number that was observed, or the reason there is none. The words match the
// product's Probed type in native/render/backend.ts. Zero is never a stand-in.

export type Observed<T = number> =
  | { readonly state: 'available'; readonly value: T }
  | { readonly state: 'unavailable'; readonly reason: string };

/** A number that overflowed or was never a number is not an observation. */
export const available = <T>(value: T): Observed<T> =>
  (typeof value === 'number' && !Number.isFinite(value) ? unavailable('not a finite number') : { state: 'available', value });
export const unavailable = (reason: string): Observed<never> => ({ state: 'unavailable', reason });

/** Available only for a finite number that is at least `min`. */
export const measured = (value: unknown, reason: string, min = 0): Observed =>
  (typeof value === 'number' && Number.isFinite(value) && value >= min ? available(value) : unavailable(reason));

export const map = <T, U>(o: Observed<T>, fn: (value: T) => Observed<U>): Observed<U> => (o.state === 'available' ? fn(o.value) : o);

/** Every value, or the first reason one is missing. */
export function all<T>(list: readonly Observed<T>[], none: string): Observed<readonly T[]> {
  if (!list.length) return unavailable(none);
  const values: T[] = [];
  for (const o of list) {
    if (o.state === 'unavailable') return o;
    values.push(o.value);
  }
  return available(values);
}
