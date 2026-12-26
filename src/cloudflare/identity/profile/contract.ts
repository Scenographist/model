import { readFileSync } from 'node:fs';
import { canonicalJson, isPlainObject, validate, type Schema } from '../../../core/json-schema.ts';
import { IdentityRefusal, type RefusalCode } from './refusals.ts';

export const ENVIRONMENTS = ['development', 'preview', 'production'] as const;
export type Environment = (typeof ENVIRONMENTS)[number];
export const SLOTS = ['read', 'sensitive-read', 'development', 'production', 'destructive'] as const;
export type Slot = (typeof SLOTS)[number];
/** The policy classes of #62, lowest first. */
export const RISKS = ['L', 'R', 'S', 'D', 'H', 'X'] as const;
export type Risk = (typeof RISKS)[number];
export type Relation = 'owns' | 'routesTo' | 'binds' | 'produces' | 'consumes' | 'deploys' | 'dependsOn';
/** The names of the operation catalogue (#73) for everything a profile can assign. */
export type ResourceKind =
  | 'project' | 'account' | 'zone' | 'worker' | 'route' | 'domain' | 'pages-project' | 'd1' | 'r2' | 'kv' | 'queue' | 'durable-object'
  | 'vectorize' | 'ai-model' | 'ai-gateway' | 'workflow' | 'container' | 'dns-record' | 'ruleset' | 'access-app' | 'access-policy' | 'api-operation' | 'gateway-rule';
/** What belongs to an assigned resource and is changed on its own. A profile names only the owner, and a handle names the part. */
export const PART_OF = Object.freeze({ 'worker-build': 'worker', 'worker-version': 'worker', 'worker-deployment': 'worker', 'pages-deployment': 'pages-project', 'queue-consumer': 'queue' } as const satisfies Record<string, ResourceKind>);
export type HandleKind = ResourceKind | keyof typeof PART_OF;
/** The kind that the profile lists for it: the owner of a part, and anything else itself. */
export const ownerKind = (kind: HandleKind): ResourceKind => (Object.hasOwn(PART_OF, kind) ? PART_OF[kind as keyof typeof PART_OF] : kind as ResourceKind);
export type Role = 'observer' | 'developer' | 'operator' | 'approver';

export interface CredentialRef { readonly ref: string; readonly tokenType: 'user' | 'account'; readonly accountAlias: string }
export interface AllowedOp { readonly operation: string; readonly variant: string; readonly maxRisk: Risk }
export interface Budgets { readonly callsPerMinute: number; readonly concurrentCalls: number; readonly pagesPerJob: number; readonly spendMicroUsd: number }

export interface ProjectProfile {
  readonly schema: 'sceno.cloudflare.project-profile/v1';
  readonly version: number;
  readonly project: string;
  readonly environment: Environment;
  readonly policyRevision: string;
  readonly issuedAt: string;
  readonly expiresAt: string;
  readonly accountAliases: readonly { readonly alias: string; readonly ref: string }[];
  readonly zoneAllowlist: readonly { readonly alias: string; readonly ref: string; readonly accountAlias: string }[];
  readonly resources: readonly { readonly alias: string; readonly kind: ResourceKind; readonly ref: string; readonly parentAlias: string }[];
  readonly bindingEdges: readonly { readonly from: string; readonly to: string; readonly relation: Relation }[];
  readonly credentialRefs: { readonly read: CredentialRef } & { readonly [slot in Slot]?: CredentialRef };
  readonly allowedOps: readonly AllowedOp[];
  readonly budgets: Budgets;
}

export interface Grant {
  readonly slot: Slot;
  readonly permissionGroup: string;
  readonly scopeAlias: string;
  readonly status: 'verified' | 'unknown';
  readonly evidenceRef: string;
  readonly expiresAt: string;
}

export interface GrantManifest {
  readonly schema: 'sceno.cloudflare.grant-manifest/v1';
  readonly project: string;
  readonly environment: Environment;
  readonly profileVersion: number;
  readonly policyRevision: string;
  readonly attestedBy: string;
  readonly issuedAt: string;
  readonly expiresAt: string;
  readonly grants: readonly Grant[];
}

export interface SessionAssertion {
  readonly schema: 'sceno.cloudflare.session-assertion/v1';
  readonly sessionId: string;
  readonly issuer: string;
  readonly audience: string;
  readonly subject: string;
  readonly role: Role;
  readonly entitlements: readonly 'sensitive-read'[];
  readonly project: string;
  readonly environment: Environment;
  readonly policyRevision: string;
  readonly epoch: string;
  readonly issuedAt: string;
  readonly expiresAt: string;
}

export interface ResourceHandle {
  readonly ref: string;
  readonly kind: HandleKind;
  readonly alias: string;
  readonly project: string;
  readonly environment: Environment;
  readonly policyRevision: string;
  readonly expiresAt: string;
}

export interface VerifiedGrant { readonly slot: Slot; readonly permissionGroup: string; readonly scopeAlias: string; readonly expiresAt: string }
export type UnknownGrantReason = 'NOT_ATTESTED' | 'EXPIRED' | 'SLOT_NOT_CONFIGURED' | 'PROVIDER_SUPPORT_UNCONFIRMED' | 'CREDENTIAL_NOT_ACTIVE';
export interface UnknownGrant { readonly slot: Slot; readonly permissionGroup: string; readonly scopeAlias: string; readonly reason: UnknownGrantReason }
export type SlotState = 'active' | 'expired' | 'inactive' | 'missing' | 'revoked' | 'stale' | 'unknown';

