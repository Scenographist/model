// Everything that decides what a run means, in one immutable document.
import { digestJson, HEX64 } from '../core/digest.ts';
import { validate } from '../core/json-schema.ts';
import { Refusal } from '../core/refusal.ts';
import { parseEndpoint } from './endpoint.ts';

export const PROFILE_SCHEMA = 'sceno.model.runtime-profile/v1';

/** What a loaded backend must report about itself, field for field. */
export interface ModelIdentity {
  readonly modelId: string;
  readonly modelDigest: string;
  readonly tokenizerDigest: string;
  readonly chatTemplateDigest: string;
  readonly quantization: string;
  readonly contextTokens: number;
}

export interface RuntimeProfile {
  readonly schema: typeof PROFILE_SCHEMA;
  readonly runtime: { readonly name: string; readonly version: string; readonly buildDigest: string };
  readonly endpoint: string;
  readonly format: 'fixture' | 'gguf' | 'safetensors';
  readonly identity: ModelIdentity;
  readonly memory: { readonly requiredBytes: number; readonly limitBytes: number };
  readonly limits: {
    readonly maxOutputTokens: number;
    readonly maxWallMs: number;
    readonly maxResponseBytes: number;
    readonly loadMs: number;
    readonly unloadMs: number;
  };
  readonly sampling: { readonly seed: number; readonly temperature: 0; readonly stop: readonly string[] };
  /** Digest of a backend's own settings, so that a grant for this profile covers those too. */
  readonly backendDigest?: string;
}

const count = (maximum: number) => ({ type: 'integer', minimum: 1, maximum });
const name = { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$' };
const sha = { type: 'string', pattern: HEX64.source };
const closed = (properties: Record<string, unknown>) => ({ type: 'object', additionalProperties: false, required: Object.keys(properties), properties });

export const IDENTITY_JSON_SCHEMA = closed({
  modelId: name, modelDigest: sha, tokenizerDigest: sha, chatTemplateDigest: sha, quantization: name, contextTokens: count(1_048_576),
});

const required = {
  schema: { const: PROFILE_SCHEMA },
  runtime: closed({ name, version: name, buildDigest: sha }),
  endpoint: { type: 'string', maxLength: 256 },
  format: { enum: ['fixture', 'gguf', 'safetensors'] },
  identity: IDENTITY_JSON_SCHEMA,
  memory: closed({ requiredBytes: count(2 ** 50), limitBytes: count(2 ** 50) }),
  limits: closed({
    maxOutputTokens: count(65_536), maxWallMs: count(600_000), maxResponseBytes: count(8 * 1024 * 1024), loadMs: count(600_000), unloadMs: count(60_000),
  }),
  sampling: closed({
    seed: { type: 'integer', minimum: 0, maximum: 0xffffffff }, temperature: { const: 0 },
    stop: { type: 'array', maxItems: 8, uniqueItems: true, items: { type: 'string', minLength: 1, maxLength: 64 } },
  }),
};
export const PROFILE_JSON_SCHEMA = { ...closed(required), properties: { ...required, backendDigest: sha } };

/** Freezes a JSON value at every depth. */
export function freeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

/** Validates, copies and freezes a profile, so nobody can change it after it was digested. */
export function sealProfile(value: unknown): { profile: RuntimeProfile; digest: string } {
  const { valid, errors } = validate(PROFILE_JSON_SCHEMA, value);
  if (!valid) throw new Refusal('INVALID_PROFILE', errors.map((e) => `${e.path || '/'} ${e.message}`));
  const profile = freeze(structuredClone(value) as RuntimeProfile);
  parseEndpoint(profile.endpoint);
  if (profile.limits.maxOutputTokens >= profile.identity.contextTokens) throw new Refusal('INVALID_PROFILE', 'the output limit leaves no room for input');
  return { profile, digest: digestJson(profile) };
}
