// Keeps held-out answers out of research requests (#39). It works on digests, so
// whoever builds a queue never needs to hold the answers themselves.
import { sha256 } from '../canonical.ts';

const WINDOW = 5;
const words = (text: string): string[] => text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+(?:\.\p{N}+)?/gu) ?? [];
const windows = (list: readonly string[], size: number): string[] => (list.length < size || size < 1 ? [] : [...Array(list.length - size + 1).keys()].map((i) => sha256(list.slice(i, i + size).join(' '))));

export interface Sealed {
  readonly tasks: ReadonlySet<string>;
  /** Window length to digests. An answer shorter than the window is kept whole. */
  readonly answers: ReadonlyMap<number, ReadonlySet<string>>;
}
/** Runs where the answers are kept. Only the result leaves. */
export function seal(tasks: Iterable<string>, answers: Iterable<string>): Sealed {
  const out = new Map<number, Set<string>>();
  for (const answer of answers) {
    const list = words(answer), size = Math.min(WINDOW, list.length);
    for (const digest of windows(list, size)) out.set(size, (out.get(size) ?? new Set()).add(digest));
  }
  return { tasks: new Set(tasks), answers: out };
}
/** Whether a text repeats a sealed answer, or five words in a row of one. */
export function leaks(text: string, sealed: Sealed): boolean {
  const list = words(text);
  return [...sealed.answers].some(([size, digests]) => windows(list, size).some((d) => digests.has(d)));
}
