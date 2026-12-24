import { createHmac, randomBytes } from 'node:crypto';
import { recordDigest } from './digest.ts';

export interface AuditInput {
  readonly at: number;
  readonly event: string;
  readonly allow: boolean;
  /** A code from this repository's closed lists, never caller text. */
  readonly code: string;
  readonly operation?: string | undefined;
  readonly purpose?: string | undefined;
  readonly principal?: string | undefined;
  readonly project?: string | undefined;
  readonly assets?: readonly string[] | undefined;
}

export interface AuditEntry {
  readonly seq: number;
  readonly at: number;
  readonly event: string;
  readonly allow: boolean;
  readonly code: string;
  readonly operation: string | null;
  readonly purpose: string | null;
  readonly principalTag: string | null;
  readonly projectTag: string | null;
  readonly assetTags: readonly string[];
  readonly prev: string;
  readonly hash: string;
}

const ZERO = '0'.repeat(64);

/**
 * A hash-chained record of decisions. It holds codes and keyed tags only:
 * principals, projects and digests go through HMAC with a key that is not in
 * the log, so the log alone does not say which project or asset was involved.
 * No payload, path, file name or caller text has a field here.
 */
export class AuditLog {
  readonly #key: Buffer;
  readonly #entries: AuditEntry[] = [];

  constructor(key: Uint8Array = randomBytes(32)) {
    if (key.length < 32) throw new TypeError('audit key must be at least 32 bytes');
    this.#key = Buffer.from(key);
  }

  /** The tag an operator who holds the key can recompute to find an entry. */
  tag(kind: 'principal' | 'project' | 'asset', value: string): string {
    return createHmac('sha256', this.#key).update(`${kind}\0${value}`).digest('hex').slice(0, 24);
  }

  append(input: AuditInput): AuditEntry {
    const body = {
      seq: this.#entries.length + 1,
      at: input.at,
      event: input.event,
      allow: input.allow,
      code: input.code,
      operation: input.operation ?? null,
      purpose: input.purpose ?? null,
      principalTag: input.principal === undefined ? null : this.tag('principal', input.principal),
      projectTag: input.project === undefined ? null : this.tag('project', input.project),
      assetTags: (input.assets ?? []).map((a) => this.tag('asset', a)),
      prev: this.#entries.at(-1)?.hash ?? ZERO,
    };
    const entry: AuditEntry = Object.freeze({ ...body, assetTags: Object.freeze(body.assetTags), hash: recordDigest(body) });
    this.#entries.push(entry);
    return entry;
  }

  entries(): readonly AuditEntry[] {
    return [...this.#entries];
  }
}

/** Index of the first entry that breaks the chain, or -1. A truncated tail is only visible to someone who kept the last hash. */
export function verifyAudit(entries: readonly AuditEntry[]): number {
  let prev = ZERO;
  for (const [i, { hash, ...body }] of entries.entries()) {
    if (body.seq !== i + 1 || body.prev !== prev || recordDigest(body) !== hash) return i;
    prev = hash;
  }
  return -1;
}
