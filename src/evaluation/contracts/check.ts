/** Shared closed-document checks for the evaluation modules. Every validator returns problems; an empty list means valid. */
import { GIT_SHA, HEX64, sha256 } from '../../core/digest.ts';
import { canonicalJson } from '../../core/json-schema.ts';
import { Refusal } from '../../core/refusal.ts';

export interface Problem {
  code: string;
  at: string;
  detail: string;
}
export const problem = (code: string, at: string, detail = ''): Problem => ({ code, at, detail });

/** Raised when a document cannot be used at all. Carries every problem found, not only the first. */
export class EvaluationRefused extends Refusal {
  readonly found: readonly Problem[];
  constructor(found: readonly Problem[]) {
    super('EVALUATION_REFUSED', found.map((p) => `${p.code} at ${p.at}${p.detail ? ` (${p.detail})` : ''}`));
    this.name = 'EvaluationRefused';
    this.found = found;
  }
}

/**
 * Canonical JSON, from the one implementation in core. Keys sort as text, also
 * "9" and "10", so digests equal the product's sealed-eval.mjs for plain JSON.
 */
export { canonicalJson as canonical };
export const digest = (value: unknown): string => sha256(canonicalJson(value));

export const SHA40 = GIT_SHA;
export { HEX64, sha256 };
export const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

export const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
export const isUint = (v: unknown, max = Number.MAX_SAFE_INTEGER): v is number => Number.isSafeInteger(v) && (v as number) >= 0 && (v as number) <= max;
export const isText = (v: unknown, max = 4096): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;
export const matches = (v: unknown, rx: RegExp): v is string => typeof v === 'string' && rx.test(v);
export const oneOf = <T extends string>(v: unknown, set: readonly T[]): v is T => typeof v === 'string' && (set as readonly string[]).includes(v);

/** Exactly these keys: nothing missing, nothing extra. */
export function closed(v: unknown, keys: readonly string[], at: string): Problem[] {
  if (!isRecord(v)) return [problem('not-object', at)];
  return [
    ...keys.filter((k) => !Object.hasOwn(v, k)).map((k) => problem('missing-field', `${at}.${k}`)),
    ...Object.keys(v).filter((k) => !keys.includes(k)).map((k) => problem('unknown-field', `${at}.${k}`)),
  ];
}

/** Recursively frozen copy, so an expected value cannot be edited through any reference to it. */
export function frozen<T>(value: T): T {
  const deep = (v: unknown): unknown => {
    if (v !== null && typeof v === 'object') {
      for (const x of Object.values(v)) deep(x);
      Object.freeze(v);
    }
    return v;
  };
  return deep(structuredClone(value)) as T;
}

/** Code-unit order: the same on every locale. */
export const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
