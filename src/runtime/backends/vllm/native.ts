// vLLM on one NVIDIA card: which cards and drivers can run the pinned build,
// what the files must look like, and the one way it is started. Flags and
// environment: vllm/engine/arg_utils.py, vllm/entrypoints/common/cli_args.py
// and vllm/envs.py at the revision in runtimes/vllm/runtime.v1.json.
import type { Artifacts, Tensor } from '../../../admission/artifacts.ts';
import type { NativeAdmission } from '../../../admission/native-grant.ts';
import type { Clock } from '../../../core/clock.ts';
import { canonicalJson } from '../../../core/json-schema.ts';
import { Refusal } from '../../../core/refusal.ts';
import type { Backend } from '../../backend.ts';
import type { RuntimeProfile } from '../../profile.ts';
import { supervisedBackend, type SupervisedBackend } from '../../supervisor/backend.ts';
import { deviceBytes, type HostCapability } from '../../supervisor/capability.ts';
import { lanes, MAX_LANES } from '../../supervisor/lanes.ts';
import type { Launch, LaunchLimits } from '../../supervisor/launch.ts';
import type { Supervisor } from '../../supervisor/process.ts';
import { isObject } from '../chat-stream.ts';
import { checkFolder, checkPlain, type FolderFacts, matricesOf, mismatch, readFolder, unsupported } from '../model-folder.ts';
import { vllmBackend, type VllmTiming } from './backend.ts';

/** The build in runtimes/vllm/runtime.v1.json. */
export const VLLM_RUNTIME = Object.freeze({ name: 'vllm', version: '0.36.0' });
export const VLLM_BUILD = Object.freeze({ cuda: '13.0', driverMajor: 580, computeCapability: 7.5 });
/** vLLM keeps the cache in blocks of this many tokens. */
export const KV_BLOCK = 16;

export interface VllmFacts extends FolderFacts { readonly quantization: string }

/** Whether one card of this machine can run the pinned build. It throws a Refusal with the reason. */
export function checkCuda(host: HostCapability, device: string): void {
  const index = /^cuda:(\d{1,2})$/.exec(device)?.[1];
  if (index === undefined) throw unsupported('vLLM runs on cuda:<number> only');
  if (host.system !== 'linux' || host.arch !== 'x64') throw unsupported('the pinned build is for Linux on x86-64');
  if (host.gpus.state !== 'available') throw unsupported(host.gpus.reason);
  const card = host.gpus.value.find((g) => g.index === Number(index));
  if (!card) throw unsupported(`this machine has no ${device}`);
  if (Number(card.driver.split('.')[0]) < VLLM_BUILD.driverMajor) throw unsupported(`driver ${card.driver} is older than ${VLLM_BUILD.driverMajor}, which CUDA ${VLLM_BUILD.cuda} needs`);
  if (Number(card.computeCapability) < VLLM_BUILD.computeCapability) throw unsupported(`compute capability ${card.computeCapability} is below ${VLLM_BUILD.computeCapability}`);
}

/** AWQ as vLLM loads it: eight weights in each I32, and a scale and a zero point for each group of inputs. Only the embedding and the last layer may stay in 16 bits. */
export function checkAwqTensors(tensors: readonly Tensor[], group: number): void {
  const { byName, matrices } = matricesOf(tensors);
  let layers = 0;
  for (const { name, dtype, shape } of matrices) {
    if (/^(?:model\.embed_tokens|lm_head)\.weight$/.test(name)) { if (dtype !== 'F16' && dtype !== 'BF16') throw mismatch('a layer is not in 16 bits'); continue; }
    const part = /^(.+)\.(qweight|qzeros|scales)$/.exec(name), [q, zeros, scales] = ['qweight', 'qzeros', 'scales'].map((x) => byName.get(`${part?.[1]}.${x}`));
    if (!q || !zeros || !scales) throw mismatch('a layer is not quantized as the settings say');
    if (part![2] !== 'qweight') continue;
    layers++;
    const [inputs, packed] = shape as [number, number], groups = inputs / group;
    if (dtype !== 'I32' || zeros.dtype !== 'I32' || !/^B?F16$/.test(scales.dtype) || shape.length !== 2 || zeros.shape.join() !== [groups, packed].join() || scales.shape.join() !== [groups, packed * 8].join()) throw mismatch('a layer has other bits than the settings say');
  }
  if (!layers) throw mismatch('no layer is quantized');
}

