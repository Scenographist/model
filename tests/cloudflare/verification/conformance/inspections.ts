/**
 * What `identity.inspect` (#75) must answer. Worked out by hand from
 * docs/cloudflare/identity/profile.md and the published output contract, by
 * somebody other than the author of the operation. The tenant is invented.
 *
 * `checkInspections(ask)` takes the way to ask, so that the same expectations
 * hold for the function itself and for a host in front of it.
 */
import { readFileSync } from 'node:fs';
import { type Schema, validate } from '../../../../src/core/json-schema.ts';
import { inspectIdentity, type TrustedSession } from '../../../../src/cloudflare/identity/profile/index.ts';
import type { Grant, ProjectProfile } from '../../../../src/cloudflare/identity/profile/contract.ts';
import { CANARY, SyntheticTenant, syntheticId } from '../../../../src/cloudflare/identity/profile/synthetic.ts';

export const VIEWS = ['profile', 'tokenHealth', 'permissions'] as const;
export type View = (typeof VIEWS)[number];
/** `approved`: the operator allowed this one view. Throws or returns the report, now or later. */
export type Ask = (t: SyntheticTenant, session: TrustedSession, input: { view: View }, approved: boolean) => unknown;
export const direct: Ask = (t, session, input, approved) => inspectIdentity(t.authority, session, input, (_s, _o, view) => approved && view === input.view);

const SCHEMA = JSON.parse(readFileSync(new URL('../../../../contracts/cloudflare/identity/profile/identity-inspect.v1.schema.json', import.meta.url), 'utf8')) as Schema;
const HOUR = 3_600_000, iso = (n: number): string => new Date(n).toISOString();
const ALL: ProjectProfile['allowedOps'] = VIEWS.map((variant) => ({ operation: 'identity.inspect', variant, maxRisk: variant === 'profile' ? 'R' as const : 'S' as const }));

/**
 * One account, one zone, a Worker and a DNS record. Two of the five slots have
 * a credential, and only reading was ever checked. Six grants, each with one
 * thing to notice. Two hours pass, so the short one has run out.
 */
async function tenant(change: Partial<ProjectProfile> = {}, name: 'alpha' | 'beta' = 'alpha'): Promise<SyntheticTenant> {
  const start = new SyntheticTenant(name).clock.now(), late = iso(start + 100 * HOUR);
  const grant = (slot: Grant['slot'], permissionGroup: string, scopeAlias: string, o: Partial<Grant> = {}): Grant => ({ slot, permissionGroup, scopeAlias, status: 'verified', evidenceRef: 'evidence:made-up', expiresAt: late, ...o });
  const t = new SyntheticTenant(name, {
    slots: ['read', 'production'],
    grants: [
      grant('read', 'Workers Scripts Read', 'main'),
      grant('read', 'DNS Read', 'site', { status: 'unknown' }),
      grant('read', 'Zone Read', 'site', { expiresAt: iso(start + HOUR) }),
      grant('read', 'Made Up Read', 'main'),
      grant('production', 'DNS Write', 'site'),
      grant('destructive', 'D1 Write', 'main'),
    ],
    profile: {
      resources: [{ alias: 'api', kind: 'worker', ref: `res-ref:${name}-api`, parentAlias: 'main' }, { alias: 'www', kind: 'dns-record', ref: `res-ref:${name}-www`, parentAlias: 'site' }],
      bindingEdges: [], allowedOps: ALL, ...change,
    },
  });
  t.clock.advance(2 * HOUR);
  t.observeAll();
  await t.authority.checkTokenHealth('read');
  t.calls.length = 0;
  return t;
}
const open = (t: SyntheticTenant, o: { sensitive?: boolean; subject?: string } = {}): TrustedSession => t.session({ entitlements: o.sensitive === false ? [] : ['sensitive-read'], ...(o.subject ? { subject: o.subject } : {}) });

