// What has to be decided, by whom, and who checks it, before a real checkpoint
// may run for the first time. The live answer is BLOCKED: nothing in this
// repository can turn it into anything else.
import { digestJson, GIT_SHA, HEX64 } from '../../core/digest.ts';
import { validate } from '../../core/json-schema.ts';
import { PRODUCT_SHA } from '../../product/pin.ts';
import { activationDenials } from '../../runtime/activation.ts';
import type { Backend } from '../../runtime/backend.ts';
import type { RuntimeProfile } from '../../runtime/profile.ts';

export interface PreflightItem {
  readonly id: string;
  /** `contract`: software has to change first. `approval`: a person has to decide. */
  readonly kind: 'contract' | 'approval';
  readonly needs: string;
  readonly decidedBy: string;
  /** Never the one who decides or who produced the evidence. */
  readonly verifiedBy: string;
  readonly rollback: { readonly action: string; readonly evidence: string };
  readonly upstream: string;
}

const item = (id: string, kind: PreflightItem['kind'], needs: string, decidedBy: string, verifiedBy: string, action: string, evidence: string, upstream: string): PreflightItem =>
  Object.freeze({ id, kind, needs, decidedBy, verifiedBy, rollback: Object.freeze({ action, evidence }), upstream });

export const PREFLIGHT: readonly PreflightItem[] = Object.freeze([
  item('contract-subject', 'contract', 'A product admission contract that can name a checkpoint and a runtime binary', 'product owner', 'product contract reviewer', 'Move the product pin back', 'The previous pin, with its conformance result', 'product #615'),
  item('contract-real-run', 'contract', 'A product runner that accepts a real, admitted run', 'product owner', 'product contract reviewer', 'Move the product pin back', 'The previous pin, with its conformance result', 'product #614'),
  item('contract-activation', 'contract', 'A reviewed change that lets the gateway use a real backend', 'model repository owner', 'reviewer who did not write the change', 'Revert the change', 'The denial tests passing again', 'model #11'),
  item('contract-signatures', 'contract', 'Reviewed keys of the owner, so that a signed grant can count; the check itself exists', 'security owner', 'reviewer who holds no signing key', 'Revoke the key and raise the epoch', 'An old approval being refused', 'model #6, product #615'),
  item('rights', 'approval', 'Written permission to use this checkpoint and this exact conversion for this purpose', 'rights owner', 'reviewer who read both license texts', 'Withdraw the permission and raise the epoch', 'A refused load under the new epoch', 'product #613'),
  item('retrieval', 'approval', 'Permission for each source the model may be shown', 'rights owner', 'reviewer of the source manifest', 'Remove the source and rebuild the manifest', 'A manifest digest without the source', 'product #613'),
  item('model-installation', 'approval', 'Permission to place these exact files on this one machine', 'owner', 'person who computes the digests and did not fetch the files', 'Uninstall and empty the caches', 'A completed uninstall journal', 'product #614'),
  item('hardware-use', 'approval', 'Permission to use this machine, with its memory measured', 'machine owner', 'person who measured the memory', 'Stop the runtime', 'The memory reading after the stop', 'model #13'),
  item('inference', 'approval', 'Permission for one run, one request at a time, with the network denied', 'owner', 'operator who did not grant it', 'Let the permission expire or raise the epoch', 'A refused request afterwards', 'product #614'),
  item('benchmark', 'approval', 'Permission to measure and to record the results', 'owner', 'scorer who did not run the model', 'Withdraw the receipts', 'A revocation entry for each receipt', 'product #609'),
  item('retention', 'approval', 'How long prompts, outputs, caches and records are kept', 'privacy owner', 'person who checks that nothing is left', 'Purge at once', 'A purge record that counts zero', 'product #613'),
]);

export const APPROVAL_ITEMS: readonly PreflightItem[] = PREFLIGHT.filter((i) => i.kind === 'approval');

/** Everything an approval must be about. A change to any of it needs new approvals. */
export interface Scope {
  readonly profileDigest: string;
  readonly productSha: string;
  readonly registryDigest: string;
  readonly suiteDigest: string;
  /** Raised by every key rotation and revocation. */
  readonly epoch: number;
}

export const APPROVAL_SCHEMA = 'sceno.model.rehearsal-approval/v1';

/** A stand-in for a signed approval. The only kind this repository can read, and never a real one. */
export interface RehearsalApproval extends Scope {
  readonly schema: typeof APPROVAL_SCHEMA;
  readonly origin: 'synthetic';
  readonly item: string;
  readonly decidedBy: string;
  readonly producedBy: string;
  readonly verifiedBy: string;
  readonly notBefore: number;
  readonly expiresAt: number;
  readonly evidenceDigest: string;
  readonly rollbackDigest: string;
}

