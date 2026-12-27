// Made-up measurements and signed decisions for made-up stages. An authority of
// tests signs them, so they count in the environment `fixture` and nowhere else.
import type { SyntheticAuthority } from './synthetic-authority.ts';
import { syntheticAuthority } from './synthetic-authority.ts';
import { describeHost, type HostRecord } from '../bench/hardware/host.ts';
import { checkManifest, type Manifest } from '../bench/native/manifest.ts';
import { expectedDigest, type Measured, type Receipt, RECEIPT_SCHEMA } from '../bench/native/receipt.ts';
import { sha256 } from '../core/digest.ts';
import { Eligibility, type EligibilityOptions, hardwareClass, type Signed, signedBytes, type StageDecision, type TripReset } from '../native-operations/promotion/decision.ts';
import type { RouteOptions, Setting } from '../native/route.ts';
import { Trips } from '../native-operations/promotion/trips.ts';

export const HOUR = 3_600_000;
export const HOST: HostRecord = describeHost();
/** One small workload for each capability. */
export const stageManifest = (capabilities: readonly string[]): Manifest => ({
  schema: 'scenographist-model.native-benchmark/v1', version: '1.0.0', about: 'made up for a test',
  workloads: capabilities.map((task) => ({
    id: `made-up-${sha256(task).slice(0, 8)}`, class: 'geometry', task, question: 'none', needs: ['cpu'], input: { make: 'nothing', size: {}, sha256: sha256(task) }, expected: { same: true }, baseline: null,
    warmup: 1, samples: 20, concurrency: 1, timeoutMs: 1000, limits: { p95Ms: { value: 100, why: 'made up' } }, limitsSet: 'before any measurement',
  })),
}) as unknown as Manifest;

export function stageReceipt(manifest: Manifest, program: { readonly sha256: string; readonly name: string; readonly version: string }, edit: (r: Measured) => Measured = (r) => r, more: Partial<Receipt> = {}): Receipt {
  return {
    schema: RECEIPT_SCHEMA, manifestSha256: checkManifest(manifest).digest, commit: 'c'.repeat(40), clean: true, at: '2026-01-01T00:00:00.000Z', host: HOST, toolchain: {},
    results: manifest.workloads.map((w) => edit({
      workload: w.id, status: 'ran', evidence: 'computed', program, device: { kind: 'cpu', name: 'cpu' }, inputSha256: w.input!.sha256, expectedSha256: expectedDigest(w),
      runs: Array.from({ length: w.samples }, () => ({ ms: 1, failure: null })), baseline: null, peakBytes: 1000, insideMs: null,
    })), ...more,
  };
}

export interface Promotion {
  readonly settings: readonly Setting[]; readonly eligibility: Eligibility; readonly trips: Trips;
  readonly authority: SyntheticAuthority; readonly options: EligibilityOptions; readonly decisions: readonly Signed<StageDecision>[];
  reset(capability: string, trip: string, edit?: Partial<TripReset>): Signed<TripReset>;
}
/** Everything that the settings need to count, for the program of a route. The approvals get the digest of the made-up receipt. */
export function promote({ settings, spec, programSha256 }: Pick<RouteOptions, 'settings' | 'spec' | 'programSha256'>, o: {
  readonly trips?: Trips; readonly authority?: SyntheticAuthority; readonly options?: Partial<EligibilityOptions>; readonly now?: number;
  readonly decision?: (d: StageDecision) => StageDecision; readonly receipt?: (r: Receipt) => Receipt; readonly receiptSha256?: string;
} = {}): Promotion {
  const authority = o.authority ?? syntheticAuthority(), now = o.now ?? Date.now(), names = [...new Set(settings.map((s) => s.capability))], manifest = stageManifest(names.length ? names : ['test.none']);
  const program = { sha256: programSha256, name: spec.runtime.name, version: spec.runtime.version }, receipt = (o.receipt ?? ((r) => r))(stageReceipt(manifest, program)), bytes = Buffer.from(JSON.stringify(receipt)), receiptSha256 = o.receiptSha256 ?? sha256(bytes);
  const common = { environment: 'fixture' as const, requestedBy: 'agent', approvedBy: 'reviewer', epoch: authority.epoch(), notBefore: now - HOUR, expiresAt: now + HOUR };
  const all = settings.map((s): Setting => (s.approval ? { ...s, approval: { ...s.approval, receiptSha256 } } : s));
  const decisions = all.flatMap((s) => {
    if (!s.approval || (s.stage !== 'canary' && s.stage !== 'active')) return [];
    const d = (o.decision ?? ((x) => x))({
      subject: 'native-stage', capability: s.capability, version: s.version, stage: s.stage, percent: s.approval.percent, programSha256: s.approval.programSha256, runtime: { name: program.name, version: program.version },
      manifestSha256: checkManifest(manifest).digest, receiptSha256, hardwareSha256: hardwareClass(HOST, 'cpu'), samples: 20, ...common,
    });
    return [authority.attest(d, signedBytes(d))];
  });
  const options: EligibilityOptions = { authority, environment: 'fixture', decisions, receipts: (digest) => (digest === sha256(bytes) ? bytes : null), manifest, host: HOST, ...o.options };
  return {
    settings: all, authority, options, decisions, eligibility: new Eligibility(options), trips: o.trips ?? Trips.memory(),
    reset(capability, trip, edit = {}) { const d: TripReset = { subject: 'native-trip-reset', capability, trip, ...common, ...edit }; return authority.attest(d, signedBytes(d)); },
  };
}