const ALIASES = ['account main', 'dns-record www', 'project alpha-stage', 'worker api', 'zone site'];
/** The contract promises no order, so everything is sorted. */
const facts = (d: any) => ({
  view: d.view, active: d.active, aliases: d.aliases.map((a: any) => `${a.kind} ${a.alias}`).sort(), blocked: [...d.blockedReasons].sort(),
  relied: d.verifiedGrants.map((g: any) => `${g.slot} ${g.permissionGroup} on ${g.scopeAlias}`).sort(), not: d.unknownGrants.map((g: any) => `${g.permissionGroup}: ${g.reason}`).sort(), slots: (d.slots ?? []).map((s: any) => `${s.slot} ${s.state}`).sort(),
});
/** An unset slot is missing. A slot that nobody checked is unknown, and never active. */
const BLOCKED = ['SLOT_MISSING:destructive', 'SLOT_MISSING:development', 'SLOT_MISSING:sensitive-read', 'SLOT_UNKNOWN:production'];
export const EXPECTED: Readonly<Record<View, ReturnType<typeof facts>>> = {
  // Whoever may only read ordinary things hears nothing of the credentials.
  profile: { view: 'profile', active: true, aliases: ALIASES, blocked: [], relied: [], not: [], slots: [] },
  // A token that works says nothing about permissions, so this view lists none.
  tokenHealth: { view: 'tokenHealth', active: true, aliases: ALIASES, blocked: BLOCKED, relied: [], not: [], slots: ['destructive missing', 'development missing', 'production unknown', 'read active', 'sensitive-read missing'] },
  // Attested, in force, known at the provider and with an active credential: that is one of six.
  permissions: {
    view: 'permissions', active: true, aliases: ALIASES, blocked: BLOCKED, relied: ['read Workers Scripts Read on main'], slots: [],
    not: ['D1 Write: SLOT_NOT_CONFIGURED', 'DNS Read: NOT_ATTESTED', 'DNS Write: CREDENTIAL_NOT_ACTIVE', 'Made Up Read: PROVIDER_SUPPORT_UNCONFIRMED', 'Zone Read: EXPIRED'],
  },
};

const text = (v: unknown): string => JSON.stringify(v, (_k, x: unknown) => (x instanceof Error ? { ...x, name: x.name, message: x.message, stack: undefined } : x));
/** What must never come out: credentials, provider ids, broker references and anything of the other tenant. */
const leaks = (t: SyntheticTenant, v: unknown): string[] => [CANARY, 'vault/path', 'evidence:', 'beta', ...[...t.profile.accountAliases, ...t.profile.zoneAllowlist, ...t.profile.resources, ...Object.values(t.profile.credentialRefs)].flatMap((x) => [x.ref, syntheticId(x.ref)]), syntheticId(`token of ${t.tenant}`)]
  .filter((s) => text(v).includes(s)).map((s) => `shows ${s}`);
interface Said { data?: any; no?: string; error?: unknown }
const said = async (f: () => unknown): Promise<Said> => { try { return { data: await f() }; } catch (error) { return { no: String((error as { code?: unknown }).code), error }; } };

type Row = readonly [name: string, run: (ask: Ask, view: View, codes?: readonly string[]) => Promise<string[]>];
const expectNo = (r: Said, ...codes: string[]): string[] => (r.no === undefined ? ['it answered'] : codes.includes(r.no) ? [] : [`refused with ${r.no}, not ${codes.join(' or ')}`]);
const refusing = (codes: (view: View) => string[], build: () => Promise<[SyntheticTenant, TrustedSession, boolean]>): Row[1] => async (ask, view, own) => {
  const [t, s, approved] = await build(), r = await said(() => ask(t, s, { view }, approved)), direct = codes(view), want = direct.length && own ? own : direct;
  // No codes means that this view does not mind.
  return [...(want.length ? expectNo(r, ...want) : r.no === undefined ? [] : [`refused with ${r.no}`]), ...leaks(t, r)];
};
const onlySensitive = (code: string) => (view: View): string[] => (view === 'profile' ? [] : [code]);

