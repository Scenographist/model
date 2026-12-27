// MLX-LM on Apple silicon: what the files must look like, how the worker is
// started, and when this machine cannot run it. The worker itself is
// ml/src/scenographist_ml/runtime/mlx_backend.py.
import { readSync } from 'node:fs';
import { type Artifacts, type OpenArtifact, type Tensor, tensorsOf } from '../../../admission/artifacts.ts';
import type { NativeAdmission, NativeGrant } from '../../../admission/native-grant.ts';
import type { Clock } from '../../../core/clock.ts';
import { canonicalJson } from '../../../core/json-schema.ts';
import { Refusal } from '../../../core/refusal.ts';
import type { RuntimeProfile } from '../../profile.ts';
import { parseStrictJson } from '../../strict-json.ts';
import { type SupervisedBackend, supervisedBackend } from '../../supervisor/backend.ts';
import { deviceBytes, type HostCapability } from '../../supervisor/capability.ts';
import type { Launch, LaunchLimits } from '../../supervisor/launch.ts';
import type { Supervisor } from '../../supervisor/process.ts';
import { workerBackend, workerReady, type WorkerTiming } from '../worker/backend.ts';

/** The version in runtimes/mlx/runtime.v1.json. The worker refuses any other. */
export const MLX_RUNTIME = Object.freeze({ name: 'mlx-lm', version: '0.32.2' });
/** Plain full attention, so that the size of the cache follows from the settings. */
export const MLX_MODEL_TYPES: readonly string[] = ['llama', 'qwen2', 'qwen3'];
/** Conversions by another version may lay out the weights differently, and are made again. */
export const MLX_CONVERTER = `mlx-lm-${MLX_RUNTIME.version}`;

export interface MlxFacts { readonly modelType: string; readonly quantization: string; readonly contextTokens: number; readonly weightsBytes: number; readonly kvBytesPerToken: number }

type Fields = Readonly<Record<string, unknown>>;
const isObject = (v: unknown): v is Fields => typeof v === 'object' && v !== null && !Array.isArray(v);
const wrong = (reason: string): Refusal => new Refusal('ARTIFACT_MISMATCH', reason);
const unsupported = (reason: string): Refusal => new Refusal('HARDWARE_UNSUPPORTED', reason);

function settingsOf(file: OpenArtifact): Fields {
  if (file.bytes > 4 * 1024 ** 2) throw wrong(`${file.path} is too large`);
  const text = Buffer.alloc(file.bytes);
  if (readSync(file.fd, text, 0, text.length, 0) !== text.length) throw wrong(`${file.path} changed`);
  const value: unknown = parseStrictJson(text.toString('utf8'));
  if (!isObject(value)) throw wrong(`${file.path} is not a set of settings`);
  return value;
}

/** The settings only claim a quantization. MLX-LM takes the bits of each layer from the shapes, so these must say the same. */
export function checkMlxTensors(tensors: readonly Tensor[], as: { readonly bits: number; readonly group: number } | 'BF16' | 'F16'): void {
  const byName = new Map(tensors.map((t) => [t.name, t]));
  if (byName.size !== tensors.length) throw wrong('a tensor is there twice');
  // Norms have one dimension and are never quantized.
  const matrices = tensors.filter((t) => t.shape.length > 1);
  if (!matrices.length) throw wrong('there are no weights');
  if (typeof as === 'string') { if (matrices.some((t) => t.dtype !== as)) throw wrong(`not all weights are ${as}`); return; }
  for (const { name, dtype, shape } of matrices) {
    const part = /^(.+)\.(weight|scales|biases)$/.exec(name), scales = byName.get(`${part?.[1]}.scales`), biases = byName.get(`${part?.[1]}.biases`);
    if (!part || !scales || !biases || biases.shape.join() !== scales.shape.join()) throw wrong('a layer is not quantized as the settings say');
    if (part[2] === 'weight' && (dtype !== 'U32' || shape.length !== 2 || scales.shape.length !== 2 || scales.shape[0] !== shape[0] || shape[1]! * 32 !== as.bits * as.group * scales.shape[1]!)) throw wrong('a layer has other bits than the settings say');
  }
}

