// Whether a native path may answer for the present one. A name and two digests
// in the stages file are a claim. What counts is a decision that somebody signed
// for exactly this program, measurement, kind of machine and share, together
// with the measurement itself, whose result is worked out here once more.
//
// This is not a permission to run a model (../../admission/native-grant.ts) and not
// one to serve customers. It uses the same kind of authority, with its own keys.
import { closeSync, constants, fstatSync, openSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { verify } from 'node:crypto';
import { type EpochFloor, type GrantAuthority, isSyntheticAuthority, keyIdOf, memoryFloor, samePerson } from '../../admission/native-grant.ts';
import { describeHost, type HostRecord } from '../../bench/hardware/host.ts';
import { checkManifest } from '../../bench/native/manifest.ts';
import { approvalProblem, type Measured, type Receipt } from '../../bench/native/receipt.ts';
import { type Clock, systemClock } from '../../core/clock.ts';
import { digestJson, HEX64, sha256 } from '../../core/digest.ts';
import { canonicalJson, type Schema, validate } from '../../core/json-schema.ts';
import { Refusal } from '../../core/refusal.ts';
import { parseStrictJson } from '../../runtime/strict-json.ts';
import type { Denial, StageCheck } from '../../native/eligibility.ts';
import type { Setting } from '../../native/route.ts';

/**
 * Ids of the keys that a person reviewed for stages. There are none, so nothing
 * leaves `shadow`. It takes a reviewed change here, and no option replaces it.
 */
export const REVIEWED_STAGE_KEYS: readonly string[] | null = null;
/** Tests say `fixture`. Only there does an authority count that tests made. */
export const ENVIRONMENTS = ['fixture', 'staging', 'production'] as const;
export type Environment = (typeof ENVIRONMENTS)[number];

interface Signable { readonly subject: string; readonly environment: Environment; readonly requestedBy: string; readonly approvedBy: string; readonly epoch: number; readonly notBefore: number; readonly expiresAt: number }
export interface StageDecision extends Signable {
  readonly subject: 'native-stage';
  readonly capability: string;
  readonly version: number;
  readonly stage: 'canary' | 'active';
  readonly percent: number;
  readonly programSha256: string;
  readonly runtime: { readonly name: string; readonly version: string };
  readonly manifestSha256: string;
  readonly receiptSha256: string;
  /** `hardwareClass` of the machine that was measured. The route has to run on the same kind. */
  readonly hardwareSha256: string;
  /** Attempts for this capability in the receipt, all of them. */
  readonly samples: number;
}
/** Lets a capability start again after one named trip, and after no other. */
export interface TripReset extends Signable { readonly subject: 'native-trip-reset'; readonly capability: string; readonly trip: string }
export interface Signed<T> { readonly keyId: string; readonly document: T; readonly signature: string }

const closed = (properties: Record<string, unknown>): Schema => ({ type: 'object', additionalProperties: false, required: Object.keys(properties), properties });
const hex = { type: 'string', pattern: HEX64.source }, name = { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$' }, time = { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER }, whole = (maximum: number) => ({ type: 'integer', minimum: 1, maximum });
const COMMON = { environment: { enum: [...ENVIRONMENTS] }, requestedBy: name, approvedBy: name, epoch: whole(Number.MAX_SAFE_INTEGER), notBefore: time, expiresAt: time };
const DOCUMENTS = {
  'native-stage': closed({
    subject: { const: 'native-stage' }, capability: name, version: whole(1000), stage: { enum: ['canary', 'active'] }, percent: whole(100), programSha256: hex, runtime: closed({ name, version: name }),
    manifestSha256: hex, receiptSha256: hex, hardwareSha256: hex, samples: whole(1_000_000), ...COMMON,
  }),
  'native-trip-reset': closed({ subject: { const: 'native-trip-reset' }, capability: name, trip: hex, ...COMMON }),
};
const MAX_MS = 90 * 86_400_000;

/** The exact bytes that are signed. The first line keeps a signature from counting for any other kind of document. */
export const signedBytes = (document: Signable): Buffer => Buffer.from(`scenographist-model.${document.subject}/v1\n${canonicalJson(document)}`, 'utf8');

/** What is wrong with a signed document for good. What it is about, and whether it still holds, is asked elsewhere. */
export function signatureDenials(signed: unknown, subject: keyof typeof DOCUMENTS, o: { readonly authority: GrantAuthority; readonly environment: Environment; readonly reviewed?: readonly string[] | null }): Denial[] {
  const out: Denial[] = [], deny = (code: string, reason: string): void => { out.push({ code, reason }); }, reviewed = o.reviewed === undefined ? REVIEWED_STAGE_KEYS : o.reviewed;
  if (!validate(closed({ keyId: hex, document: DOCUMENTS[subject], signature: { type: 'string', pattern: '^[A-Za-z0-9+/]{86}==$' } }), signed).valid) return [{ code: 'DECISION_MALFORMED', reason: 'it is not a closed, signed document of this kind' }];
  const { keyId, document: d, signature } = signed as Signed<Signable>;
  if (isSyntheticAuthority(o.authority) ? o.environment !== 'fixture' : !reviewed?.includes(keyId)) deny('AUTHORITY_UNREVIEWED', 'no person reviewed this key for stages');
  let genuine = false;
  try { const key = o.authority.keys.get(keyId); genuine = key !== undefined && key.asymmetricKeyType === 'ed25519' && keyIdOf(key) === keyId && verify(null, signedBytes(d), key, Buffer.from(signature, 'base64')); } catch { /* a key that cannot be read signs nothing */ }
  if (!genuine) deny('SIGNATURE_INVALID', 'the signature is not one of this authority');
  if (d.environment !== o.environment) deny('ENVIRONMENT_MISMATCH', `it is for ${d.environment}`);
  if (samePerson(d.requestedBy, d.approvedBy)) deny('NOT_INDEPENDENT', 'nobody approves their own request');
  if (d.expiresAt <= d.notBefore || d.expiresAt - d.notBefore > MAX_MS) deny('DECISION_INVALID', 'it lasts too long, or no time at all');
  return out;
}
/** What can change at any moment, so it is asked again for every question. */
function standing(d: Signable, digest: string, authority: GrantAuthority, floor: EpochFloor, now: number): Denial[] {
  // An authority that cannot answer has not said yes.
  try {
    if (authority.stopped() !== false) return [{ code: 'STOPPED', reason: 'everything was stopped' }];
    const epoch = authority.epoch();
    // An old copy of the authority must not bring back what was revoked.
    if (epoch < floor.read()) return [{ code: 'DECISION_REVOKED', reason: 'the authority went back to an older epoch' }];
    floor.raise(epoch);
    if (epoch !== d.epoch) return [{ code: 'DECISION_REVOKED', reason: 'it is from another epoch' }];
    if (authority.approved(digest) !== true) return [{ code: 'DECISION_REVOKED', reason: 'the owner does not approve this decision' }];
  } catch { return [{ code: 'AUTHORITY_UNAVAILABLE', reason: 'the authority cannot be asked' }]; }
  return now >= d.notBefore && now < d.expiresAt ? [] : [{ code: 'DECISION_STALE', reason: 'it does not hold now' }];
}

/** The kind of machine, without what differs between two of the same kind. */
export const hardwareClass = (host: HostRecord, device: Measured['device']['kind']): string =>
  digestJson({ platform: host.os.platform, arch: host.os.arch, cpu: host.cpu, accelerator: host.accelerator.state === 'available' ? { name: host.accelerator.value.name, driver: host.accelerator.value.driver } : null, device });

const MAX_RECEIPT = 16 * 2 ** 20;
/** The receipts of one folder that nobody but the owner fills, by the digest of the file. */
export function receiptsIn(folder: string): (digest: string) => Buffer | null {
  const found = new Map<string, Buffer>();
  for (const file of readdirSync(folder).filter((f) => f.endsWith('.json')).sort()) {
    const fd = openSync(join(folder, file), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try { const s = fstatSync(fd); if (s.isFile() && s.size <= MAX_RECEIPT) { const bytes = readFileSync(fd); found.set(sha256(bytes), bytes); } } finally { closeSync(fd); }
  }
  return (digest) => found.get(digest) ?? null;
}

/** Everything about the measurement behind a decision that can be checked without trusting it. */
export function evidenceDenials(d: Omit<StageDecision, keyof Signable>, o: { readonly receipts: (digest: string) => Buffer | null; readonly manifest: unknown; readonly host: HostRecord }): Denial[] {
  const no = (code: string, reason: string): Denial[] => [{ code, reason }];
  const bytes = o.receipts(d.receiptSha256);
  if (!bytes || sha256(bytes) !== d.receiptSha256) return no('RECEIPT_MISSING', 'no approved folder holds this receipt');
  try {
    // One manifest counts: the present one. Easier limits of an older one do not.
    const { manifest, digest } = checkManifest(o.manifest), receipt = parseStrictJson(bytes.toString('utf8')) as Receipt;
    if (d.manifestSha256 !== digest || receipt.manifestSha256 !== digest) return no('MANIFEST_STALE', 'it was measured for another version of the manifest');
    const problem = approvalProblem(o.manifest, receipt, d.capability, d.programSha256);
    if (problem) return no('BENCHMARK_NOT_MET', problem);
    const { fingerprint, ...fields } = receipt.host;
    if (digestJson(fields) !== fingerprint) return no('RECEIPT_CHANGED', 'the record of the machine does not fit its own digest');
    const ids = new Set(manifest.workloads.filter((w) => w.task === d.capability).map((w) => w.id)), results = receipt.results.filter((r): r is Measured => ids.has(r.workload) && r.status === 'ran'), out: Denial[] = [];
    // A fixture can meet the limits of a channel. It shows that the harness works, and nothing about a program.
    if (results.some((r) => r.evidence === 'fixture')) out.push({ code: 'EVIDENCE_SYNTHETIC', reason: 'a fixture was measured' });
    // No field of a receipt names the weights, so nobody can say which model this was.
    if (results.some((r) => r.evidence === 'model')) out.push({ code: 'MODEL_UNNAMED', reason: 'the receipt does not name the model by its digest' });
    if (results.some((r) => r.program.name !== d.runtime.name || r.program.version !== d.runtime.version)) out.push({ code: 'RUNTIME_MISMATCH', reason: 'another version of the program was measured' });
    if (results.reduce((n, r) => n + r.runs.length, 0) !== d.samples) out.push({ code: 'SAMPLES_MISMATCH', reason: 'the decision names another number of attempts' });
    const classes = new Set(results.map((r) => hardwareClass(receipt.host, r.device.kind)));
    if (!classes.has(d.hardwareSha256)) out.push({ code: 'HARDWARE_MISMATCH', reason: 'another kind of machine was measured' });
    if (!results.every((r) => hardwareClass(o.host, r.device.kind) === d.hardwareSha256)) out.push({ code: 'HARDWARE_MISMATCH', reason: 'this machine is of another kind' });
    return out;
  } catch (error) { return no('RECEIPT_UNREADABLE', error instanceof Refusal ? error.code : 'the receipt has another form'); }
}

export interface EligibilityOptions {
  readonly authority: GrantAuthority;
  readonly environment: Environment;
  readonly decisions: readonly unknown[];
  /** Finds a receipt by the digest of its bytes. */
  readonly receipts: (digest: string) => Buffer | null;
  /** The present manifest. */
  readonly manifest: unknown;
  readonly floor?: EpochFloor;
  readonly clock?: Clock;
  readonly host?: HostRecord;
}
const NONE: readonly Denial[] = [];

/** Reads and works out everything once. Afterwards a question costs only what can change. */
export class Eligibility implements StageCheck {
  readonly #o: EligibilityOptions;
  readonly #clock: Clock;
  readonly #floor: EpochFloor;
  readonly #checked: readonly { readonly document: StageDecision; readonly digest: string; readonly denials: readonly Denial[] }[];
  #latest = 0;
  constructor(options: EligibilityOptions) {
    this.#o = options;
    this.#clock = options.clock ?? systemClock;
    this.#floor = options.floor ?? memoryFloor();
    const host = options.host ?? describeHost();
    this.#checked = options.decisions.flatMap((given) => {
      let signed: unknown = null;
      try { signed = structuredClone(given); } catch { /* not plain data */ }
      const denials = signatureDenials(signed, 'native-stage', options);
      if (denials[0]?.code === 'DECISION_MALFORMED') return [];
      const { document } = signed as Signed<StageDecision>;
      return [{ document, digest: digestJson(document), denials: denials.length ? denials : evidenceDenials(document, { ...options, host }) }];
    });
  }
  get environment(): Environment { return this.#o.environment; }
  #now(): number { return this.#latest = Math.max(this.#latest, this.#clock.now()); }

  denials(s: Setting, program: { readonly sha256: string; readonly name: string; readonly version: string }): readonly Denial[] {
    const a = s.approval;
    if (!a) return [{ code: 'STAGE_UNAPPROVED', reason: 'the stages file has no approval' }];
    const about = this.#checked.filter(({ document: d }) => d.capability === s.capability && d.version === s.version && d.stage === s.stage && d.percent === a.percent && d.programSha256 === a.programSha256 && d.receiptSha256 === a.receiptSha256);
    if (!about.length) return [{ code: 'DECISION_MISSING', reason: 'no signed decision says what the stages file says' }];
    let first: readonly Denial[] | null = null;
    for (const { document: d, digest, denials } of about) {
      const all = denials.length ? denials : d.programSha256 !== program.sha256 || d.runtime.name !== program.name || d.runtime.version !== program.version ? [{ code: 'PROGRAM_CHANGED', reason: 'another program is installed' }] : standing(d, digest, this.#o.authority, this.#floor, this.#now());
      if (!all.length) return NONE;
      first ??= all;
    }
    return first!;
  }
  resetDenials(signed: unknown, capability: string, trip: string): Denial[] {
    const denials = signatureDenials(signed, 'native-trip-reset', this.#o);
    if (denials.length) return denials;
    const { document: d } = signed as Signed<TripReset>;
    if (d.capability !== capability || d.trip !== trip) return [{ code: 'RESET_MISMATCH', reason: 'it is for another trip' }];
    return standing(d, digestJson(d), this.#o.authority, this.#floor, this.#now());
  }
}