export function inspectVllm(artifacts: Pick<Artifacts, 'files'>, profile: RuntimeProfile, sequences: number): VllmFacts {
  const { config, facts, tensors } = readFolder(artifacts), q = config.quantization_config;
  if (config.quantization !== undefined && config.quantization !== null) throw unsupported('a quantization made for MLX is not supported');
  if (facts.dtype === null) throw unsupported('only 16-bit or AWQ weights are supported');
  let quantization = facts.dtype === 'bfloat16' ? 'bf16' : 'f16';
  if (q !== undefined && q !== null) {
    if (!isObject(q) || q.quant_method !== 'awq' || q.bits !== 4 || !Number.isSafeInteger(q.group_size) || (q.version !== undefined && String(q.version).toLowerCase() !== 'gemm') || (Array.isArray(q.modules_to_not_convert) && q.modules_to_not_convert.length)) throw unsupported('the only quantization that is supported is 4-bit AWQ');
    quantization = `awq-4bit-g${q.group_size as number}`;
    checkAwqTensors(tensors, q.group_size as number);
  } else checkPlain(tensors, facts.dtype);
  checkFolder(facts, quantization, profile, sequences);
  return Object.freeze({ ...facts, quantization });
}

export interface VllmBatch {
  /** Answers at once. Each has room for the whole context. */
  readonly sequences: number;
  /** Requests that may wait inside vLLM. More are refused by it. */
  readonly queued: number;
  /** Tokens in one step, for reading prompts and writing answers together. */
  readonly stepTokens: number;
}
export interface VllmLaunchOptions {
  /** A folder with a whole Python and its packages, and the program in it. */
  readonly tree: Launch['trees'][number];
  readonly python: Launch['program'];
  readonly starter: { readonly path: string; readonly sha256: string };
  readonly device: string;
  readonly profile: RuntimeProfile;
  readonly batch: VllmBatch;
  readonly kvBytesPerToken: number;
  readonly dtype: 'bfloat16' | 'float16';
  readonly limits: LaunchLimits;
}

export function vllmArguments({ profile, batch, kvBytesPerToken, dtype }: Pick<VllmLaunchOptions, 'profile' | 'batch' | 'kvBytesPerToken' | 'dtype'>): string[] {
  const { identity, sampling } = profile, { sequences, queued, stepTokens } = batch, within = (n: number, min: number, max: number): boolean => Number.isSafeInteger(n) && n >= min && n <= max;
  if (identity.contextTokens % KV_BLOCK !== 0) throw new Refusal('LAUNCH_REFUSED', `the context must be a multiple of ${KV_BLOCK}`);
  if (!within(sequences, 1, MAX_LANES) || !within(queued, 0, MAX_LANES) || !within(stepTokens, 256, 65_536) || !within(kvBytesPerToken, 1, 2 ** 40)) throw new Refusal('LAUNCH_REFUSED', 'the batch settings are out of range');
  return [
    'serve', '{model}', '--uds', '{socket}', '--served-model-name', identity.modelId,
    '--tokenizer', '{model}', '--chat-template', '{model}/chat_template.jinja', '--load-format', 'safetensors', '--dtype', dtype,
    // The settings of the model folder must not change how an answer is chosen.
    '--generation-config', 'vllm', '--language-model-only',
    '--tensor-parallel-size', '1', '--max-model-len', String(identity.contextTokens),
    // A cancelled answer keeps its place for a moment, so each lane may have one more. No more than `sequences` run at once.
    '--max-num-seqs', String(sequences), '--max-num-batched-tokens', String(stepTokens), '--max-num-queued-reqs', String(2 * sequences + queued),
    // A fixed size, so that it does not take what it finds. One block more for each answer, and one that vLLM keeps for itself.
    '--kv-cache-memory-bytes', String(kvBytesPerToken * (identity.contextTokens * sequences + KV_BLOCK * (sequences + 1))),
    // Nothing of one prompt is kept for another.
    '--no-enable-prefix-caching', '--enable-prompt-tokens-details',
    '--structured-outputs-config.backend', 'xgrammar', '--seed', String(sampling.seed),
    // vLLM refuses to start with these timings and without its statistics. Those are totals and hold no text.
    '--enable-per-request-metrics', '--disable-fastapi-docs', '--disable-uvicorn-access-log', '--no-enable-log-requests',
  ];
}

