// The one way a llama-server is started. Every argument is fixed here or comes
// from the profile, and the grant names the digest of all of them. Flags and
// environment: tools/server/README.md and common/arg.cpp at the revision in
// runtimes/llama-cpp/runtime.v1.json.
import { Refusal } from '../../../core/refusal.ts';
import type { RuntimeProfile } from '../../profile.ts';
import type { Launch, LaunchLimits } from '../../supervisor/launch.ts';

/** The context is rounded up to this by the server, which then would not be the approved one. */
export const CONTEXT_STEP = 256;

export interface LlamaLaunchOptions {
  readonly program: Launch['program'];
  /** The device in the grant. */
  readonly device: string;
  readonly profile: RuntimeProfile;
  /** The name of the one weights file in the grant. */
  readonly modelFile: string;
  readonly threads: number;
  readonly limits: LaunchLimits;
}

function deviceArgs(device: string): { args: string[]; devices: string[]; env: Record<string, string> } {
  if (device === 'cpu') return { args: ['--device', 'none', '--gpu-layers', '0'], devices: [], env: {} };
  if (device === 'metal') return { args: ['--device', 'MTL0', '--gpu-layers', '999'], devices: [], env: {} };
  const index = /^cuda:(\d{1,2})$/.exec(device)?.[1];
  if (index === undefined) throw new Refusal('LAUNCH_REFUSED', 'llama.cpp runs on cpu, metal or cuda:<number> here');
  // Only this card is visible, under the number that nvidia-smi uses.
  return { args: ['--device', 'CUDA0', '--gpu-layers', '999'], devices: [`/dev/nvidia${Number(index)}`, '/dev/nvidiactl', '/dev/nvidia-uvm'], env: { CUDA_DEVICE_ORDER: 'PCI_BUS_ID', CUDA_VISIBLE_DEVICES: String(Number(index)) } };
}

export function llamaLaunch({ program, device, profile, modelFile, threads, limits }: LlamaLaunchOptions): Launch {
  const { identity, limits: { maxOutputTokens, maxWallMs } } = profile;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.gguf$/.test(modelFile)) throw new Refusal('LAUNCH_REFUSED', 'the model file needs a plain name that ends in .gguf');
  if (identity.contextTokens % CONTEXT_STEP !== 0) throw new Refusal('LAUNCH_REFUSED', `the context must be a multiple of ${CONTEXT_STEP}`);
  if (!Number.isSafeInteger(threads) || threads < 1 || threads > 256) throw new Refusal('LAUNCH_REFUSED', 'threads must be 1 to 256');
  const target = deviceArgs(device);
  return {
    program, support: [], trees: [], env: target.env, devices: target.devices, limits,
    args: [
      '--host', '{socket}', '--model', `{model}/${modelFile}`, '--alias', identity.modelId,
      // Nothing is fetched, served or logged beyond the API.
      '--offline', '--no-ui', '--no-ui-mcp-proxy', '--no-agent', '--log-disable', '--cors-origins', 'localhost',
      // One request at a time in one context of the approved size. It does not adapt either to the memory it finds.
      '--parallel', '1', '--ctx-size', String(identity.contextTokens), '--fit', 'off', '--no-context-shift', '--n-predict', String(maxOutputTokens),
      // No prompt is kept for a later request.
      '--no-cache-prompt', '--cache-ram', '0', '--no-cache-idle-slots', '--ctx-checkpoints', '0',
      '--threads', String(threads), '--threads-http', '2', '--timeout', String(Math.ceil(maxWallMs / 1000) + 5), '--jinja', '--slots',
      ...target.args,
    ],
  };
}