/** Reads the settings beside the weights. Anything that MLX-LM would interpret in a way this file does not account for is refused. */
export function inspectMlx(artifacts: Pick<Artifacts, 'files'>, profile: RuntimeProfile, lineage: NativeGrant['lineage']): MlxFacts {
  const { files } = artifacts, byName = (path: string): OpenArtifact => { const f = files.find((x) => x.path === path); if (!f) throw new Refusal('ARTIFACT_MISSING', `${path} is needed`); return f; };
  const role = { 'config.json': 'config', 'generation_config.json': 'config', 'model.safetensors.index.json': 'config', 'tokenizer.json': 'tokenizer', 'tokenizer_config.json': 'tokenizer', 'special_tokens_map.json': 'tokenizer', 'chat_template.jinja': 'template' } as Readonly<Record<string, string>>;
  for (const f of files) if (role[f.path] !== f.role && !(f.role === 'weights' && /^model(?:-\d{5}-of-\d{5})?\.safetensors$/.test(f.path))) throw new Refusal('ARTIFACT_UNEXPECTED', `${f.path} has no use here`);
  for (const needed of ['tokenizer.json', 'chat_template.jinja']) byName(needed);
  const config = settingsOf(byName('config.json')), tokenizer = settingsOf(byName('tokenizer_config.json'));
  // Two templates would leave it to the library which one is used.
  if ('chat_template' in tokenizer) throw wrong('the chat template must be in its own file only');

  const modelType = config.model_type;
  if (typeof modelType !== 'string' || !MLX_MODEL_TYPES.includes(modelType)) throw unsupported('the architecture of this model is not supported');
  for (const key of ['vision_config', 'audio_config', 'text_config', 'quantization_config', 'quantize_activations', 'layer_types']) if (config[key] !== undefined && config[key] !== null && key !== 'layer_types') throw unsupported(`${key} is not supported`);
  if (Array.isArray(config.layer_types) && config.layer_types.some((t) => t !== 'full_attention')) throw unsupported('a sliding window is not supported');
  if (config.use_sliding_window === true) throw unsupported('a sliding window is not supported');

  const integer = (key: string, fallback?: number): number => { const v = config[key] ?? fallback; if (!Number.isSafeInteger(v) || (v as number) < 1) throw wrong(`${key} is missing or not a positive number`); return v as number; };
  const { quantization: q } = config;
  let quantization: string;
  const tensors = files.filter((f) => f.role === 'weights').flatMap((f) => tensorsOf(f));
  if (q === undefined || q === null) {
    const type = config.dtype ?? config.torch_dtype;
    if (type !== 'bfloat16' && type !== 'float16') throw unsupported('only 16-bit or quantized weights are supported');
    quantization = type === 'bfloat16' ? 'mlx-bf16' : 'mlx-f16';
    checkMlxTensors(tensors, type === 'bfloat16' ? 'BF16' : 'F16');
  } else {
    if (!isObject(q) || !Number.isSafeInteger(q.bits) || !Number.isSafeInteger(q.group_size) || (q.mode !== undefined && q.mode !== 'affine')) throw unsupported('the quantization is unknown');
    // Settings by layer make the name say too little.
    if (Object.keys(q).some((k) => !['bits', 'group_size', 'mode'].includes(k))) throw unsupported('a quantization that differs by layer is not supported');
    quantization = `mlx-${q.bits as number}bit-g${q.group_size as number}`;
    if (lineage.kind !== 'converted') throw wrong('quantized MLX weights come from a conversion, and the grant names none');
    checkMlxTensors(tensors, { bits: q.bits as number, group: q.group_size as number });
  }
  if (lineage.kind === 'converted' && lineage.converter !== MLX_CONVERTER) throw wrong(`the conversion was made by ${lineage.converter} and not by ${MLX_CONVERTER}`);

  const heads = integer('num_attention_heads'), width = Math.floor(integer('hidden_size') / heads), headDim = integer('head_dim', width);
  // MLX-LM does not read this setting for qwen2, so another value would only make the cache look smaller.
  if (modelType === 'qwen2' && headDim !== width) throw unsupported('qwen2 has no head size of its own');
  if (modelType === 'qwen3' && !config.head_dim) throw wrong('head_dim is missing');
  const facts: MlxFacts = Object.freeze({
    modelType, quantization, contextTokens: integer('max_position_embeddings'), weightsBytes: files.reduce((n, f) => n + (f.role === 'weights' ? f.bytes : 0), 0),
    kvBytesPerToken: integer('num_hidden_layers') * integer('num_key_value_heads', heads) * headDim * 2 * 2, // key and value, 16 bits each
  });
  const { identity, memory } = profile;
  if (facts.quantization !== identity.quantization) throw wrong(`the quantization is ${facts.quantization}`);
  if (facts.contextTokens < identity.contextTokens) throw wrong(`the model was made for ${facts.contextTokens} tokens`);
  if (facts.weightsBytes + facts.kvBytesPerToken * identity.contextTokens > memory.requiredBytes) throw wrong('the profile declares less memory than the weights and the cache need');
  return facts;
}