const load = (name: string): Schema =>
  JSON.parse(readFileSync(new URL(`../../../../contracts/cloudflare/identity/profile/${name}.v1.schema.json`, import.meta.url), 'utf8')) as Schema;

export const SCHEMAS = {
  profile: load('project-profile'),
  grants: load('grant-manifest'),
  session: load('session-assertion'),
  handle: load('resource-handle'),
  inspect: load('identity-inspect'),
} as const;

/** Copies through canonical JSON, so nothing the caller still holds can change what was checked. */
export function parse<T>(schema: Schema, value: unknown, code: RefusalCode): T {
  let copy: unknown;
  try { copy = JSON.parse(canonicalJson(value)); } catch { throw new IdentityRefusal(code, ['not JSON data']); }
  const { valid, errors } = validate(schema, copy);
  // Undeclared property names come from the caller, so only the position and the rule are reported.
  if (!valid) throw new IdentityRefusal(code, errors.slice(0, 5).map((e) => `${e.keyword} at ${safePointer(e.path)}`));
  return deepFreeze(copy) as T;
}

const safePointer = (path: string): string => (/^(\/[A-Za-z0-9-]{1,40})*$/.test(path) ? path || '/' : '(hidden)');

export function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value)) deepFreeze(v);
  }
  return value;
}

/** The instant a contract time names, or NaN when there is no such instant (31 February). */
export function instant(time: string): number {
  const ms = Date.parse(time);
  return Number.isFinite(ms) && new Date(ms).toISOString() === time ? ms : Number.NaN;
}

/** Provider ids are 32 hex digits. One in place of a name would publish it. */
const PROVIDER_ID = /^[0-9a-f]{32}$/;

/** What the schema cannot say: names resolve, nothing is ambiguous, and slots are separate. */
export function profileProblems(p: ProjectProfile): string[] {
  const problems: string[] = [];
  const accounts = new Set(p.accountAliases.map((a) => a.alias));
  const zones = new Set(p.zoneAllowlist.map((z) => z.alias));
  const all = [...p.accountAliases, ...p.zoneAllowlist, ...p.resources];
  const aliases = new Set(all.map((r) => r.alias));
  if (aliases.size !== all.length || aliases.has(p.project)) problems.push('two entries share an alias');
  if (new Set(all.map((r) => r.ref)).size !== all.length) problems.push('two entries share a reference');
  if ([p.project, ...aliases].some((a) => PROVIDER_ID.test(a))) problems.push('an alias looks like a provider id');
  if (p.zoneAllowlist.some((z) => !accounts.has(z.accountAlias))) problems.push('a zone names an account that is not listed');
  if (p.resources.some((r) => r.kind === 'project' || r.kind === 'account' || r.kind === 'zone')) problems.push('projects, accounts and zones are not listed as resources');
  if (p.resources.some((r) => !accounts.has(r.parentAlias) && !zones.has(r.parentAlias))) problems.push('a resource names a parent that is not listed');
  if (p.bindingEdges.some((e) => e.from === e.to || !aliases.has(e.from) || !aliases.has(e.to))) problems.push('an edge has a missing or repeated end');
  const creds = Object.values(p.credentialRefs);
  if (new Set(creds.map((c) => c.ref)).size !== creds.length) problems.push('two slots share a credential');
  if (creds.some((c) => !accounts.has(c.accountAlias))) problems.push('a credential names an account that is not listed');
  if (new Set(p.allowedOps.map((o) => `${o.operation} ${o.variant}`)).size !== p.allowedOps.length) problems.push('an operation is listed twice');
  if (!(instant(p.issuedAt) < instant(p.expiresAt))) problems.push('the validity period is empty');
  return problems;
}

export function grantProblems(m: GrantManifest, p: ProjectProfile): string[] {
  const problems: string[] = [];
  const scopes = new Set([...p.accountAliases, ...p.zoneAllowlist].map((s) => s.alias));
  if (m.grants.some((g) => !scopes.has(g.scopeAlias))) problems.push('a grant names an account or zone that is not listed');
  const accountOf = (alias: string): string => p.zoneAllowlist.find((z) => z.alias === alias)?.accountAlias ?? alias;
  // The token of an account works only in that account. A user's token may reach several.
  if (m.grants.some((g) => { const c = p.credentialRefs[g.slot]; return c?.tokenType === 'account' && c.accountAlias !== accountOf(g.scopeAlias); })) problems.push('a grant lies outside the account that owns its token');
  const keys = m.grants.map((g) => `${g.slot} ${g.permissionGroup} ${g.scopeAlias}`);
  if (new Set(keys).size !== keys.length) problems.push('a grant is listed twice');
  if (!(instant(m.issuedAt) < instant(m.expiresAt)) || m.grants.some((g) => Number.isNaN(instant(g.expiresAt)))) problems.push('a validity period is empty');
  return problems;
}

/** The fields of an object, or null when it is not plain data with exactly these keys. */
export function exactFields<K extends string>(value: unknown, keys: readonly K[]): Record<K, unknown> | null {
  if (!isPlainObject(value)) return null;
  const own = Object.keys(value);
  return own.length === keys.length && keys.every((k) => Object.hasOwn(value, k)) ? (value as Record<K, unknown>) : null;
}
