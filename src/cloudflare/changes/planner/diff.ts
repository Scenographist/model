// A canonical, field-level difference between two normalized states.
import { canonicalJson, isDenseArray, isPlainObject } from '../../../core/json-schema.ts';
import { digestJson } from '../../../core/digest.ts';
import type { Value } from './primitives.ts';

export type ChangeKind = 'add' | 'remove' | 'replace';
export interface Change {
  /** JSON pointer. An item of a named list is addressed by its name, never by its position. */
  readonly path: string;
  readonly change: ChangeKind;
  /** Canonical JSON text, or null when there was no value. */
  readonly before: string | null;
  readonly after: string | null;
}

/** Lists whose items have an identity, by path, with the property that holds it. */
export type Keyed = Readonly<Record<string, string>>;

const same = (a: unknown, b: unknown): boolean => canonicalJson(a) === canonicalJson(b);

/** Turns a named list into an object. Position shows as a change only where order has a meaning. */
function shape(value: unknown, path: string, keyed: Keyed, ordered: readonly string[]): unknown {
  const key = keyed[path];
  if (key === undefined || !isDenseArray(value)) return value;
  const out: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  value.forEach((item, position) => {
    const { [key]: id, ...rest } = item as Record<string, unknown>;
    out[String(id)] = ordered.includes(path) ? { ...rest, position } : rest;
  });
  return out;
}

export function diff(before: Value | null, after: Value | null, keyed: Keyed = {}, ordered: readonly string[] = []): Change[] {
  const changes: Change[] = [];
  const text = (v: unknown): string | null => (v === undefined ? null : canonicalJson(v));
  const walk = (a: unknown, b: unknown, path: string): void => {
    const x = shape(a, path, keyed, ordered);
    const y = shape(b, path, keyed, ordered);
    if (isPlainObject(x) && isPlainObject(y)) {
      for (const k of [...new Set([...Object.keys(x), ...Object.keys(y)])].sort()) {
        walk(Object.hasOwn(x, k) ? x[k] : undefined, Object.hasOwn(y, k) ? y[k] : undefined, `${path}/${k}`);
      }
      return;
    }
    if (a === undefined && b === undefined) return;
    if (a !== undefined && b !== undefined && same(a, b)) return;
    changes.push({ path, change: a === undefined ? 'add' : b === undefined ? 'remove' : 'replace', before: text(x), after: text(y) });
  };
  walk(before ?? undefined, after ?? undefined, '');
  return changes;
}

export const diffDigest = (changes: readonly Change[]): string => digestJson(changes);

/** Does `field` cover `path`? A field covers itself and everything below it. */
export const covers = (field: string, path: string): boolean => field === '' || path === field || path.startsWith(`${field}/`);
