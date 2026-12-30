// Everything needed to run the no-weight worker as a real, supervised process.
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { NativeAdmission, type NativeGrant } from '../admission/native-grant.ts';
import { type Clock, FIXTURE_EPOCH, systemClock } from '../core/clock.ts';
import { sha256 } from '../core/digest.ts';
import { canonicalJson } from '../core/json-schema.ts';
import { readFileSync } from 'node:fs';
import { workerBackend, workerReady } from '../runtime/backends/worker/backend.ts';
import { Gateway } from '../runtime/gateway.ts';
import type { RuntimeProfile } from '../runtime/profile.ts';
import { type SupervisedBackend, supervisedBackend } from '../runtime/supervisor/backend.ts';
import { buildDigestOf, type Launch, launchDigestOf } from '../runtime/supervisor/launch.ts';
import { Supervisor, type SupervisorOptions } from '../runtime/supervisor/process.ts';
import { fixtureProfile } from './fixture-backend.ts';
import { MACHINE, nativeGrant, SCOPE, syntheticAuthority, type SyntheticAuthority } from './synthetic-authority.ts';

const WORKER = fileURLToPath(new URL('./no-weight-worker.mjs', import.meta.url));
const RUNTIME = { name: 'no-weight-worker', version: '1' };
const MB = 1024 ** 2;
let node: { path: string; sha256: string } | null = null;

export interface WorkerRigOptions {
  /** How the worker misbehaves. */
  readonly mode?: string;
  readonly launch?: Partial<Launch>;
  readonly limits?: Partial<Launch['limits']>;
  readonly profile?: Partial<RuntimeProfile>;
  readonly grant?: Partial<NativeGrant>;
  readonly supervisor?: Supervisor;
  readonly platform?: SupervisorOptions['platform'];
  readonly authority?: SyntheticAuthority;
  readonly name?: string;
  readonly clock?: Clock;
}
export interface WorkerRig {
  readonly supervisor: Supervisor; readonly authority: SyntheticAuthority; readonly admission: NativeAdmission; readonly grant: NativeGrant;
  readonly backend: SupervisedBackend; readonly gateway: Gateway; readonly profile: RuntimeProfile; readonly launch: Launch;
}

export function workerRig({ mode = 'good', name = 'no-weight', clock = systemClock, authority = syntheticAuthority(), ...options }: WorkerRigOptions = {}): WorkerRig {
  const path = realpathSync(process.execPath);
  node ??= { path, sha256: sha256(readFileSync(path)) };
  const base = fixtureProfile();
  const launch: Launch = {
    program: node, support: [{ name: 'worker.mjs', path: WORKER, sha256: sha256(readFileSync(WORKER)) }], trees: [], env: {}, devices: [],
    args: ['--max-old-space-size=128', '{support:worker.mjs}', '{socket}', canonicalJson(options.profile?.identity ?? base.identity), mode], ...options.launch,
    limits: { memoryBytes: 512 * MB, tasks: 64, startMs: 20_000, lifetimeMs: 60_000, strictMemory: false, ...options.limits },
  };
  const profile = fixtureProfile({
    endpoint: `owned:${name}`, runtime: { ...RUNTIME, buildDigest: buildDigestOf(launch) }, memory: { requiredBytes: 128 * MB, limitBytes: 512 * MB },
    limits: { maxOutputTokens: 16, maxWallMs: 5000, maxResponseBytes: 65_536, loadMs: 30_000, unloadMs: 10_000 }, ...options.profile,
  });
  const now = clock === systemClock ? Date.now() : FIXTURE_EPOCH, first = nativeGrant(profile);
  const grant: NativeGrant = { ...first, runtime: { ...first.runtime, launchDigest: launchDigestOf(launch) }, notBefore: now - 1000, expiresAt: now + 3_600_000, ...options.grant };
  const admission = new NativeAdmission({ signed: authority.issue(grant), authority, scope: SCOPE, purpose: 'evaluation', machine: MACHINE, clock });
  const supervisor = options.supervisor ?? new Supervisor({ clock, ...(options.platform === undefined ? {} : { platform: options.platform }) });
  const deviceBytes = 4096 * MB;
  const backend = supervisedBackend({
    supervisor, runtime: RUNTIME, name, formats: ['fixture'], launch, folder: null, admission, epoch: () => 1, deviceBytes: () => deviceBytes, clock,
    ready: workerReady, connect: (transport) => workerBackend({ transport, runtime: RUNTIME, clock }),
  });
  return { supervisor, authority, admission, grant, backend, profile, launch, gateway: new Gateway({ profile, backend, grant: admission, epoch: () => 1, deviceBytes, clock }) };
}

/** Acts once the next answer is really being written: after its first event, however busy the machine is. */
export function whenWriting(rig: WorkerRig, act: () => void): void {
  const { backend } = rig, { generate } = backend;
  backend.generate = async function* (...asked) {
    backend.generate = generate;
    let waiting = true;
    for await (const event of generate(...asked)) {
      yield event;
      if (waiting) { waiting = false; act(); }
    }
  };
}
