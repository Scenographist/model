/** Shared closed-document checks for the evaluation modules. Every validator returns problems; an empty list means valid. */
import { GIT_SHA, HEX64, sha256 } from '../../core/digest.ts';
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
 * Canonical JSON: keys sorted, no whitespace. Byte-identical to the product's
 * sealed-eval.mjs form for plain JSON data. Values JSON cannot carry are
 * refused rather than dropped, so two different documents never share a digest.
 * core/json-schema.ts canonicalJson is not used here: it leaves integer-like
 * keys such as "9" and "10" in numeric order, so its digests differ from the product's.
 */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const o = value as Record<string, unknown>;
    return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(',')}}`;
  }
  if (typeof value === 'number' && !Number.isFinite(value)) throw new TypeError('canonical: non-finite number');
  const s = JSON.stringify(value);
  if (s === undefined) throw new TypeError(`canonical: ${typeof value} has no JSON form`);
  return s;
}
export const digest = (value: unknown): string => sha256(canonical(value));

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
