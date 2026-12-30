// Options, models and a selection to choose them with. Nothing here holds a real model.
import { available } from '../../../src/bench/hardware/observation.ts';
import { summarize } from '../../../src/bench/hardware/receipt.ts';
import type { ServingCell } from '../../../src/bench/hardware/serving.ts';
import { NativeAdmission } from '../../../src/admission/native-grant.ts';
import { FIXTURE_EPOCH, ManualClock } from '../../../src/core/clock.ts';
import { digestJson } from '../../../src/core/digest.ts';
import { Gateway } from '../../../src/runtime/gateway.ts';
import { sealProfile } from '../../../src/runtime/profile.ts';
import { serve } from '../../../src/runtime/scheduler/pool.ts';
import type { RuntimeOption } from '../../../src/runtime/scheduler/select.ts';
import { type FixtureBackend, fixtureBackend, type FixtureBackendOptions, fixtureProfile } from '../../../src/testing/fixture-backend.ts';
import { MACHINE, nativeGrant, SCOPE, syntheticAuthority, type SyntheticAuthority } from '../../../src/testing/synthetic-authority.ts';
import { checkedFact, fixtureBuild, fixtureCandidate, fixtureRegistry, fixtureResult, fixtureTask } from '../../../src/testing/synthetic-models.ts';

export const text = { kind: 'text' } as const, LIMIT = 4096;
export interface Made { readonly option: RuntimeOption; readonly authority: SyntheticAuthority; readonly backends: FixtureBackend[] }

export function make(clock: ManualClock, id: string, { lanes = 1, shared = true, requests, limitBytes = LIMIT, project = SCOPE.project, approvedBy = 'owner', ...backend }: FixtureBackendOptions & { lanes?: number; shared?: boolean; requests?: number; limitBytes?: number; project?: string; approvedBy?: string } = {}): Made {
  const profile = fixtureProfile({ endpoint: `inproc:${id}`, memory: { ...fixtureProfile().memory, limitBytes } }), authority = syntheticAuthority(), scope = { ...SCOPE, project }, first = nativeGrant(profile, { scope, approvedBy }), backends: FixtureBackend[] = [];
  const admission = new NativeAdmission({ signed: authority.issue({ ...first, budgets: { ...first.budgets, ...(requests ? { requests } : {}) } }), authority, scope, purpose: 'evaluation', machine: MACHINE, clock });
  const open = (): readonly Gateway[] => Array.from({ length: lanes }, () => { const b = fixtureBackend(profile, { clock, ...backend }); backends.push(b); return new Gateway({ profile, shared, backend: b, grant: admission, epoch: () => 1, deviceBytes: 2 ** 30, clock }); });
  return { authority, backends, option: { id, candidate: id, build: id, runtime: 'fixture-runtime', platform: 'cpu', profile, admission, lanes, structured: 'checked', open } };
}
export const settle = async (): Promise<void> => { for (let i = 0; i < 50; i++) await new Promise((r) => setImmediate(r)); };
export const loads = (m: Made): number => m.backends.filter((b) => b.calls.includes('load')).length;

/** Two options that are equal but for their names, so that the first name wins. */
export function served(options: readonly RuntimeOption[], clock: ManualClock, scope: { readonly tenant: string; readonly project: string } = SCOPE): Parameters<typeof serve>[1] {
  const one = summarize([available(1), available(1)]), GIB = 2 ** 30;
  const candidates = options.map(({ id, profile: { identity } }) => fixtureCandidate({ id, builds: [fixtureBuild({ id, tokenizerSha256: checkedFact(identity.tokenizerDigest), chatTemplateSha256: checkedFact(identity.chatTemplateDigest), files: checkedFact([{ name: 'w', bytes: 2 * GIB, sha256: identity.modelDigest }]), runtimes: checkedFact([{ name: 'fixture-runtime', platform: 'cpu', modalities: ['text'] }]) })] }));
  const cells = options.map((o): ServingCell => ({ id: o.id, subject: o.id, runtime: o.runtime, device: 'cpu', contextTokens: 64, concurrency: 1, outputTokens: 4, state: 'synthetic', reason: null, launchDigest: o.admission.grant!.runtime.launchDigest, grantDigest: o.admission.digest, profileDigest: sealProfile(o.profile).digest, model: null, inputTokens: available(1), firstLoadMs: available(1), repeatLoadMs: available(1), peakBytes: available(1), attempts: 1, failures: {}, metrics: { firstTextMs: one, inputTokensPerSecond: one, decodeTokensPerSecond: one, wallMs: one, cancelMs: one } }));
  const body = { schema: 'sceno.model.serving-receipt/v1', measuredAt: new Date(FIXTURE_EPOCH).toISOString(), hostFingerprint: MACHINE.fingerprint, plan: { contexts: [64], concurrency: [1], outputTokens: 4, warmups: 1, repetitions: 1, cancellations: 0, seed: 1 }, cells, counts: { measured: 0, synthetic: cells.length, unsupported: 0, blocked: 0, failed: 0 } } as const;
  return {
    options, registry: fixtureRegistry(candidates), results: candidates.map((c) => fixtureResult(c, { platform: 'cpu' })), receipts: [{ ...body, digest: digestJson(body) }], now: clock.now(),
    machine: { fingerprint: MACHINE.fingerprint, memory: () => ({ totalBytes: 16 * GIB, freeBytes: 8 * GIB }) },
    need: { scope, purpose: 'evaluation', task: fixtureTask({ contextTokens: 64 }), structured: null, concurrency: 1, outputTokens: 4, maxFirstTextMs: 10, minDecodeTokensPerSecond: 1, maxCancelMs: 10, maxMemoryBytes: GIB },
  };
}
