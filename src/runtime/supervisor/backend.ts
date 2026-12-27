// A Backend whose process the supervisor owns. The protocol to the process is
// an ordinary adapter; this adds everything around it: permission, files,
// start, end and the wording of failures.
import type { Artifacts } from '../../admission/artifacts.ts';
import { openArtifacts } from '../../admission/artifacts.ts';
import type { Denial, NativeAdmission } from '../../admission/native-grant.ts';
import type { Clock } from '../../core/clock.ts';
import { Refusal } from '../../core/refusal.ts';
import { activationDenials } from '../activation.ts';
import { type Backend, BackendError, type BackendFailure, type GenerateRequest, registerNativeBackend, type StreamEvent } from '../backend.ts';
import { type RuntimeProfile, sealProfile } from '../profile.ts';
import type { Transport } from '../transport.ts';
import { type Launch, launchDigestOf } from './launch.ts';
import type { RuntimeProcess, Supervisor } from './process.ts';

export interface SupervisedOptions {
  readonly supervisor: Supervisor;
  /** The `runtime` name and version that the profile must have. */
  readonly runtime: { readonly name: string; readonly version: string };
  /** The part after `owned:` in the profile's endpoint. */
  readonly name: string;
  readonly formats: readonly RuntimeProfile['format'][];
  readonly launch: Launch;
  /** The folder with the files that the grant lists, or null for a fixture. */
  readonly folder: string | null;
  readonly admission: NativeAdmission;
  readonly epoch: () => number;
  readonly deviceBytes: () => number | null;
  readonly clock: Clock;
  /** Whether this machine can run it at all. Asked first, so that the answer is the real reason and not a missing memory figure. It throws a Refusal. */
  readonly supported?: () => void;
  /** Last look at the opened files, before the process gets them. It throws a Refusal. */
  readonly inspect?: (artifacts: Artifacts, profile: RuntimeProfile) => void;
  readonly ready: (transport: Transport, signal: AbortSignal) => Promise<boolean>;
  /** The adapter that speaks to the process. */
  readonly connect: (transport: Transport) => Backend;
}

export interface SupervisedBackend extends Backend {
  /** Null before the first load. */
  readonly process: RuntimeProcess | null;
}

const NAMED: Readonly<Record<string, BackendFailure>> = {
  ARTIFACT_MISSING: 'ARTIFACT_REFUSED', ARTIFACT_MISMATCH: 'ARTIFACT_REFUSED', ARTIFACT_UNEXPECTED: 'ARTIFACT_REFUSED', EXECUTABLE_FORMAT: 'ARTIFACT_REFUSED', UNTRUSTED_FORMAT: 'ARTIFACT_REFUSED', REMOTE_CODE: 'ARTIFACT_REFUSED',
  RUNTIME_MISSING: 'ARTIFACT_REFUSED', RUNTIME_MISMATCH: 'ARTIFACT_REFUSED', LAUNCH_REFUSED: 'ARTIFACT_REFUSED',
  ISOLATION_UNAVAILABLE: 'ISOLATION_UNAVAILABLE', ISOLATION_UNPROVEN: 'ISOLATION_UNAVAILABLE', HARDWARE_UNSUPPORTED: 'HARDWARE_UNSUPPORTED',
  QUARANTINED: 'RUNTIME_UNAVAILABLE', ALREADY_RUNNING: 'RUNTIME_UNAVAILABLE', RESTART_REFUSED: 'RUNTIME_UNAVAILABLE', START_TIMEOUT: 'RUNTIME_UNAVAILABLE', START_FAILED: 'RUNTIME_UNAVAILABLE',
};

export function supervisedBackend(options: SupervisedOptions): SupervisedBackend {
  const { supervisor, runtime, name, formats, launch, folder, admission, epoch, deviceBytes, clock, supported, inspect, ready, connect } = options;
  let owned: RuntimeProcess | null = null, inner: Backend | null = null, session: { profile: RuntimeProfile; digest: string } | null = null;
  // Asked here as well as in the gateway, so that nobody can load past it.
  const denials = (): readonly Denial[] => (session
    ? activationDenials({ profile: session.profile, profileDigest: session.digest, backend, grant: admission, epoch: epoch(), now: clock.now(), deviceBytes: deviceBytes() })
    : [{ code: 'ADMISSION_MISSING', reason: 'nothing is loaded' }]);
  const live = (): Backend => {
    if (!inner || !owned) throw new BackendError('RUNTIME_UNREACHABLE');
    if (owned.state !== 'running') throw new BackendError(owned.endReason === 'memory' ? 'OUT_OF_MEMORY' : 'RUNTIME_UNREACHABLE');
    if (denials().length) throw new BackendError('NOT_AUTHORIZED');
    if (owned.artifacts && !owned.artifacts.unchanged()) throw new BackendError('ARTIFACT_REFUSED');
    return inner;
  };

  const backend: SupervisedBackend = registerNativeBackend({
    get process() { return owned; },
    info: () => ({ ...runtime, endpoint: `owned:${name}` }),

    async load(given: RuntimeProfile, signal: AbortSignal) {
      if (session) throw new BackendError('PROTOCOL_ERROR'); // one process for one backend, once
      session = sealProfile(given);
      const { profile } = session;
      const { grant } = admission;
      if (!formats.includes(profile.format) || (folder === null) !== (profile.format === 'fixture') || profile.runtime.name !== runtime.name || profile.runtime.version !== runtime.version) throw new BackendError('IDENTITY_MISMATCH');
      try { supported?.(); } catch (error) { throw error instanceof Refusal ? new BackendError(NAMED[error.code] ?? 'NOT_AUTHORIZED') : error; }
      if (denials().length) throw new BackendError('NOT_AUTHORIZED');
      // The process may hold what the grant allows and no more.
      if (launch.limits.memoryBytes > profile.memory.limitBytes) throw new BackendError('NOT_AUTHORIZED');
      try {
        owned = await supervisor.start({
          name, launch, signal, ready, authorize: denials,
          expected: { buildDigest: profile.runtime.buildDigest, launchDigest: grant?.runtime.launchDigest ?? '' },
          open: async (s) => {
            if (folder === null) return null;
            const artifacts = await openArtifacts(folder, grant!.model.files, denials, { signal: s });
            try { inspect?.(artifacts, profile); } catch (error) { artifacts.close(); throw error; }
            return artifacts;
          },
        });
        inner = connect(owned.transport);
        return await inner.load(profile, signal);
      } catch (error) {
        await owned?.end();
        signal.throwIfAborted();
        if (error instanceof Refusal) throw new BackendError(NAMED[error.code] ?? 'NOT_AUTHORIZED');
        throw error;
      }
    },
    async countTokens(text: string, signal: AbortSignal) { return live().countTokens(text, signal); },
    async *generate(request: GenerateRequest, signal: AbortSignal): AsyncGenerator<StreamEvent> { yield* live().generate(request, signal); },
    /** Ends the process, which is what gives the memory back. */
    async unload() {
      inner = null;
      return { released: owned ? await owned.end() : true };
    },
  });
  return backend;
}

export { launchDigestOf };
