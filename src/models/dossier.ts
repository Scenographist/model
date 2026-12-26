// What a reviewer would need before anyone could decide about a checkpoint, and
// the list of what was withdrawn. It adds to the registry what that does not say:
// terms of use, how a build was converted, receipts and measured needs. It can
// find gaps. It cannot approve: `authorizes` is false in every document and answer.
import { digestJson, GIT_SHA, HEX64 } from '../core/digest.ts';
import { validate } from '../core/json-schema.ts';
import { Refusal } from '../core/refusal.ts';
import { type Build, buildDigest, type Candidate, DATA_CLASSES, type DataClass, isSealed, type Platform, type Role, ROLES, type SealedRegistry, valueOf } from './registry.ts';

/** Only plain tensor containers. The registry can describe them, and nothing here loads one. */
export const DESCRIBED_ARTIFACTS = ['safetensors', 'gguf', 'mlx'] as const;
/** Everything else that people call a model, and why it is refused. */
export const UNSUPPORTED_ARTIFACTS = Object.freeze({
  pickle: 'loading it can run code', 'torch-checkpoint': 'it is a pickle inside', joblib: 'loading it can run code', 'keras-h5': 'it can hold code layers',
  'custom-code': 'a model with its own code needs a code review, not a model review', onnx: 'no runtime here reads it, and it can name other files', tflite: 'no runtime here reads it', coreml: 'no runtime here reads it',
  openvino: 'no runtime here reads it', 'tensorrt-engine': 'it is native code for one device', 'compiled-library': 'it is native code', 'lora-adapter': 'it changes another model, and nothing binds the pair',
  'merged-model': 'nothing binds all of its parents', 'optimizer-state': 'it is for training, which is always denied', 'hosted-endpoint': 'hosted inference has no path here',
});
export type UnsupportedArtifact = keyof typeof UNSUPPORTED_ARTIFACTS;

export type ArtifactAnswer =
  | { readonly status: 'described-only'; readonly authorizes: false }
  | { readonly status: 'refused'; readonly authorizes: false; readonly code: 'ARTIFACT_UNSUPPORTED' | 'ARTIFACT_UNKNOWN'; readonly reason: string };
export function artifactType(type: unknown): ArtifactAnswer {
  if ((DESCRIBED_ARTIFACTS as readonly unknown[]).includes(type)) return { status: 'described-only', authorizes: false };
  if (typeof type === 'string' && Object.hasOwn(UNSUPPORTED_ARTIFACTS, type)) return { status: 'refused', authorizes: false, code: 'ARTIFACT_UNSUPPORTED', reason: UNSUPPORTED_ARTIFACTS[type as UnsupportedArtifact] };
  return { status: 'refused', authorizes: false, code: 'ARTIFACT_UNKNOWN', reason: 'nobody has looked at this type' };
}
/** By name only. A file that is not one of these may still be something else inside. */
const WEIGHT_FILE: Readonly<Record<Build['format'], RegExp>> = { safetensors: /\.safetensors$/i, gguf: /\.gguf$/i, mlx: /\.safetensors$/i };

export const DOSSIER_SCHEMA = 'sceno.model.checkpoint-dossier/v1';
export const RESTRICTIONS = ['non-commercial', 'research-only', 'no-redistribution', 'no-derivatives', 'field-of-use', 'territory', 'user-threshold', 'output-use', 'acceptable-use-policy'] as const;
export const OBLIGATIONS = ['attribution', 'notice', 'share-alike', 'name-the-model', 'pass-on-terms', 'state-changes'] as const;

