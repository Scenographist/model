// Chooses the runtime for one request, or says why none will do. Permission,
// machine, format and qualification decide what may run. Measured execution
// cost decides which eligible option to use.
import type { Summary } from '../../bench/hardware/receipt.ts';
import type { ServingCell, ServingReceipt } from '../../bench/hardware/serving.ts';
import type { NativeAdmission, NativePurpose } from '../../admission/native-grant.ts';
import { digestJson } from '../../core/digest.ts';
import { valueOf, type Platform, type SealedRegistry } from '../../models/registry.ts';
import { type Decision, route, type Task } from '../../models/router.ts';
import type { Withdrawals } from '../../models/dossier.ts';
import { MEMORY_RESERVE, REVIEWED_AUTHORITY } from '../activation.ts';
import type { Gateway } from '../gateway.ts';
import { type RuntimeProfile, sealProfile } from '../profile.ts';

/** A measurement older than this is made again. */
export const MAX_RECEIPT_AGE_MS = 30 * 86_400_000;

export interface RuntimeOption {
  readonly id: string;
  /** The entry of the model registry that this serves. */
  readonly candidate: string;
  readonly build: string;
  /** The name of the runtime in the registry. */
  readonly runtime: string;
  readonly platform: Platform;
  readonly profile: RuntimeProfile;
  readonly admission: NativeAdmission;
  /** Requests at once. */
  readonly lanes: number;
  /** `forced`: the runtime can only write what fits the schema. `checked`: a wrong answer is refused afterwards. */
  readonly structured: 'forced' | 'checked';
  /** New gateways, one for each lane, made with `shared`. It starts nothing. */
  readonly open: () => readonly Gateway[];
}

export interface Need {
  readonly scope: { readonly tenant: string; readonly project: string };
  readonly purpose: NativePurpose;
  readonly task: Task;
  /** Null for text. */
  readonly structured: 'forced' | 'checked' | null;
  readonly concurrency: number;
  readonly outputTokens: number;
  readonly maxFirstTextMs: number;
  readonly minDecodeTokensPerSecond: number;
  /** From the request to stop until the runtime has stopped. */
  readonly maxCancelMs: number;
  readonly maxMemoryBytes: number;
}

export interface Machine {
  readonly fingerprint: string;
  /** All of the memory of a device, and what is free now. Null when nobody measured it. */
  readonly memory: (device: string) => { readonly totalBytes: number; readonly freeBytes: number } | null;
}

export interface SelectInput {
  readonly need: Need;
  readonly options: readonly RuntimeOption[];
  readonly machine: Machine;
  readonly registry: SealedRegistry;
  readonly results: readonly unknown[];
  readonly receipts: readonly ServingReceipt[];
  readonly withdrawals?: Withdrawals | null;
  /** Keys of what is loaded now. */
  readonly warm: ReadonlySet<string>;
  readonly now: number;
}

export interface Refused { readonly option: string; readonly codes: readonly string[] }
export type Selection = { readonly needDigest: string; readonly rejected: readonly Refused[] } & (
  | { readonly outcome: 'selected'; readonly option: string; readonly key: string; readonly warm: boolean; readonly modelBytes: number; readonly expectedMs: number; readonly receipt: string; readonly evidence: 'synthetic' | 'measured' }
  | { readonly outcome: 'abstain'; readonly reason: 'NO_OPTION' | 'NONE_ELIGIBLE' }
);