const ROWS: readonly Row[] = [
  ['success', async (ask, view) => {
    const t = await tenant(), s = open(t), r = await said(() => ask(t, s, { view }, true));
    if (r.no !== undefined) return [`refused with ${r.no}`];
    const seen = facts(r.data), e = JSON.stringify(seen) === JSON.stringify(Object.fromEntries(Object.keys(seen).map((k) => [k, EXPECTED[view][k as keyof typeof seen]]))) ? [] : [`expected ${JSON.stringify(EXPECTED[view])}, got ${JSON.stringify(seen)}`];
    if (r.data.expiresAt !== iso(t.clock.now() + HOUR)) e.push('it does not end with the session');
    for (const x of r.data.slots ?? []) if ((x.checkedAt === undefined) !== (x.slot !== 'read')) e.push(`${x.slot} has the wrong time of its check`);
    return [...e, ...validate(SCHEMA, r.data).errors.map((p) => `schema: ${JSON.stringify(p)}`), ...leaks(t, r), ...(t.calls.length || t.vault.opened.length > 1 ? ['the question used a credential'] : [])];
  }],
  ['nobody approved it', refusing(onlySensitive('GATE_DENIED'), async () => { const t = await tenant(); return [t, open(t), false]; })],
  ['the session lacks the right', refusing(onlySensitive('GATE_DENIED'), async () => { const t = await tenant(); return [t, open(t, { sensitive: false }), true]; })],
  ['the profile does not list it', refusing(() => ['OPERATION_NOT_ALLOWED'], async () => { const t = await tenant({ allowedOps: [{ operation: 'inventory.list', variant: 'all', maxRisk: 'R' }] }); return [t, open(t), true]; })],
  ['the profile lists it for less risk', refusing(onlySensitive('OPERATION_NOT_ALLOWED'), async () => { const t = await tenant({ allowedOps: VIEWS.map((variant) => ({ operation: 'identity.inspect', variant, maxRisk: 'R' as const })) }); return [t, open(t), true]; })],
  ['the session of another project', refusing(() => ['SESSION_INVALID', 'SESSION_STALE'], async () => { const t = await tenant(), other = await tenant({}, 'beta'); return [t, open(other), true]; })],
  ['the session ran out', refusing(() => ['SESSION_EXPIRED'], async () => { const t = await tenant(), s = open(t); t.clock.advance(HOUR); return [t, s, true]; })],
  ['the agent was revoked', refusing(() => ['SESSION_STALE', 'SUBJECT_REVOKED'], async () => { const t = await tenant(), s = open(t); t.authority.revokeSubject('agent:synthetic-builder'); return [t, s, true]; })],
  ['the profile was revoked', refusing(() => ['PROFILE_REVOKED'], async () => { const t = await tenant(), s = open(t); t.authority.revokeProfile(); return [t, s, true]; })],
  ['the credential was revoked', async (ask, view) => {
    const t = await tenant();
    t.authority.revokeCredential('read');
    const r = await said(() => ask(t, open(t), { view }, true));
    // Refusing is right too. Saying that reading works is not, and neither is a grant to rely on.
    const e = r.no !== undefined ? [] : [...(r.data.active ? ['it says that reading works'] : []), ...(r.data.verifiedGrants.length ? ['it lists a grant to rely on'] : []), ...(r.data.blockedReasons.length ? [] : ['it names no reason'])];
    if (view === 'profile' && r.data?.blockedReasons.some((b: string) => b.includes('REVOKED'))) e.push('the plain view tells why');
    return [...e, ...leaks(t, r)];
  }],
  ['the check is too old', async (ask, view) => {
    const t = await tenant();
    t.clock.advance(24 * HOUR);
    const r = await said(() => ask(t, open(t), { view }, true));
    return [...(r.no !== undefined ? [] : [...(r.data.active ? ['an old check counts as a new one'] : []), ...(r.data.verifiedGrants.length ? ['a grant rests on an old check'] : [])]), ...leaks(t, r)];
  }],
  ['the store is down', async (ask, view) => { const t = await tenant(), s = open(t); t.vault.offline = true; const r = await said(() => ask(t, s, { view }, true)); return [...(r.no === undefined ? ['it answered'] : r.no === 'undefined' ? ['the error of the store came through'] : []), ...leaks(t, r)]; }],
  ['a view that does not exist', async (ask, _view, own = ['REQUEST_INVALID']) => { const t = await tenant(), r = await said(() => ask(t, open(t), { view: `${CANARY}-secrets` as View }, true)); return [...expectNo(r, ...own), ...leaks(t, r)]; }],
];
export const INSPECT_CHECKS = ROWS.map(([name]) => name);

export interface InspectRow { readonly operation: string; readonly check: string; readonly problems: readonly string[] }
/** `codes`: by check, how something in front of the function names the refusal. That it refuses is the same. */
export async function checkInspections(ask: Ask = direct, only?: string, codes: Readonly<Record<string, readonly string[]>> = {}): Promise<InspectRow[]> {
  const out: InspectRow[] = [];
  for (const view of VIEWS) for (const [check, run] of ROWS) {
    const operation = `identity.inspect/${view}`;
    if (!only || only === `${view} ${check}`) out.push({ operation, check, problems: await run(ask, view, codes[check]).catch((e: unknown) => [`the check broke: ${String(e)}`]) });
  }
  return out;
}
