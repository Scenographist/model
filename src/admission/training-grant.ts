// Permission for one training run. It is another document than the grant for a
// runtime, so neither can stand for the other. The request is the one that
// `scenographist_ml.ranker.grant` makes: what would be trained, on what, by
// which code. The product denies training in every contract it has, so today
// nothing can be permitted: see docs/native-admission.md.
import type { Clock } from '../core/clock.ts';
import { digestJson, GIT_SHA } from '../core/digest.ts';
import { canonicalJson, validate } from '../core/json-schema.ts';
import { PRODUCT_SHA } from '../product/pin.ts';
import { closed, count, type Denial, type EpochFloor, type GrantAuthority, isGenuine, isStopped, isSyntheticAuthority, memoryFloor, name, samePerson, sha, standingDenials } from './native-grant.ts';

export const TRAINING_GRANT_SCHEMA = 'sceno.model.training-grant/v1';
export const SIGNED_TRAINING_GRANT_SCHEMA = 'sceno.model.signed-training-grant/v1';
export const TRAINING_REQUEST_SCHEMA = 'sceno.model.training-request/v1';

export interface TrainingRequest {
  readonly schema: typeof TRAINING_REQUEST_SCHEMA;
  /** Holds the limits on steps and time as well. */
  readonly recipeSha256: string;
  readonly manifestSha256: string;
  readonly codeRevision: string;
  readonly codeSha256: string;
  /** The paused run to go on from. */
  readonly resumeSha256: string | null;
  readonly purpose: 'training';
}
export interface TrainingGrant {
  readonly schema: typeof TRAINING_GRANT_SCHEMA;
  readonly subject: 'training-run';
  readonly productSha: string;
  readonly request: TrainingRequest;
  /** Who read the terms of the data, and that they allow training. Being allowed to look something up is another right. */
  readonly data: { readonly termsDigest: string; readonly reviewedBy: string; readonly permits: readonly ('training' | 'retrieval' | 'evaluation')[] };
  readonly scope: { readonly tenant: string; readonly project: string };
  readonly machine: { readonly fingerprint: string; readonly device: string };
  readonly runs: number;
  readonly egress: 'none';
  readonly requestedBy: string;
  readonly approvedBy: string;
  readonly epoch: number;
  readonly notBefore: number;
  readonly expiresAt: number;
}
export interface SignedTrainingGrant { readonly schema: typeof SIGNED_TRAINING_GRANT_SCHEMA; readonly keyId: string; readonly grant: TrainingGrant; readonly signature: string }

const REQUEST = closed({ schema: { const: TRAINING_REQUEST_SCHEMA }, recipeSha256: sha, manifestSha256: sha, codeRevision: { type: 'string', pattern: GIT_SHA.source }, codeSha256: sha, resumeSha256: { oneOf: [{ type: 'null' }, sha] }, purpose: { const: 'training' } });
const SIGNED = closed({
  schema: { const: SIGNED_TRAINING_GRANT_SCHEMA }, keyId: sha, signature: { type: 'string', pattern: '^[A-Za-z0-9+/]{86}==$' },
  grant: closed({
    schema: { const: TRAINING_GRANT_SCHEMA }, subject: { const: 'training-run' }, productSha: { type: 'string', pattern: GIT_SHA.source }, request: REQUEST,
    data: closed({ termsDigest: sha, reviewedBy: name, permits: { type: 'array', maxItems: 3, uniqueItems: true, items: { enum: ['training', 'retrieval', 'evaluation'] } } }),
    scope: closed({ tenant: name, project: name }), machine: closed({ fingerprint: sha, device: { type: 'string', pattern: '^(?:cpu|metal|cuda:[0-9]{1,2})$' } }),
    runs: count(100), egress: { const: 'none' }, requestedBy: name, approvedBy: name,
    epoch: { type: 'integer', minimum: 1 }, notBefore: { type: 'integer', minimum: 0 }, expiresAt: { type: 'integer', minimum: 0 },
  }),
});

export const readTrainingRequest = (value: unknown): TrainingRequest | null => { try { return validate(REQUEST, value).valid ? structuredClone(value) as TrainingRequest : null; } catch { return null; } };
export const trainingMessage = (grant: TrainingGrant): Buffer => Buffer.from(`${TRAINING_GRANT_SCHEMA}\n${canonicalJson(grant)}`, 'utf8');

/** What a person found about the authority. The product would have to be able to approve training first. */
export interface ReviewedTrainingAuthority { readonly productSha: string; readonly keyIds: readonly string[] }
/** There is none. It takes a reviewed change of this line. */
export const REVIEWED_TRAINING_AUTHORITY: ReviewedTrainingAuthority | null = null;

