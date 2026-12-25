// What this adapter needs beyond the runtime profile. The profile names the
// digest of this document, so one grant covers both.
import { digestJson, HEX64 } from '../../../core/digest.ts';
import { validate } from '../../../core/json-schema.ts';
import { Refusal } from '../../../core/refusal.ts';
import { freeze } from '../../profile.ts';

export const LLAMA_CPP_SETTINGS_SCHEMA = 'sceno.model.llama-cpp-settings/v1';
/** The `runtime.name` a profile must use. Its `runtime.version` is the server's `build_info`. */
export const LLAMA_CPP_RUNTIME = 'llama-server';

export interface LlamaCppSettings {
  readonly schema: typeof LLAMA_CPP_SETTINGS_SCHEMA;
  /**
   * Digest of the arguments the server was started with. Some of them change the
   * model (`--control-vector`, `--override-kv`) and no route reports them.
   */
  readonly launchDigest: string;
  /** A GBNF grammar for requests with no output schema, or null. */
  readonly grammar: string | null;
  /**
   * Public text and the exact token ids it must give. The server reports no
   * tokenizer digest, so this is the only check it answers itself.
   */
  readonly tokenizerProbes: readonly { readonly text: string; readonly tokens: readonly number[] }[];
}

const SETTINGS_JSON_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['schema', 'launchDigest', 'grammar', 'tokenizerProbes'],
  properties: {
    schema: { const: LLAMA_CPP_SETTINGS_SCHEMA },
    launchDigest: { type: 'string', pattern: HEX64.source },
    grammar: { oneOf: [{ type: 'null' }, { type: 'string', minLength: 1, maxLength: 65_536 }] },
    tokenizerProbes: {
      type: 'array', minItems: 1, maxItems: 16,
      items: {
        type: 'object', additionalProperties: false, required: ['text', 'tokens'],
        properties: { text: { type: 'string', minLength: 1, maxLength: 256 }, tokens: { type: 'array', minItems: 1, maxItems: 512, items: { type: 'integer', minimum: 0 } } },
      },
    },
  },
};

export function sealSettings(value: unknown): { settings: LlamaCppSettings; digest: string } {
  const { valid, errors } = validate(SETTINGS_JSON_SCHEMA, value);
  if (!valid) throw new Refusal('INVALID_PROFILE', errors.map((e) => `llama.cpp settings ${e.path || '/'} ${e.message}`));
  const settings = freeze(structuredClone(value) as LlamaCppSettings);
  return { settings, digest: digestJson(settings) };
}

export const ATTESTATION_SCHEMA = 'sceno.model.host-attestation/v1';

/**
 * Digests of the files behind the running server, measured on the host by
 * something other than the server. llama-server reports none of them.
 */
export interface HostAttestation {
  readonly schema: typeof ATTESTATION_SCHEMA;
  readonly endpoint: string;
  readonly buildDigest: string;
  readonly launchDigest: string;
  readonly modelDigest: string;
  readonly tokenizerDigest: string;
  readonly quantization: string;
}

const sha = { type: 'string', pattern: HEX64.source };
export const ATTESTATION_JSON_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['schema', 'endpoint', 'buildDigest', 'launchDigest', 'modelDigest', 'tokenizerDigest', 'quantization'],
  properties: {
    schema: { const: ATTESTATION_SCHEMA }, endpoint: { type: 'string', maxLength: 256 }, buildDigest: sha, launchDigest: sha, modelDigest: sha, tokenizerDigest: sha,
    quantization: { type: 'string', minLength: 1, maxLength: 128 },
  },
};
