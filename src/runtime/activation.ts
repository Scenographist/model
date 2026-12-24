// Who may load what. At the current product pin the answer for a real model is
// always no: admission/v1 has no subject kind for a checkpoint or a runtime, and
// the product runner accepts only an in-process fixture. No option, flag or
// grant changes that. It takes a reviewed change to this file, after product
// #614 and #615 define the missing authority.
import { GIT_SHA, HEX64 } from '../core/digest.ts';
import { validate } from '../core/json-schema.ts';
import { PRODUCT_SHA } from '../product/pin.ts';
import { isSyntheticBackend, type Backend } from './backend.ts';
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

export interface Denial { readonly code: string; readonly reason: string }

/** Share of a device kept free for the OS and other work; the product's default. */
export const MEMORY_RESERVE = 0.2;

/** Every reason a load must not happen, most fundamental first. Empty means it may. */
export function activationDenials(input: ActivationInput): Denial[] {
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

  const { requiredBytes, limitBytes } = profile.memory;
  if (requiredBytes > limitBytes) deny('INSUFFICIENT_MEMORY', `needs ${requiredBytes} bytes; the profile allows ${limitBytes}`);
  if (input.deviceBytes === null) deny('MEMORY_UNKNOWN', 'device memory was not measured');
  else if (!Number.isSafeInteger(input.deviceBytes) || input.deviceBytes < 0) deny('MEMORY_UNKNOWN', 'the device memory reading is not a byte count');
  else {
    const usable = Math.floor(input.deviceBytes * (1 - MEMORY_RESERVE));
    if (requiredBytes > usable) deny('INSUFFICIENT_MEMORY', `needs ${requiredBytes} bytes; the device offers ${usable} after the reserve`);
  }
  return out;
}
