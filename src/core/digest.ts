import { createHash } from 'node:crypto';
import { canonicalJson } from './json-schema.ts';

export const HEX64 = /^[0-9a-f]{64}$/;
export const GIT_SHA = /^[0-9a-f]{40}$/;

export const sha256 = (data: string | Uint8Array): string => createHash('sha256').update(data).digest('hex');
/** SHA-256 of canonical JSON, so key order never changes an identity. */
export const digestJson = (value: unknown): string => sha256(canonicalJson(value));
