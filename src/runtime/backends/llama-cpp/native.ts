// A llama-server that this program starts, confines and ends. What the file is
// comes from its own header, read here before the server gets it.
import type { Artifacts } from '../../../admission/artifacts.ts';
import type { NativeAdmission } from '../../../admission/native-grant.ts';
import type { Clock } from '../../../core/clock.ts';
import { Refusal } from '../../../core/refusal.ts';
import type { RuntimeProfile } from '../../profile.ts';
import { type SupervisedBackend, supervisedBackend } from '../../supervisor/backend.ts';
import type { Launch } from '../../supervisor/launch.ts';
import { type Platform, platformHere } from '../../supervisor/platform.ts';
import { runConfined, type Supervisor } from '../../supervisor/process.ts';
import { llamaCppBackend, type LlamaTiming } from './backend.ts';
import { type GgufFacts, readGguf } from './gguf.ts';
import { ATTESTATION_SCHEMA, type HostAttestation, LLAMA_CPP_RUNTIME } from './settings.ts';

/** Weights and cache: what is needed at the very least. The compute buffers come on top and are only known once measured. */
export const lowerBoundBytes = (facts: GgufFacts, contextTokens: number): number => facts.weightsBytes + facts.kvBytesPerToken * contextTokens;

/** Compares the header with the profile. Any difference refuses, before a process exists. */
export function inspectGguf(artifacts: Artifacts, profile: RuntimeProfile): GgufFacts {
  const [file, ...more] = artifacts.files;
  if (!file || more.length || file.role !== 'weights') throw new Refusal('ARTIFACT_UNEXPECTED', 'llama.cpp takes one weights file and nothing else');
  const facts = readGguf(file.fd), { identity } = profile, wrong: string[] = [];
  if (facts.chatTemplateDigest !== identity.chatTemplateDigest) wrong.push('the chat template is another one');
  if (facts.tokenizerDigest !== identity.tokenizerDigest) wrong.push('the tokenizer is another one');
  if (facts.quantization !== identity.quantization) wrong.push(`the quantization is ${facts.quantization}`);
  if (facts.contextTokens < identity.contextTokens) wrong.push(`the model was made for ${facts.contextTokens} tokens`);
  if (lowerBoundBytes(facts, identity.contextTokens) > profile.memory.requiredBytes) wrong.push('the profile declares less memory than the weights and the cache need');
  if (wrong.length) throw new Refusal('ARTIFACT_MISMATCH', wrong);
  return facts;
}

export interface SupervisedLlamaOptions {
  readonly supervisor: Supervisor;
  /** The part after `owned:` in the profile's endpoint. */
  readonly name: string;
  readonly settings: unknown;
  readonly buildInfo: string;
  readonly launch: Launch;
  /** The folder with the model file, or null for the contract server that has none. */
  readonly folder: string | null;
  readonly admission: NativeAdmission;
  readonly epoch: () => number;
  readonly deviceBytes: () => number | null;
  readonly clock: Clock;
  readonly onTiming?: (timing: LlamaTiming) => void;
}

export function supervisedLlamaCpp({ settings, buildInfo, onTiming, ...options }: SupervisedLlamaOptions): SupervisedBackend {
  const { admission, folder, name, clock } = options;
  let facts: GgufFacts | null = null;
  // Not an outside report: the supervisor compared these files with the grant and holds them open.
  const attest = async (): Promise<HostAttestation> => {
    const grant = admission.grant;
    if (!grant || (folder !== null && !facts)) throw new Refusal('ADMISSION_MISSING', 'nothing was checked');
    return {
      schema: ATTESTATION_SCHEMA, endpoint: `owned:${name}`, buildDigest: grant.runtime.buildDigest, launchDigest: grant.runtime.launchDigest, modelDigest: grant.model.weightsDigest,
      tokenizerDigest: facts?.tokenizerDigest ?? grant.model.tokenizerDigest, quantization: facts?.quantization ?? grant.model.quantization,
    };
  };
  return supervisedBackend({
    ...options, runtime: { name: LLAMA_CPP_RUNTIME, version: buildInfo }, formats: folder === null ? ['fixture'] : ['gguf'],
    inspect: (artifacts, profile) => { facts = inspectGguf(artifacts, profile); },
    ready: async (transport, signal) => (await transport.json({ method: 'GET', path: '/health' }, signal) as { status?: unknown } | null)?.status === 'ok',
    connect: (transport) => llamaCppBackend({ transport, settings, buildInfo, attest, clock, ...(onTiming ? { onTiming } : {}) }),
  });
}

export interface LlamaProbe { readonly buildInfo: string; readonly devices: readonly string[] }

/** Asks a llama-server for its version and devices, in the sandbox and with no model. */
export async function probeLlamaServer(program: Launch['program'], signal: AbortSignal, devices: readonly string[] = [], platform: Platform | null = platformHere()): Promise<LlamaProbe> {
  if (!platform) throw new Refusal('ISOLATION_UNAVAILABLE', 'no sandbox is known for this system');
  const ask = async (flag: string): Promise<string> => {
    const { code, output } = await runConfined({ program, support: [], trees: [], env: {}, devices, args: [flag], limits: { memoryBytes: 2 * 1024 ** 3, tasks: 256, startMs: 20_000, lifetimeMs: 20_000, strictMemory: false } }, platform, signal);
    if (code !== 0) throw new Refusal('RUNTIME_MISMATCH', `the program did not answer ${flag}`);
    return output;
  };
  // "version: 1.2.0-dev (build 1, commit 7b923e6)" is build_info "b1-7b923e6" in /props.
  const found = /^version: \S+ \(build (\d{1,9}), commit ([0-9a-f]{7,40})\)$/m.exec(await ask('--version'));
  if (!found) throw new Refusal('RUNTIME_MISMATCH', 'the program does not call itself a llama-server');
  const list = (await ask('--list-devices')).split('\n').map((l) => /^\s+([A-Za-z]+\d+):/.exec(l)?.[1]).filter((d): d is string => d !== undefined);
  return { buildInfo: `b${found[1]}-${found[2]}`, devices: list };
}
