// Invented tenants for tests. Nothing here is an account, a zone or a token,
// and every id and key is derived from a printed seed, so none can be secret.
import { createHmac, createPrivateKey, createPublicKey, type KeyObject } from 'node:crypto';
import { ManualClock } from '../../../core/clock.ts';
import { sha256 } from '../../../core/digest.ts';
import { ProfileAuthority, type AuthorityOptions, type Limits, type Observation, type ProviderSupport, type RevocationState, type RevocationStore, type TrustedSession } from './authority.ts';
import { SLOTS, type Environment, type Grant, type GrantManifest, type ProjectProfile, type SessionAssertion, type Slot } from './contract.ts';
import { SecretValue, type CredentialProvider, type CredentialStatus, type VerifyRequest } from './credentials.ts';
import { signDocument, type KeyRole, type SignedDocument, type TrustedKey } from './signing.ts';

export type Tenant = 'alpha' | 'beta';
/** Every synthetic credential contains this text, so a leak is easy to find. */
export const CANARY = 'SYNTHETIC-CANARY';
export const AUDIENCE = 'broker:synthetic';

/** Deterministic, distinct and guessable. Tests only. */
export function seededIds(seed: string): () => string {
  let n = 0;
  return () => createHmac('sha256', seed).update(String(n++)).digest('hex').slice(0, 32);
}

export const syntheticId = (label: string): string => sha256(`synthetic id ${label}`).slice(0, 32);

export function syntheticKey(label: string): { readonly privateKey: KeyObject; readonly publicKey: KeyObject } {
  const seed = Buffer.from(sha256(`synthetic key ${label}`), 'hex');
  const privateKey = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]), format: 'der', type: 'pkcs8' });
  return { privateKey, publicKey: createPublicKey(privateKey) };
}

interface Entry { generation: number; state: CredentialStatus['state']; expiresAt: number | null }

/** A credential store with rotation, revocation, outages and a hook that runs while a credential is being opened. */
export class SyntheticVault implements CredentialProvider {
  readonly #entries = new Map<string, Entry>();
  offline = false;
  opened: { readonly ref: string; readonly generation: number }[] = [];
  duringOpen: (() => void) | null = null;

