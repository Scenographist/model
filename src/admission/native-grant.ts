// What must be approved before one model may run in one local runtime (#219).
//
// The product's model-admission/v1 names weights, runtime, licence, machine and
// an end date. It has no field for the tokenizer, the template, the conversion,
// the project, budgets or a revocation epoch, and its only purpose is
// `qualification`. A native grant names the digest of that admission, which is
// read and compared as well (./product-admission.ts), and binds the rest. This repository can check a grant. It can never issue a real one:
// see REVIEWED_AUTHORITY in ../runtime/activation.ts.
import { createHash, type KeyObject, verify } from 'node:crypto';
import { closeSync, constants, existsSync, fstatSync, fsyncSync, lstatSync, openSync, readSync, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Clock } from '../core/clock.ts';
import { isoTime } from '../core/clock.ts';
import { digestJson, GIT_SHA, HEX64 } from '../core/digest.ts';
import { canonicalJson, validate } from '../core/json-schema.ts';
import { Refusal } from '../core/refusal.ts';
import { freeze, type RuntimeProfile } from '../runtime/profile.ts';
import { productDenials } from './product-admission.ts';

export const NATIVE_GRANT_SCHEMA = 'sceno.model.native-grant/v1';
export const SIGNED_GRANT_SCHEMA = 'sceno.model.signed-grant/v1';
export const NATIVE_PURPOSES = ['evaluation', 'serving', 'training'] as const;
export type NativePurpose = (typeof NATIVE_PURPOSES)[number];
export const MAX_GRANT_MS = 90 * 86_400_000;

export type ArtifactRole = 'weights' | 'config' | 'tokenizer' | 'template';
export interface ArtifactFile { readonly path: string; readonly role: ArtifactRole; readonly bytes: number; readonly sha256: string }

export interface NativeGrant {
  readonly schema: typeof NATIVE_GRANT_SCHEMA;
  /** Says what kind of thing this is, so that no other signed document can pass for it. */
  readonly subject: 'model-runtime';
  readonly productSha: string;
  /** The product's own model-admission document. Null only for a fixture. */
  readonly productAdmissionDigest: string | null;
  readonly profileDigest: string;
  readonly model: {
    readonly id: string;
    /** The exact commit of the source repository. */
    readonly revision: string;
    readonly format: 'fixture' | 'gguf' | 'safetensors';
    readonly quantization: string;
    readonly weightsDigest: string;
    readonly configDigest: string;
    readonly tokenizerDigest: string;
    readonly chatTemplateDigest: string;
    /** Every file the runtime may see. Empty only for a fixture. */
    readonly files: readonly ArtifactFile[];
  };
  readonly lineage:
    | { readonly kind: 'original' }
    | { readonly kind: 'converted'; readonly sourceDigest: string; readonly sourceRevision: string; readonly converter: string; readonly converterDigest: string; readonly argumentsDigest: string; readonly reviewedBy: string }
    /** Weights that were trained by us. The weights are the checkpoint itself, unless it was converted afterwards. */
    | { readonly kind: 'trained'; readonly baseDigest: string | null; readonly datasetDigest: string; readonly recipeDigest: string; readonly trainingGrantDigest: string; readonly checkpointDigest: string; readonly conversion: { readonly converter: string; readonly converterDigest: string; readonly argumentsDigest: string } | null; readonly reviewedBy: string };
  readonly runtime: { readonly name: string; readonly version: string; readonly buildDigest: string; readonly launchDigest: string };
  readonly license: { readonly spdx: string; readonly textDigest: string; readonly reviewedBy: string; readonly permits: readonly NativePurpose[] };
  readonly purpose: NativePurpose;
  readonly scope: { readonly tenant: string; readonly project: string };
  readonly machine: { readonly fingerprint: string; readonly device: string };
  readonly budgets: { readonly memoryBytes: number; readonly contextTokens: number; readonly outputTokens: number; readonly wallMs: number; readonly requests: number };
  /** Names of the tools that this model may ask for. A model that asks runs nothing: whoever offers a tool still decides. */
  readonly tools: readonly string[];
  readonly egress: 'none';
  readonly requestedBy: string;
  readonly approvedBy: string;
  readonly epoch: number;
  readonly notBefore: number;
  readonly expiresAt: number;
}

