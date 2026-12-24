import type { KeyObject } from 'node:crypto';
import type { ProductModules } from '../policy/index.ts';

/** What admission/v1 can admit at the pin. Taken from the product at load time and compared with this list. */
export const SUBJECT_KINDS = ['test-events', 'browser-receipt', 'manifest', 'domain-receipt', 'repair'] as const;
export type SubjectKind = (typeof SUBJECT_KINDS)[number];
export const ADMISSION_PURPOSES = ['retrieval', 'evaluation', 'repair-guidance', 'training'] as const;
export type AdmissionPurpose = (typeof ADMISSION_PURPOSES)[number];
export type Rights = Readonly<Record<AdmissionPurpose, 'granted' | 'denied'>>;

/** Subjects this repository will want later. Admission/v1 has no kind for them, so every use is refused. */
export const UNSUPPORTED_KINDS = ['research-claim', 'dataset-split', 'checkpoint', 'conversion-lineage', 'runtime-binary', 'tokenizer'] as const;
export type UnsupportedKind = (typeof UNSUPPORTED_KINDS)[number];

export interface PublicKeyEntry {
  readonly keyId: string;
  readonly identity: string;
  readonly algorithm: 'Ed25519';
  readonly publicKey: string;
  readonly status: 'active' | 'revoked';
}
export interface Actor {
  readonly role: string;
  readonly principal: string;
}
export interface AdmissionRecord {
  readonly schema: string;
  readonly id: string;
  readonly repository: string;
  readonly testedSha: string;
  readonly subject: { readonly kind: SubjectKind; readonly digest: string };
  readonly producer: Actor;
  readonly reviewer: Actor | null;
  readonly state: 'pending-review' | 'approved' | 'rejected' | 'revoked';
  readonly rights: Rights;
  readonly history: readonly { readonly at: string; readonly to: string; readonly by: Actor }[];
}
export interface AuthoritySnapshot {
  readonly epoch: number;
  readonly records: Readonly<Record<string, AdmissionRecord>>;
}
export interface EvidenceRecord {
  readonly schema: string;
  readonly repository: string;
  readonly testedSha: string;
  readonly [key: string]: unknown;
}
export interface Generation {
  readonly number: number;
  readonly repository: string;
  readonly testedSha: string;
  readonly admissions: readonly string[];
  readonly rights: Rights;
  readonly revocationEpoch: number;
  readonly [key: string]: unknown;
}
export interface GenerationBundle {
  readonly generation: Generation;
  readonly manifest: { readonly entries: readonly { readonly admissionId: string; readonly expiresAt: string }[] };
  readonly evidence: readonly EvidenceRecord[];
}
export interface Controls {
  readonly publicKeys: readonly PublicKeyEntry[];
  /** Anything but `false` is engaged. */
  readonly killSwitchEngaged: unknown;
}
export interface GenerationStore {
  install(bundle: unknown): { readonly digest: string; readonly duplicate: boolean };
  rollback(digest: string | null): string | null;
  read(purpose: string, testedSha: string): { readonly generation: Generation; readonly evidence: readonly EvidenceRecord[] } | null;
}
export interface GenerationStoreOptions {
  readonly repository: string;
  readonly readAuthority: () => AuthoritySnapshot;
  readonly controls: () => Controls;
  readonly clock: () => number;
  readonly maxApprovalAgeMs: number;
}
export interface DecideOptions {
  readonly decision: 'approved' | 'rejected';
  readonly reviewer: Actor;
  readonly rights?: Rights;
  readonly at: string;
  readonly keyId: string;
  readonly privateKey: KeyObject;
  readonly publicKeys: readonly PublicKeyEntry[];
  readonly killSwitchEngaged: boolean;
}

/** The product exports this repository uses. Nothing here is a second implementation. */
export interface ProductAuthority {
  readonly admission: {
    readonly PURPOSES: readonly string[];
    verifyAdmission(doc: unknown, publicKeys: readonly PublicKeyEntry[]): { readonly ok: true } | { readonly ok: false; readonly code: string };
    requestReview(input: { repository: string; testedSha: string; subject: { kind: string; digest: string }; producer: Actor; at: string }): AdmissionRecord;
    decide(pending: AdmissionRecord, options: DecideOptions): AdmissionRecord;
    effectiveRights(doc: AdmissionRecord): Rights;
  };
  readonly authority: { readonly EVIDENCE_KINDS: readonly string[]; encodePublicKey(key: KeyObject): string };
  readonly generation: {
    readonly GenerationStore: new (root: string, options: GenerationStoreOptions) => GenerationStore;
  };
  readonly schemas: { validate(kind: string, doc: unknown): readonly { readonly code: string; readonly path: string }[]; recordDigest(doc: unknown): string };
}

/** Loads the product authority from the pin and stops if its closed lists are not the ones this repository was reviewed against. */
export async function loadProductAuthority(product: ProductModules): Promise<ProductAuthority> {
  const at = (name: string): string => `scripts/intelligence/${name}.mjs`;
  const loaded: ProductAuthority = {
    admission: await product.load(at('admission')),
    authority: await product.load(at('authority')),
    generation: await product.load(at('generation-sync')),
    schemas: await product.load(at('schemas')),
  };
  if (loaded.authority.EVIDENCE_KINDS.join() !== SUBJECT_KINDS.join() || loaded.admission.PURPOSES.join() !== ADMISSION_PURPOSES.join()) throw new Error('product admission contract changed: review it before use');
  return loaded;
}
