// The real MLX worker as a supervised process, over a stand-in for MLX.
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { NativeAdmission } from '../admission/native-grant.ts';
import { systemClock } from '../core/clock.ts';
import { sha256 } from '../core/digest.ts';
import { canonicalJson } from '../core/json-schema.ts';
import { MLX_RUNTIME, supervisedMlx } from '../runtime/backends/mlx/native.ts';
import type { WorkerTiming } from '../runtime/backends/worker/backend.ts';
import { Gateway } from '../runtime/gateway.ts';
import type { RuntimeProfile } from '../runtime/profile.ts';
import type { SupervisedBackend } from '../runtime/supervisor/backend.ts';
import { deviceBytes, discoverHost, type HostCapability } from '../runtime/supervisor/capability.ts';
import { buildDigestOf, type Launch, launchDigestOf } from '../runtime/supervisor/launch.ts';
import type { Platform } from '../runtime/supervisor/platform.ts';
import { Supervisor } from '../runtime/supervisor/process.ts';
import { fixtureProfile } from './fixture-backend.ts';
import { MACHINE, nativeGrant, SCOPE, syntheticAuthority, type SyntheticAuthority } from './synthetic-authority.ts';

export const MLX_WORKER = fileURLToPath(new URL('../../ml/src/scenographist_ml/runtime/mlx_backend.py', import.meta.url));
const STAND_IN = fileURLToPath(new URL('./mlx-stand-in.py', import.meta.url)), MB = 1024 ** 2, TEMPLATE = '{{ stand-in template }}';
/** The system's own Python 3.11 or later, or null. */
export const PYTHON: string | null = ['/usr/bin/python3'].filter(existsSync).map((p) => realpathSync(p)).find((p) => Number(/python3\.(\d+)$/.exec(p)?.[1] ?? 0) >= 11) ?? null;

/** What an Apple machine would report. No such machine was used. */
export const APPLE_STAND_IN: HostCapability = discoverHost({
  system: { platform: () => 'darwin', arch: () => 'arm64', cpus: () => [], totalmem: () => 2 ** 34 }, freeBytes: () => 2 ** 33,
  tool: (file, args) => (file.endsWith('sw_vers') ? '26.0' : args[1] === 'hw.memsize' ? String(2 ** 34) : 'Apple M0 stand-in'),
});

export interface MlxRig { readonly gateway: Gateway; readonly backend: SupervisedBackend; readonly supervisor: Supervisor; readonly authority: SyntheticAuthority; readonly timings: readonly WorkerTiming[]; readonly profile: RuntimeProfile; readonly grantDigest: string | null }
export interface MlxRigOptions { readonly mode?: string; readonly name?: string; readonly host?: HostCapability; readonly device?: string; readonly profile?: Partial<RuntimeProfile>; readonly folder?: string | null; readonly platform?: Platform; readonly contextTokens?: number }

export function mlxRig({ mode = 'good', name = 'mlx', host = APPLE_STAND_IN, device = 'metal', profile: other = {}, folder = null, platform, contextTokens }: MlxRigOptions = {}): MlxRig {
  const python = PYTHON ?? process.execPath, base = fixtureProfile(), clock = systemClock, authority = syntheticAuthority();
  const file = (label: string, path: string) => ({ name: label, path, sha256: sha256(readFileSync(path)) }), identity = { ...base.identity, chatTemplateDigest: sha256(TEMPLATE), contextTokens: contextTokens ?? base.identity.contextTokens };
  const launch: Launch = {
    program: { path: python, sha256: sha256(readFileSync(python)) }, trees: [], env: {}, devices: [], support: [file('stand-in.py', STAND_IN), file('mlx_backend.py', MLX_WORKER)],
    args: ['-I', '-B', '{support:stand-in.py}', '{support:mlx_backend.py}', mode, '{socket}', '{model}', canonicalJson({ version: MLX_RUNTIME.version, identity, memoryBytes: 512 * MB, kvBytesPerToken: 8 })],
    limits: { memoryBytes: 512 * MB, tasks: 64, startMs: 20_000, lifetimeMs: 60_000, strictMemory: false },
  };
  const profile = fixtureProfile({
    endpoint: `owned:${name}`, runtime: { ...MLX_RUNTIME, buildDigest: buildDigestOf(launch) }, identity, memory: { requiredBytes: 128 * MB, limitBytes: 512 * MB },
    limits: { maxOutputTokens: 16, maxWallMs: 5000, maxResponseBytes: 65_536, loadMs: 30_000, unloadMs: 10_000 }, sampling: { seed: 42, temperature: 0, stop: ['END'] }, ...other,
  });
  const machine = { ...MACHINE, device }, first = nativeGrant(profile), now = Date.now();
  const grant = { ...first, machine, runtime: { ...first.runtime, launchDigest: launchDigestOf(launch) }, notBefore: now - 1000, expiresAt: now + 3_600_000 };
  const admission = new NativeAdmission({ signed: authority.issue(grant), authority, scope: SCOPE, purpose: 'evaluation', machine, clock });
  const supervisor = new Supervisor({ clock, ...(platform ? { platform } : {}) }), timings: WorkerTiming[] = [];
  const backend = supervisedMlx({ supervisor, name, launch, host, folder, admission, epoch: () => 1, clock, onTiming: (t) => timings.push(t) });
  return { gateway: new Gateway({ profile, backend, grant: admission, epoch: () => 1, deviceBytes: deviceBytes(host, 'metal') ?? 2 ** 33, clock }), backend, supervisor, authority, timings, profile, grantDigest: admission.digest };
}
