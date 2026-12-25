// Approvals come from people, through a signature that this process can check
// and cannot make. Nothing a tool call contains can become one.
import type { KeyObject } from 'node:crypto';
import { canonicalJson } from '../../../core/json-schema.ts';
import { Refusal } from '../../../core/refusal.ts';
import type { Risk } from '../../architecture/catalog/index.ts';
import { exactFields, instant, type Environment, type ResourceKind, type Role } from '../profile/index.ts';
import { signDocument, TrustStore, type SignedDocument } from '../profile/index.ts';

export const REQUEST_SCHEMA = 'sceno.cloudflare.approval-request/v1';
export const APPROVAL_SCHEMA = 'sceno.cloudflare.approval/v1';

export interface Cost { readonly currency: string; readonly amount: string }

/** Everything one approval stands for. A different value in any field is a different thing, which nobody approved. */
export interface ApprovalBinding {
  readonly sessionRef: string;
  readonly subject: string;
  readonly role: Role;
  readonly project: string;
  readonly environment: Environment;
  readonly operation: string;
  /** Digest of the registered operation, so a changed operation needs a new approval. */
  readonly operationDigest: string;
  readonly target: { readonly ref: string; readonly kind: ResourceKind; readonly alias: string };
  readonly risk: Risk;
  /** Null for a sensitive read, which changes nothing. */
  readonly plan: {
    readonly ref: string; readonly digest: string; readonly action: string; readonly beforeDigest: string; readonly afterDigest: string; readonly artifactDigest: string | null;
    readonly preconditions: readonly string[]; readonly rollbackRef: string; readonly expiry: string; readonly costCap: Cost;
  } | null;
  readonly recoveryEvidenceRef: string | null;
  readonly policyRevision: string;
  readonly profileVersion: number;
  readonly epoch: string;
}

/** What an approver is shown and signs, whole. */
export interface ApprovalRequest extends ApprovalBinding {
  readonly schema: typeof REQUEST_SCHEMA;
  readonly nonce: string;
  readonly approvalsNeeded: 1 | 2;
  readonly issuedAt: string;
  readonly expiresAt: string;
}

/** `confirm` is the second, independent decision that class X needs. */
export type ApproverDecision = 'approve' | 'confirm' | 'reject';
export interface ApprovalDocument { readonly schema: typeof APPROVAL_SCHEMA; readonly request: ApprovalRequest; readonly approver: string; readonly decision: ApproverDecision; readonly decidedAt: string }

/** What the verifier vouches for: this person said this about exactly this request. */
export interface VerifiedApproval { readonly approver: string; readonly decision: ApproverDecision; readonly requestText: string; readonly nonce: string; readonly decidedAt: number }
/** A separate, trusted component. Throws a Refusal for anything it does not vouch for. */
export interface ApprovalVerifier { verify(document: unknown): VerifiedApproval }

export interface ApproverKey { readonly keyId: string; readonly approver: string; readonly publicKey: KeyObject }

export const signApproval = (keyId: string, privateKey: KeyObject, body: ApprovalDocument): SignedDocument => signDocument('approver', keyId, privateKey, body);

export class SignedApprovalVerifier implements ApprovalVerifier {
  readonly #trust: TrustStore;
  constructor(keys: readonly ApproverKey[]) {
    if (keys.some((k) => !/^person:[a-z0-9]+(-[a-z0-9]+)*$/.test(k.approver))) throw new TypeError('an approver must be a person');
    this.#trust = new TrustStore(keys.map((k) => ({ keyId: k.keyId, role: 'approver', issuer: k.approver, publicKey: k.publicKey })));
  }
  verify(document: unknown): VerifiedApproval {
    const { body, issuer } = this.#trust.open('approver', document);
    const b = exactFields(body, ['schema', 'request', 'approver', 'decision', 'decidedAt']);
    const request = b?.request as { nonce?: unknown } | null | undefined;
    const decidedAt = typeof b?.decidedAt === 'string' ? instant(b.decidedAt) : Number.NaN;
    if (!b || b.schema !== APPROVAL_SCHEMA || typeof request?.nonce !== 'string' || Number.isNaN(decidedAt) || (b.decision !== 'approve' && b.decision !== 'confirm' && b.decision !== 'reject')) throw new Refusal('APPROVAL_INVALID', 'the approval breaks its contract');
    // The key decides who approved. The name in the document must agree with it.
    if (b.approver !== issuer) throw new Refusal('APPROVAL_INVALID', 'the approver is not the owner of the key');
    return { approver: issuer, decision: b.decision, requestText: canonicalJson(request), nonce: request.nonce, decidedAt };
  }
}
