import { deepFreeze, HEX40, HEX64 } from '../policy/index.ts';
import { ADMISSION_PURPOSES, SUBJECT_KINDS, UNSUPPORTED_KINDS } from './contracts.ts';
import type { AdmissionPurpose, AdmissionRecord, AuthoritySnapshot, Controls, EvidenceRecord, GenerationStore, ProductAuthority, SubjectKind } from './contracts.ts';

export const REFUSALS = [
  'malformed-request', 'unsupported-subject', 'disguised-subject', 'training-denied', 'purpose-denied', 'wrong-repository', 'wrong-revision', 'mixed-revision',
  'consumer-is-reviewer', 'kill-switch-engaged', 'clock-regressed', 'epoch-rollback', 'authority-unavailable', 'not-admitted', 'not-approved', 'revoked',
  'invalid-decision', 'approval-expired', 'no-generation', 'generation-refused',
] as const;
export type Refusal = (typeof REFUSALS)[number];

export type Granted = {
  readonly granted: true;
  readonly reason: 'admitted';
  readonly epoch: number;
  readonly kind: SubjectKind;
  readonly subjectDigest: string;
  readonly admissionId: string;
  readonly decisionDigest: string;
};
/** `productCode` is the product's own code when the product refused. */
export type Refused = { readonly granted: false; readonly reason: Refusal; readonly epoch: number; readonly productCode?: string };
export type AdmissionAnswer = Granted | Refused;

export interface SubjectRequest {
  /** Leave out to look the digest up under whichever supported kind was admitted. */
  readonly kind?: string;
  readonly subjectDigest: string;
  readonly purpose: string;
  readonly project: string;
  readonly testedSha: string;
  readonly consumer: string;
}

export interface ReaderOptions {
  readonly product: ProductAuthority;
  /** The product repository, and the local project name that stands for it. */
  readonly repository: string;
  readonly project: string;
  readonly readAuthority: () => AuthoritySnapshot;
  readonly controls: () => Controls;
  readonly clock: () => number;
  readonly maxApprovalAgeMs: number;
  /** The highest epoch and time an earlier process saw. Without it, a restart could accept an older authority. */
  readonly floor?: { readonly epoch: number; readonly time: number };
}

class RefusedError extends Error {
  readonly refusal: Refusal;
  readonly productCode: string | undefined;
  constructor(refusal: Refusal, productCode?: string) {
    super(refusal);
    this.refusal = refusal;
    this.productCode = productCode;
  }
}
const need = (ok: boolean, refusal: Refusal, productCode?: string): void => {
  if (!ok) throw new RefusedError(refusal, productCode);
};
const isUint = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0;
const listed = (list: readonly string[], v: unknown): boolean => typeof v === 'string' && list.includes(v);

// Names of weights, tokenizers, native libraries and documents. An evidence record that lists one is
// carrying an unsupported subject. A renamed file is not caught here: its bytes are never loaded either.
const FOREIGN = /\.(?:safetensors|gguf|ggml|onnx|pt|pth|ckpt|h5|npz|tflite|mlmodel|pkl|pickle|parquet|arrow|pdf|docx?|pptx?|xlsx?|epub|so|dll|dylib|exe|wasm|whl|spm|bin)(?:\.(?:gz|zst|xz|bz2|zip|\d+|index\.json))*$|(?:^|\/)(?:tokenizer(?:_config)?\.(?:json|model)|vocab\.(?:json|txt)|merges\.txt)$/i;

/** True when a string anywhere in the record names a file that admission/v1 has no kind for. */
export function carriesUnsupported(value: unknown, depth = 0): boolean {
  if (depth > 32) return true;
  // Prose such as a test title may mention a file. Only a bare name or path counts.
  if (typeof value === 'string') return !/\s/.test(value) && FOREIGN.test(value);
  return value !== null && typeof value === 'object' && Object.values(value).some((v) => carriesUnsupported(v, depth + 1));
}

/** What every read checks first, and the epoch and time that may only move forward. */
class Gate {
  readonly o: ReaderOptions;
  #epoch: number;
  #time: number;

