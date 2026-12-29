// Who may load what. At the current product pin the answer for a real model is
// always no: the pin has no model admission, and nobody has reviewed the one on
// the product's main for use here. No option, flag, key or grant changes that.
// It takes a reviewed change to REVIEWED_AUTHORITY in this file.
import { type MachineNames, ownMachine } from './supervisor/capability.ts';
import { readProductAdmission } from '../admission/product-admission.ts';
import { GIT_SHA, HEX64 } from '../core/digest.ts';
import { validate } from '../core/json-schema.ts';
import { PRODUCT_SHA } from '../product/pin.ts';
import { type Denial, isSyntheticAuthority, NativeAdmission, type NativePurpose } from '../admission/native-grant.ts';
import { isNativeBackend, isSyntheticBackend, type Backend } from './backend.ts';
import type { RuntimeProfile } from './profile.ts';

export const FIXTURE_GRANT_SCHEMA = 'sceno.model.fixture-grant/v1';

/** Permission to exercise one synthetic profile. It says nothing about any real model. */
export interface FixtureGrant {
  readonly schema: typeof FIXTURE_GRANT_SCHEMA;
  readonly profileDigest: string;
  readonly productSha: string;
  /** Must equal the current revocation epoch: any revocation retires every older grant. */
  readonly epoch: number;
  readonly notBefore: number;
  readonly expiresAt: number;
}

const GRANT_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['schema', 'profileDigest', 'productSha', 'epoch', 'notBefore', 'expiresAt'],
  properties: {
    schema: { const: FIXTURE_GRANT_SCHEMA },
    profileDigest: { type: 'string', pattern: HEX64.source },
    productSha: { type: 'string', pattern: GIT_SHA.source },
    epoch: { type: 'integer', minimum: 1 },
    notBefore: { type: 'integer', minimum: 0 },
    expiresAt: { type: 'integer', minimum: 0 },
  },
};

export interface ActivationInput {
  readonly profile: RuntimeProfile;
  readonly profileDigest: string;
  readonly backend: Backend;
  readonly grant: unknown;
  readonly epoch: number;
  readonly now: number;
  /** Bytes a model could use on the target device, or null when nobody measured it. */
  readonly deviceBytes: number | null;
}

export type { Denial };

export interface ReviewedAuthority {
  readonly productSha: string;
  /** Key ids the review found to be the product's own. */
  readonly keyIds: readonly string[];
  /** Purposes the product can approve, by its own name for them. */
  readonly purposes: Readonly<Partial<Record<NativePurpose, string>>>;
}

/**
 * The product authority that a person reviewed for real models. There is none.
 * When there is one, `purposes` can hold only what the product offers: on its
 * main branch that is `qualification`, which is our `evaluation`. Serving waits
 * for product #1183 and #1184.
 */
export const REVIEWED_AUTHORITY: ReviewedAuthority | null = null;

/** Share of a device kept free for the OS and other work; the product's default. */
export const MEMORY_RESERVE = 0.2;

/** Every reason a load must not happen, most fundamental first. Empty means it may. */
export function activationDenials(input: ActivationInput): Denial[] {
  if (input.grant instanceof NativeAdmission) return nativeDenials(input, input.grant, REVIEWED_AUTHORITY);
  const { profile, backend, grant, now } = input;
  const out: Denial[] = [];
  const deny = (code: string, reason: string): void => { out.push({ code, reason }); };

  if (profile.format !== 'fixture') deny('REAL_MODEL_DISABLED', `a ${profile.format} model has no approved generation: product admission/v1 cannot name a checkpoint`);
  if (!isSyntheticBackend(backend)) deny('LIVE_BACKEND_DISABLED', 'only synthetic backends may run under the current contract, whatever the endpoint');

  if (grant === null || grant === undefined) deny('ADMISSION_MISSING', 'no grant was given');
  else if (!validate(GRANT_JSON_SCHEMA, grant).valid) deny('ADMISSION_INVALID', 'the grant is not a closed fixture-grant/v1 document');
  else {
    const g = grant as FixtureGrant;
    if (g.profileDigest !== input.profileDigest) deny('ADMISSION_MISMATCH', 'the grant is for another profile');
    if (g.productSha !== PRODUCT_SHA) deny('ADMISSION_STALE', 'the grant was made for another product commit');
    if (g.epoch !== input.epoch) deny('ADMISSION_STALE', `the grant is from epoch ${g.epoch}; the current epoch is ${input.epoch}`);
    if (now < g.notBefore || now >= g.expiresAt) deny('ADMISSION_STALE', 'the grant is not valid now');
  }

  return [...out, ...memoryDenials(input)];
}

