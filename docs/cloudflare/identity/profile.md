# Project profiles, handles and credentials

Issue #75, under the common rules of #62. Everything here is offline and simulated. No live account, token or client is involved.

A valid token shows that a token works. It does not show which project may use it, or for what. This module answers the second question before anything is sent.

## How a call gets a credential

1. **Installation.** The broker starts with a `ProjectProfile` signed by the installation key and a `GrantManifest` signed by the operator key. One broker serves one project in one environment.
2. **Session.** A session issuer signs a `SessionAssertion` for the broker's current epoch. It opens one `TrustedSession`, once.
3. **Handle.** `resolve` turns `{ kind, alias }` into an opaque handle, after the last observed owner of the resource, its zone and its account all match the profile.
4. **Lease.** `lease` needs a live session, a handle, a configured slot, a fresh health check, a verified grant that names the target's own account or zone, and a gate that says yes. Only then is the credential store opened.
5. **Use.** `lease.use(fn)` checks everything once more and lends the material to a broker adapter. A result or error that repeats the material is dropped.

A refusal at any step makes no provider call.

## Actors and keys

| Key | Signs | Cannot |
|---|---|---|
| Installation | The project profile | Attest grants or open sessions |
| Operator | The grant manifest | Change what is assigned, or open sessions |
| Session issuer | Session assertions | Change assignments or grants |
| Approver | Single approvals, checked by #83 | Do anything here |

The role is part of the signed bytes, and one key cannot hold two roles. A session with the role `approver` must belong to a `person:`. Policy decisions and approvals belong to #83.

## Credential slots

| Slot | For |
|---|---|
| `read` | Class R. The only required slot. |
| `sensitive-read` | Class S |
| `development` | Writes in development, class D or H |
| `production` | Class H writes in preview and production |
| `destructive` | Class X |

- Two slots cannot share a credential, and an empty slot never falls back to another one.
- Without a gate from #83 only `read` opens.
- The environment comes from the signed profile. It must not be read from provider variables: the product's preview Worker sets `ENVIRONMENT = "production"`.

## Health is not permission

`checkTokenHealth` uses `GET /user/tokens/verify` for a user-owned token and `GET /accounts/{account_id}/tokens/verify` for an account-owned one. It keeps the state and expiry and drops everything else.

A grant counts as verified only when all of these hold:

- the operator attested it, with an evidence reference, and it has not expired
- the permission group is confirmed at the provider for that slot
- the credential in the slot is active

Everything else is listed as an unknown grant with a reason. A grant on an account does not cover the zones in it.

## Epochs

Every session, handle, cursor, cached permission and pending plan belongs to one epoch. These start a new one:

- a rotated, revoked, removed or expired credential, in any slot
- an expired grant, a new grant manifest or a new profile version
- a revoked subject or profile
- a restart

This is deliberately coarse. A change in one slot also ends sessions that only read. They can be opened again at once if reading is still allowed. For records that outlive a session, keep the epoch from `assertSession` and test it with `isCurrentEpoch`.

## Procedures

**Enrollment.** The operator chooses the accounts, zones and resources, puts the real ids in the broker's directory, and signs a profile that holds only aliases and broker references. Start once with `firstEnrollment: true`. After that, a missing revocation record is refused.

**Smallest scope evidence.** For each slot, record which permission group was checked, on which account or zone, and where the evidence is. Do not use a broad admin token to list policies. Global API keys are not supported.

**Rotation.** Add the new credential to the store under the same reference. The broker sees the new generation before the next use. Overlap at the provider lets a call already in progress finish. Nothing new starts on the old generation. Check health, then open new sessions.

**Revocation.** `revokeCredential`, `revokeSubject` and `revokeProfile` count at once and survive a restart. If the record cannot be saved, the broker stops, and the revocation is **not** kept: after the restart, do it again before opening sessions. During an outage of the credential store, the last generation it reported is revoked. Revoke at the provider as well: this module cannot do that.

**Recovery.** Restore the revocation record before starting. If it is lost, rotate every credential and sign a higher profile version before enrolling again.

**Repair.** An expired grant manifest is replaced with `installGrants`, and an expired or revoked profile with `installProfile` and a higher version. The same version with other content is refused.

**A replaced resource.** The provider id behind an alias is fixed for the epoch when it is first used. If a resource was deleted and made again, sign a new profile version. Two aliases with the same provider id are both refused.

## Examples

The files in `contracts/cloudflare/identity/profile/examples/` are produced by the code, and a test keeps them equal.

- Success: `alpha.resource-handle.json`
- Refusal: `refusal.other-tenant-handle.json` is tenant beta presenting alpha's handle. It reads the same as a handle that never existed.

For tests, `src/cloudflare/identity/profile/synthetic.ts` gives two tenants with the same aliases and different ids:

```ts
const t = await new SyntheticTenant('alpha').healthy();
const session = t.session();
const api = t.authority.resolve(session, { kind: 'worker', alias: 'api' });
const lease = await t.authority.lease(session, { slot: 'read', permissionGroup: 'Workers Scripts Read', ref: api.ref });
```

## Limits

- The credential store, the provider answers and the ownership directory are fakes. Real scope evidence and operator ownership are still open.
- Permission group names in the fixtures are candidates and need checking against the provider.
- Holding `ProfileAuthority`, a `ProviderScope` or a lease means being inside the broker. JavaScript cannot protect them from code in the same process, so agents must be in another one (#72).
- The echo check finds the credential as it is, in the values a result holds. It drops what it cannot search, such as functions, class instances and `Response` objects, so return plain data. It does not find an encoded or split copy.
- Sessions, handles and used assertions are in memory. A restart ends them all, which is safe.
- The state store must be private and tamper-evident. This module checks its shape, not its origin.
