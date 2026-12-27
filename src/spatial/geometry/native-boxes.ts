/** Boxes and questions about them as columns for the native index (#223). What it finds is a first sieve: a thing in a found box can still be clear. */
import { Refusal } from '../../core/refusal.ts';
import type { Aabb } from './bounds.ts';
import type { P3 } from './exact.ts';

interface Common { readonly layers?: number; readonly except?: number }
export type BoxQuestion =
  | ({ readonly ask: 'overlap'; readonly box: Aabb } & Common)
  /** The `k` nearest, nearest first; at the same distance the lower number is first. */
  | ({ readonly ask: 'nearest'; readonly box: Aabb; readonly k: number; readonly far: number } & Common)
  /** The `k` that a box meets first when it moves by `motion` for `far` times that length. A ray is a box without size. */
  | ({ readonly ask: 'first'; readonly box: Aabb; readonly motion: P3; readonly k: number; readonly far?: number } & Common);
/** `value` is metres for `nearest` and time for `first`. */
export interface BoxFound { readonly item: number; readonly value: number; readonly touching: boolean }

/** A typed array would cut such a number to another one without a word. */
const whole = (x: number, what: string, most = 0xffffffff) => { if (!Number.isInteger(x) || x < 0 || x > most) throw new Refusal('native-question', `${what} is ${x}, not a whole number up to ${most}`); return x; };

export function boxColumns(boxes: readonly Aabb[], questions: readonly BoxQuestion[], layers: readonly number[] = boxes.map(() => 1)) {
  const kinds = questions.flatMap((q) => [{ overlap: 1, nearest: 2, first: 3 }[q.ask], whole(q.layers ?? 0xffffffff, 'layers'), q.except === undefined ? 0xffffffff : whole(q.except, 'except', 0xfffffffe), q.ask === 'overlap' ? 0 : whole(q.k, 'k')]);
  const numbers = questions.flatMap((q) => [...q.box.min, ...q.box.max, ...(q.ask === 'first' ? q.motion : [0, 0, 0]), q.ask === 'overlap' ? 0 : q.far ?? 1]);
  return [
    { tag: 1, kind: 'f64', data: Float64Array.from(boxes.flatMap((b) => [...b.min, ...b.max])) }, { tag: 2, kind: 'u32', data: Uint32Array.from(layers, (x) => whole(x, 'a layer')) },
    { tag: 3, kind: 'u32', data: Uint32Array.from(kinds) }, { tag: 4, kind: 'f64', data: Float64Array.from(numbers) },
  ] as const;
}
export function readFound(sections: ReadonlyMap<number, { readonly bytes: Buffer }>): BoxFound[][] {
  const [ends, items, values] = [1, 2, 3].map((tag) => { const s = sections.get(tag); if (!s) throw new Refusal('native-answer', `section ${tag} is missing`); return s.bytes; }) as [Buffer, Buffer, Buffer];
  return Array.from({ length: ends.length / 4 }, (_, q) => {
    const from = q ? ends.readUInt32LE(4 * (q - 1)) : 0;
    return Array.from({ length: ends.readUInt32LE(4 * q) - from }, (_, i) => ({ item: items.readUInt32LE(8 * (from + i)), value: values.readDoubleLE(8 * (from + i)), touching: items.readUInt32LE(8 * (from + i) + 4) === 1 }));
  });
}
