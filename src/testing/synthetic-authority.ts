// An issuer of grants for tests. Its key is new in every process, and what it
// signs can only ever start a fixture.
import { generateKeyPairSync, sign } from 'node:crypto';
import { digestJson, sha256 } from '../core/digest.ts';
import { FIXTURE_EPOCH } from '../core/clock.ts';
import { type ArtifactFile, filesDigest, type GrantAuthority, grantMessage, keyIdOf, NATIVE_GRANT_SCHEMA, type NativeGrant, registerSyntheticAuthority, SIGNED_GRANT_SCHEMA, type SignedGrant } from '../admission/native-grant.ts';
import { PRODUCT_ADMISSION_SCHEMA, type ProductAdmission, productDevice, productEndpoint } from '../admission/product-admission.ts';
import { PRODUCT_REPOSITORY, PRODUCT_SHA } from '../product/pin.ts';
import { type RuntimeProfile, sealProfile } from '../runtime/profile.ts';

export const SCOPE = Object.freeze({ tenant: 'synthetic-tenant', project: 'synthetic-project' });
export const MACHINE = Object.freeze({ fingerprint: sha256('synthetic machine'), device: 'cpu' });
/** The same made-up machine by the product's rule. */
export const PRODUCT_MACHINE = sha256('the machine by the rule of the product');

export interface SyntheticAuthority extends GrantAuthority {
  readonly keyId: string;
  issue(grant: NativeGrant): SignedGrant;
  /** Signs and approves a document of another kind. The bytes say of which. */
  attest<T extends object>(document: T, bytes: Buffer): { readonly keyId: string; readonly document: T; readonly signature: string };
  /** The owner's word on any other document, by its digest. */
  approve(digest: string): void;
  /** Takes back every grant issued so far. */
  revoke(): void;
  withdraw(document: object): void;
  /** The same by its digest. */
  disown(digest: string): void;
  stop(on: boolean): void;
}

/** `registered: false` gives one that nobody vouched for, to test that it is refused. */
export function syntheticAuthority({ registered = true, epoch: first = 1 }: { registered?: boolean; epoch?: number } = {}): SyntheticAuthority {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const keyId = keyIdOf(publicKey);
  const approvals = new Set<string>();
  let epoch = first, stopped = false;
  const authority: SyntheticAuthority = {
    keyId, keys: new Map([[keyId, publicKey]]), epoch: () => epoch, approved: (d) => approvals.has(d), stopped: () => stopped,
    issue(grant) {
      approvals.add(digestJson(grant));
      return { schema: SIGNED_GRANT_SCHEMA, keyId, grant, signature: sign(null, grantMessage(grant), privateKey).toString('base64') };
    },
    attest(document, bytes) {
      approvals.add(digestJson(document));
      return { keyId, document, signature: sign(null, bytes, privateKey).toString('base64') };
    },
    approve: (digest) => { approvals.add(digest); },
    revoke: () => { epoch++; },
    withdraw: (document) => { approvals.delete(digestJson(document)); },
    disown: (digest) => { approvals.delete(digest); },
    stop: (on) => { stopped = on; },
  };
  return registered ? registerSyntheticAuthority(authority) : authority;
}

/** A complete grant for a profile. For a real format it needs the files; it still cannot start one. */
export function nativeGrant(given: RuntimeProfile, overrides: Partial<NativeGrant> = {}, files: readonly ArtifactFile[] = []): NativeGrant {
  const { profile, digest } = sealProfile(given);
  const { identity, runtime, limits, memory, format } = profile;
  const config = files.filter((f) => f.role === 'config');
  return {
    schema: NATIVE_GRANT_SCHEMA, subject: 'model-runtime', productSha: PRODUCT_SHA, productAdmissionDigest: format === 'fixture' ? null : sha256('synthetic product admission'), profileDigest: digest,
    model: {
      id: identity.modelId, revision: 'a'.repeat(40), format, quantization: identity.quantization, weightsDigest: identity.modelDigest,
      configDigest: config.length ? filesDigest(config) : sha256('synthetic config'), tokenizerDigest: identity.tokenizerDigest, chatTemplateDigest: identity.chatTemplateDigest, files,
    },
    lineage: { kind: 'original' },
    runtime: { ...runtime, launchDigest: profile.backendDigest ?? sha256('synthetic launch') },
    license: { spdx: 'Apache-2.0', textDigest: sha256('synthetic licence'), reviewedBy: 'reviewer', permits: ['evaluation'] },
    purpose: 'evaluation', scope: SCOPE, machine: MACHINE,
    budgets: { memoryBytes: memory.limitBytes, contextTokens: identity.contextTokens, outputTokens: limits.maxOutputTokens, wallMs: limits.maxWallMs, requests: 100 },
    tools: [], egress: 'none', requestedBy: 'agent', approvedBy: 'owner', epoch: 1, notBefore: FIXTURE_EPOCH, expiresAt: FIXTURE_EPOCH + 86_400_000,
    ...overrides,
  };
}

/** The product's document that fits a grant made here. A made-up one, about nothing real. */
export function productAdmission(profile: RuntimeProfile, g: NativeGrant, overrides: Partial<ProductAdmission> = {}): ProductAdmission {
  return {
    schema: PRODUCT_ADMISSION_SCHEMA, repository: PRODUCT_REPOSITORY, model: { id: g.model.id, sha256: g.model.weightsDigest },
    license: { spdx: g.license.spdx, textSha256: g.license.textDigest, reviewedBy: g.license.reviewedBy },
    runtime: { name: g.runtime.name, version: g.runtime.version, sha256: g.runtime.buildDigest, libraries: {}, endpoint: productEndpoint(profile.endpoint) ?? 'unix:/none' },
    machine: { fingerprint: PRODUCT_MACHINE, device: productDevice(g.machine.device) ?? 'cpu', context: g.budgets.contextTokens },
    purpose: 'qualification', requestedBy: g.requestedBy, approver: g.approvedBy, approvedAt: new Date(g.notBefore).toISOString(), expiresAt: new Date(g.expiresAt).toISOString(), ...overrides,
  };
}