export interface Terms {
  /** Of the text that was read. It must be the license text of the build in the registry. */
  readonly licenseTextSha256: string;
  readonly restrictions: readonly (typeof RESTRICTIONS)[number][];
  readonly obligations: readonly (typeof OBLIGATIONS)[number][];
  /** What the reviewer found the text to allow here. It does not replace `permittedUses` of the registry. */
  readonly compatibleWith: readonly { readonly role: Role; readonly data: DataClass }[];
  readonly reviewedBy: string;
  readonly reviewedAt: string;
}
export interface Conversion {
  readonly input: { readonly candidate: string; readonly build: string; readonly buildDigest: string };
  readonly converter: { readonly name: string; readonly sourceRevision: string; readonly binarySha256: string };
  readonly argumentsSha256: string;
  readonly method: string;
  /** The data that chose the scales, or null if the method uses none. */
  readonly calibrationSha256: string | null;
  /** Of the list of files in the registry, so that this record is about that build. */
  readonly outputFilesDigest: string;
  readonly convertedBy: string;
  /** Who ran it again and got the same files, or null. */
  readonly reproducedBy: string | null;
}
export interface Receipt {
  readonly receiptDigest: string;
  readonly role: Role;
  readonly buildDigest: string;
  readonly suiteDigest: string;
  readonly runtime: string;
  readonly platform: Platform;
  readonly runner: string;
  readonly scorer: string;
  readonly at: string;
  readonly expiresAt: string;
}
export interface Need {
  readonly runtime: string;
  readonly platform: Platform;
  readonly contextTokens: number;
  readonly memoryBytes: number;
  readonly diskBytes: number;
  readonly evidenceDigest: string;
  readonly measuredBy: string;
}
export interface Dossier {
  readonly schema: typeof DOSSIER_SCHEMA;
  readonly authorizes: false;
  readonly candidate: string;
  readonly build: string;
  /** Binds identity, revision, sources, file and tokenizer hashes, license and runtimes, which the registry holds. */
  readonly buildDigest: string;
  readonly terms: Terms | null;
  readonly conversion: Conversion | null;
  readonly receipts: readonly Receipt[];
  readonly needs: readonly Need[];
}

