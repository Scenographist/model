// The settings beside safetensors weights, in the form that MLX-LM and vLLM
// both read. What a runtime would interpret in a way that this file does not
// account for is refused.
import { readSync } from 'node:fs';
import { type Artifacts, type OpenArtifact, type Tensor, tensorsOf } from '../../admission/artifacts.ts';
import { Refusal } from '../../core/refusal.ts';
import type { RuntimeProfile } from '../profile.ts';
import { parseStrictJson } from '../strict-json.ts';
import { type Fields, isObject } from './chat-stream.ts';

/** Plain full attention, so that the size of the cache follows from the settings. */
export const MODEL_TYPES: readonly string[] = ['llama', 'qwen2', 'qwen3'];
const ROLES: Readonly<Record<string, string>> = { 'config.json': 'config', 'generation_config.json': 'config', 'model.safetensors.index.json': 'config', 'tokenizer.json': 'tokenizer', 'tokenizer_config.json': 'tokenizer', 'special_tokens_map.json': 'tokenizer', 'chat_template.jinja': 'template' };

export interface FolderFacts { readonly modelType: string; readonly contextTokens: number; readonly weightsBytes: number; readonly kvBytesPerToken: number; /** `bfloat16` or `float16`, when the settings name one. */ readonly dtype: string | null }

export const mismatch = (reason: string): Refusal => new Refusal('ARTIFACT_MISMATCH', reason);
export const unsupported = (reason: string): Refusal => new Refusal('HARDWARE_UNSUPPORTED', reason);

function settingsOf(file: OpenArtifact): Fields {
  if (file.bytes > 4 * 1024 ** 2) throw mismatch(`${file.path} is too large`);
  const text = Buffer.alloc(file.bytes);
  if (readSync(file.fd, text, 0, text.length, 0) !== text.length) throw mismatch(`${file.path} changed`);
  const value: unknown = parseStrictJson(text.toString('utf8'));
  if (!isObject(value)) throw mismatch(`${file.path} is not a set of settings`);
  return value;
}

export function readFolder({ files }: Pick<Artifacts, 'files'>): { config: Fields; facts: FolderFacts; tensors: readonly Tensor[] } {
  const byName = (path: string): OpenArtifact => { const f = files.find((x) => x.path === path); if (!f) throw new Refusal('ARTIFACT_MISSING', `${path} is needed`); return f; };
  for (const f of files) if (ROLES[f.path] !== f.role && !(f.role === 'weights' && /^model(?:-\d{5}-of-\d{5})?\.safetensors$/.test(f.path))) throw new Refusal('ARTIFACT_UNEXPECTED', `${f.path} has no use here`);
  for (const needed of ['tokenizer.json', 'chat_template.jinja']) byName(needed);
  const config = settingsOf(byName('config.json'));
  // Two templates would leave it to the library which one is used.
  if ('chat_template' in settingsOf(byName('tokenizer_config.json'))) throw mismatch('the chat template must be in its own file only');

  const modelType = config.model_type;
  if (typeof modelType !== 'string' || !MODEL_TYPES.includes(modelType)) throw unsupported('the architecture of this model is not supported');
  for (const key of ['vision_config', 'audio_config', 'text_config']) if (config[key] !== undefined && config[key] !== null) throw unsupported('only text models are supported');
  if ((Array.isArray(config.layer_types) && config.layer_types.some((t) => t !== 'full_attention')) || config.use_sliding_window === true) throw unsupported('a sliding window is not supported');

  const integer = (key: string, fallback?: number): number => { const v = config[key] ?? fallback; if (!Number.isSafeInteger(v) || (v as number) < 1) throw mismatch(`${key} is missing or not a positive number`); return v as number; };
  const heads = integer('num_attention_heads'), width = Math.floor(integer('hidden_size') / heads), headDim = integer('head_dim', width), type = config.dtype ?? config.torch_dtype;
  // The model code does not read this setting for qwen2, so another value would only make the cache look smaller. For qwen3 it has a default of its own.
  if (modelType === 'qwen2' && headDim !== width) throw unsupported('qwen2 has no head size of its own');
  if (modelType === 'qwen3' && !config.head_dim) throw mismatch('head_dim is missing');
  return {
    config, tensors: files.filter((f) => f.role === 'weights').flatMap((f) => tensorsOf(f)),
    facts: {
      modelType, contextTokens: integer('max_position_embeddings'), weightsBytes: files.reduce((n, f) => n + (f.role === 'weights' ? f.bytes : 0), 0),
      kvBytesPerToken: integer('num_hidden_layers') * integer('num_key_value_heads', heads) * headDim * 2 * 2, // key and value, 16 bits each
      dtype: type === 'bfloat16' || type === 'float16' ? type : null,
    },
  };
}

/** The weights without the norms, which have one dimension and are never quantized. */
export function matricesOf(tensors: readonly Tensor[]): { readonly byName: ReadonlyMap<string, Tensor>; readonly matrices: readonly Tensor[] } {
  const byName = new Map(tensors.map((t) => [t.name, t])), matrices = tensors.filter((t) => t.shape.length > 1);
  if (byName.size !== tensors.length) throw mismatch('a tensor is there twice');
  if (!matrices.length) throw mismatch('there are no weights');
  return { byName, matrices };
}
/** Weights that are not quantized must have the type that the settings name. */
export function checkPlain(tensors: readonly Tensor[], dtype: string): void {
  const type = dtype === 'bfloat16' ? 'BF16' : 'F16';
  if (matricesOf(tensors).matrices.some((t) => t.dtype !== type)) throw mismatch(`not all weights are ${type}`);
}

/** What the profile claims must hold for the files. `sequences` is how many answers have a cache at once. */
export function checkFolder(facts: FolderFacts, quantization: string, profile: RuntimeProfile, sequences = 1): void {
  const { identity, memory } = profile;
  if (quantization !== identity.quantization) throw mismatch(`the quantization is ${quantization}`);
  if (facts.contextTokens < identity.contextTokens) throw mismatch(`the model was made for ${facts.contextTokens} tokens`);
  if (facts.weightsBytes + facts.kvBytesPerToken * identity.contextTokens * sequences > memory.requiredBytes) throw mismatch('the profile declares less memory than the weights and the cache need');
}