/** The newest measurement of exactly this profile, start and device on this machine, or why there is none. More requests at once than now are needed may have been measured, because that is slower. */
function measurement({ receipts, machine, now, need }: SelectInput, { admission, lanes, profile }: RuntimeOption, digest: string): { cell: ServingCell; receipt: string } | string {
  const { grant, digest: grantDigest } = admission;
  if (!grant || grantDigest === null) return 'NOT_MEASURED';
  const all = receipts.flatMap((r) => r.cells.filter((c) => (
    c.profileDigest === digest && c.device === grant.machine.device && c.launchDigest === grant.runtime.launchDigest
    && c.grantDigest === grantDigest && c.contextTokens === profile.identity.contextTokens && r.plan.contexts.includes(c.contextTokens)
    && c.concurrency >= need.concurrency && c.concurrency <= lanes && r.plan.concurrency.includes(c.concurrency)
    && c.outputTokens === Math.min(r.plan.outputTokens, profile.limits.maxOutputTokens)
    && c.outputTokens >= Math.min(need.outputTokens, profile.limits.maxOutputTokens)
  )).map((cell) => ({ cell, r })));
  if (!all.length) return 'NOT_MEASURED';
  const here = all.filter(({ r }) => r.hostFingerprint === machine.fingerprint);
  if (!here.length) return 'MEASURED_ON_OTHER_HARDWARE';
  const fresh = here.filter(({ r }) => { const age = now - Date.parse(r.measuredAt); return age >= 0 && age <= MAX_RECEIPT_AGE_MS; });
  if (!fresh.length) return 'STALE_MEASUREMENT';
  // A receipt that was changed afterwards proves nothing.
  const sound = fresh.filter(({ r: { digest: own, ...body } }) => digestJson(body) === own);
  if (!sound.length) return 'INVALID_RECEIPT';
  const newest = sound.sort((a, b) => a.cell.concurrency - b.cell.concurrency || Date.parse(b.r.measuredAt) - Date.parse(a.r.measuredAt) || (a.r.digest < b.r.digest ? -1 : 1))[0]!;
  return { cell: newest.cell, receipt: newest.r.digest };
}

/** Whether the profile is really the build that the router judged. */
function sameModel({ registry }: SelectInput, o: RuntimeOption): boolean {
  const build = registry.registry.candidates.find((c) => c.id === o.candidate)?.builds.find((b) => b.id === o.build), files = build && valueOf(build.files), { identity } = o.profile;
  if (!build || !files) return false;
  const listed = o.admission.grant?.model.files ?? [], weights = listed.filter((f) => f.role === 'weights'), has = (sha: string): boolean => files.some((f) => f.sha256 === sha);
  // The profile names all tokenizer files together, and the registry the main one.
  const tokenizer = listed.find((f) => f.path === 'tokenizer.json')?.sha256 ?? identity.tokenizerDigest;
  return valueOf(build.tokenizerSha256) === tokenizer && valueOf(build.chatTemplateSha256) === identity.chatTemplateDigest && (weights.length ? weights.every((f) => has(f.sha256)) : has(identity.modelDigest));
}

