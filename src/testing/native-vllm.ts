// The real vLLM starter and adapter as a supervised process, over a stand-in
// for vLLM and with an invented card.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { NativeAdmission } from '../admission/native-grant.ts';
import { systemClock } from '../core/clock.ts';
import { sha256 } from '../core/digest.ts';
import { canonicalJson } from '../core/json-schema.ts';
import type { VllmTiming } from '../runtime/backends/vllm/backend.ts';
import { type SupervisedVllm, supervisedVllm, vllmArguments, type VllmBatch, VLLM_BUILD, VLLM_RUNTIME } from '../runtime/backends/vllm/native.ts';
import { Gateway } from '../runtime/gateway.ts';
import type { RuntimeProfile } from '../runtime/profile.ts';
import { deviceBytes, discoverHost, type HostCapability } from '../runtime/supervisor/capability.ts';
import { buildDigestOf, type Launch, launchDigestOf } from '../runtime/supervisor/launch.ts';
import type { Platform } from '../runtime/supervisor/platform.ts';
import { Supervisor } from '../runtime/supervisor/process.ts';
import { fixtureProfile } from './fixture-backend.ts';
import { PYTHON } from './native-mlx.ts';
import { MACHINE, nativeGrant, SCOPE, syntheticAuthority, type SyntheticAuthority } from './synthetic-authority.ts';

export const VLLM_STARTER = fileURLToPath(new URL('../../ml/src/scenographist_ml/runtime/vllm_backend.py', import.meta.url));
const STAND_IN = fileURLToPath(new URL('./vllm-stand-in.py', import.meta.url)), MB = 1024 ** 2;

/** What a machine with an NVIDIA card would report. No such card was used. */
export const cudaStandIn = ({ driver = '580.95.05', compute = '8.9', freeMiB = 20_000 } = {}): HostCapability => discoverHost({
  system: { platform: () => 'linux', arch: () => 'x64', cpus: () => [], totalmem: () => 2 ** 36 }, freeBytes: () => 2 ** 35,
  tool: () => `0, Stand-in, GPU-00000000-0000-0000-0000-000000000000, ${driver}, 24000, ${freeMiB}, ${compute}\n`,
});

export interface VllmRig { readonly gateways: readonly Gateway[]; readonly vllm: SupervisedVllm; readonly supervisor: Supervisor; readonly authority: SyntheticAuthority; readonly timings: readonly VllmTiming[]; readonly profile: RuntimeProfile; readonly cacheKey: string; readonly grantDigest: string | null }
export interface VllmRigOptions { readonly mode?: string; readonly name?: string; readonly host?: HostCapability | (() => HostCapability); readonly batch?: Partial<VllmBatch>; readonly device?: string; readonly profile?: Partial<RuntimeProfile>; readonly folder?: string | null; readonly platform?: Platform; readonly contextTokens?: number }

export function vllmRig({ mode = 'good', name = 'vllm', host = cudaStandIn(), batch: more = {}, device = 'cuda:0', profile: other = {}, folder = null, platform, contextTokens = 4096 }: VllmRigOptions = {}): VllmRig {
  const card = typeof host === 'function' ? host : () => host;
  const python = PYTHON ?? process.execPath, base = fixtureProfile(), clock = systemClock, authority = syntheticAuthority(), batch: VllmBatch = { sequences: 1, queued: 0, stepTokens: 2048, ...more };
  const file = (label: string, path: string) => ({ name: label, path, sha256: sha256(readFileSync(path)) }), identity = { ...base.identity, contextTokens };
  const launch: Launch = {
    program: { path: python, sha256: sha256(readFileSync(python)) }, trees: [], devices: [], env: { VLLM_PLUGINS: 'none' }, support: [file('stand-in.py', STAND_IN), file('vllm_backend.py', VLLM_STARTER)],
    args: ['-I', '-B', '{support:stand-in.py}', '{support:vllm_backend.py}', mode, canonicalJson({ version: VLLM_RUNTIME.version, cuda: VLLM_BUILD.cuda }), ...vllmArguments({ profile: { ...base, identity }, batch, kvBytesPerToken: 8, dtype: 'bfloat16' })],
    limits: { memoryBytes: 512 * MB, tasks: 128, startMs: 20_000, lifetimeMs: 60_000, strictMemory: false },
  };
  const profile = fixtureProfile({
    endpoint: `owned:${name}`, runtime: { ...VLLM_RUNTIME, buildDigest: buildDigestOf(launch) }, identity, memory: { requiredBytes: 128 * MB, limitBytes: 512 * MB },
    limits: { maxOutputTokens: 16, maxWallMs: 5000, maxResponseBytes: 65_536, loadMs: 30_000, unloadMs: 10_000 }, ...other,
  });
  const machine = { ...MACHINE, device }, first = nativeGrant(profile), now = Date.now();
  const grant = { ...first, machine, runtime: { ...first.runtime, launchDigest: launchDigestOf(launch) }, notBefore: now - 1000, expiresAt: now + 3_600_000 };
  const admission = new NativeAdmission({ signed: authority.issue(grant), authority, scope: SCOPE, purpose: 'evaluation', machine, clock });
  const supervisor = new Supervisor({ clock, ...(platform ? { platform } : {}) }), timings: VllmTiming[] = [];
  const vllm = supervisedVllm({ supervisor, name, launch, batch, host: card, folder, admission, epoch: () => 1, clock, onTiming: (t) => timings.push(t) });
  const gateways = vllm.lanes.map((backend) => new Gateway({ profile, backend, grant: admission, epoch: () => 1, deviceBytes: deviceBytes(card(), device) ?? 2 ** 33, clock }));
  return { gateways, vllm, supervisor, authority, timings, profile, cacheKey: admission.cacheKey(), grantDigest: admission.digest };
}
