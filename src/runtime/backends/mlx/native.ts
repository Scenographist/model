// MLX-LM on Apple silicon: what the files must look like, how the worker is
// started, and when this machine cannot run it. The worker itself is
// ml/src/scenographist_ml/runtime/mlx_backend.py.
import type { Artifacts, Tensor } from '../../../admission/artifacts.ts';
import type { NativeAdmission, NativeGrant } from '../../../admission/native-grant.ts';
import type { Clock } from '../../../core/clock.ts';
import { canonicalJson } from '../../../core/json-schema.ts';
import { Refusal } from '../../../core/refusal.ts';
import type { RuntimeProfile } from '../../profile.ts';
import { type SupervisedBackend, supervisedBackend } from '../../supervisor/backend.ts';
import { deviceBytes, type HostCapability } from '../../supervisor/capability.ts';
import type { Launch, LaunchLimits } from '../../supervisor/launch.ts';
import type { Supervisor } from '../../supervisor/process.ts';
import { isObject } from '../chat-stream.ts';
import { checkFolder, checkPlain, type FolderFacts, matricesOf, mismatch, readFolder, unsupported } from '../model-folder.ts';
import { workerBackend, workerReady, type WorkerTiming } from '../worker/backend.ts';

/** The version in runtimes/mlx/runtime.v1.json. The worker refuses any other. */
export const MLX_RUNTIME = Object.freeze({ name: 'mlx-lm', version: '0.32.2' });
/** Conversions by another version may lay out the weights differently, and are made again. */
export const MLX_CONVERTER = `mlx-lm-${MLX_RUNTIME.version}`;

export interface MlxFacts extends FolderFacts { readonly quantization: string }

/** The settings only claim a quantization. MLX-LM takes the bits of each layer from the shapes, so these must say the same. */
export function checkMlxTensors(tensors: readonly Tensor[], as: { readonly bits: number; readonly group: number }): void {
  const { byName, matrices } = matricesOf(tensors);
  for (const { name, dtype, shape } of matrices) {
    const part = /^(.+)\.(weight|scales|biases)$/.exec(name), scales = byName.get(`${part?.[1]}.scales`), biases = byName.get(`${part?.[1]}.biases`);
    if (!part || !scales || !biases || biases.shape.join() !== scales.shape.join()) throw mismatch('a layer is not quantized as the settings say');
    if (part[2] === 'weight' && (dtype !== 'U32' || shape.length !== 2 || scales.shape.length !== 2 || scales.shape[0] !== shape[0] || shape[1]! * 32 !== as.bits * as.group * scales.shape[1]!)) throw mismatch('a layer has other bits than the settings say');
  }
}

/** Reads the settings beside the weights and compares them with the profile and with the tensors. */
export function inspectMlx(artifacts: Pick<Artifacts, 'files'>, profile: RuntimeProfile, lineage: NativeGrant['lineage']): MlxFacts {
  const { config, facts, tensors } = readFolder(artifacts), { quantization: q } = config;
  if (config.quantization_config !== undefined && config.quantization_config !== null) throw unsupported('a quantization made for another runtime is not supported');
  if (config.quantize_activations) throw unsupported('quantized activations are not supported');
  const converter = lineage.kind === 'converted' ? lineage.converter : lineage.kind === 'trained' ? lineage.conversion?.converter ?? null : null;
  let quantization: string;
  if (q === undefined || q === null) {
    if (facts.dtype === null) throw unsupported('only 16-bit or quantized weights are supported');
    quantization = facts.dtype === 'bfloat16' ? 'mlx-bf16' : 'mlx-f16';
    checkPlain(tensors, facts.dtype);
  } else {
    if (!isObject(q) || !Number.isSafeInteger(q.bits) || !Number.isSafeInteger(q.group_size) || (q.mode !== undefined && q.mode !== 'affine')) throw unsupported('the quantization is unknown');
    // Settings by layer make the name say too little.
    if (Object.keys(q).some((k) => !['bits', 'group_size', 'mode'].includes(k))) throw unsupported('a quantization that differs by layer is not supported');
    quantization = `mlx-${q.bits as number}bit-g${q.group_size as number}`;
    if (!converter) throw mismatch('quantized MLX weights come from a conversion, and the grant names none');
    checkMlxTensors(tensors, { bits: q.bits as number, group: q.group_size as number });
  }
  if (converter && converter !== MLX_CONVERTER) throw mismatch(`the conversion was made by ${converter} and not by ${MLX_CONVERTER}`);
  checkFolder(facts, quantization, profile);
  return Object.freeze({ ...facts, quantization });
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
  if (args.at(-1) !== settingsFor(profile, kvBytesPerToken)) throw mismatch('the worker would be started with settings for another model');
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