export interface MlxLaunchOptions {
  /** A folder with a whole Python and its packages, and the program in it. */
  readonly tree: Launch['trees'][number];
  readonly python: Launch['program'];
  readonly worker: { readonly path: string; readonly sha256: string };
  readonly profile: RuntimeProfile;
  /** From the settings of the model. The grant covers it, because it is an argument. */
  readonly kvBytesPerToken: number;
  readonly limits: LaunchLimits;
}

const settingsFor = (profile: RuntimeProfile, kvBytesPerToken: number): string => canonicalJson({ version: MLX_RUNTIME.version, identity: profile.identity, memoryBytes: profile.memory.limitBytes, kvBytesPerToken });
/** The settings of the start were written before anybody read the files. */
export function checkMlxLaunch({ args }: Pick<Launch, 'args'>, profile: RuntimeProfile, { kvBytesPerToken }: Pick<MlxFacts, 'kvBytesPerToken'>): void {
  if (args.at(-1) !== settingsFor(profile, kvBytesPerToken)) throw wrong('the worker would be started with settings for another model');
}

export function mlxLaunch({ tree, python, worker, profile, kvBytesPerToken, limits }: MlxLaunchOptions): Launch {
  if (!python.path.startsWith(`${tree.path}/`)) throw new Refusal('LAUNCH_REFUSED', 'the Python must be the one in its own folder');
  return {
    program: python, trees: [tree], support: [{ name: 'mlx_backend.py', ...worker }], devices: [], limits,
    env: { HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1', HF_HUB_DISABLE_TELEMETRY: '1', DO_NOT_TRACK: '1' },
    // -I: no path or setting from outside. -B: it writes no files.
    args: ['-I', '-B', '{support:mlx_backend.py}', '{socket}', '{model}', settingsFor(profile, kvBytesPerToken)],
  };
}

export interface SupervisedMlxOptions {
  readonly supervisor: Supervisor;
  /** The part after `owned:` in the profile's endpoint. */
  readonly name: string;
  readonly launch: Launch;
  /** What this machine is, from `discoverHost`. */
  readonly host: HostCapability;
  /** The model folder, or null for the stand-in that has none. */
  readonly folder: string | null;
  readonly admission: NativeAdmission;
  readonly epoch: () => number;
  readonly clock: Clock;
  readonly onTiming?: (timing: WorkerTiming) => void;
}

export function supervisedMlx({ host, onTiming, ...options }: SupervisedMlxOptions): SupervisedBackend {
  const { admission, clock, folder } = options;
  return supervisedBackend({
    ...options, runtime: MLX_RUNTIME, formats: folder === null ? ['fixture'] : ['safetensors'], deviceBytes: () => deviceBytes(host, 'metal'),
    supported: () => {
      if (host.apple.state !== 'available') throw unsupported(host.apple.reason);
      if (admission.grant?.machine.device !== 'metal') throw unsupported('MLX runs on metal only');
    },
    inspect: (artifacts, profile) => { checkMlxLaunch(options.launch, profile, inspectMlx(artifacts, profile, admission.grant!.lineage)); },
    ready: workerReady, connect: (transport) => workerBackend({ transport, runtime: MLX_RUNTIME, clock, ...(onTiming ? { onTiming } : {}) }),
  });
}
