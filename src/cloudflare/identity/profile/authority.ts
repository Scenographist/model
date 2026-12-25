// The one place that turns a signed installation and a signed session into
// opaque handles and credential leases. One authority serves one project in one
// environment, so no lookup can reach another tenant: there is nothing to reach.
//
// Everything issued here lives in one epoch. Any change to the profile, the
// grants, a credential or a revocation starts a new epoch, and every session,
// handle, cursor, cached permission and pending plan of the old one is dead.
import { digestJson } from '../../../core/digest.ts';
import type { Clock } from '../../../core/clock.ts';
import {
  deepFreeze, exactFields, grantProblems, instant, parse, profileProblems, RISKS, SCHEMAS, SLOTS,
  type AllowedOp, type Environment, type Grant, type GrantManifest, type ProjectProfile, type Relation, type ResourceHandle, type ResourceKind, type Risk, type Role,
  type SessionAssertion, type Slot, type SlotState, type UnknownGrant, type UnknownGrantReason, type VerifiedGrant,
  type HandleKind, ownerKind,
} from './contract.ts';
import { readTokenHealth, verifyRequest, type CredentialProvider, type CredentialStatus, type SecretValue, type TokenHealth, type TokenVerifier } from './credentials.ts';
import { IdentityRefusal } from './refusals.ts';
import { TrustStore, type TrustedKey } from './signing.ts';

/** What the broker last saw at the provider for one local reference. Holds real ids and never leaves the broker. */
export interface Observation { readonly id: string; readonly accountId: string; readonly zoneId: string | null; readonly observedAt: number }
export interface ProviderDirectory { lookup(ref: string): Observation | null }

/** A permission group that the provider was confirmed to have, and the slots it may serve. */
export interface ProviderSupport { readonly permissionGroup: string; readonly slots: readonly Slot[] }

/** What must survive a restart. Losing it would bring revoked things back. */
export interface RevocationState {
  /** Whose record this is. Null before the first installation. */
  readonly installation: { readonly project: string; readonly environment: Environment; readonly profileDigest: string; readonly grantsDigest: string } | null;
  readonly profileVersion: number;
  readonly grantsIssuedAt: string;
  readonly profileRevoked: boolean;
  readonly subjects: readonly string[];
  /** The highest revoked generation of each credential reference. */
  readonly credentials: readonly { readonly ref: string; readonly generation: number }[];
}
export interface RevocationStore {
  /** Null only when nothing was ever saved. */
  load(): unknown;
  /** Returns once the state is durable, or throws. */
  save(state: RevocationState): void;
}

export interface TrustedSession {
  readonly ref: string;
  readonly subject: string;
  readonly role: Role;
  readonly entitlements: readonly 'sensitive-read'[];
  readonly project: string;
  readonly environment: Environment;
  readonly policyRevision: string;
  readonly expiresAt: string;
}

/** What a session issuer must put into the next assertion. */
export interface SessionChallenge {
  readonly audience: string;
  readonly project: string;
  readonly environment: Environment;
  readonly policyRevision: string;
  readonly epoch: string;
}