export interface SignedGrant { readonly schema: typeof SIGNED_GRANT_SCHEMA; readonly keyId: string; readonly grant: NativeGrant; readonly signature: string }

export const sha = { type: 'string', pattern: HEX64.source };
export const name = { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$' };
export const count = (maximum: number) => ({ type: 'integer', minimum: 1, maximum });
export const closed = (properties: Record<string, unknown>) => ({ type: 'object', additionalProperties: false, required: Object.keys(properties), properties });
export const ARTIFACT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

const GRANT_JSON_SCHEMA = closed({
  schema: { const: NATIVE_GRANT_SCHEMA }, subject: { const: 'model-runtime' },
  productSha: { type: 'string', pattern: GIT_SHA.source }, productAdmissionDigest: { oneOf: [{ type: 'null' }, sha] }, profileDigest: sha,
  model: closed({
    id: name, revision: { type: 'string', pattern: GIT_SHA.source }, format: { enum: ['fixture', 'gguf', 'safetensors'] }, quantization: name,
    weightsDigest: sha, configDigest: sha, tokenizerDigest: sha, chatTemplateDigest: sha,
    files: { type: 'array', maxItems: 512, items: closed({ path: { type: 'string', pattern: ARTIFACT_NAME.source }, role: { enum: ['weights', 'config', 'tokenizer', 'template'] }, bytes: count(2 ** 50), sha256: sha }) },
  }),
  lineage: {
    oneOf: [closed({ kind: { const: 'original' } }), closed({ kind: { const: 'converted' }, sourceDigest: sha, sourceRevision: { type: 'string', pattern: GIT_SHA.source }, converter: name, converterDigest: sha, argumentsDigest: sha, reviewedBy: name }),
      closed({ kind: { const: 'trained' }, baseDigest: { oneOf: [{ type: 'null' }, sha] }, datasetDigest: sha, recipeDigest: sha, trainingGrantDigest: sha, checkpointDigest: sha, conversion: { oneOf: [{ type: 'null' }, closed({ converter: name, converterDigest: sha, argumentsDigest: sha })] }, reviewedBy: name })],
  },
  runtime: closed({ name, version: name, buildDigest: sha, launchDigest: sha }),
  license: closed({ spdx: name, textDigest: sha, reviewedBy: name, permits: { type: 'array', maxItems: 3, uniqueItems: true, items: { enum: NATIVE_PURPOSES } } }),
  purpose: { enum: NATIVE_PURPOSES },
  scope: closed({ tenant: name, project: name }),
  machine: closed({ fingerprint: sha, device: { type: 'string', pattern: '^(?:cpu|metal|cuda:[0-9]{1,2})$' } }),
  budgets: closed({ memoryBytes: count(2 ** 50), contextTokens: count(1_048_576), outputTokens: count(65_536), wallMs: count(600_000), requests: count(1_000_000) }),
  tools: { type: 'array', maxItems: 64, uniqueItems: true, items: name }, egress: { const: 'none' }, requestedBy: name, approvedBy: name,
  epoch: { type: 'integer', minimum: 1 }, notBefore: { type: 'integer', minimum: 0 }, expiresAt: { type: 'integer', minimum: 0 },
});
const SIGNED_JSON_SCHEMA = closed({ schema: { const: SIGNED_GRANT_SCHEMA }, keyId: sha, grant: GRANT_JSON_SCHEMA, signature: { type: 'string', pattern: '^[A-Za-z0-9+/]{86}==$' } });

/** The exact bytes that are signed. The first line keeps a signature from counting for any other kind of document. */
export const grantMessage = (grant: NativeGrant): Buffer => Buffer.from(`${NATIVE_GRANT_SCHEMA}\n${canonicalJson(grant)}`, 'utf8');
export const keyIdOf = (key: KeyObject): string => createHash('sha256').update(key.export({ type: 'spki', format: 'der' })).digest('hex');

/** One file stands for itself. Several are named by the digest of their sorted list. */
export function filesDigest(files: readonly ArtifactFile[]): string {
  if (files.length === 1) return files[0]!.sha256;
  return digestJson([...files].sort((a, b) => (a.path < b.path ? -1 : 1)).map(({ path, bytes, sha256 }) => ({ path, bytes, sha256 })));
}

/** Who issues grants, and what it says now. Every answer is read again for every use. */
export interface GrantAuthority {
  readonly keys: ReadonlyMap<string, KeyObject>;
  /** Any revocation raises it, which retires every older grant. */
  epoch(): number;
  /** Whether the owner approved this exact grant, by its digest. */
  approved(grantDigest: string): boolean;
  /** The kill switch. Anything but `false` stops everything. */
  stopped(): boolean;
}

const synthetic = new WeakSet<GrantAuthority>();
/** Marks an authority that tests made. It may approve a fixture and nothing else. */
export function registerSyntheticAuthority<T extends GrantAuthority>(authority: T): T {
  synthetic.add(authority);
  return authority;
}
export const isSyntheticAuthority = (authority: GrantAuthority): boolean => synthetic.has(authority);

/** The highest epoch ever seen, so that a restart next to an old copy of the authority cannot bring a revoked grant back. */
export interface EpochFloor { readonly durable?: boolean; read(): number; raise(epoch: number): void }

export function memoryFloor(): EpochFloor {
  let floor = 0;
  return { read: () => floor, raise: (n) => { floor = Math.max(floor, n); } };
}

const MAX_EPOCH_BYTES = 64 * 1024;

/** Each writer appends one epoch. An older observation can arrive later without lowering the floor. */
export function fileFloor(path: string): EpochFloor {
  const damaged = (): Refusal => new Refusal('ADMISSION_STALE', 'the epoch record is damaged');
  const open = (flags: number): number => openSync(path, flags | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
  const sizeOf = (fd: number): number => {
    const s = fstatSync(fd);
    if (!s.isFile() || (s.mode & 0o077) || s.size > MAX_EPOCH_BYTES) throw damaged();
    return s.size;
  };
  const read = (): number => {
    let fd: number;
    try { fd = open(constants.O_RDONLY); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0; throw error; }
    try {
      const size = sizeOf(fd), bytes = Buffer.alloc(size);
      if (readSync(fd, bytes) !== size) throw damaged();
      const text = bytes.toString('utf8');
      if (!/^(?:[1-9]\d{0,15}\n)+$/.test(text)) throw damaged();
      let highest = 0;
      for (const value of text.slice(0, -1).split('\n')) {
        const epoch = Number(value);
        if (!Number.isSafeInteger(epoch)) throw damaged();
        highest = Math.max(highest, epoch);
      }
      return highest;
    } finally { closeSync(fd); }
  };
  return {
    durable: true,
    read,
    raise(epoch) {
      if (!Number.isSafeInteger(epoch) || epoch < 1) throw damaged();
      if (epoch <= read()) return;
      const line = `${epoch}\n`, fd = open(constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT);
      try {
        if (sizeOf(fd) + line.length > MAX_EPOCH_BYTES || writeSync(fd, line) !== line.length) throw damaged();
        fsyncSync(fd);
        const dir = openSync(dirname(path), constants.O_RDONLY | constants.O_DIRECTORY);
        try { fsyncSync(dir); } finally { closeSync(dir); }
      } finally { closeSync(fd); }
    },
  };
}

/** Requests taken from each grant. `take` counts before the prompt leaves, and says no when the count would pass `limit`. */
export interface SpendLedger {
  /** Whether a restart keeps the count. */
  readonly durable: boolean;
  spent(account: string): number;
  take(account: string, limit: number): boolean;
}
/** Requests taken in this process, whoever holds the grant. */
const taken = new Map<string, number>();
export const processLedger: SpendLedger = {
  durable: false,
  spent: (account) => taken.get(account) ?? 0,
  take(account, limit) { const n = taken.get(account) ?? 0; if (n >= limit) return false; taken.set(account, n + 1); return true; },
};

/**
 * One file for each grant in a private folder, one byte for each request. Bytes are only added, so a crash can lose no
 * request that was sent. Two processes that take the last one at once may both get a no, never both a yes. What cannot
 * be read refuses.
 */
export function fileLedger(folder: string): SpendLedger {
  const pathOf = (account: string): string => join(folder, createHash('sha256').update(account).digest('hex'));
  const damaged = (): Refusal => new Refusal('BUDGET_UNREADABLE', 'the count of requests cannot be read');
  const open = (account: string, flags: number): number => {
    try {
      const dir = lstatSync(folder);
      if (!dir.isDirectory() || (dir.mode & 0o077) !== 0) throw damaged();
      const fd = openSync(pathOf(account), flags | constants.O_NOFOLLOW, 0o600), s = fstatSync(fd);
      if (!s.isFile() || (s.mode & 0o077) !== 0) { closeSync(fd); throw damaged(); }
      return fd;
    } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT' && existsSync(folder)) return -1; throw damaged(); }
  };
  return {
    durable: true,
    spent(account) { const fd = open(account, constants.O_RDONLY); if (fd < 0) return 0; try { return fstatSync(fd).size; } finally { closeSync(fd); } },
    take(account, limit) {
      if (this.spent(account) >= limit) return false;
      const { O_WRONLY, O_APPEND, O_CREAT } = constants, fresh = !existsSync(pathOf(account)), fd = open(account, O_WRONLY | O_APPEND | O_CREAT);
      if (fd < 0) throw damaged();
      try {
        if (writeSync(fd, '.') !== 1) throw damaged();
        fsyncSync(fd);
        if (fresh) { const d = openSync(dirname(pathOf(account)), 'r'); try { fsyncSync(d); } finally { closeSync(d); } }
        // Another process may have added its own in between. The place counts, and a byte too many stays.
        return fstatSync(fd).size <= limit;
      } finally { closeSync(fd); }
    },
  };
}

export interface Denial { readonly code: string; readonly reason: string }
/** No name, path, prompt or licence text: only digests and codes. */
export interface AdmissionEvent { readonly at: string; readonly action: 'check' | 'spend'; readonly grantDigest: string | null; readonly profileDigest: string | null; readonly codes: readonly string[] }

export interface AdmissionOptions {
  readonly signed: unknown;
  readonly authority: GrantAuthority;
  /** Who is asking, for what and where. The caller states it; the grant must say the same. */
  readonly scope: { readonly tenant: string; readonly project: string };
  readonly purpose: NativePurpose;
  readonly machine: { readonly fingerprint: string; readonly device: string };
  readonly clock: Clock;
  readonly floor?: EpochFloor;
  /** Where the budget is counted. Without one it starts again with every process, and then no real model may run. */
  readonly ledger?: SpendLedger;
  /** The product's model-admission/v1 document. A real model needs it; a fixture has none. */
  readonly productAdmission?: unknown;
}

/** A switch that cannot be read is on. */
function isStopped(authority: GrantAuthority): boolean {
  try { return authority.stopped() !== false; } catch { return true; }
}

function isGenuine(authority: GrantAuthority, keyId: string, message: Buffer, signature: string): boolean {
  try {
    const key = authority.keys.get(keyId);
    return key !== undefined && key.asymmetricKeyType === 'ed25519' && keyIdOf(key) === keyId && verify(null, message, key, Buffer.from(signature, 'base64'));
  } catch { return false; }
}

/** Whether a genuine grant still holds: its time, the owner's approval and the epoch, all read now. */
function standingDenials(authority: GrantAuthority, epochFloor: EpochFloor, g: { readonly epoch: number; readonly notBefore: number; readonly expiresAt: number }, digest: string, now: number): Denial[] {
  const out: Denial[] = [], deny = (code: string, reason: string): void => { out.push({ code, reason }); };
  if (g.expiresAt <= g.notBefore || g.expiresAt - g.notBefore > MAX_GRANT_MS) deny('ADMISSION_INVALID', 'a grant must end within 90 days');
  if (!(now >= g.notBefore && now < g.expiresAt)) deny('ADMISSION_STALE', 'the grant is not valid now');
  let approved = false;
  try { approved = authority.approved(digest) === true; } catch { /* an approval that cannot be read is none */ }
  if (!approved) deny('ADMISSION_UNAPPROVED', 'the owner has not approved this exact grant');
  try {
    const epoch = authority.epoch(), floor = epochFloor.read();
    if (!Number.isSafeInteger(epoch) || epoch < 1) throw new Error('unusable epoch');
    if (epoch > floor) epochFloor.raise(epoch);
    const highest = epoch > floor ? epochFloor.read() : floor;
    if (epoch < highest) deny('ADMISSION_STALE', `the authority went back from epoch ${highest} to ${epoch}`);
    if (g.epoch !== epoch) deny('ADMISSION_REVOKED', `the grant is from epoch ${g.epoch}; the current epoch is ${epoch}`);
  } catch { deny('ADMISSION_REVOKED', 'the revocation epoch cannot be read'); }
  return out;
}

export const samePerson = (a: string, b: string): boolean => a.normalize('NFKC').toLowerCase() === b.normalize('NFKC').toLowerCase();
const AUDIT_ENTRIES = 256;

/** One signed grant in the hands of one caller. It holds no permission: ask `denials` every time. */
export class NativeAdmission {
  readonly #options: AdmissionOptions;
  readonly #floor: EpochFloor;
  readonly #ledger: SpendLedger;
  readonly #signed: SignedGrant | null;
  readonly #product: unknown;
  readonly #events: AdmissionEvent[] = [];
  readonly digest: string | null;
  readonly #account: string;
  /** Taken from the budget and not yet used by a runtime. */
  #paid = 0;

  constructor(options: AdmissionOptions) {
    this.#options = { ...options, scope: { ...options.scope }, machine: { ...options.machine } };
    this.#floor = options.floor ?? memoryFloor();
    this.#ledger = options.ledger ?? processLedger;
    let copy: SignedGrant | null = null;
    try { if (validate(SIGNED_JSON_SCHEMA, options.signed).valid) copy = freeze(structuredClone(options.signed) as SignedGrant); } catch { /* not plain data */ }
    this.#signed = copy;
    let product: unknown = null;
    try { product = structuredClone(options.productAdmission ?? null); } catch { product = {}; /* not plain data, so not a document */ }
    this.#product = product;
    this.digest = copy && digestJson(copy.grant);
    this.#account = `${copy?.keyId}:${this.digest}`;
  }

  get authority(): GrantAuthority { return this.#options.authority; }
  get grant(): NativeGrant | null { return this.#signed?.grant ?? null; }
  get productAdmission(): unknown { return structuredClone(this.#product); }
  /** By everybody who holds this grant and counts in the same place. */
  get spent(): number { return this.#ledger.spent(this.#account); }
  get budgetSurvivesRestart(): boolean { return this.#ledger.durable; }
  get epochSurvivesRestart(): boolean { return this.#floor.durable === true; }
  get audit(): readonly AdmissionEvent[] { return this.#events; }

  /** Names everything a cached result or a warm model may be shared within. Another project always gets another key. */
  cacheKey(): string {
    const { scope, purpose, machine } = this.#options;
    return digestJson({ grant: this.digest, epoch: this.grant?.epoch ?? null, scope, purpose, machine });
  }

  #log(action: AdmissionEvent['action'], profileDigest: string | null, codes: readonly string[]): void {
    this.#events.push(Object.freeze({ at: isoTime(this.#options.clock), action, grantDigest: this.digest, profileDigest, codes: Object.freeze([...codes]) }));
    if (this.#events.length > AUDIT_ENTRIES) this.#events.shift();
  }

  /** Every reason not to go on, or none. It opens no file. */
  denials(profile: RuntimeProfile, profileDigest: string): Denial[] {
    const out = this.#denials(profile, profileDigest);
    this.#log('check', profileDigest, out.map((d) => d.code));
    return out;
  }

  #denials(profile: RuntimeProfile, profileDigest: string): Denial[] {
    const out: Denial[] = [];
    const deny = (code: string, reason: string): void => { out.push({ code, reason }); };
    const { authority, scope, purpose, machine, clock } = this.#options;
    if (isStopped(authority)) deny('KILL_SWITCH', 'the kill switch is on, or cannot be read');
    if (!this.#signed) return [...out, { code: 'ADMISSION_INVALID', reason: 'this is not a closed signed-grant/v1 document' }];

    const { grant: g, keyId, signature } = this.#signed;
    // Nothing else in it means anything then.
    if (!isGenuine(authority, keyId, grantMessage(g), signature)) return [...out, { code: 'SIGNATURE_INVALID', reason: 'the authority did not sign this grant' }];

    if (g.profileDigest !== profileDigest) deny('ADMISSION_MISMATCH', 'the grant is for another profile');
    const { identity, runtime, limits, memory } = profile;
    const differs = [
      ['format', g.model.format, profile.format], ['model', g.model.id, identity.modelId], ['weights', g.model.weightsDigest, identity.modelDigest],
      ['tokenizer', g.model.tokenizerDigest, identity.tokenizerDigest], ['template', g.model.chatTemplateDigest, identity.chatTemplateDigest], ['quantization', g.model.quantization, identity.quantization],
      ['runtime', g.runtime.name, runtime.name], ['runtime version', g.runtime.version, runtime.version], ['runtime build', g.runtime.buildDigest, runtime.buildDigest],
    ].filter(([, a, b]) => a !== b).map(([what]) => what);
    if (differs.length) deny('ADMISSION_MISMATCH', `the grant and the profile name another ${differs.join(', ')}`);
    this.#checkFiles(g, deny);
    if (g.model.format !== 'fixture' && g.productAdmissionDigest !== null) out.push(...productDenials(this.#product, g, profile.endpoint, clock.now(), (d) => authority.approved(d)));

    if (g.scope.tenant !== scope.tenant || g.scope.project !== scope.project) deny('SCOPE_MISMATCH', 'the grant is for another project');
    if (g.purpose !== purpose) deny('PURPOSE_MISMATCH', `the grant is for ${g.purpose}, not ${purpose}`);
    if (g.purpose === 'training') deny('PURPOSE_UNSUPPORTED', 'an inference runtime cannot train');
    if (!g.license.permits.includes(g.purpose)) deny('LICENSE_REFUSED', `the licence review does not permit ${g.purpose}`);
    if (g.machine.fingerprint !== machine.fingerprint || g.machine.device !== machine.device) deny('MACHINE_MISMATCH', 'the grant is for other hardware');
    if ([g.approvedBy, g.license.reviewedBy, ...(g.lineage.kind === 'original' ? [] : [g.lineage.reviewedBy])].some((p) => samePerson(p, g.requestedBy))) deny('SELF_APPROVAL', 'whoever asked cannot approve or review');

    const b = g.budgets;
    const over = [['memory', memory.limitBytes, b.memoryBytes], ['context', identity.contextTokens, b.contextTokens], ['output', limits.maxOutputTokens, b.outputTokens], ['time', limits.maxWallMs, b.wallMs]] as const;
    for (const [what, asked, allowed] of over) if (asked > allowed) deny('BUDGET_REFUSED', `the profile allows more ${what} than the grant`);
    try { if (this.spent >= b.requests) deny('BUDGET_EXHAUSTED', `all ${b.requests} requests of this grant are spent`); } catch { deny('BUDGET_UNREADABLE', 'the count of requests cannot be read'); }
    this.#checkTraining(g, deny);

    out.push(...standingDenials(authority, this.#floor, g, this.digest!, clock.now()));
    return out;
  }

  /** Withdrawing the data or the training takes back every model that was made with it. */
  #checkTraining({ lineage: l, model }: NativeGrant, deny: (code: string, reason: string) => void): void {
    if (l.kind !== 'trained') return;
    if ((l.conversion === null) !== (l.checkpointDigest === model.weightsDigest)) deny('ADMISSION_INVALID', 'the weights are the checkpoint, or the conversion between them is named');
    for (const [what, digest] of [['data', l.datasetDigest], ['training', l.trainingGrantDigest]] as const) {
      let yes = false;
      try { yes = this.#options.authority.approved(digest) === true; } catch { /* an approval that cannot be read is none */ }
      if (!yes) deny('ADMISSION_UNAPPROVED', `the owner has not approved the ${what} behind these weights, or took it back`);
    }
  }

  #checkFiles(g: NativeGrant, deny: (code: string, reason: string) => void): void {
    const { files, format } = g.model;
    if (format === 'fixture') {
      if (files.length || g.lineage.kind !== 'original' || g.productAdmissionDigest !== null) deny('ADMISSION_INVALID', 'a fixture has no files, conversion or product admission');
      return;
    }
    if (g.productAdmissionDigest === null) deny('ADMISSION_INVALID', 'a real model needs the digest of its product admission');
    if (new Set(files.map((f) => f.path.toLowerCase())).size !== files.length) deny('ADMISSION_INVALID', 'a file is listed twice');
    const of = (role: ArtifactRole): ArtifactFile[] => files.filter((f) => f.role === role);
    const weights = of('weights'), extension = format === 'gguf' ? '.gguf' : '.safetensors';
    if (!weights.length || weights.some((f) => !f.path.endsWith(extension)) || files.some((f) => f.role !== 'weights' && f.path.endsWith(extension))) deny('ADMISSION_INVALID', `the weights must be ${extension} files`);
    else if (filesDigest(weights) !== g.model.weightsDigest) deny('ADMISSION_INVALID', 'the weights digest does not name the listed files');
    // A GGUF file carries its configuration, tokenizer and template inside, and its reader checks those.
    if (format === 'gguf') { if (files.length !== weights.length) deny('ADMISSION_INVALID', 'a GGUF model has no other files'); return; }
    for (const [role, digest] of [['config', g.model.configDigest], ['tokenizer', g.model.tokenizerDigest], ['template', g.model.chatTemplateDigest]] as const) {
      const list = of(role);
      if (!list.length || filesDigest(list) !== digest) deny('ADMISSION_INVALID', `the ${role} digest does not name the listed files`);
    }
  }

  /** The tools among these that the grant does not name. */
  ungranted(tools: readonly string[]): string[] { return tools.filter((t) => !(this.grant?.tools ?? []).includes(t)); }

  /** Takes one request from the budget, at the last moment before a prompt leaves. */
  spend(): void {
    const limit = this.grant?.budgets.requests ?? 0;
    const refused = !this.#ledger.take(this.#account, limit);
    if (!refused) this.#paid++;
    this.#log('spend', this.grant?.profileDigest ?? null, refused ? ['BUDGET_EXHAUSTED'] : []);
    if (refused) throw new Refusal('BUDGET_EXHAUSTED', `all ${limit} requests of this grant are spent`);
  }

  /** Whether a request was taken from the budget for this call. Each one counts once, so a runtime that asks here cannot be used past the budget. */
  redeem(): boolean {
    if (this.#paid === 0) return false;
    this.#paid--;
    return true;
  }
}
