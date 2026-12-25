import { Refusal } from '../../../core/refusal.ts';

/** The error classes of #62 that identity work can produce. */
export type ErrorClass = 'INVALID' | 'DENIED' | 'STALE' | 'UNAVAILABLE';

/** Every way this module says no. The code is the whole message: refusals never quote input, ids or provider text. */
export const REFUSALS = {
  ENVELOPE_INVALID: ['INVALID', 'the signed document is malformed'],
  PROFILE_INVALID: ['INVALID', 'the project profile breaks its contract'],
  GRANTS_INVALID: ['INVALID', 'the grant manifest breaks its contract'],
  SESSION_INVALID: ['INVALID', 'the session assertion breaks its contract, or the session was not opened here'],
  REQUEST_INVALID: ['INVALID', 'the request breaks its contract'],
  SIGNATURE_UNTRUSTED: ['DENIED', 'no trusted key for this kind of document made this signature'],
  ISSUER_UNTRUSTED: ['DENIED', 'the issuer is not the one this key belongs to'],
  AUDIENCE_MISMATCH: ['DENIED', 'the document was made for another broker'],
  INSTALLATION_MISMATCH: ['DENIED', 'the document names another project, environment, version or policy'],
  PROFILE_EXPIRED: ['DENIED', 'the project profile is not in force now'],
  PROFILE_REVOKED: ['DENIED', 'the project profile was revoked'],
  PROFILE_ROLLBACK: ['DENIED', 'this version of the profile was replaced'],
  GRANTS_EXPIRED: ['DENIED', 'the grant manifest is not in force now'],
  SESSION_REPLAYED: ['DENIED', 'this session assertion was already used'],
  SESSION_NOT_CURRENT: ['DENIED', 'the session assertion is not in force now'],
  SUBJECT_REVOKED: ['DENIED', 'this subject was revoked'],
  NOT_ASSIGNED: ['DENIED', 'nothing of that kind and name is assigned to this project'],
  HANDLE_NOT_FOUND: ['DENIED', 'this session holds no such reference'],
  BINDING_MISMATCH: ['DENIED', 'the reference was issued for a different request'],
  EDGE_NOT_ALLOWED: ['DENIED', 'the profile does not relate these two resources that way'],
  OPERATION_NOT_ALLOWED: ['DENIED', 'the profile does not list this operation'],
  NO_PROVIDER_SCOPE: ['DENIED', 'a project has no provider id; name one of its accounts, zones or resources'],
  OWNERSHIP_MISMATCH: ['DENIED', 'the last observation puts this resource under another parent'],
  SLOT_NOT_CONFIGURED: ['DENIED', 'the profile has no credential for this slot'],
  CREDENTIAL_REVOKED: ['DENIED', 'the credential in this slot was revoked'],
  CREDENTIAL_EXPIRED: ['DENIED', 'the credential in this slot has expired'],
  CREDENTIAL_INACTIVE: ['DENIED', 'the provider does not report the credential in this slot as active'],
  CREDENTIAL_ECHOED: ['DENIED', 'the result of a provider call contained the credential, so it was dropped'],
  GRANT_NOT_VERIFIED: ['DENIED', 'no verified grant covers this permission on this target'],
  GATE_DENIED: ['DENIED', 'policy has not authorized this use'],
  SESSION_STALE: ['STALE', 'something this session depends on has changed; open a new session'],
  SESSION_EXPIRED: ['STALE', 'the session has expired'],
  OWNERSHIP_STALE: ['STALE', 'ownership was last observed too long ago'],
  TOKEN_HEALTH_STALE: ['STALE', 'token health was not checked recently enough'],
  CREDENTIALS_UNAVAILABLE: ['UNAVAILABLE', 'the credential store cannot answer'],
  CREDENTIAL_CALL_FAILED: ['UNAVAILABLE', 'the call that used the credential failed; its error was dropped'],
  TOKEN_HEALTH_UNAVAILABLE: ['UNAVAILABLE', 'token health could not be read'],
  OWNERSHIP_UNKNOWN: ['UNAVAILABLE', 'ownership of this resource was never observed'],
  STATE_UNAVAILABLE: ['UNAVAILABLE', 'the revocation record cannot be read or saved'],
  CLOCK_UNTRUSTED: ['UNAVAILABLE', 'the clock moved backwards'],
  CAPACITY: ['UNAVAILABLE', 'too many live sessions or references'],
} as const satisfies Record<string, readonly [ErrorClass, string]>;

export type RefusalCode = keyof typeof REFUSALS;

export class IdentityRefusal extends Refusal {
  readonly errorClass: ErrorClass;
  /** `detail` may hold JSON pointers into a schema or aliases from the installed profile, and nothing else. */
  constructor(code: RefusalCode, detail: readonly string[] = []) {
    const [errorClass, text] = REFUSALS[code];
    super(code, [text, ...detail]);
    this.name = 'IdentityRefusal';
    this.errorClass = errorClass;
  }
}