export interface TrainingContext {
  /** Null when there is none, as today. */
  readonly authority: GrantAuthority | null;
  readonly scope: TrainingGrant['scope'];
  readonly machine: TrainingGrant['machine'];
  readonly clock: Clock;
  readonly floor?: EpochFloor;
}

/** Runs begun under each grant in this process. */
const begun = new Map<string, number>();

/**
 * Every reason why this run may not start, or go on, now. `reviewed` is a
 * parameter so that tests can show what a review would open; `trainingPermit`
 * always passes the constant.
 */
export function trainingDenials(signed: unknown, request: TrainingRequest, { authority, scope, machine, clock, floor = memoryFloor() }: TrainingContext, reviewed: ReviewedTrainingAuthority | null): Denial[] {
  const out: Denial[] = [], deny = (code: string, reason: string): void => { out.push({ code, reason }); };
  if (!authority) return [{ code: 'AUTHORITY_UNREVIEWED', reason: 'no authority can permit training: the product denies it in every contract' }];
  if (isStopped(authority)) deny('KILL_SWITCH', 'the kill switch is on, or cannot be read');
  // No test may train either: unlike a fixture that answers, a trained weight stays.
  if (isSyntheticAuthority(authority)) deny('TRAINING_DISABLED', 'a test authority cannot permit training');
  else if (reviewed === null) deny('AUTHORITY_UNREVIEWED', 'no authority for training was reviewed for use here');
  else {
    if (reviewed.productSha !== PRODUCT_SHA) deny('ADMISSION_STALE', 'the authority was reviewed at another product commit');
    if ([...authority.keys.keys()].some((k) => !reviewed.keyIds.includes(k))) deny('AUTHORITY_UNREVIEWED', 'the authority holds a key that was not reviewed');
  }
  let copy: SignedTrainingGrant | null = null;
  try { if (validate(SIGNED, signed).valid) copy = structuredClone(signed) as SignedTrainingGrant; } catch { /* not plain data */ }
  if (!copy) return [...out, { code: signed === null || signed === undefined ? 'ADMISSION_MISSING' : 'ADMISSION_INVALID', reason: 'there is no closed signed-training-grant/v1 document' }];
  const { grant: g, keyId, signature } = copy, digest = digestJson(g);
  if (!isGenuine(authority, keyId, trainingMessage(g), signature)) return [...out, { code: 'SIGNATURE_INVALID', reason: 'the authority did not sign this grant' }];
  if (g.productSha !== PRODUCT_SHA) deny('ADMISSION_STALE', 'the grant was made for another product commit');
  if (canonicalJson(g.request) !== canonicalJson(request)) deny('ADMISSION_MISMATCH', 'the grant is for another recipe, data set, code or paused run');
  if (g.scope.tenant !== scope.tenant || g.scope.project !== scope.project) deny('SCOPE_MISMATCH', 'the grant is for another project');
  if (g.machine.fingerprint !== machine.fingerprint || g.machine.device !== machine.device) deny('MACHINE_MISMATCH', 'the grant is for other hardware');
  if (!g.data.permits.includes('training')) deny('LICENSE_REFUSED', 'the terms of the data do not permit training');
  if ([g.approvedBy, g.data.reviewedBy].some((p) => samePerson(p, g.requestedBy))) deny('SELF_APPROVAL', 'whoever asked cannot approve or review');
  out.push(...standingDenials(authority, floor, g, digest, clock.now()));
  return out;
}

export interface TrainingPermit { readonly reference: string; readonly request: TrainingRequest }
export type TrainingAnswer = { readonly permit: TrainingPermit; readonly denials: readonly [] } | { readonly permit: null; readonly denials: readonly Denial[] };

/** `begin` takes one run from the grant. Before the weights are written the same question is asked again without it. */
export function decideTraining(signed: unknown, request: TrainingRequest, context: TrainingContext, reviewed: ReviewedTrainingAuthority | null, step: 'begin' | 'keep'): TrainingAnswer {
  // One copy for the check and for the use.
  let own: unknown = null;
  try { own = structuredClone(signed); } catch { own = {}; }
  const denials = trainingDenials(own, request, context, reviewed);
  if (denials.length) return { permit: null, denials };
  const { grant } = own as SignedTrainingGrant, reference = digestJson(grant), used = begun.get(reference) ?? 0;
  if (step === 'begin') {
    if (used >= grant.runs) return { permit: null, denials: [{ code: 'BUDGET_EXHAUSTED', reason: `all ${grant.runs} runs of this grant were begun` }] };
    begun.set(reference, used + 1);
  }
  return { permit: { reference, request: structuredClone(request) }, denials: [] };
}
export const trainingPermit = (signed: unknown, request: TrainingRequest, context: TrainingContext, step: 'begin' | 'keep'): TrainingAnswer => decideTraining(signed, request, context, REVIEWED_TRAINING_AUTHORITY, step);