/** The start was approved before anybody read the files. Another type, batch or cache than they need is refused. */
export function checkVllmLaunch({ args }: Pick<Launch, 'args'>, profile: RuntimeProfile, batch: VllmBatch, { kvBytesPerToken, dtype }: Pick<VllmFacts, 'kvBytesPerToken' | 'dtype'>): void {
  const wanted = vllmArguments({ profile, batch, kvBytesPerToken, dtype: dtype === 'float16' ? 'float16' : 'bfloat16' });
  if (canonicalJson(args.slice(-wanted.length)) !== canonicalJson(wanted)) throw mismatch('vLLM would be started with settings for another model');
}

export function vllmLaunch(options: VllmLaunchOptions): Launch {
  const { tree, python, starter, device, limits } = options, index = /^cuda:(\d{1,2})$/.exec(device)?.[1];
  if (index === undefined) throw new Refusal('LAUNCH_REFUSED', 'vLLM runs on cuda:<number> only');
  if (!python.path.startsWith(`${tree.path}/`)) throw new Refusal('LAUNCH_REFUSED', 'the Python must be the one in its own folder');
  return {
    program: python, trees: [tree], support: [{ name: 'vllm_backend.py', ...starter }], limits,
    devices: [`/dev/nvidia${Number(index)}`, '/dev/nvidiactl', '/dev/nvidia-uvm'],
    env: {
      CUDA_DEVICE_ORDER: 'PCI_BUS_ID', CUDA_VISIBLE_DEVICES: String(Number(index)), HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1', HF_HUB_DISABLE_TELEMETRY: '1',
      DO_NOT_TRACK: '1', VLLM_NO_USAGE_STATS: '1', VLLM_WORKER_MULTIPROC_METHOD: 'spawn', VLLM_USE_RUST_FRONTEND: '0', VLLM_STRICT_QUANT_SCHEME: '1',
      // A list of allowed names. None is called this.
      VLLM_PLUGINS: 'none',
    },
    args: ['-I', '-B', '{support:vllm_backend.py}', canonicalJson({ version: VLLM_RUNTIME.version, cuda: VLLM_BUILD.cuda }), ...vllmArguments(options)],
  };
}

export interface SupervisedVllmOptions {
  readonly supervisor: Supervisor;
  /** The part after `owned:` in the profile's endpoint. */
  readonly name: string;
  readonly launch: Launch;
  readonly batch: VllmBatch;
  /** Asked again at each check, because other programs use the card too. */
  readonly host: () => HostCapability;
  /** The model folder, or null for the stand-in that has none. */
  readonly folder: string | null;
  readonly admission: NativeAdmission;
  readonly epoch: () => number;
  readonly clock: Clock;
  readonly onTiming?: (timing: VllmTiming) => void;
}
export interface SupervisedVllm { readonly process: SupervisedBackend['process']; /** One for each answer at a time. A gateway takes one. */ readonly lanes: readonly Backend[] }

export function supervisedVllm({ host, batch, onTiming, ...options }: SupervisedVllmOptions): SupervisedVllm {
  const { admission, folder } = options, device = (): string => admission.grant?.machine.device ?? 'unknown';
  let facts: VllmFacts | null = null, free: number | null = null;
  const shared = supervisedBackend({
    ...options, runtime: VLLM_RUNTIME, formats: folder === null ? ['fixture'] : ['safetensors'],
    // Once it runs, the free memory of the card no longer holds what it took itself.
    deviceBytes: () => { if (!shared.process) free = deviceBytes(host(), device()); return free; },
    supported: () => { checkCuda(host(), device()); },
    inspect: (artifacts, profile) => { facts = inspectVllm(artifacts, profile, batch.sequences); checkVllmLaunch(options.launch, profile, batch, facts); },
    ready: async (transport, signal) => isObject(await transport.json({ method: 'GET', path: '/version' }, signal)),
    connect: (transport) => vllmBackend({
      transport, runtime: VLLM_RUNTIME, cacheSalt: admission.cacheKey(), ...(onTiming ? { onTiming } : {}),
      // The supervisor compared the files with the grant, and activation the grant with the profile.
      identity: ({ identity }) => ({ ...identity, ...(facts ? { quantization: facts.quantization } : {}) }),
    }),
  });
  return { get process() { return shared.process; }, lanes: lanes(shared, batch.sequences) };
}
