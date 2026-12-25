import { canonicalJson } from '../core/json-schema.ts';
import { digestJson, GIT_SHA, HEX64, sha256 } from '../core/digest.ts';

export { canonicalJson, digestJson as recordDigest, GIT_SHA as HEX40, HEX64, sha256 };

export function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

/** True when `value` is a plain object with every key in `required` and none outside `required` and `optional`. */
export function closed(value: unknown, required: readonly string[], optional: readonly string[] = []): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  return required.every((k) => keys.includes(k)) && keys.every((k) => required.includes(k) || optional.includes(k));
}