export function selectRuntime(input: SelectInput): Selection {
  const { need, options, machine, registry, results, withdrawals = null, warm } = input;
  const needDigest = digestJson(need), rejected: Refused[] = [], fit: (Extract<Selection, { outcome: 'selected' }> & { peakBytes: number })[] = [];
  if (!options.length) return { needDigest, rejected, outcome: 'abstain', reason: 'NO_OPTION' };
  if (new Set(options.map((o) => o.id)).size !== options.length) throw new RangeError('two options have the same id');
  for (const o of options) {
    const { profile, digest } = sealProfile(o.profile), { admission } = o, { grant } = admission, key = admission.cacheKey(), isWarm = warm.has(key), codes = new Set<string>();
    const memory = grant ? machine.memory(grant.machine.device) : null;
    for (const d of admission.denials(profile, digest)) codes.add(d.code);
    if (profile.format !== 'fixture' && REVIEWED_AUTHORITY === null) codes.add('REAL_MODEL_DISABLED');
    if (grant?.scope.tenant !== need.scope.tenant || grant.scope.project !== need.scope.project) codes.add('SCOPE_MISMATCH');
    if (grant?.purpose !== need.purpose) codes.add('PURPOSE_MISMATCH');
    if (grant?.machine.fingerprint !== machine.fingerprint) codes.add('MACHINE_MISMATCH');
    if (!sameModel(input, o)) codes.add('MODEL_MISMATCH');
    if (need.task.contextTokens > profile.identity.contextTokens) codes.add('CONTEXT_EXCEEDED');
    if (need.outputTokens > profile.limits.maxOutputTokens) codes.add('OUTPUT_EXCEEDED');
    if (need.structured === 'forced' && o.structured !== 'forced') codes.add('SCHEMA_NOT_FORCED');
    if (need.concurrency > o.lanes) codes.add('TOO_FEW_LANES');
    if (!memory) codes.add('MEMORY_UNKNOWN');
    else if (!isWarm && profile.memory.requiredBytes > memory.freeBytes * (1 - MEMORY_RESERVE)) codes.add('INSUFFICIENT_MEMORY');

    // Quality, licence and integrity of the model are the router's to judge, for this runtime.
    let modelBytes = 0;
    const judged: Decision = route(registry, need.task, { platform: o.platform, runtime: o.runtime, memoryBytes: memory?.totalBytes ?? null }, results, withdrawals);
    const no = judged.rejected.find((r) => r.candidate === o.candidate && (r.build === o.build || r.build === null));
    if (no) no.codes.forEach((c) => codes.add(c));
    else if (judged.outcome === 'abstain' && judged.reason !== 'UNRESOLVED_TIE') codes.add(judged.reason);
    else if (!registry.registry.roles[need.task.role].includes(o.candidate)) codes.add('NO_CANDIDATE');
    else modelBytes = valueOf(registry.registry.candidates.find((c) => c.id === o.candidate)!.builds.find((b) => b.id === o.build)?.memoryBytes ?? { status: 'unknown', reason: '' }) ?? 0;
    if (!modelBytes && !codes.size) codes.add('SIZE_UNKNOWN');

    const m = measurement(input, o, digest);
    let cost: { expectedMs: number; peakBytes: number } | null = null;
    if (typeof m === 'string') codes.add(m);
    else {
      const { cell } = m, { firstTextMs, decodeTokensPerSecond, cancelMs } = cell.metrics, slowEnd = (s: Summary) => (s.p95.state === 'available' ? s.p95 : s.max);
      if (cell.state !== 'synthetic' && cell.state !== 'measured') codes.add(`MEASUREMENT_${cell.state.toUpperCase()}`);
      else if ((cell.state === 'synthetic') !== (profile.format === 'fixture')) codes.add('EVIDENCE_MISMATCH');
      else if (Object.keys(cell.failures).length) codes.add('FAILED_WHILE_MEASURED');
      // The slow end decides: the 95th percentile, or the slowest of too few.
      const slow = slowEnd(firstTextMs), stopping = slowEnd(cancelMs);
      const loading = isWarm ? 0 : cell.firstLoadMs.state === 'available' ? cell.firstLoadMs.value : null;
      if (slow.state === 'unavailable' || stopping.state === 'unavailable' || firstTextMs.p50.state === 'unavailable' || decodeTokensPerSecond.p50.state === 'unavailable' || cell.peakBytes.state === 'unavailable' || loading === null) codes.add('METRIC_MISSING');
      else if (slow.value < 0 || stopping.value < 0 || firstTextMs.p50.value < 0 || loading < 0 || decodeTokensPerSecond.p50.value <= 0 || cell.peakBytes.value <= 0) codes.add('METRIC_INVALID');
      else {
        if (slow.value > need.maxFirstTextMs) codes.add('TOO_SLOW_TO_START');
        if (stopping.value > need.maxCancelMs) codes.add('TOO_SLOW_TO_STOP');
        if (decodeTokensPerSecond.p50.value < need.minDecodeTokensPerSecond) codes.add('TOO_SLOW');
        if (Math.max(cell.peakBytes.value, profile.memory.requiredBytes) > need.maxMemoryBytes) codes.add('OVER_MEMORY_BUDGET');
        const expectedMs = loading + firstTextMs.p50.value + (need.outputTokens * 1000) / decodeTokensPerSecond.p50.value;
        if (expectedMs > need.task.maxSeconds * 1000) codes.add('OVER_BUDGET');
        cost = { expectedMs, peakBytes: cell.peakBytes.value };
      }
    }
    if (codes.size || typeof m === 'string' || cost === null) rejected.push({ option: o.id, codes: [...codes].sort() });
    else fit.push({ needDigest, rejected, outcome: 'selected', option: o.id, key, warm: isWarm, modelBytes, ...cost, receipt: m.receipt, evidence: m.cell.state === 'measured' ? 'measured' : 'synthetic' });
  }
  if (!fit.length) return { needDigest, rejected, outcome: 'abstain', reason: 'NONE_ELIGIBLE' };
  fit.sort((a, b) => a.expectedMs - b.expectedMs || a.peakBytes - b.peakBytes || (a.option < b.option ? -1 : 1));
  const { peakBytes: _peakBytes, ...best } = fit[0]!;
  return best;
}