  add(ref: string, expiresAt: number | null): void { this.#entries.set(ref, { generation: 1, state: 'active', expiresAt }); }
  material(ref: string, generation: number): string { return `${CANARY}-${ref.replace(':', '-')}-g${generation}`; }
  rotate(ref: string, expiresAt: number | null): void {
    const e = this.#entry(ref);
    this.#entries.set(ref, { generation: e.generation + 1, state: 'active', expiresAt });
  }
  revoke(ref: string): void { this.#entry(ref).state = 'revoked'; }
  remove(ref: string): void { this.#entries.delete(ref); }

  status(ref: string): CredentialStatus {
    if (this.offline) throw new Error(`synthetic outage at vault/path/${ref}`);
    const e = this.#entries.get(ref);
    return e ? { ...e } : { generation: 0, state: 'missing', expiresAt: null };
  }
  async open(ref: string, generation: number): Promise<SecretValue> {
    if (this.offline) throw new Error(`synthetic outage at vault/path/${ref}`);
    this.opened.push({ ref, generation });
    this.duringOpen?.();
    return new SecretValue(this.material(ref, generation));
  }
  #entry(ref: string): Entry {
    const e = this.#entries.get(ref);
    if (!e) throw new Error('no such synthetic credential');
    return e;
  }
}

/** Keeps the revocation record as text, as a file would. */
export class SyntheticStateStore implements RevocationStore {
  text: string | null = null;
  failSave = false;
  load(): unknown { return this.text === null ? null : (JSON.parse(this.text) as unknown); }
  save(state: RevocationState): void {
    if (this.failSave) throw new Error('synthetic disk failure');
    this.text = JSON.stringify(state);
  }
}

const HOUR = 3_600_000;
const iso = (ms: number): string => new Date(ms).toISOString();

const GROUPS: Readonly<Record<Slot, readonly (readonly [string, 'main' | 'site'])[]>> = {
  read: [['Workers Scripts Read', 'main'], ['D1 Read', 'main'], ['Zone Read', 'site'], ['DNS Read', 'site'], ['Zone Settings Read', 'site'], ['Zone WAF Read', 'site']],
  'sensitive-read': [['Access Apps and Policies Read', 'main'], ['Zero Trust Read', 'main']],
  development: [['Workers Scripts Write', 'main']],
  production: [['Workers Scripts Write', 'main'], ['DNS Write', 'site'], ['Zone WAF Write', 'site']],
  destructive: [['D1 Write', 'main']],
};
export const SYNTHETIC_SUPPORT: readonly ProviderSupport[] = [...new Set(SLOTS.flatMap((s) => GROUPS[s].map(([g]) => g)))]
  .map((permissionGroup) => ({ permissionGroup, slots: SLOTS.filter((s) => GROUPS[s].some(([g]) => g === permissionGroup)) }));

export interface TenantOptions {
  readonly environment?: Environment;
  readonly clock?: ManualClock;
  readonly slots?: readonly Slot[];
  readonly tokenType?: 'user' | 'account';
  readonly profile?: Partial<ProjectProfile>;
  readonly grants?: readonly Grant[];
  readonly authority?: Partial<AuthorityOptions>;
  readonly limits?: Partial<Limits>;
}

/** The unsigned documents of one tenant. Both tenants use the same aliases and different ids throughout. */
export function syntheticDocuments(tenant: Tenant, now: number, options: TenantOptions = {}): { profile: ProjectProfile; manifest: GrantManifest } {
  const environment = options.environment ?? 'development';
  const id = (name: string): string => `${tenant}-${environment}-${name}`;
  const slots = options.slots ?? SLOTS;
  const cred = (slot: Slot): ProjectProfile['credentialRefs']['read'] => ({ ref: `cred-ref:${id(slot)}`, tokenType: options.tokenType ?? 'account', accountAlias: 'main' });
  const profile: ProjectProfile = {
    schema: 'sceno.cloudflare.project-profile/v1', version: 1, project: `${tenant}-stage`, environment, policyRevision: 'policy-1',
    issuedAt: iso(now - HOUR), expiresAt: iso(now + 720 * HOUR),
    accountAliases: [{ alias: 'main', ref: `acct-ref:${id('main')}` }],
    zoneAllowlist: [{ alias: 'site', ref: `zone-ref:${id('site')}`, accountAlias: 'main' }],
    resources: [
      { alias: 'web', kind: 'pages-project', ref: `res-ref:${id('web')}`, parentAlias: 'main' },
      { alias: 'api', kind: 'worker', ref: `res-ref:${id('api')}`, parentAlias: 'main' },
      { alias: 'scenes', kind: 'd1', ref: `res-ref:${id('scenes')}`, parentAlias: 'main' },
      { alias: 'assets', kind: 'r2', ref: `res-ref:${id('assets')}`, parentAlias: 'main' },
      { alias: 'generation', kind: 'queue', ref: `res-ref:${id('generation')}`, parentAlias: 'main' },
      { alias: 'scene-graph', kind: 'durable-object', ref: `res-ref:${id('scene-graph')}`, parentAlias: 'main' },
      { alias: 'api-route', kind: 'route', ref: `res-ref:${id('api-route')}`, parentAlias: 'site' },
      { alias: 'www', kind: 'dns-record', ref: `res-ref:${id('www')}`, parentAlias: 'site' },
    ],
    bindingEdges: [
      { from: 'web', to: 'api', relation: 'binds' }, { from: 'api', to: 'scenes', relation: 'binds' }, { from: 'api', to: 'assets', relation: 'binds' },
      { from: 'api', to: 'generation', relation: 'produces' }, { from: 'api', to: 'generation', relation: 'consumes' },
      { from: 'api', to: 'scene-graph', relation: 'binds' }, { from: 'api-route', to: 'api', relation: 'routesTo' },
    ],
    credentialRefs: Object.fromEntries(slots.map((s) => [s, cred(s)])) as ProjectProfile['credentialRefs'],
    allowedOps: [
      { operation: 'identity.inspect', variant: 'profile', maxRisk: 'R' }, { operation: 'identity.inspect', variant: 'tokenHealth', maxRisk: 'S' }, { operation: 'identity.inspect', variant: 'permissions', maxRisk: 'S' },
      { operation: 'inventory.list', variant: 'all', maxRisk: 'R' }, { operation: 'worker.inspect', variant: 'settings', maxRisk: 'R' },
    ],
    budgets: { callsPerMinute: 60, concurrentCalls: 4, pagesPerJob: 10, spendMicroUsd: 0 },
    ...options.profile,
  };
  const manifest: GrantManifest = {
    schema: 'sceno.cloudflare.grant-manifest/v1', project: profile.project, environment, profileVersion: profile.version, policyRevision: profile.policyRevision,
    attestedBy: 'person:synthetic-owner', issuedAt: iso(now - HOUR), expiresAt: iso(now + 240 * HOUR),
    grants: options.grants ?? slots.flatMap((slot) => GROUPS[slot].map(([permissionGroup, scopeAlias]): Grant => ({
      slot, permissionGroup, scopeAlias, status: 'verified', evidenceRef: 'evidence:synthetic-scope-review', expiresAt: iso(now + 240 * HOUR),
    }))),
  };
  return { profile, manifest };
}

/** One installed tenant and every control a test needs over it. */
export class SyntheticTenant {
  readonly clock: ManualClock;
  readonly vault = new SyntheticVault();
  readonly state = new SyntheticStateStore();
  readonly directory = new Map<string, Observation>();
  /** Every request that would have left the broker, in order. */
  readonly calls: VerifyRequest[] = [];
  /** What the provider answers to a verify request. */
  verifyAnswer: (request: VerifyRequest) => unknown = () => ({ success: true, errors: [], messages: [], result: { id: syntheticId(`token of ${this.tenant}`), status: 'active' } });
  readonly profile: ProjectProfile;
  readonly manifest: GrantManifest;
  readonly tenant: Tenant;
  readonly #options: TenantOptions;
  authority: ProfileAuthority;
  #sessions = 0;

  constructor(tenant: Tenant, options: TenantOptions = {}) {
    this.tenant = tenant;
    this.#options = options;
    this.clock = options.clock ?? new ManualClock();
    ({ profile: this.profile, manifest: this.manifest } = syntheticDocuments(tenant, this.clock.now(), options));
    for (const c of Object.values(this.profile.credentialRefs)) this.vault.add(c.ref, this.clock.now() + 240 * HOUR);
    this.observeAll();
    this.authority = this.start({ firstEnrollment: true });
  }

  /** Starts a broker on what is stored now, as a restart would. */
  start(extra: Partial<AuthorityOptions> = {}): ProfileAuthority {
    this.authority = new ProfileAuthority({
      audience: AUDIENCE, trustedKeys: this.trustedKeys(), profile: this.sign('installation', this.profile), grants: this.sign('operator', this.manifest),
      support: SYNTHETIC_SUPPORT, credentials: this.vault, directory: { lookup: (ref) => this.directory.get(ref) ?? null }, state: this.state, clock: this.clock,
      ids: seededIds(`${this.tenant} ${this.profile.environment} ${this.clock.now()} ${this.state.text?.length ?? 0}`),
      verifier: async (request) => { this.calls.push(request); return this.verifyAnswer(request); },
      ...(this.#options.limits ? { limits: this.#options.limits } : {}), ...this.#options.authority, ...extra,
    });
    return this.authority;
  }

  trustedKeys(): TrustedKey[] {
    return (['installation', 'operator', 'session'] as const).map((role) => ({ keyId: `${this.tenant}-${role}`, role, issuer: `${this.tenant}-${role}-issuer`, publicKey: syntheticKey(`${this.tenant} ${role}`).publicKey }));
  }
  sign(role: KeyRole, body: unknown): SignedDocument { return signDocument(role, `${this.tenant}-${role}`, syntheticKey(`${this.tenant} ${role}`).privateKey, body); }

  /** Records an observation, made now, of every assigned account, zone and resource. */
  observeAll(): void {
    const p = this.profile;
    const now = this.clock.now();
    const accountId = syntheticId(p.accountAliases[0]!.ref);
    const zoneId = syntheticId(p.zoneAllowlist[0]?.ref ?? 'no zone');
    for (const a of p.accountAliases) this.directory.set(a.ref, { id: accountId, accountId, zoneId: null, observedAt: now });
    for (const z of p.zoneAllowlist) this.directory.set(z.ref, { id: zoneId, accountId, zoneId, observedAt: now });
    for (const r of p.resources) this.directory.set(r.ref, { id: syntheticId(r.ref), accountId, zoneId: r.parentAlias === 'main' ? null : zoneId, observedAt: now });
  }

  assertion(change: Partial<SessionAssertion> = {}): SessionAssertion {
    const now = this.clock.now();
    const n = (++this.#sessions).toString(16).padStart(12, '0');
    return {
      schema: 'sceno.cloudflare.session-assertion/v1', sessionId: `00000000-0000-4000-8000-${n}`, issuer: `${this.tenant}-session-issuer`, ...this.authority.challenge(),
      subject: 'agent:synthetic-builder', role: 'observer', entitlements: [], issuedAt: iso(now), expiresAt: iso(now + HOUR), ...change,
    };
  }
  session(change: Partial<SessionAssertion> = {}): TrustedSession { return this.authority.openSession(this.sign('session', this.assertion(change))); }

  /** Checks token health for every configured slot. */
  async healthy(): Promise<this> {
    for (const slot of SLOTS) if (this.profile.credentialRefs[slot]) await this.authority.checkTokenHealth(slot);
    return this;
  }
}