const closed = (properties: Record<string, unknown>) => ({ type: 'object', additionalProperties: false, required: Object.keys(properties), properties });
const list = (items: unknown, maxItems: number) => ({ type: 'array', maxItems, uniqueItems: true, items });
const nullable = (schema: unknown) => ({ anyOf: [{ type: 'null' }, schema] });
const id = { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$' }, sha = { type: 'string', pattern: HEX64.source }, git = { type: 'string', pattern: GIT_SHA.source }, count = { type: 'integer', minimum: 1 };
const time = { type: 'string', pattern: '^20\\d{2}-[01]\\d-[0-3]\\dT[0-2]\\d:[0-5]\\d:[0-5]\\d\\.\\d{3}Z$' }, role = { enum: [...ROLES] }, platform = { enum: ['cuda', 'metal', 'cpu'] };
export const DOSSIER_JSON_SCHEMA = {
  $schema: 'https://json-schema.org/draft/2020-12/schema', title: DOSSIER_SCHEMA,
  ...closed({
    schema: { const: DOSSIER_SCHEMA }, authorizes: { const: false }, candidate: id, build: id, buildDigest: sha,
    terms: nullable(closed({ licenseTextSha256: sha, restrictions: list({ enum: [...RESTRICTIONS] }, RESTRICTIONS.length), obligations: list({ enum: [...OBLIGATIONS] }, OBLIGATIONS.length), compatibleWith: list(closed({ role, data: { enum: [...DATA_CLASSES] } }), 64), reviewedBy: id, reviewedAt: time })),
    conversion: nullable(closed({
      input: closed({ candidate: id, build: id, buildDigest: sha }), converter: closed({ name: id, sourceRevision: git, binarySha256: sha }), argumentsSha256: sha, method: id, calibrationSha256: nullable(sha), outputFilesDigest: sha, convertedBy: id, reproducedBy: nullable(id),
    })),
    receipts: list(closed({ receiptDigest: sha, role, buildDigest: sha, suiteDigest: sha, runtime: id, platform, runner: id, scorer: id, at: time, expiresAt: time }), 100),
    needs: list(closed({ runtime: id, platform, contextTokens: count, memoryBytes: count, diskBytes: count, evidenceDigest: sha, measuredBy: id }), 50),
  }),
};

export const WITHDRAWALS_SCHEMA = 'sceno.model.withdrawals/v1';
export const WITHDRAWN_THINGS = ['candidate', 'build', 'file', 'license-text', 'converter', 'receipt', 'reviewer'] as const;
export interface Withdrawal {
  readonly thing: (typeof WITHDRAWN_THINGS)[number];
  /** An id for a candidate, a build or a reviewer (anybody who made, converted, repeated, read, ran, scored or measured something), and a SHA-256 for the others. */
  readonly ref: string;
  readonly reason: 'license-changed' | 'revoked-by-publisher' | 'integrity' | 'security' | 'evaluation-invalid' | 'superseded' | 'owner-decision';
  readonly by: string;
  readonly at: string;
}
export interface Withdrawals {
  readonly schema: typeof WITHDRAWALS_SCHEMA;
  /** One more with each change. A list never gets shorter. */
  readonly epoch: number;
  readonly entries: readonly Withdrawal[];
}
export const WITHDRAWALS_JSON_SCHEMA = {
  $schema: 'https://json-schema.org/draft/2020-12/schema', title: WITHDRAWALS_SCHEMA,
  ...closed({ schema: { const: WITHDRAWALS_SCHEMA }, epoch: { type: 'integer', minimum: 0 }, entries: list(closed({ thing: { enum: [...WITHDRAWN_THINGS] }, ref: id, reason: { enum: ['license-changed', 'revoked-by-publisher', 'integrity', 'security', 'evaluation-invalid', 'superseded', 'owner-decision'] }, by: id, at: time }), 1000) }),
};
const BY_DIGEST: readonly string[] = ['file', 'license-text', 'converter', 'receipt'];
const instant = (s: string): number => { const t = Date.parse(s); return Number.isFinite(t) && new Date(t).toISOString() === s ? t : Number.NaN; };
const read = <T>(schema: unknown, given: unknown, code: string): T => {
  const { valid, errors } = validate(schema as Record<string, unknown>, given);
  if (!valid) throw new Refusal(code, errors.slice(0, 20).map((e) => `${e.path || '/'} ${e.message}`));
  return structuredClone(given) as T;
};
export function readWithdrawals(given: unknown): Withdrawals {
  const w = read<Withdrawals>(WITHDRAWALS_JSON_SCHEMA, given, 'INVALID_WITHDRAWALS');
  if (w.entries.some((e) => Number.isNaN(instant(e.at)) || (BY_DIGEST.includes(e.thing) && !HEX64.test(e.ref)))) throw new Refusal('INVALID_WITHDRAWALS', 'an entry has no real time, or no digest where it needs one');
  return w;
}
/** The next list. What was withdrawn stays withdrawn, and the epoch only grows. */
export function nextWithdrawals(before: Withdrawals, given: unknown): Withdrawals {
  const next = readWithdrawals(given), had = new Set(next.entries.map((e) => digestJson(e)));
  if (next.epoch !== before.epoch + 1 || !readWithdrawals(before).entries.every((e) => had.has(digestJson(e)))) throw new Refusal('WITHDRAWALS_ROLLED_BACK', 'a list follows the one before it, and keeps all of its entries');
  return next;
}

/** What of a build was withdrawn. With its dossier, also what it was made from, who reviewed it and with what. */
export function withdrawnParts(sealed: SealedRegistry, candidateId: string, buildId: string, withdrawals: Withdrawals, dossiers: readonly Dossier[] = []): readonly string[] {
  const { entries } = readWithdrawals(withdrawals), out = new Set<string>(), seen = new Set<string>();
  const gone = (thing: Withdrawal['thing'], ref: string | null | undefined, code: string): void => { if (entries.some((e) => e.thing === thing && e.ref === ref)) out.add(code); };
  let next: Conversion['input'] | null = { candidate: candidateId, build: buildId, buildDigest: '' };
  while (next && !seen.has(next.build)) {
    const c: string = next.candidate, b: string = next.build, of: string = seen.size ? 'PARENT_' : '';
    seen.add(b);
    gone('candidate', c, `${of}CANDIDATE_WITHDRAWN`); gone('build', b, `${of}BUILD_WITHDRAWN`);
    const build = sealed.registry.candidates.find((x) => x.id === c)?.builds.find((x) => x.id === b), d: Dossier | undefined = dossiers.find((x) => x.build === b && x.candidate === c);
    for (const f of (build && valueOf(build.files)) ?? []) gone('file', f.sha256, `${of}FILE_WITHDRAWN`);
    const license = build && valueOf(build.license);
    gone('license-text', license?.textSha256, `${of}LICENSE_WITHDRAWN`); gone('reviewer', license?.reviewedBy, `${of}REVIEWER_WITHDRAWN`); gone('reviewer', d?.terms?.reviewedBy, `${of}REVIEWER_WITHDRAWN`);
    gone('reviewer', build?.madeBy, `${of}MAKER_WITHDRAWN`);
    gone('converter', d?.conversion?.converter.binarySha256, `${of}CONVERTER_WITHDRAWN`);
    for (const who of [d?.conversion?.convertedBy, d?.conversion?.reproducedBy]) gone('reviewer', who, `${of}CONVERSION_PERSON_WITHDRAWN`);
    // Nobody relies on the receipts and measurements of a parent.
    if (!of) { for (const r of d?.receipts ?? []) for (const who of [r.runner, r.scorer]) gone('reviewer', who, 'EVALUATOR_WITHDRAWN'); for (const n of d?.needs ?? []) gone('reviewer', n.measuredBy, 'MEASURER_WITHDRAWN'); }
    next = d?.conversion?.input ?? null;
  }
  return [...out].sort();
}

/**
 * The digests of all builds that a withdrawal reaches, for whoever holds something made with one: withdraw each as an asset
 * of the policy engine, and its caches drop what was derived. A conversion that nobody can trace back to an original is in
 * the list as soon as anything was withdrawn, because the withdrawal may be about what it came from.
 */
export function withdrawnBuilds(sealed: SealedRegistry, withdrawals: Withdrawals, dossiers: readonly Dossier[] = []): readonly string[] {
  if (!isSealed(sealed)) throw new Refusal('INVALID_REGISTRY', 'the registry was not sealed here');
  if (!readWithdrawals(withdrawals).entries.length) return [];
  const traced = (candidate: string, build: string): boolean => {
    const seen = new Set<string>();
    for (let at: { readonly candidate: string; readonly build: string } | undefined = { candidate, build }; at && !seen.has(at.build);) {
      const { candidate: c, build: b }: { readonly candidate: string; readonly build: string } = at, known: Build | undefined = sealed.registry.candidates.find((x) => x.id === c)?.builds.find((x) => x.id === b);
      if (!known) return false;
      if (known.origin === 'original') return true;
      seen.add(b);
      at = dossiers.find((x) => x.candidate === c && x.build === b)?.conversion?.input;
    }
    return false;
  };
  return sealed.registry.candidates.flatMap((c) => c.builds.filter((b) => !traced(c.id, b.id) || withdrawnParts(sealed, c.id, b.id, withdrawals, dossiers).length).map((b) => buildDigest(c, b))).sort();
}

export interface Assessment {
  readonly authorizes: false;
  /** `described` means that no gap was found. It is not an approval, and nothing here can turn it into one. */
  readonly status: 'described' | 'incomplete' | 'withdrawn';
  readonly buildDigest: string;
  readonly dossierDigest: string;
  readonly withdrawalEpoch: number;
  readonly problems: readonly string[];
  /** Why even a full dossier decides nothing. */
  readonly admission: { readonly authority: 'sceno.intelligence.admission/v1'; readonly subject: 'checkpoint'; readonly state: 'unsupported-subject' };
}

/** Compares a dossier with the registry and says what is missing. It reads no model file. */
export function assess(sealed: SealedRegistry, given: unknown, withdrawals: Withdrawals, now: number, others: readonly unknown[] = []): Assessment {
  if (!isSealed(sealed)) throw new Refusal('INVALID_REGISTRY', 'the registry was not sealed here');
  if (!Number.isFinite(now)) throw new Refusal('INVALID_REQUEST', 'the time is not known');
  const d = read<Dossier>(DOSSIER_JSON_SCHEMA, given, 'INVALID_DOSSIER'), all = [d, ...others.map((o) => read<Dossier>(DOSSIER_JSON_SCHEMA, o, 'INVALID_DOSSIER'))];
  if (new Set(all.map((x) => `${x.candidate}/${x.build}`)).size !== all.length) throw new Refusal('INVALID_DOSSIER', 'two dossiers are about the same build');
  const candidate = sealed.registry.candidates.find((c) => c.id === d.candidate), build = candidate?.builds.find((b) => b.id === d.build);
  if (!candidate || !build) throw new Refusal('UNKNOWN_BUILD', 'the registry has no such build');
  const digest = buildDigest(candidate, build);
  // A changed revision, hash, license or runtime is another build, and this was not written about it.
  if (d.buildDigest !== digest) throw new Refusal('DOSSIER_STALE', 'the registry entry has changed since');
  const out = new Set<string>([...registryGaps(candidate, build), ...termGaps(build, d.terms, now), ...conversionGaps(sealed, build, d.conversion), ...parentGaps(sealed, d, all), ...receiptGaps(d, build, digest, withdrawals, now), ...needGaps(build, d.needs)]);
  const parts = withdrawnParts(sealed, d.candidate, d.build, withdrawals, all);
  // The dossier of a parent counts only if it is about the parent as it is now.
  for (const o of all.slice(1)) { const c = sealed.registry.candidates.find((x) => x.id === o.candidate), b = c?.builds.find((x) => x.id === o.build); if (!c || !b || buildDigest(c, b) !== o.buildDigest) out.add('PARENT_DOSSIER_STALE'); }
  return {
    authorizes: false, status: parts.length ? 'withdrawn' : out.size ? 'incomplete' : 'described', buildDigest: digest, dossierDigest: digestJson(d), withdrawalEpoch: withdrawals.epoch, problems: [...parts, ...[...out].sort()],
    admission: { authority: 'sceno.intelligence.admission/v1', subject: 'checkpoint', state: 'unsupported-subject' },
  };
}

function registryGaps(c: Candidate, b: Build): string[] {
  const out: string[] = [];
  for (const [name, f] of Object.entries({ REVISION: b.revision, FILES: b.files, TOKENIZER: b.tokenizerSha256, ...(c.kind === 'chat' ? { CHAT_TEMPLATE: b.chatTemplateSha256 } : {}), ...(b.processorSha256 ? { PROCESSOR: b.processorSha256 } : {}), LICENSE: b.license, RUNTIMES: b.runtimes, MEMORY: b.memoryBytes })) {
    if (f.status !== 'verified') out.push(`${name}_${f.status === 'unknown' ? 'UNKNOWN' : 'UNVERIFIED'}`);
  }
  const license = valueOf(b.license);
  if (license && license.reviewedBy === null) out.push('LICENSE_UNREVIEWED');
  const files = valueOf(b.files) ?? [];
  if (files.length && !files.every((f) => WEIGHT_FILE[b.format].test(f.name))) out.push('FILE_TYPE_UNEXPECTED');
  return out;
}
function termGaps(b: Build, t: Terms | null, now: number): string[] {
  if (!t) return ['TERMS_UNREVIEWED'];
  const at = instant(t.reviewedAt);
  return [...(valueOf(b.license)?.textSha256 !== t.licenseTextSha256 ? ['TERMS_FOR_ANOTHER_TEXT'] : []), ...(at <= now ? [] : ['TERMS_DATE_INVALID']), ...(t.reviewedBy === b.madeBy ? ['TERMS_SELF_REVIEWED'] : []), ...(t.compatibleWith.length ? [] : ['TERMS_ALLOW_NOTHING'])];
}
function conversionGaps(sealed: SealedRegistry, b: Build, c: Conversion | null): string[] {
  if (b.origin === 'original') return c ? ['CONVERSION_OF_AN_ORIGINAL'] : [];
  if (!c) return ['CONVERSION_UNDOCUMENTED'];
  const from = sealed.registry.candidates.find((x) => x.id === c.input.candidate), parent = from?.builds.find((x) => x.id === c.input.build), files = valueOf(b.files);
  return [
    ...(!from || !parent ? ['CONVERSION_INPUT_UNKNOWN'] : buildDigest(from, parent) !== c.input.buildDigest ? ['CONVERSION_INPUT_CHANGED'] : c.input.build === b.id ? ['CONVERSION_OF_ITSELF'] : []),
    ...(!files || digestJson(files) !== c.outputFilesDigest ? ['CONVERSION_OUTPUT_MISMATCH'] : []), ...(c.method !== b.quantization ? ['CONVERSION_METHOD_MISMATCH'] : []),
    ...(c.reproducedBy === null ? ['CONVERSION_NOT_REPRODUCED'] : c.reproducedBy === c.convertedBy ? ['CONVERSION_SELF_REPRODUCED'] : []),
  ];
}
/** Every step back to an original has to be documented. Behind a step that is not, a withdrawal would go unseen. */
function parentGaps(sealed: SealedRegistry, d: Dossier, all: readonly Dossier[]): string[] {
  const out: string[] = [], seen = new Set([d.build]);
  for (let at = d.conversion?.input; at;) {
    const { candidate: c, build: b } = at, build = sealed.registry.candidates.find((x) => x.id === c)?.builds.find((x) => x.id === b), conversion = all.find((x) => x.candidate === c && x.build === b)?.conversion ?? null;
    // The step before has already said that this one is not in the registry, or is itself.
    if (!build || b === d.build && seen.size === 1) break;
    if (seen.has(b)) { out.push('PARENT_CONVERSION_CYCLE'); break; }
    seen.add(b);
    out.push(...conversionGaps(sealed, build, conversion).map((g) => `PARENT_${g}`));
    at = conversion?.input;
  }
  return out;
}
function receiptGaps(d: Dossier, b: Build, digest: string, w: Withdrawals, now: number): string[] {
  if (!d.receipts.length) return ['NOT_EVALUATED'];
  const runtimes = valueOf(b.runtimes) ?? [];
  return d.receipts.flatMap((r) => [
    ...(runtimes.some((x) => x.name === r.runtime && x.platform === r.platform) ? [] : ['RECEIPT_FOR_ANOTHER_RUNTIME']),
    ...(r.buildDigest !== digest ? ['RECEIPT_FOR_ANOTHER_BUILD'] : []), ...(r.runner === r.scorer ? ['RECEIPT_SELF_SCORED'] : []), ...(w.entries.some((e) => e.thing === 'receipt' && e.ref === r.receiptDigest) ? ['RECEIPT_WITHDRAWN'] : []),
    ...(instant(r.at) <= now && instant(r.at) < instant(r.expiresAt) ? (now < instant(r.expiresAt) ? [] : ['RECEIPT_EXPIRED']) : ['RECEIPT_DATE_INVALID']),
  ]);
}
function needGaps(b: Build, needs: readonly Need[]): string[] {
  if (!needs.length) return ['NEEDS_UNMEASURED'];
  const files = (valueOf(b.files) ?? []).reduce((n, f) => n + f.bytes, 0), runtimes = valueOf(b.runtimes) ?? [];
  return needs.flatMap((n) => [...(n.memoryBytes < files || n.diskBytes < files ? ['NEEDS_IMPLAUSIBLE'] : []), ...(runtimes.some((r) => r.name === n.runtime && r.platform === n.platform) ? [] : ['NEEDS_FOR_ANOTHER_RUNTIME'])]);
}
