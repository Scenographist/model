// Reads single fields from a provider's answer. A field that is missing or has
// an unexpected shape is undefined. It is never passed on or guessed.
import { isPlainObject } from '../../../core/json-schema.ts';

/** Reads a named string field, or undefined when it is missing or not a plain value. */
export const stringAt = (v: unknown, key: string, pattern: RegExp): string | undefined => {
  if (!isPlainObject(v) || !Object.hasOwn(v, key)) return undefined;
  const s = v[key];
  return typeof s === 'string' && pattern.test(s) ? s : undefined;
};
/** Any name at all. An item without one could be anybody's, also one that is looked for. */
export const nameAt = (v: unknown, key: string): string | undefined => stringAt(v, key, /^[^]{1,1024}$/);
export const countAt = (v: unknown, key: string): number | undefined => {
  if (!isPlainObject(v) || !Object.hasOwn(v, key)) return undefined;
  const n = v[key];
  return Number.isSafeInteger(n) && (n as number) >= 0 ? (n as number) : undefined;
};
export const boolAt = (v: unknown, key: string): boolean | undefined => {
  const b = isPlainObject(v) && Object.hasOwn(v, key) ? v[key] : undefined;
  return typeof b === 'boolean' ? b : undefined;
};
/** A provider time as UTC, or undefined. */
export const timeAt = (v: unknown, key: string): string | undefined => {
  const s = stringAt(v, key, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/);
  const ms = s === undefined ? NaN : Date.parse(s);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
};