/**
 * The same question for a signed native grant. `reviewed` is a parameter so that
 * tests can show what a review would open. The gateway always passes the
 * constant above.
 */
export function nativeDenials(input: ActivationInput, admission: NativeAdmission, reviewed: ReviewedAuthority | null, here: () => MachineNames = ownMachine): Denial[] {
  const { profile, backend } = input;
  const out: Denial[] = [];
  const deny = (code: string, reason: string): void => { out.push({ code, reason }); };
  const { authority, grant } = admission;
  const native = isNativeBackend(backend);
  if (!native && !isSyntheticBackend(backend)) deny('LIVE_BACKEND_DISABLED', 'only a supervised or synthetic backend may run');
  if (isSyntheticAuthority(authority)) {
    if (profile.format !== 'fixture') deny('REAL_MODEL_DISABLED', `a synthetic authority cannot approve a ${profile.format} model`);
  } else if (reviewed === null) deny('AUTHORITY_UNREVIEWED', 'no product authority for real models was reviewed for use here');
  else {
    if (profile.format === 'fixture') deny('ADMISSION_MISMATCH', 'a fixture needs no product authority');
    if (!native) deny('LIVE_BACKEND_DISABLED', 'a real model runs only under the supervisor');
    if (!admission.budgetSurvivesRestart) deny('BUDGET_NOT_DURABLE', 'the requests of a real model are counted where a restart does not forget them');
    if (!admission.epochSurvivesRestart) deny('EPOCH_NOT_DURABLE', 'a real model needs a revocation record that survives restart');
    // Read here. What the caller says about the machine proves nothing.
    if (grant && grant.machine.fingerprint !== here().fingerprint) deny('MACHINE_MISMATCH', 'this is not the machine in the grant');
    const named = readProductAdmission(admission.productAdmission);
    if (named && named.document.machine.fingerprint !== here().productFingerprint) deny('MACHINE_MISMATCH', 'this is not the machine in the product admission');
    if (reviewed.productSha !== PRODUCT_SHA) deny('ADMISSION_STALE', 'the authority was reviewed at another product commit');
    if ([...authority.keys.keys()].some((id) => !reviewed.keyIds.includes(id))) deny('AUTHORITY_UNREVIEWED', 'the authority holds a key that was not reviewed');
    if (grant && !Object.hasOwn(reviewed.purposes, grant.purpose)) deny('PURPOSE_UNSUPPORTED', `the product cannot approve ${grant.purpose}`);
  }
  if (grant && grant.productSha !== PRODUCT_SHA) deny('ADMISSION_STALE', 'the grant was made for another product commit');
  out.push(...admission.denials(profile, input.profileDigest));
  // The caller's own epoch is one more way to revoke.
  if (grant && grant.epoch !== input.epoch) deny('ADMISSION_REVOKED', 'the caller works in another epoch');
  return [...out, ...memoryDenials(input)];
}

function memoryDenials({ profile, deviceBytes }: ActivationInput): Denial[] {
  const out: Denial[] = [];
  const deny = (code: string, reason: string): void => { out.push({ code, reason }); };
  const { requiredBytes, limitBytes } = profile.memory;
  if (requiredBytes > limitBytes) deny('INSUFFICIENT_MEMORY', `needs ${requiredBytes} bytes; the profile allows ${limitBytes}`);
  if (deviceBytes === null) deny('MEMORY_UNKNOWN', 'device memory was not measured');
  else if (!Number.isSafeInteger(deviceBytes) || deviceBytes < 0) deny('MEMORY_UNKNOWN', 'the device memory reading is not a byte count');
  else {
    const usable = Math.floor(deviceBytes * (1 - MEMORY_RESERVE));
    if (requiredBytes > usable) deny('INSUFFICIENT_MEMORY', `needs ${requiredBytes} bytes; the device offers ${usable} after the reserve`);
  }
  return out;
}
