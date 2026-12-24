import { inspect } from 'node:util';
import type { SlotState } from './contract.ts';
import { IdentityRefusal } from './refusals.ts';

export interface CredentialStatus {
  /** Rises by one on every rotation. */
  readonly generation: number;
  readonly state: 'active' | 'revoked' | 'missing';
  /** Milliseconds since the epoch, or null when the store does not know. */
  readonly expiresAt: number | null;
}

/** Holds a credential so that printing, logging, copying or serializing it shows nothing. */
export class SecretValue {
  readonly #material: string;
  constructor(material: string) {
    if (material.length < 8) throw new TypeError('credential material is too short to recognise in output');
    this.#material = material;
  }
  /** Runs `fn` with the material. Its result is dropped if it repeats the material, and so is any error it throws. */
  async use<T>(fn: (material: string) => T | Promise<T>): Promise<T> {
    let result: T;
    try { result = await fn(this.#material); } catch { throw new IdentityRefusal('CREDENTIAL_CALL_FAILED'); }
    if (contains(result, this.#material)) throw new IdentityRefusal('CREDENTIAL_ECHOED');
    return result;
  }
  toJSON(): string { return '[credential]'; }
  toString(): string { return '[credential]'; }
  [inspect.custom](): string { return '[credential]'; }
}

/**
 * Looks for the material in every string, key and byte a result can reach. What
 * cannot be searched, such as a function or a response object, counts as holding it.
 */
function contains(value: unknown, material: string, seen = new Set<unknown>()): boolean {
  if (typeof value === 'string') return value.includes(material);
  if (typeof value === 'function' || typeof value === 'symbol') return true;
  if (value === null || typeof value !== 'object' || seen.has(value)) return false;
  seen.add(value);
  if (ArrayBuffer.isView(value)) return Buffer.from(value.buffer, value.byteOffset, value.byteLength).includes(material);
  if (value instanceof ArrayBuffer) return Buffer.from(value).includes(material);
  if (value instanceof Map) return [...value].some((pair) => contains(pair, material, seen));
  if (value instanceof Set || value instanceof Headers) return [...value].some((v) => contains(v, material, seen));
  if (value instanceof Date) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  if (!Array.isArray(value) && proto !== null && proto !== Object.prototype) return true;
  return Reflect.ownKeys(value).some((k) => typeof k === 'symbol' || k.includes(material) || contains(Reflect.get(value, k), material, seen));
}

/** A broker-local store of credentials. `ref` is the broker's own name for one, never shown to a caller. */
export interface CredentialProvider {
  /** Must not call the provider. Throws when the store cannot answer. */
  status(ref: string): CredentialStatus;
  /** Opens exactly this generation or throws. */
  open(ref: string, generation: number): Promise<SecretValue>;
}

export interface TokenHealth { readonly generation: number; readonly state: SlotState; readonly expiresAt: number | null; readonly checkedAt: number }

export interface VerifyRequest { readonly method: 'GET'; readonly route: 'user' | 'account'; readonly path: string }
/** Sends one verify request with the given material and returns the provider's JSON as it came. */
export type TokenVerifier = (request: VerifyRequest, material: string) => Promise<unknown>;

const ACCOUNT_ID = /^[0-9a-f]{32}$/;

/** The verify route depends on who owns the token. The wrong one reports a good token as invalid. */
export function verifyRequest(tokenType: 'user' | 'account', accountId: string): VerifyRequest {
  if (tokenType === 'user') return { method: 'GET', route: 'user', path: '/user/tokens/verify' };
  if (!ACCOUNT_ID.test(accountId)) throw new IdentityRefusal('OWNERSHIP_UNKNOWN');
  return { method: 'GET', route: 'account', path: `/accounts/${accountId}/tokens/verify` };
}

/** Reads only what says whether the token works now. The token id and every message are dropped. Nothing here speaks of permissions. */
export function readTokenHealth(raw: unknown, generation: number, now: number): TokenHealth {
  const field = (v: unknown, k: string): unknown => (v !== null && typeof v === 'object' && Object.hasOwn(v, k) ? Reflect.get(v, k) : undefined);
  const result = field(raw, 'result');
  const time = (k: string): number | null | undefined => {
    const v = field(result, k);
    if (v === undefined || v === null) return null;
    const ms = typeof v === 'string' ? Date.parse(v) : Number.NaN;
    return Number.isFinite(ms) ? ms : undefined;
  };
  const expiresAt = time('expires_on');
  const notBefore = time('not_before');
  const status = field(result, 'status');
  const health = (state: SlotState): TokenHealth => ({ generation, state, expiresAt: expiresAt ?? null, checkedAt: now });
  if (field(raw, 'success') !== true || expiresAt === undefined || notBefore === undefined) return health('unknown');
  if (status === 'expired' || (expiresAt !== null && expiresAt <= now)) return health('expired');
  if (status === 'disabled' || (notBefore !== null && notBefore > now)) return health('inactive');
  return health(status === 'active' ? 'active' : 'unknown');
}
