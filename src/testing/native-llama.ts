// The contract server as a real, supervised process behind the real adapter.
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { NativeAdmission } from '../admission/native-grant.ts';
import { systemClock } from '../core/clock.ts';
import { digestJson, sha256 } from '../core/digest.ts';
import { supervisedLlamaCpp } from '../runtime/backends/llama-cpp/native.ts';
import type { LlamaTiming } from '../runtime/backends/llama-cpp/backend.ts';
import { LLAMA_CPP_RUNTIME, type LlamaCppSettings } from '../runtime/backends/llama-cpp/settings.ts';
import { Gateway } from '../runtime/gateway.ts';
import type { RuntimeProfile } from '../runtime/profile.ts';
import type { SupervisedBackend } from '../runtime/supervisor/backend.ts';
import { buildDigestOf, type Launch, launchDigestOf } from '../runtime/supervisor/launch.ts';
import type { Platform } from '../runtime/supervisor/platform.ts';
import { Supervisor } from '../runtime/supervisor/process.ts';
import { FAKE_BUILD, llamaProfile, llamaSettings } from './fake-llama-server.ts';
import { MACHINE, nativeGrant, SCOPE, syntheticAuthority, type SyntheticAuthority } from './synthetic-authority.ts';

const SERVER = fileURLToPath(new URL('./llama-contract-server.mjs', import.meta.url)), MB = 1024 ** 2;

export interface LlamaRig { readonly gateway: Gateway; readonly backend: SupervisedBackend; readonly supervisor: Supervisor; readonly authority: SyntheticAuthority; readonly timings: readonly LlamaTiming[]; readonly profile: RuntimeProfile; readonly admission: NativeAdmission }
export interface LlamaRigOptions { readonly mode?: string; readonly name?: string; readonly settings?: Partial<LlamaCppSettings>; readonly profile?: Partial<RuntimeProfile>; readonly folder?: string | null; readonly platform?: Platform; readonly contextTokens?: number; readonly shared?: boolean }

export function llamaRig({ mode = 'good', name = 'llama', settings: changes = {}, profile: other = {}, folder = null, platform, contextTokens, shared = false }: LlamaRigOptions = {}): LlamaRig {
  const path = realpathSync(process.execPath), plain = llamaProfile(), base = { ...plain, identity: { ...plain.identity, contextTokens: contextTokens ?? plain.identity.contextTokens } }, authority = syntheticAuthority(), clock = systemClock;
  const facts = { modelId: base.identity.modelId, contextTokens: base.identity.contextTokens, template: '{{ fixture template }}', buildInfo: FAKE_BUILD };
  const launch: Launch = {
    program: { path, sha256: sha256(readFileSync(path)) }, support: [{ name: 'server.mjs', path: SERVER, sha256: sha256(readFileSync(SERVER)) }], trees: [], env: {}, devices: [],
    args: ['--max-old-space-size=128', '{support:server.mjs}', '{socket}', JSON.stringify(facts), mode], limits: { memoryBytes: 512 * MB, tasks: 64, startMs: 20_000, lifetimeMs: 60_000, strictMemory: false },
  };
  const settings = llamaSettings({ launchDigest: launchDigestOf(launch), ...changes });
  const profile = llamaProfile(settings, {
    identity: base.identity, endpoint: `owned:${name}`, runtime: { name: LLAMA_CPP_RUNTIME, version: FAKE_BUILD, buildDigest: buildDigestOf(launch) }, backendDigest: digestJson(settings),
    memory: { requiredBytes: 128 * MB, limitBytes: 512 * MB }, limits: { maxOutputTokens: 16, maxWallMs: 5000, maxResponseBytes: 65_536, loadMs: 30_000, unloadMs: 10_000 }, ...other,
  });
  const first = nativeGrant(profile), now = Date.now();
  const grant = { ...first, runtime: { ...first.runtime, launchDigest: launchDigestOf(launch) }, notBefore: now - 1000, expiresAt: now + 3_600_000 };
  const admission = new NativeAdmission({ signed: authority.issue(grant), authority, scope: SCOPE, purpose: 'evaluation', machine: MACHINE, clock });
  const supervisor = new Supervisor({ clock, ...(platform ? { platform } : {}) }), timings: LlamaTiming[] = [], deviceBytes = 4096 * MB;
  const backend = supervisedLlamaCpp({ supervisor, name, settings, buildInfo: FAKE_BUILD, launch, folder, admission, epoch: () => 1, deviceBytes: () => deviceBytes, clock, onTiming: (t) => timings.push(t) });
  return { gateway: new Gateway({ profile, shared, backend, grant: admission, epoch: () => 1, deviceBytes, clock }), backend, supervisor, authority, timings, profile, admission };
}