/** Real provider ids, for an adapter inside the broker. Serializes to nothing. */
export class ProviderScope {
  readonly #ids: { readonly accountId: string; readonly zoneId: string | null; readonly id: string };
  readonly purpose: 'operation' | 'verify-ownership';
  constructor(ids: Observation, purpose: 'operation' | 'verify-ownership') {
    this.#ids = { accountId: ids.accountId, zoneId: ids.zoneId, id: ids.id };
    this.purpose = purpose;
  }
  get accountId(): string { return this.#ids.accountId; }
  get zoneId(): string | null { return this.#ids.zoneId; }
  get id(): string { return this.#ids.id; }
  toJSON(): string { return '[provider scope]'; }
}

export interface LeaseRequest {
  readonly slot: Slot;
  readonly permissionGroup: string;
  /** The target's handle. */
  readonly ref: string;
}

/** Decides whether this session may use this slot now. Asked more than once per lease, so it must not consume anything. Policy (#83) supplies it. */
export interface LeaseGate { permits(session: TrustedSession, request: LeaseRequest): boolean }
/** Without a policy only the read slot opens. */
export const READ_ONLY_GATE: LeaseGate = { permits: (_session, request) => request.slot === 'read' };

export class CredentialLease {
  readonly slot: Slot;
  readonly expiresAt: string | null;
  readonly #secret: SecretValue;
  readonly #recheck: () => void;
  constructor(slot: Slot, expiresAt: number | null, secret: SecretValue, recheck: () => void) {
    this.slot = slot;
    this.expiresAt = expiresAt === null ? null : new Date(expiresAt).toISOString();
    this.#secret = secret;
    this.#recheck = recheck;
  }
  /** Checks again that nothing was revoked or rotated, then lends the material to `fn`. For broker adapters only. */
  async use<T>(fn: (material: string) => T | Promise<T>): Promise<T> {
    this.#recheck();
    return this.#secret.use(fn);
  }
}

export interface AuthorityOptions {
  readonly audience: string;
  readonly trustedKeys: readonly TrustedKey[];
  readonly profile: unknown;
  readonly grants: unknown;
  readonly support: readonly ProviderSupport[];
  readonly credentials: CredentialProvider;
  readonly verifier: TokenVerifier;
  readonly directory: ProviderDirectory;
  readonly state: RevocationStore;
  readonly clock: Clock;
  /** 32 fresh hex digits on each call. Use a cryptographic source outside tests. */
  readonly ids: () => string;
  readonly gate?: LeaseGate;
  /** Set for the very first start only. Otherwise a missing revocation record is refused, not taken as "nothing revoked". */
  readonly firstEnrollment?: boolean;
  readonly limits?: Partial<Limits>;
}

export interface Limits {
  readonly clockSkewMs: number;
  readonly maxSessionMs: number;
  readonly healthMaxAgeMs: number;
  readonly ownershipMaxAgeMs: number;
  readonly maxSessions: number;
  readonly maxReferences: number;
}
export const DEFAULT_LIMITS: Limits = {
  clockSkewMs: 30_000, maxSessionMs: 8 * 3_600_000, healthMaxAgeMs: 300_000, ownershipMaxAgeMs: 3_600_000, maxSessions: 256, maxReferences: 20_000,
};

/** Values that live and die with a session. Cursors, cached permissions and plans use the same table as handles. */
export type ReferenceKind = 'handle' | 'cursor' | 'permission' | 'plan';
interface Reference { readonly kind: ReferenceKind; readonly sessionRef: string; readonly boundTo: string; readonly expiresAt: number; readonly value: unknown }
interface Target { readonly alias: string; readonly kind: ResourceKind; readonly ref: string; readonly parentAlias: string | null; /** Set when a handle is for a part of this resource. */ readonly part?: HandleKind }
/** A project is the installation itself. It has no provider id, so nothing at the provider can be called on it. */
const isProject = (t: Target): boolean => t.kind === 'project';
const installationOf = (p: ProjectProfile, m: GrantManifest): NonNullable<RevocationState['installation']> => ({ project: p.project, environment: p.environment, profileDigest: digestJson(p), grantsDigest: digestJson(m) });

export class ProfileAuthority {
  readonly #options: AuthorityOptions;
  readonly #limits: Limits;
  readonly #trust: TrustStore;
  #profile!: ProjectProfile;
  #manifest!: GrantManifest;
  #targets = new Map<string, Target>();
  #state: RevocationState;
  #stateSaved = true;
  #epoch = '';
  #fingerprint = '';
  #sawTime = Number.NEGATIVE_INFINITY;
  #sessions = new Map<string, { readonly session: TrustedSession; readonly expiresAt: number }>();
  #usedAssertions = new Map<string, number>();
  #references = new Map<string, Reference>();
  #handles = new Map<string, string>();
  #health = new Map<Slot, TokenHealth & { readonly order: number }>();
  #checks = 0;
  /** The highest generation the store ever reported for a credential. */
  #seenGeneration = new Map<string, number>();
  /** The provider id behind each alias, fixed for the epoch when it is first used. */
  #pinned = new Map<string, string>();

  constructor(options: AuthorityOptions) {
    this.#options = options;
    this.#limits = { ...DEFAULT_LIMITS, ...options.limits };
    this.#trust = new TrustStore(options.trustedKeys);
    this.#state = this.#loadState();
    this.#install(options.profile, options.grants);
  }

  // ---- Installation -------------------------------------------------------

  /** Replaces the profile and its grants with a higher version. Nothing of the old epoch survives. */
  installProfile(profile: unknown, grants: unknown): void {
    // An expired or revoked profile is no obstacle: a newer one is how that is repaired.
    if (!this.#stateSaved) throw new IdentityRefusal('STATE_UNAVAILABLE');
    this.#install(profile, grants);
  }

  /** Replaces only the grants, with a manifest issued later than the current one. */
  installGrants(grants: unknown): void {
    this.#ready(true);
    const manifest = this.#openGrants(grants, this.#profile);
    if (!(instant(manifest.issuedAt) > instant(this.#manifest.issuedAt))) throw new IdentityRefusal('PROFILE_ROLLBACK');
    this.#save({ ...this.#state, grantsIssuedAt: manifest.issuedAt, installation: installationOf(this.#profile, manifest) });
    this.#manifest = manifest;
    this.#newEpoch();
  }

  #install(profileDocument: unknown, grantsDocument: unknown): void {
    const now = this.#now();
    const profile = parse<ProjectProfile>(SCHEMAS.profile, this.#trust.open('installation', profileDocument).body, 'PROFILE_INVALID');
    const problems = profileProblems(profile);
    if (problems.length) throw new IdentityRefusal('PROFILE_INVALID', problems);
    const current = this.#profile as ProjectProfile | undefined;
    if (current && (profile.project !== current.project || profile.environment !== current.environment)) throw new IdentityRefusal('INSTALLATION_MISMATCH');
    // A restart may load the current version again. A running authority may only move up.
    if (profile.version < this.#state.profileVersion || (current && profile.version === current.version)) throw new IdentityRefusal('PROFILE_ROLLBACK');
    if (this.#state.profileRevoked && profile.version === this.#state.profileVersion) throw new IdentityRefusal('PROFILE_REVOKED');
    if (!(instant(profile.issuedAt) <= now + this.#limits.clockSkewMs && now < instant(profile.expiresAt))) throw new IdentityRefusal('PROFILE_EXPIRED');
    const manifest = this.#openGrants(grantsDocument, profile);
    const installation = installationOf(profile, manifest);
    const before = this.#state.installation;
    if (before && (before.project !== installation.project || before.environment !== installation.environment)) throw new IdentityRefusal('INSTALLATION_MISMATCH');
    if (profile.version === this.#state.profileVersion) {
      const age = instant(manifest.issuedAt) - instant(this.#state.grantsIssuedAt);
      // One version, or one time of issue, stands for one content.
      if (age < 0 || before?.profileDigest !== installation.profileDigest || (age === 0 && before.grantsDigest !== installation.grantsDigest)) throw new IdentityRefusal('PROFILE_ROLLBACK');
    }

    this.#save({ ...this.#state, profileVersion: profile.version, grantsIssuedAt: manifest.issuedAt, profileRevoked: false, installation });
    this.#profile = profile;
    this.#manifest = manifest;
    this.#targets = new Map<string, Target>([
      { alias: profile.project, kind: 'project' as const, ref: '', parentAlias: null },
      ...profile.accountAliases.map((a): Target => ({ alias: a.alias, kind: 'account', ref: a.ref, parentAlias: null })),
      ...profile.zoneAllowlist.map((z): Target => ({ alias: z.alias, kind: 'zone', ref: z.ref, parentAlias: z.accountAlias })),
      ...profile.resources,
    ].map((t) => [t.alias, t]));
    this.#newEpoch();
  }

  #openGrants(document: unknown, profile: ProjectProfile): GrantManifest {
    const manifest = parse<GrantManifest>(SCHEMAS.grants, this.#trust.open('operator', document).body, 'GRANTS_INVALID');
    if (manifest.project !== profile.project || manifest.environment !== profile.environment || manifest.profileVersion !== profile.version || manifest.policyRevision !== profile.policyRevision) throw new IdentityRefusal('INSTALLATION_MISMATCH');
    const problems = grantProblems(manifest, profile);
    if (problems.length) throw new IdentityRefusal('GRANTS_INVALID', problems);
    const now = this.#now();
    if (!(instant(manifest.issuedAt) <= now + this.#limits.clockSkewMs && now < instant(manifest.expiresAt))) throw new IdentityRefusal('GRANTS_EXPIRED');
    return manifest;
  }

  // ---- Epochs and revocation ----------------------------------------------

  #now(): number {
    const now = this.#options.clock.now();
    if (!Number.isFinite(now) || now < this.#sawTime - this.#limits.clockSkewMs) throw new IdentityRefusal('CLOCK_UNTRUSTED');
    // Within the allowed skew time stands still, so nothing that expired comes back.
    this.#sawTime = Math.max(this.#sawTime, now);
    return this.#sawTime;
  }

  #newEpoch(): void {
    this.#epoch = `cfe_${this.#options.ids()}`;
    this.#sessions.clear();
    this.#usedAssertions.clear();
    this.#references.clear();
    this.#handles.clear();
    this.#health.clear();
    this.#pinned.clear();
    this.#fingerprint = this.#print(this.#now());
  }

  /** Every fact outside this object that a session relies on. A change to any of them starts a new epoch. */
  #print(now: number): string {
    return digestJson({
      slots: SLOTS.map((slot) => {
        const s = this.#status(slot);
        return s && { generation: s.generation, state: this.#slotState(slot, s, now), expiresAt: s.expiresAt };
      }),
      grants: this.#manifest.grants.map((g) => instant(g.expiresAt) > now),
    });
  }

  /** Runs before every use. Returns the time that the use is judged by. */
  #ready(grantsMayHaveExpired = false): number {
    if (!this.#stateSaved) throw new IdentityRefusal('STATE_UNAVAILABLE');
    const now = this.#now();
    if (this.#state.profileRevoked) throw new IdentityRefusal('PROFILE_REVOKED');
    if (now >= instant(this.#profile.expiresAt)) throw new IdentityRefusal('PROFILE_EXPIRED');
    if (!grantsMayHaveExpired && now >= instant(this.#manifest.expiresAt)) throw new IdentityRefusal('GRANTS_EXPIRED');
    if (this.#print(now) !== this.#fingerprint) this.#newEpoch();
    return now;
  }

  #loadState(): RevocationState {
    let raw: unknown;
    try { raw = this.#options.state.load(); } catch { throw new IdentityRefusal('STATE_UNAVAILABLE'); }
    if (raw === null && this.#options.firstEnrollment === true) return { installation: null, profileVersion: 0, grantsIssuedAt: new Date(0).toISOString(), profileRevoked: false, subjects: [], credentials: [] };
    const s = exactFields(raw, ['installation', 'profileVersion', 'grantsIssuedAt', 'profileRevoked', 'subjects', 'credentials']);
    const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');
    const i = s && s.installation !== null ? exactFields(s.installation, ['project', 'environment', 'profileDigest', 'grantsDigest']) : null;
    if (!s || (s.installation !== null && !(i && strings(Object.values(i)))) || !Number.isSafeInteger(s.profileVersion) || typeof s.grantsIssuedAt !== 'string' || Number.isNaN(instant(s.grantsIssuedAt)) || typeof s.profileRevoked !== 'boolean' || !strings(s.subjects)
      || !Array.isArray(s.credentials) || !s.credentials.every((c) => { const f = exactFields(c, ['ref', 'generation']); return f && typeof f.ref === 'string' && Number.isSafeInteger(f.generation); })) throw new IdentityRefusal('STATE_UNAVAILABLE');
    return deepFreeze(structuredClone(raw)) as RevocationState;
  }

  /** The new state counts at once. If it cannot be saved, nothing works until a restart reads a good one. */
  #save(state: RevocationState): void {
    this.#state = deepFreeze(state);
    try { this.#options.state.save(state); } catch {
      this.#stateSaved = false;
      throw new IdentityRefusal('STATE_UNAVAILABLE');
    }
  }

  revokeProfile(): void { this.#revoke({ ...this.#state, profileRevoked: true }); }

  revokeSubject(subject: string): void {
    this.#revoke({ ...this.#state, subjects: [...new Set([...this.#state.subjects, subject])].sort() });
  }

  /** Revokes the credential now in the slot, and every earlier one. A later rotation fills the slot again. */
  revokeCredential(slot: Slot): void {
    const ref = this.#profile.credentialRefs[slot]?.ref;
    if (ref === undefined) throw new IdentityRefusal('SLOT_NOT_CONFIGURED');
    // During an outage of the store, the last generation it reported is revoked.
    try { this.#status(slot); } catch (e) { if (!(e instanceof IdentityRefusal)) throw e; }
    const earlier = this.#state.credentials.find((c) => c.ref === ref)?.generation ?? 0;
    this.#revoke({ ...this.#state, credentials: [...this.#state.credentials.filter((c) => c.ref !== ref), { ref, generation: Math.max(earlier, this.#seenGeneration.get(ref) ?? 0) }] });
  }

  /** Ends one session and everything issued to it. */
  revokeSession(session: TrustedSession): void {
    this.#sessions.delete(session.ref);
    for (const [ref, r] of this.#references) if (r.sessionRef === session.ref) this.#references.delete(ref);
    for (const key of this.#handles.keys()) if (key.startsWith(`${session.ref} `)) this.#handles.delete(key);
  }

  #revoke(state: RevocationState): void {
    try { this.#save(state); } finally {
      this.#sessions.clear();
      this.#references.clear();
      // Without the store there is no fingerprint yet. The next use makes one, or is refused.
      if (this.#stateSaved) try { this.#newEpoch(); } catch (e) { if (!(e instanceof IdentityRefusal)) throw e; this.#fingerprint = ''; }
    }
  }

  // ---- Sessions -----------------------------------------------------------

  challenge(): SessionChallenge {
    this.#ready();
    const { project, environment, policyRevision } = this.#profile;
    return { audience: this.#options.audience, project, environment, policyRevision, epoch: this.#epoch };
  }

  openSession(document: unknown): TrustedSession {
    const now = this.#ready();
    const { body, issuer } = this.#trust.open('session', document);
    const a = parse<SessionAssertion>(SCHEMAS.session, body, 'SESSION_INVALID');
    if (a.issuer !== issuer) throw new IdentityRefusal('ISSUER_UNTRUSTED');
    if (a.audience !== this.#options.audience) throw new IdentityRefusal('AUDIENCE_MISMATCH');
    if (a.project !== this.#profile.project || a.environment !== this.#profile.environment) throw new IdentityRefusal('INSTALLATION_MISMATCH');
    if (a.epoch !== this.#epoch || a.policyRevision !== this.#profile.policyRevision) throw new IdentityRefusal('SESSION_STALE');
    // No model may approve anything, whatever its issuer says.
    if (a.role === 'approver' && !a.subject.startsWith('person:')) throw new IdentityRefusal('SESSION_INVALID');
    const from = instant(a.issuedAt);
    const to = instant(a.expiresAt);
    if (!(from <= now + this.#limits.clockSkewMs && now < to && to - from <= this.#limits.maxSessionMs)) throw new IdentityRefusal('SESSION_NOT_CURRENT');
    if (this.#state.subjects.includes(a.subject)) throw new IdentityRefusal('SUBJECT_REVOKED');
    if (this.#usedAssertions.has(a.sessionId)) throw new IdentityRefusal('SESSION_REPLAYED');
    for (const s of this.#sessions.values()) if (s.expiresAt <= now) this.revokeSession(s.session);
    for (const [id, until] of this.#usedAssertions) if (until <= now) this.#usedAssertions.delete(id);
    if (this.#sessions.size >= this.#limits.maxSessions || this.#usedAssertions.size >= this.#limits.maxReferences) throw new IdentityRefusal('CAPACITY');

    const expiresAt = Math.min(to, instant(this.#profile.expiresAt), instant(this.#manifest.expiresAt));
    const session: TrustedSession = deepFreeze({
      ref: `cfs_${this.#options.ids()}`, subject: a.subject, role: a.role, entitlements: [...a.entitlements],
      project: a.project, environment: a.environment, policyRevision: a.policyRevision, expiresAt: new Date(expiresAt).toISOString(),
    });
    this.#usedAssertions.set(a.sessionId, to);
    this.#sessions.set(session.ref, { session, expiresAt });
    return session;
  }

  /** The session must be the very object that was handed out. A copy or a look-alike is refused. */
  #live(session: TrustedSession): { now: number; expiresAt: number } {
    const now = this.#ready();
    const known = this.#sessions.get(session.ref);
    if (known?.session !== session) throw new IdentityRefusal('SESSION_STALE');
    if (now >= known.expiresAt) throw new IdentityRefusal('SESSION_EXPIRED');
    return { now, expiresAt: known.expiresAt };
  }

  /** Throws unless the session is open now. Returns the epoch, for records that must not outlive it. */
  assertSession(session: TrustedSession): { readonly epoch: string; readonly profileVersion: number } {
    this.#live(session);
    return { epoch: this.#epoch, profileVersion: this.#profile.version };
  }

  /** For identities that never open a session here, such as an approver. */
  isRevoked(subject: string): boolean {
    this.#ready();
    return this.#state.subjects.includes(subject);
  }

  /** For records that outlive a session, such as an approval: is the epoch they were made in still the current one? */
  isCurrentEpoch(epoch: string): boolean {
    this.#ready();
    return epoch === this.#epoch;
  }

  // ---- Resources ----------------------------------------------------------

  /** Finds an assigned resource by name. An unassigned one gets the same answer whether or not it exists anywhere. */
  resolve(session: TrustedSession, query: { readonly kind: HandleKind; readonly alias: string }): ResourceHandle {
    const { expiresAt } = this.#live(session);
    const owner = this.#targets.get(query.alias), kind = ownerKind(query.kind);
    if (owner?.kind !== kind) throw new IdentityRefusal('NOT_ASSIGNED');
    const target: Target = kind === query.kind ? owner : { ...owner, part: query.kind };
    if (!isProject(target)) this.#observe(target);
    const key = `${session.ref} ${query.kind} ${target.alias}`;
    let ref = this.#handles.get(key);
    if (ref === undefined || !this.#references.has(ref)) {
      ref = this.#issue(session, 'handle', target, '', expiresAt);
      this.#handles.set(key, ref);
    }
    return this.#handle(ref, target, expiresAt);
  }

  /** What a handle stands for, checked again against the last observation of who owns it. */
  open(session: TrustedSession, ref: string): ResourceHandle {
    const { expiresAt } = this.#live(session);
    const target = this.#target(session, ref);
    if (!isProject(target)) this.#observe(target);
    return this.#handle(ref, target, expiresAt);
  }

  /** Real ids for an adapter. For broker code only. */
  scope(session: TrustedSession, ref: string): ProviderScope {
    this.#live(session);
    return new ProviderScope(this.#observe(this.#target(session, ref)), 'operation');
  }

  /** The same for a read that renews a stale observation. An observation that contradicts the profile is still refused. */
  ownershipCheckScope(session: TrustedSession, query: { readonly kind: ResourceKind; readonly alias: string }): ProviderScope {
    this.#live(session);
    const target = this.#targets.get(query.alias);
    if (target?.kind !== query.kind) throw new IdentityRefusal('NOT_ASSIGNED');
    return new ProviderScope(this.#observe(target, true), 'verify-ownership');
  }

  /** Relates two resources only if this session can open both and the profile lists the edge. */
  assertEdge(session: TrustedSession, from: string, to: string, relation: Relation): void {
    this.#live(session);
    const [a, b] = [this.#target(session, from), this.#target(session, to)];
    this.#observe(a);
    this.#observe(b);
    if (!this.#profile.bindingEdges.some((e) => e.from === a.alias && e.to === b.alias && e.relation === relation)) throw new IdentityRefusal('EDGE_NOT_ALLOWED');
  }

  #target(session: TrustedSession, ref: string): Target { return this.redeem(session, 'handle', ref) as Target; }

  #handle(ref: string, target: Target, expiresAt: number): ResourceHandle {
    const { project, environment, policyRevision } = this.#profile;
    return deepFreeze({ ref, kind: target.part ?? target.kind, alias: target.alias, project, environment, policyRevision, expiresAt: new Date(expiresAt).toISOString() });
  }

  /** Follows the parents up to the account and checks that every observed id agrees. */
  #observe(target: Target, allowStale = false): Observation {
    const now = this.#now();
    if (isProject(target)) throw new IdentityRefusal('NO_PROVIDER_SCOPE');
    const seen = this.#lookup(target);
    if (!seen) throw new IdentityRefusal('OWNERSHIP_UNKNOWN');
    if (target.parentAlias === null) {
      if (seen.id !== seen.accountId || seen.zoneId !== null) throw new IdentityRefusal('OWNERSHIP_MISMATCH');
    } else {
      const parent = this.#targets.get(target.parentAlias)!;
      const above = this.#observe(parent, allowStale);
      if (seen.accountId !== above.accountId) throw new IdentityRefusal('OWNERSHIP_MISMATCH');
      if (seen.zoneId !== (target.kind === 'zone' ? seen.id : above.zoneId)) throw new IdentityRefusal('OWNERSHIP_MISMATCH');
    }
    // Two names for one thing, or one name whose thing was replaced: neither is what the profile assigned.
    for (const other of this.#targets.values()) {
      if (other.kind !== target.kind || other.alias === target.alias) continue;
      const o = this.#lookup(other);
      if (o && o.id === seen.id && o.accountId === seen.accountId && o.zoneId === seen.zoneId) throw new IdentityRefusal('OWNERSHIP_MISMATCH');
    }
    if ((this.#pinned.get(target.alias) ?? seen.id) !== seen.id) throw new IdentityRefusal('OWNERSHIP_MISMATCH');
    const age = now - seen.observedAt;
    if (!allowStale && !(age >= -this.#limits.clockSkewMs && age <= this.#limits.ownershipMaxAgeMs)) throw new IdentityRefusal('OWNERSHIP_STALE');
    this.#pinned.set(target.alias, seen.id);
    return seen;
  }

  /** A directory that fails has observed nothing. Its error may hold anything, so it goes no further. */
  #lookup(target: Target): Observation | null {
    try { return this.#options.directory.lookup(target.ref); } catch { return null; }
  }

  // ---- References that die with the session -------------------------------

  /** Stores a value and returns an opaque reference. `boundTo` is whatever must be the same when it comes back, such as query and page size. */
  issue(session: TrustedSession, kind: Exclude<ReferenceKind, 'handle'>, value: unknown, options: { readonly boundTo: unknown; readonly ttlMs: number }): string {
    const { now, expiresAt } = this.#live(session);
    if (!(options.ttlMs > 0)) throw new RangeError('a reference needs a lifetime');
    return this.#issue(session, kind, deepFreeze(structuredClone(value)), digestJson(options.boundTo), Math.min(expiresAt, now + options.ttlMs));
  }

  redeem(session: TrustedSession, kind: ReferenceKind, ref: string, boundTo?: unknown): unknown {
    const { now } = this.#live(session);
    const r = this.#references.get(ref);
    // Another session's reference, another kind and no reference at all look the same.
    if (!r || r.kind !== kind || r.sessionRef !== session.ref || r.expiresAt <= now) throw new IdentityRefusal('HANDLE_NOT_FOUND');
    if (r.boundTo !== (kind === 'handle' ? '' : digestJson(boundTo ?? null))) throw new IdentityRefusal('BINDING_MISMATCH');
    return r.value;
  }

  #issue(session: TrustedSession, kind: ReferenceKind, value: unknown, boundTo: string, expiresAt: number): string {
    const now = this.#now();
    if (this.#references.size >= this.#limits.maxReferences) for (const [k, r] of this.#references) if (r.expiresAt <= now) this.#references.delete(k);
    if (this.#references.size >= this.#limits.maxReferences) throw new IdentityRefusal('CAPACITY');
    const ref = `${kind === 'cursor' ? 'cur' : 'ref'}_${this.#options.ids()}`;
    if (this.#references.has(ref)) throw new Error('the id source repeated itself');
    this.#references.set(ref, { kind, sessionRef: session.ref, boundTo, expiresAt, value });
    return ref;
  }

  // ---- Operations, grants and credentials ---------------------------------

  /** The profile's entry for an operation. Being listed is necessary and never sufficient. */
  allowedOperation(session: TrustedSession, operation: string, variant: string, risk: Risk): AllowedOp {
    this.#live(session);
    const entry = this.#profile.allowedOps.find((o) => o.operation === operation && o.variant === variant);
    if (!entry || !RISKS.includes(risk) || RISKS.indexOf(risk) > RISKS.indexOf(entry.maxRisk)) throw new IdentityRefusal('OPERATION_NOT_ALLOWED');
    return entry;
  }

  /** The installed profile, for broker code that builds a graph or a plan from it. Holds broker references, so never return it to a caller. */
  profile(session: TrustedSession): ProjectProfile {
    this.#live(session);
    return this.#profile;
  }

  #status(slot: Slot): CredentialStatus | null {
    const ref = this.#profile.credentialRefs[slot]?.ref;
    if (ref === undefined) return null;
    let s: CredentialStatus;
    try { s = this.#options.credentials.status(ref); } catch { throw new IdentityRefusal('CREDENTIALS_UNAVAILABLE'); }
    this.#seenGeneration.set(ref, Math.max(s.generation, this.#seenGeneration.get(ref) ?? 0));
    const revoked = this.#state.credentials.some((c) => c.ref === ref && s.generation <= c.generation);
    return revoked && s.state === 'active' ? { ...s, state: 'revoked' } : s;
  }

  /** What the credential store alone says. Token health can only make this worse. */
  #slotState(slot: Slot, status: CredentialStatus, now: number): SlotState {
    if (!this.#profile.credentialRefs[slot]) return 'missing';
    if (status.state !== 'active') return status.state;
    return status.expiresAt !== null && status.expiresAt <= now ? 'expired' : 'active';
  }

  #usable(slot: Slot, now: number): { ref: string; status: CredentialStatus } {
    const ref = this.#profile.credentialRefs[slot]?.ref;
    const status = this.#status(slot);
    // There is no other slot to fall back to.
    if (ref === undefined || status === null || status.state === 'missing') throw new IdentityRefusal('SLOT_NOT_CONFIGURED');
    const state = this.#slotState(slot, status, now);
    if (state === 'revoked') throw new IdentityRefusal('CREDENTIAL_REVOKED');
    if (state !== 'active') throw new IdentityRefusal('CREDENTIAL_EXPIRED');
    return { ref, status };
  }

  /** Asks the provider whether the token in a slot works. The answer never adds a permission. */
  async checkTokenHealth(slot: Slot): Promise<SlotState> {
    const now = this.#ready();
    const { ref, status } = this.#usable(slot, now);
    const { tokenType, accountAlias } = this.#profile.credentialRefs[slot]!;
    const request = verifyRequest(tokenType, this.#observe(this.#targets.get(accountAlias)!).accountId);
    const epoch = this.#epoch;
    const order = ++this.#checks;
    let health: TokenHealth;
    try {
      const secret = await this.#options.credentials.open(ref, status.generation);
      // Read inside the callback, so only the four safe fields leave it.
      health = await secret.use(async (material) => {
        // Opening may have taken a while. A credential that was revoked meanwhile is not sent.
        this.#ready();
        if (epoch !== this.#epoch) throw new IdentityRefusal('SESSION_STALE');
        return readTokenHealth(await this.#options.verifier(request, material), status.generation, now);
      });
    } catch { if (this.#epoch !== epoch) throw new IdentityRefusal('SESSION_STALE'); throw new IdentityRefusal('TOKEN_HEALTH_UNAVAILABLE'); }
    this.#ready();
    if (epoch !== this.#epoch) throw new IdentityRefusal('SESSION_STALE');
    // Answers can overtake each other. The check that started last counts.
    const newer = this.#health.get(slot);
    if (newer && newer.order > order) return newer.state;
    this.#health.set(slot, { ...health, order });
    return health.state;
  }

  /** The slot's state with everything known: store, revocations, and the last health check if it is fresh. */
  slotState(session: TrustedSession, slot: Slot): { readonly state: SlotState; readonly expiresAt: number | null; readonly checkedAt: number | null } {
    const { now } = this.#live(session);
    const status = this.#status(slot);
    if (!status) return { state: 'missing', expiresAt: null, checkedAt: null };
    const health = this.#health.get(slot);
    const own = this.#slotState(slot, status, now);
    const expiries = [status.expiresAt, health?.expiresAt ?? null].filter((t) => t !== null);
    const expiresAt = expiries.length ? Math.min(...expiries) : null;
    const checkedAt = health?.checkedAt ?? null;
    if (own !== 'active') return { state: own, expiresAt, checkedAt };
    if (!health) return { state: 'unknown', expiresAt, checkedAt };
    if (expiresAt !== null && expiresAt <= now) return { state: 'expired', expiresAt, checkedAt };
    return { state: now - health.checkedAt > this.#limits.healthMaxAgeMs ? 'stale' : health.state, expiresAt, checkedAt };
  }

  /** Every attested grant, split by whether it may be relied on now. */
  grants(session: TrustedSession): { readonly verified: readonly VerifiedGrant[]; readonly unknown: readonly UnknownGrant[] } {
    const { now } = this.#live(session);
    const verified: VerifiedGrant[] = [];
    const unknown: UnknownGrant[] = [];
    for (const g of this.#manifest.grants) {
      const { slot, permissionGroup, scopeAlias, expiresAt } = g;
      // What was attested says nothing about a credential that nobody has checked, or not for too long. A lease refuses that too, with a word of its own.
      const reason = this.#grantProblem(g, now) ?? (this.slotState(session, slot).state === 'active' ? null : 'CREDENTIAL_NOT_ACTIVE');
      if (reason === null) verified.push({ slot, permissionGroup, scopeAlias, expiresAt });
      else unknown.push({ slot, permissionGroup, scopeAlias, reason });
    }
    return { verified, unknown };
  }

  #grantProblem(g: Grant, now: number): UnknownGrantReason | null {
    const status = this.#status(g.slot);
    if (!status || status.state === 'missing') return 'SLOT_NOT_CONFIGURED';
    if (this.#slotState(g.slot, status, now) !== 'active' || ['inactive', 'expired'].includes(this.#health.get(g.slot)?.state ?? '')) return 'CREDENTIAL_NOT_ACTIVE';
    if (g.status !== 'verified') return 'NOT_ATTESTED';
    if (instant(g.expiresAt) <= now) return 'EXPIRED';
    if (!this.#options.support.some((s) => s.permissionGroup === g.permissionGroup && s.slots.includes(g.slot))) return 'PROVIDER_SUPPORT_UNCONFIRMED';
    return null;
  }

  /** Lends a credential for one target, after every check that needs no provider call. */
  async lease(session: TrustedSession, asked: LeaseRequest): Promise<CredentialLease> {
    // A copy, so that nobody can change what is being asked for between the checks.
    const request: LeaseRequest = Object.freeze({ slot: asked.slot, permissionGroup: asked.permissionGroup, ref: asked.ref });
    const check = (): { ref: string; status: CredentialStatus; expiresAt: number | null } => {
      const { now } = this.#live(session);
      const target = this.#target(session, request.ref);
      this.#observe(target);
      // First, so that a caller without permission learns nothing about the slot.
      if (!(this.#options.gate ?? READ_ONLY_GATE).permits(session, request)) throw new IdentityRefusal('GATE_DENIED');
      const { ref, status } = this.#usable(request.slot, now);
      const { state, expiresAt } = this.slotState(session, request.slot);
      if (state === 'expired') throw new IdentityRefusal('CREDENTIAL_EXPIRED');
      if (state === 'inactive') throw new IdentityRefusal('CREDENTIAL_INACTIVE');
      // A grant covers the account or zone it names. An account grant says nothing about the zones in it.
      const scopeAlias = target.kind === 'account' || target.kind === 'zone' ? target.alias : target.parentAlias;
      if (!this.#manifest.grants.some((g) => g.slot === request.slot && g.permissionGroup === request.permissionGroup && g.scopeAlias === scopeAlias && this.#grantProblem(g, now) === null)) throw new IdentityRefusal('GRANT_NOT_VERIFIED');
      if (state !== 'active') throw new IdentityRefusal('TOKEN_HEALTH_STALE');
      return { ref, status, expiresAt };
    };
    const { ref, status, expiresAt } = check();
    let secret: SecretValue;
    try { secret = await this.#options.credentials.open(ref, status.generation); } catch { throw new IdentityRefusal('CREDENTIALS_UNAVAILABLE'); }
    // The store may have taken a while. Anything that changed meanwhile ended the session.
    check();
    return new CredentialLease(request.slot, expiresAt, secret, check);
  }
}