const sha = { type: 'string', pattern: HEX64.source };
const name = { type: 'string', pattern: '^[a-z0-9]+(?:[ -][a-z0-9]+)*$', maxLength: 64 };
const count = (minimum: number) => ({ type: 'integer', minimum });
const properties = {
  schema: { const: APPROVAL_SCHEMA }, origin: { const: 'synthetic' }, item: { enum: APPROVAL_ITEMS.map((i) => i.id) }, decidedBy: name, producedBy: name, verifiedBy: name,
  notBefore: count(0), expiresAt: count(0), evidenceDigest: sha, rollbackDigest: sha,
  profileDigest: sha, productSha: { type: 'string', pattern: GIT_SHA.source }, registryDigest: sha, suiteDigest: sha, epoch: count(1),
};
const APPROVAL_JSON_SCHEMA = { type: 'object', additionalProperties: false, required: Object.keys(properties), properties };

export interface ItemResult extends PreflightItem {
  readonly satisfied: boolean;
  readonly code: string;
  /** Who really checked it and with what, when a readable approval was given. */
  readonly approval: { readonly decidedBy: string; readonly verifiedBy: string; readonly evidenceDigest: string; readonly rollbackDigest: string } | null;
}

const result = (i: PreflightItem, code: string, approval: ItemResult['approval'] = null): ItemResult => ({ ...i, satisfied: code === 'OK', code, approval });

function approvalCode(id: string, given: unknown, scope: Scope, now: number): string {
  if (given === undefined || given === null) return 'MISSING';
  if (!validate(APPROVAL_JSON_SCHEMA, given).valid) return 'INVALID';
  const a = given as RehearsalApproval;
  if (a.item !== id) return 'WRONG_ITEM';
  if (new Set([a.decidedBy, a.producedBy, a.verifiedBy]).size !== 3) return 'NOT_INDEPENDENT';
  if (a.epoch !== scope.epoch) return 'STALE_KEY';
  if (a.registryDigest !== scope.registryDigest) return 'STALE_REGISTRY';
  if (a.productSha !== scope.productSha || a.profileDigest !== scope.profileDigest || a.suiteDigest !== scope.suiteDigest) return 'WRONG_SCOPE';
  if (now < a.notBefore || now >= a.expiresAt) return 'EXPIRED';
  return 'OK';
}

/** The approvals a rehearsal pretends to have. Contract items are not its business. */
export const rehearsalPreflight = (approvals: Readonly<Record<string, unknown>>, scope: Scope, now: number): ItemResult[] =>
  APPROVAL_ITEMS.map((i) => {
    const given = Object.hasOwn(approvals, i.id) ? approvals[i.id] : undefined;
    const code = approvalCode(i.id, given, scope, now);
    if (code === 'MISSING' || code === 'INVALID') return result(i, code);
    const { decidedBy, verifiedBy, evidenceDigest, rollbackDigest } = given as RehearsalApproval;
    return result(i, code, { decidedBy, verifiedBy, evidenceDigest, rollbackDigest });
  });

/** The pin at which the product source was read and found to admit and run fixtures only. */
export const CONTRACTS_READ_AT = '0c3769060f444938eb1e9a7a3e7d8a85b444665f';

export interface LiveResult {
  readonly status: 'BLOCKED';
  readonly eligible: false;
  readonly productSha: string;
  readonly missing: readonly string[];
  readonly items: readonly ItemResult[];
  readonly digest: string;
}

/**
 * The real preflight. `subjectKinds` is what the pinned admission schema lists,
 * or null when no product repository was given. Approvals may be passed in, and
 * none can count: these are not signed. A signed native grant can be checked
 * (src/admission/native-grant.ts), but no key for one was reviewed.
 */
export function livePreflight(profile: RuntimeProfile, backend: Backend, subjectKinds: readonly string[] | null, approvals: Readonly<Record<string, unknown>> = {}): LiveResult {
  const readHere = PRODUCT_SHA === CONTRACTS_READ_AT;
  const denials = activationDenials({ profile, profileDigest: digestJson(profile), backend, grant: null, epoch: 1, now: 0, deviceBytes: null }).map((d) => d.code);
  const denied = denials.includes('REAL_MODEL_DISABLED') && denials.includes('LIVE_BACKEND_DISABLED');
  const codes: Record<string, string> = {
    // A kind with a promising name is a reason to read the contract again, not a permission.
    'contract-subject': subjectKinds?.some((k) => /checkpoint|model|runtime/i.test(k)) || !readHere ? 'READ_CONTRACT_AGAIN' : 'UNSUPPORTED_BY_PRODUCT',
    'contract-real-run': readHere ? 'UNSUPPORTED_BY_PRODUCT' : 'READ_CONTRACT_AGAIN',
    'contract-activation': denied ? 'DISABLED_HERE' : 'READ_CONTRACT_AGAIN',
    'contract-signatures': 'NO_REVIEWED_KEY',
  };
  const items = PREFLIGHT.map((i) => result(i, codes[i.id] ?? (Object.hasOwn(approvals, i.id) ? 'UNVERIFIABLE' : 'MISSING')));
  const body = { status: 'BLOCKED', eligible: false, productSha: PRODUCT_SHA, missing: items.filter((i) => !i.satisfied).map((i) => i.id), items } as const;
  return { ...body, digest: digestJson(body) };
}
