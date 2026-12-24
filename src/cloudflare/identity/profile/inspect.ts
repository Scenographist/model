import type { ProfileAuthority, TrustedSession } from './authority.ts';
import { parse, SCHEMAS, SLOTS, type ResourceKind, type Slot, type SlotState, type UnknownGrant, type VerifiedGrant } from './contract.ts';
import { IdentityRefusal } from './refusals.ts';

export type IdentityView = 'profile' | 'tokenHealth' | 'permissions';
export interface IdentityReport {
  readonly view: IdentityView;
  readonly aliases: readonly { readonly alias: string; readonly kind: ResourceKind }[];
  readonly active: boolean;
  readonly expiresAt: string;
  readonly verifiedGrants: readonly VerifiedGrant[];
  readonly unknownGrants: readonly UnknownGrant[];
  readonly blockedReasons: readonly string[];
  readonly slots?: readonly { readonly slot: Slot; readonly state: SlotState; readonly expiresAt?: string; readonly checkedAt?: string }[];
}

/** Confirms the operator grant that class S needs beside the session's entitlement. Policy (#83) supplies it. */
export type SensitiveReadGate = (session: TrustedSession, operation: 'identity.inspect', view: IdentityView) => boolean;

/** identity.inspect. `profile` is class R. The other two describe credentials, so they are class S. */
export function inspectIdentity(authority: ProfileAuthority, session: TrustedSession, input: { readonly view: IdentityView }, sensitive: SensitiveReadGate = () => false): IdentityReport {
  const { view } = input;
  if (view !== 'profile' && view !== 'tokenHealth' && view !== 'permissions') throw new IdentityRefusal('REQUEST_INVALID');
  const profile = authority.profile(session);
  authority.allowedOperation(session, 'identity.inspect', view, view === 'profile' ? 'R' : 'S');
  if (view !== 'profile' && !(session.entitlements.includes('sensitive-read') && sensitive(session, 'identity.inspect', view))) throw new IdentityRefusal('GATE_DENIED');

  const states = SLOTS.map((slot) => ({ slot, ...authority.slotState(session, slot) }));
  const read = states.find((s) => s.slot === 'read')!;
  const grants = authority.grants(session);
  // The profile view says that something is wrong with reading, and leaves the reason to the class S views.
  const blockedReasons = view === 'profile'
    ? (read.state === 'active' ? [] : ['READ_NOT_READY'])
    : states.filter((s) => s.state !== 'active').map((s) => `SLOT_${s.state.toUpperCase()}:${s.slot}`);
  const report: IdentityReport = {
    view,
    aliases: [
      { alias: profile.project, kind: 'project' as const },
      ...profile.accountAliases.map((a) => ({ alias: a.alias, kind: 'account' as const })),
      ...profile.zoneAllowlist.map((z) => ({ alias: z.alias, kind: 'zone' as const })),
      ...profile.resources.map((r) => ({ alias: r.alias, kind: r.kind })),
    ],
    active: read.state === 'active',
    expiresAt: session.expiresAt,
    verifiedGrants: view === 'permissions' ? grants.verified : [],
    unknownGrants: view === 'permissions' ? grants.unknown : [],
    blockedReasons,
    ...(view === 'tokenHealth' ? {
      slots: states.map(({ slot, state, expiresAt, checkedAt }) => ({
        slot, state, ...(expiresAt === null ? {} : { expiresAt: new Date(expiresAt).toISOString() }), ...(checkedAt === null ? {} : { checkedAt: new Date(checkedAt).toISOString() }),
      })),
    } : {}),
  };
  // Output is held to its contract too, so a new field cannot slip out.
  return parse<IdentityReport>(SCHEMAS.inspect, report, 'REQUEST_INVALID');
}