  constructor(options: ReaderOptions) {
    this.o = options;
    this.#epoch = options.floor?.epoch ?? 0;
    this.#time = options.floor?.time ?? 0;
    if (!isUint(this.#epoch) || !isUint(this.#time) || !isUint(options.maxApprovalAgeMs) || options.maxApprovalAgeMs === 0) throw new TypeError('invalid reader options');
  }

  get floor(): { epoch: number; time: number } {
    return { epoch: this.#epoch, time: this.#time };
  }

  enter(r: { purpose: string; project: string; testedSha: string; consumer: string }): { snapshot: AuthoritySnapshot; controls: Controls; now: number } {
    need(r !== null && typeof r === 'object' && listed(ADMISSION_PURPOSES, r.purpose) && HEX40.test(r.testedSha) && typeof r.consumer === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(r.consumer), 'malformed-request');
    need(r.purpose !== 'training', 'training-denied');
    need(r.project === this.o.project, 'wrong-repository');
    let controls: Controls;
    let snapshot: AuthoritySnapshot;
    let now: number;
    try {
      controls = this.o.controls();
      now = this.o.clock();
      snapshot = this.o.readAuthority();
    } catch {
      throw new RefusedError('authority-unavailable');
    }
    need(controls?.killSwitchEngaged === false, 'kill-switch-engaged');
    need(Array.isArray(controls.publicKeys) && snapshot !== null && typeof snapshot === 'object' && isUint(snapshot.epoch) && snapshot.records !== null && typeof snapshot.records === 'object', 'authority-unavailable');
    need(isUint(now) && now >= this.#time, 'clock-regressed');
    need(snapshot.epoch >= this.#epoch, 'epoch-rollback');
    this.#time = now;
    this.#epoch = snapshot.epoch;
    // Whoever holds a reviewer key decides. It may not also be the one that uses the result.
    need(!controls.publicKeys.some((k) => k.keyId === r.consumer && k.identity !== 'local-agent'), 'consumer-is-reviewer');
    return { snapshot, controls, now };
  }

  /** Before the active generation changes: the authority must not be behind what this reader has already seen. */
  current(): void {
    let epoch: unknown;
    try {
      epoch = this.o.readAuthority().epoch;
    } catch {
      throw new RefusedError('authority-unavailable');
    }
    need(isUint(epoch) && epoch >= this.#epoch, 'epoch-rollback');
  }

  answer(run: () => Granted): AdmissionAnswer {
    try {
      return Object.freeze(run());
    } catch (error) {
      return this.refused(error);
    }
  }

  refused(error: unknown): Refused {
    if (!(error instanceof RefusedError)) throw error;
    return Object.freeze({ granted: false, reason: error.refusal, epoch: this.#epoch, ...(error.productCode === undefined ? {} : { productCode: error.productCode }) });
  }

  supported(kind: string | undefined): void {
    if (kind === undefined) return;
    need(typeof kind === 'string', 'malformed-request');
    need(listed(SUBJECT_KINDS, kind), 'unsupported-subject', listed(UNSUPPORTED_KINDS, kind) ? 'no-admission-v1-kind' : 'unknown-kind');
  }

  /** Verifies one current decision against everything but the evidence bytes. */
  decision(record: AdmissionRecord, controls: Controls, now: number, purpose: string, testedSha: string): Granted {
    const { product, repository, maxApprovalAgeMs } = this.o;
    const verified = product.admission.verifyAdmission(record, controls.publicKeys);
    need(verified.ok, 'invalid-decision', verified.ok ? undefined : verified.code);
    need(record.repository === repository, 'wrong-repository');
    need(record.testedSha === testedSha, 'wrong-revision');
    need(record.state !== 'revoked', 'revoked');
    need(record.state === 'approved', 'not-approved');
    const decidedAt = Date.parse(record.history.at(-1)?.at ?? '');
    need(decidedAt <= now && now - decidedAt < maxApprovalAgeMs, 'approval-expired');
    need(product.admission.effectiveRights(record)[purpose as AdmissionPurpose] === 'granted', 'purpose-denied');
    return { granted: true, reason: 'admitted', epoch: this.#epoch, kind: record.subject.kind, subjectDigest: record.subject.digest, admissionId: record.id, decisionDigest: product.schemas.recordDigest(record) };
  }
}

/**
 * Says whether one evidence record has a valid current decision. This is a
 * status for reports and review tooling. Authority matrix rule R-12 lets a
 * local agent read generations and nothing else, so agents use KnowledgeReader.
 */
export class DecisionReader {
  readonly #gate: Gate;

  constructor(options: ReaderOptions) {
    this.#gate = new Gate(options);
  }

  get floor(): { epoch: number; time: number } {
    return this.#gate.floor;
  }

  check(r: SubjectRequest): AdmissionAnswer {
    return this.#gate.answer(() => {
      need(r !== null && typeof r === 'object' && HEX64.test(r.subjectDigest), 'malformed-request');
      this.#gate.supported(r.kind);
      const { snapshot, controls, now } = this.#gate.enter(r);
      const found = Object.entries(snapshot.records).filter(([id, d]) => d?.id === id && d.subject?.digest === r.subjectDigest && (r.kind === undefined || d.subject.kind === r.kind)).map(([, d]) => d);
      need(found.length > 0, 'not-admitted');
      // Two producers can submit the same record. A rejection or revocation of either one stands.
      const answers = found.filter((d) => d.state !== 'pending-review').map((d) => this.#gate.decision(d, controls, now, r.purpose, r.testedSha));
      need(answers.length > 0, 'not-approved');
      return answers[0]!;
    });
  }

  /** The same, for a record in hand: it must be what was decided on, valid, and really of that kind. */
  checkRecord(kind: string, record: unknown, r: Omit<SubjectRequest, 'kind' | 'subjectDigest'>): AdmissionAnswer {
    const { schemas } = this.#gate.o.product;
    try {
      this.#gate.supported(kind);
      need(!carriesUnsupported(record), 'disguised-subject');
      need(schemas.validate(kind, record).length === 0, 'malformed-request');
    } catch (error) {
      return this.#gate.refused(error);
    }
    return this.check({ ...r, kind, subjectDigest: schemas.recordDigest(record) });
  }
}

export type KnowledgeAnswer =
  | { readonly granted: true; readonly epoch: number; readonly generation: number; readonly testedSha: string; readonly evidence: readonly { readonly answer: Granted; readonly record: EvidenceRecord }[] }
  | Refused;

/**
 * The only way for an agent to use admitted knowledge. Every call goes through
 * the product's GenerationStore, which re-verifies signatures, decisions,
 * expiry and epoch, and then through the stricter checks of this repository.
 */
export class KnowledgeReader {
  readonly #gate: Gate;
  readonly #store: GenerationStore;

  constructor(root: string, options: ReaderOptions) {
    this.#gate = new Gate(options);
    const { product, repository, readAuthority, controls, clock, maxApprovalAgeMs } = options;
    this.#store = new product.generation.GenerationStore(root, { repository, readAuthority, controls, clock, maxApprovalAgeMs });
  }

  get floor(): { epoch: number; time: number } {
    return this.#gate.floor;
  }

  epoch(): number {
    return this.#gate.floor.epoch;
  }

  #product<T>(run: () => T): T {
    try {
      return run();
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code;
      if (typeof code !== 'string') throw error;
      const known: Record<string, Refusal> = { 'purpose-denied': 'purpose-denied', 'wrong-revision': 'wrong-revision', 'approval-expired': 'approval-expired', 'stale-epoch': 'epoch-rollback', 'clock-regressed': 'clock-regressed', 'wrong-repository': 'wrong-repository' };
      throw new RefusedError(known[code] ?? 'generation-refused', code);
    }
  }

  read(r: Omit<SubjectRequest, 'kind' | 'subjectDigest'>): KnowledgeAnswer {
    try {
      const { snapshot, controls, now } = this.#gate.enter(r);
      const active = this.#product(() => this.#store.read(r.purpose, r.testedSha));
      if (active === null) throw new RefusedError('no-generation');
      const evidence = active.generation.admissions.map((id, i) => {
        const record = active.evidence[i]!;
        // The product binds each record to its own decision, not to the revision of the generation.
        need(record.testedSha === r.testedSha, 'mixed-revision');
        need(!carriesUnsupported(record), 'disguised-subject');
        return { answer: this.#gate.decision(snapshot.records[id]!, controls, now, r.purpose, r.testedSha), record };
      });
      return deepFreeze({ granted: true, epoch: snapshot.epoch, generation: active.generation.number, testedSha: r.testedSha, evidence });
    } catch (error) {
      return this.#gate.refused(error);
    }
  }

  /** Whether the active generation holds this subject for this purpose, now. */
  check(r: SubjectRequest): AdmissionAnswer {
    return this.#gate.answer(() => {
      need(r !== null && typeof r === 'object' && HEX64.test(r.subjectDigest), 'malformed-request');
      this.#gate.supported(r.kind);
      const answer = this.read(r);
      if (!answer.granted) throw new RefusedError(answer.reason, answer.productCode);
      const hit = answer.evidence.find((e) => e.answer.subjectDigest === r.subjectDigest && (r.kind === undefined || e.answer.kind === r.kind));
      if (!hit) throw new RefusedError('not-admitted');
      return hit.answer;
    });
  }

  /** For the collector, not for an agent. The product verifies the package before it becomes active. */
  install(bundle: { readonly evidence: readonly unknown[] }): { readonly ok: true; readonly digest: string } | Refused {
    try {
      need(Array.isArray(bundle?.evidence) && !bundle.evidence.some((e) => carriesUnsupported(e)), 'disguised-subject');
      this.#gate.current();
      return { ok: true, digest: this.#product(() => this.#store.install(bundle)).digest };
    } catch (error) {
      return this.#gate.refused(error);
    }
  }

  /** Goes back to an earlier generation only if it is still authorized today. `null` turns knowledge off. */
  restore(digest: string | null): { readonly ok: true; readonly digest: string | null } | Refused {
    try {
      if (digest !== null) this.#gate.current();
      return { ok: true, digest: this.#product(() => this.#store.rollback(digest)) };
    } catch (error) {
      return this.#gate.refused(error);
    }
  }
}

interface CacheEntry<T> {
  /** Every admitted subject behind the value, including those behind its parents. */
  readonly sources: ReadonlyMap<string, string>;
  readonly parents: ReadonlySet<string>;
  readonly value: T;
}

/**
 * Results computed from admitted knowledge. A hit is never enough: every get
 * checks every source again, so a revoked source also ends each result built
 * on it, however many steps away.
 */
export class AdmittedCache<T> {
  readonly #reader: Pick<KnowledgeReader, 'read'>;
  readonly #entries = new Map<string, CacheEntry<T>>();

  constructor(reader: Pick<KnowledgeReader, 'read'>) {
    this.#reader = reader;
  }

  #key(r: Scope, key: string): string {
    return JSON.stringify([r.project, r.purpose, r.testedSha, key]);
  }

  /** Current decision digest of each requested subject, or a refusal. */
  #current(r: Scope, subjects: Iterable<string>): ReadonlyMap<string, string> | Refused {
    const answer = this.#reader.read(r);
    if (!answer.granted) return answer;
    const live = new Map(answer.evidence.map((e) => [e.answer.subjectDigest, e.answer.decisionDigest]));
    const out = new Map<string, string>();
    for (const s of subjects) {
      const decision = live.get(s);
      if (decision === undefined) return Object.freeze({ granted: false, reason: 'not-admitted', epoch: answer.epoch });
      out.set(s, decision);
    }
    return out;
  }

  put(r: Scope, key: string, value: T, subjects: readonly string[], parents: readonly string[] = []): { readonly ok: true } | Refused {
    const all = new Set(subjects);
    const from = parents.map((p) => this.#key(r, p));
    const id = this.#key(r, key);
    if (from.includes(id)) return Object.freeze({ granted: false, reason: 'malformed-request', epoch: 0 });
    for (const p of from) {
      const parent = this.#entries.get(p);
      if (!parent) return Object.freeze({ granted: false, reason: 'not-admitted', epoch: 0 });
      for (const s of parent.sources.keys()) all.add(s);
    }
    if (all.size === 0) return Object.freeze({ granted: false, reason: 'malformed-request', epoch: 0 });
    const current = this.#current(r, all);
    if (!(current instanceof Map)) return current as Refused;
    // A parent made under an earlier decision is stale, and so is anything made from it.
    for (const p of from) {
      const stale = [...this.#entries.get(p)!.sources].some(([s, decision]) => current.get(s) !== decision);
      if (!stale) continue;
      this.#drop(p);
      return Object.freeze({ granted: false, reason: 'not-admitted', epoch: 0 });
    }
    this.#drop(id);
    // Dropping the old value can take a parent with it, when the parent was made from this key.
    if (!from.every((p) => this.#entries.has(p))) return Object.freeze({ granted: false, reason: 'not-admitted', epoch: 0 });
    this.#entries.set(id, { sources: current, parents: new Set(from), value });
    return { ok: true };
  }

  /** Removes an entry and everything computed from it. */
  #drop(id: string): void {
    this.#entries.delete(id);
    for (const [child, e] of [...this.#entries]) if (e.parents.has(id)) this.#drop(child);
  }

  get(r: Scope, key: string): { readonly hit: true; readonly value: T } | { readonly hit: false; readonly reason: Refusal | 'miss' | 'decision-changed' } {
    const id = this.#key(r, key);
    const entry = this.#entries.get(id);
    if (!entry) return { hit: false, reason: 'miss' };
    const current = this.#current(r, entry.sources.keys());
    if (!(current instanceof Map)) {
      // Dropping an entry that a later caller could have used only costs a recomputation.
      this.#drop(id);
      return { hit: false, reason: (current as Refused).reason };
    }
    for (const [s, decision] of entry.sources) {
      if (current.get(s) !== decision) {
        this.#drop(id);
        return { hit: false, reason: 'decision-changed' };
      }
    }
    return { hit: true, value: entry.value };
  }

  get size(): number {
    return this.#entries.size;
  }
}
export type Scope = Omit<SubjectRequest, 'kind' | 'subjectDigest'>;
