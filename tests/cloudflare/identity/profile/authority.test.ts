import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inspect } from 'node:util';
import { IdentityRefusal, inspectIdentity, signDocument, type LeaseRequest, type RefusalCode, type TrustedSession } from '../../../../src/cloudflare/identity/profile/index.ts';
import { CANARY, SYNTHETIC_SUPPORT, SyntheticTenant, syntheticDocuments, syntheticId, syntheticKey } from '../../../../src/cloudflare/identity/profile/synthetic.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const refuses = (code: RefusalCode, fn: () => unknown): void => {
  assert.throws(fn, (e) => { assert.ok(e instanceof IdentityRefusal, String(e)); assert.equal(e.code, code); return true; });
};
const refusesAsync = async (code: RefusalCode, fn: () => Promise<unknown>): Promise<void> => {
  await assert.rejects(fn, (e) => { assert.ok(e instanceof IdentityRefusal, String(e)); assert.equal(e.code, code); return true; });
};
const allowAll = { gate: { permits: () => true } };
const readApi = (t: SyntheticTenant, s: TrustedSession, change: Partial<LeaseRequest> = {}): LeaseRequest =>
  ({ slot: 'read', permissionGroup: 'Workers Scripts Read', ref: t.authority.resolve(s, { kind: 'worker', alias: 'api' }).ref, ...change });

test('a healthy read credential with a verified grant is lent to an adapter, and to nobody else', async () => {
  const t = await new SyntheticTenant('alpha').healthy();
  const s = t.session();
  const lease = await t.authority.lease(s, readApi(t, s));
  assert.equal(await lease.use((material) => material.startsWith(CANARY)), true);
  assert.ok(!`${JSON.stringify(lease)}${inspect(lease, { showHidden: true, depth: 9 })}`.includes(CANARY));
});

test('the same aliases under two tenants never resolve across the boundary', async () => {
  const a = await new SyntheticTenant('alpha').healthy();
  const b = await new SyntheticTenant('beta').healthy();
  const [sa, sb] = [a.session(), b.session()];
  const [ha, hb] = [a.authority.resolve(sa, { kind: 'worker', alias: 'api' }), b.authority.resolve(sb, { kind: 'worker', alias: 'api' })];
  assert.equal(ha.alias, hb.alias);
  assert.notEqual(ha.ref, hb.ref);
  assert.notEqual(a.authority.scope(sa, ha.ref).id, b.authority.scope(sb, hb.ref).id);
  refuses('HANDLE_NOT_FOUND', () => b.authority.open(sb, ha.ref));
  refuses('SESSION_STALE', () => b.authority.open(sa, ha.ref));
  // Documents of one tenant, signed by its own keys, open nothing at the other.
  refuses('SIGNATURE_UNTRUSTED', () => b.authority.openSession(a.sign('session', a.assertion())));
  refuses('INSTALLATION_MISMATCH', () => b.session({ project: 'alpha-stage' }));
  assert.deepEqual([a.calls.length, b.calls.length], [5, 5]);
});

test('a handle works only in the session that received it, and only if the session is the original object', () => {
  const t = new SyntheticTenant('alpha');
  const [one, two] = [t.session(), t.session()];
  const h = t.authority.resolve(one, { kind: 'd1', alias: 'scenes' });
  assert.equal(t.authority.resolve(one, { kind: 'd1', alias: 'scenes' }).ref, h.ref);
  refuses('HANDLE_NOT_FOUND', () => t.authority.open(two, h.ref));
  refuses('SESSION_STALE', () => t.authority.open({ ...one }, h.ref));
  refuses('HANDLE_NOT_FOUND', () => t.authority.open(one, 'ref_00000000000000000000000000000000'));
  t.authority.revokeSession(one);
  refuses('SESSION_STALE', () => t.authority.open(one, h.ref));
  assert.equal(t.authority.resolve(two, { kind: 'd1', alias: 'scenes' }).kind, 'd1');
});

test('an unassigned name gets one answer, whether it is absent, of another kind or another tenant\'s id', () => {
  const t = new SyntheticTenant('alpha');
  const s = t.session();
  for (const q of [{ kind: 'worker', alias: 'nope' }, { kind: 'd1', alias: 'api' }, { kind: 'zone', alias: syntheticId('zone-ref:beta-development-site') }, { kind: 'worker', alias: '__proto__' }] as const) refuses('NOT_ASSIGNED', () => t.authority.resolve(s, q));
});

test('edges need both ends and the exact relation', () => {
  const t = new SyntheticTenant('alpha');
  const s = t.session();
  const ref = (kind: 'worker' | 'd1' | 'pages-project', alias: string): string => t.authority.resolve(s, { kind, alias }).ref;
  const [web, api, db] = [ref('pages-project', 'web'), ref('worker', 'api'), ref('d1', 'scenes')];
  t.authority.assertEdge(s, web, api, 'binds');
  refuses('EDGE_NOT_ALLOWED', () => t.authority.assertEdge(s, api, web, 'binds'));
  refuses('EDGE_NOT_ALLOWED', () => t.authority.assertEdge(s, web, api, 'deploys'));
  refuses('EDGE_NOT_ALLOWED', () => t.authority.assertEdge(s, web, db, 'binds'));
  refuses('HANDLE_NOT_FOUND', () => t.authority.assertEdge(s, web, 'ref_00000000000000000000000000000000', 'binds'));
});

test('a rotated token cannot reuse an old cursor, plan, cached permission, handle or session', async () => {
  const t = await new SyntheticTenant('alpha').healthy();
  const s = t.session();
  const request = readApi(t, s);
  const lease = await t.authority.lease(s, request);
  const issued = (['cursor', 'plan', 'permission'] as const).map((kind) => [kind, t.authority.issue(s, kind, { page: 2 }, { boundTo: 'q', ttlMs: HOUR })] as const);
  for (const [kind, ref] of issued) assert.deepEqual(t.authority.redeem(s, kind, ref, 'q'), { page: 2 });

  t.vault.rotate(t.profile.credentialRefs.read.ref, t.clock.now() + HOUR);
  for (const [kind, ref] of issued) refuses('SESSION_STALE', () => t.authority.redeem(s, kind, ref, 'q'));
  await refusesAsync('SESSION_STALE', () => lease.use(() => 1));
  const next = t.session();
  for (const [kind, ref] of [...issued, ['handle', request.ref] as const]) refuses('HANDLE_NOT_FOUND', () => t.authority.redeem(next, kind, ref, 'q'));
  // Health belongs to the old generation, so it has to be checked again too.
  await refusesAsync('TOKEN_HEALTH_STALE', () => t.authority.lease(next, readApi(t, next)));
  await t.authority.checkTokenHealth('read');
  await (await t.authority.lease(next, readApi(t, next))).use((m) => assert.match(m, /-g2$/));
});

test('a reference comes back only for the same kind, the same request and within its lifetime', () => {
  const t = new SyntheticTenant('alpha');
  const s = t.session();
  const query = { operation: 'inventory.list', limit: 10 };
  const ref = t.authority.issue(s, 'cursor', { token: 'p2' }, { boundTo: query, ttlMs: MINUTE });
  assert.deepEqual(t.authority.redeem(s, 'cursor', ref, { limit: 10, operation: 'inventory.list' }), { token: 'p2' });
  refuses('BINDING_MISMATCH', () => t.authority.redeem(s, 'cursor', ref, { ...query, limit: 100 }));
  refuses('BINDING_MISMATCH', () => t.authority.redeem(s, 'cursor', ref));
  refuses('HANDLE_NOT_FOUND', () => t.authority.redeem(s, 'plan', ref, query));
  t.clock.advance(MINUTE);
  refuses('HANDLE_NOT_FOUND', () => t.authority.redeem(s, 'cursor', ref, query));
});

test('rotation, revocation or outage while a credential is being opened yields no lease', async () => {
  const cases: [string, (t: SyntheticTenant) => void, RefusalCode][] = [
    ['rotation', (t) => t.vault.rotate(t.profile.credentialRefs.read.ref, null), 'SESSION_STALE'],
    ['revocation in the store', (t) => t.vault.revoke(t.profile.credentialRefs.read.ref), 'SESSION_STALE'],
    ['revocation here', (t) => t.authority.revokeCredential('read'), 'SESSION_STALE'],
    ['subject revoked', (t) => t.authority.revokeSubject('agent:synthetic-builder'), 'SESSION_STALE'],
    ['outage', (t) => { t.vault.offline = true; }, 'CREDENTIALS_UNAVAILABLE'],
  ];
  for (const [name, change, code] of cases) {
    const t = await new SyntheticTenant('alpha').healthy();
    const s = t.session();
    const request = readApi(t, s);
    t.vault.duringOpen = () => { t.vault.duringOpen = null; change(t); };
    await assert.rejects(() => t.authority.lease(s, request), { code }, name);
  }
});

test('of fifty leases racing one rotation, none outlives it', async () => {
  const t = await new SyntheticTenant('alpha').healthy();
  const s = t.session();
  const request = readApi(t, s);
  let n = 0;
  t.vault.duringOpen = () => { if (++n === 25) t.vault.rotate(t.profile.credentialRefs.read.ref, null); };
  const settled = await Promise.allSettled(Array.from({ length: 50 }, async () => (await t.authority.lease(s, request)).use((m) => m)));
  for (const r of settled) assert.ok(r.status === 'rejected' && r.reason instanceof IdentityRefusal);
  assert.ok(t.vault.opened.length <= 55);
});

test('a revoked credential stays revoked after a restart, and a later rotation fills the slot', async () => {
  const t = await new SyntheticTenant('alpha').healthy();
  t.authority.revokeCredential('read');
  await refusesAsync('CREDENTIAL_REVOKED', () => t.authority.checkTokenHealth('read'));
  t.start();
  await refusesAsync('CREDENTIAL_REVOKED', () => t.authority.checkTokenHealth('read'));
  assert.equal(t.calls.length, 5, 'a revoked credential is never sent');
  t.vault.rotate(t.profile.credentialRefs.read.ref, null);
  assert.equal(await t.authority.checkTokenHealth('read'), 'active');
});

test('subjects and profiles stay revoked across a restart', () => {
  const t = new SyntheticTenant('alpha');
  t.authority.revokeSubject('agent:synthetic-builder');
  assert.deepEqual([t.authority.isRevoked('agent:synthetic-builder'), t.authority.isRevoked('person:reviewer')], [true, false]);
  refuses('SUBJECT_REVOKED', () => t.session());
  assert.equal(t.session({ subject: 'agent:other' }).subject, 'agent:other');
  t.start();
  refuses('SUBJECT_REVOKED', () => t.session());
  t.authority.revokeProfile();
  refuses('PROFILE_REVOKED', () => t.authority.challenge());
  refuses('PROFILE_REVOKED', () => t.start());
});

test('a lost, damaged or unsaved revocation record stops everything', () => {
  const t = new SyntheticTenant('alpha');
  const s = t.session();
  const good = t.state.text;
  for (const text of [null, '{}', '[]', 'x', good!.replace('"subjects":[]', '"subjects":[1]'), good!.replace('"profileRevoked":false,', '')]) {
    t.state.text = text;
    refuses('STATE_UNAVAILABLE', () => t.start());
  }
  t.state.text = good;
  t.start();
  const live = t.session();
  t.state.failSave = true;
  refuses('STATE_UNAVAILABLE', () => t.authority.revokeSubject('agent:x'));
  refuses('STATE_UNAVAILABLE', () => t.authority.resolve(live, { kind: 'worker', alias: 'api' }));
  refuses('STATE_UNAVAILABLE', () => t.authority.challenge());
  assert.notEqual(s, live);
});

test('a session assertion is good once, for one epoch, one broker and a bounded time', () => {
  const t = new SyntheticTenant('alpha');
  const now = t.clock.now();
  const at = (ms: number): string => new Date(now + ms).toISOString();
  const once = t.sign('session', t.assertion());
  t.authority.openSession(once);
  refuses('SESSION_REPLAYED', () => t.authority.openSession(once));
  const early = t.sign('session', t.assertion());
  t.authority.revokeSubject('agent:someone-else');
  refuses('SESSION_STALE', () => t.authority.openSession(early));
  const beforeRestart = t.sign('session', t.assertion());
  t.clock.advance(1);
  t.start();
  refuses('SESSION_STALE', () => t.authority.openSession(beforeRestart));

  refuses('AUDIENCE_MISMATCH', () => t.session({ audience: 'broker:other' }));
  refuses('ISSUER_UNTRUSTED', () => t.session({ issuer: 'beta-session-issuer' }));
  refuses('INSTALLATION_MISMATCH', () => t.session({ environment: 'production' }));
  refuses('SESSION_STALE', () => t.session({ policyRevision: 'policy-0' }));
  refuses('SESSION_INVALID', () => t.session({ role: 'approver' }));
  assert.equal(t.session({ role: 'approver', subject: 'person:synthetic-owner' }).role, 'approver');
  refuses('SESSION_NOT_CURRENT', () => t.session({ issuedAt: at(31_002) }));
  refuses('SESSION_NOT_CURRENT', () => t.session({ issuedAt: at(-HOUR), expiresAt: at(0) }));
  refuses('SESSION_NOT_CURRENT', () => t.session({ expiresAt: at(8 * HOUR + MINUTE) }));
  refuses('SESSION_NOT_CURRENT', () => t.session({ expiresAt: '2026-02-31T00:00:00.000Z' }));
  assert.ok(t.session({ issuedAt: at(29_000) }));
});

test('sessions end at the earliest expiry of assertion, profile and grants', () => {
  const t = new SyntheticTenant('alpha');
  const s = t.session();
  t.clock.advance(HOUR - 1);
  t.observeAll();
  t.authority.resolve(s, { kind: 'worker', alias: 'api' });
  t.clock.advance(1);
  refuses('SESSION_EXPIRED', () => t.authority.resolve(s, { kind: 'worker', alias: 'api' }));
  const short = new SyntheticTenant('alpha', { profile: { expiresAt: new Date(t.clock.now()).toISOString() }, limits: { maxSessionMs: 9 * HOUR } });
  assert.equal(short.session({ expiresAt: new Date(short.clock.now() + 2 * HOUR).toISOString() }).expiresAt, short.profile.expiresAt);
  short.clock.advance(HOUR);
  refuses('PROFILE_EXPIRED', () => short.authority.challenge());
});

test('a clock that moves back is refused beyond the skew, and revives nothing within it', () => {
  let now = Date.parse('2026-01-01T00:00:00.000Z');
  const t = new SyntheticTenant('alpha', { authority: { clock: { now: () => now, after: () => () => {} } } });
  const s = t.session({ expiresAt: new Date(now + MINUTE).toISOString() });
  now += MINUTE;
  refuses('SESSION_EXPIRED', () => t.authority.assertSession(s));
  now -= 20_000;
  refuses('SESSION_EXPIRED', () => t.authority.assertSession(s));
  now -= HOUR;
  refuses('CLOCK_UNTRUSTED', () => t.authority.assertSession(s));
});

test('a healthy token proves no permission', async () => {
  const t = await new SyntheticTenant('alpha', { grants: [] }).healthy();
  const s = t.session();
  assert.equal(t.authority.slotState(s, 'read').state, 'active');
  assert.deepEqual(t.authority.grants(s), { verified: [], unknown: [] });
  await refusesAsync('GRANT_NOT_VERIFIED', () => t.authority.lease(s, readApi(t, s)));
  assert.equal(t.vault.opened.length, 5, 'only the health checks opened a credential');
});

test('unattested, expired, unsupported and wrongly scoped grants are refused before the credential is opened', async () => {
  const now = Date.parse('2026-01-01T00:00:00.000Z');
  const base = syntheticDocuments('alpha', now).manifest.grants.find((g) => g.permissionGroup === 'Workers Scripts Read')!;
  const cases = [
    [[{ ...base, status: 'unknown' }], 'NOT_ATTESTED'], [[{ ...base, expiresAt: new Date(now).toISOString() }], 'EXPIRED'],
    [[{ ...base, permissionGroup: 'Workers Scripts Everything' }], 'PROVIDER_SUPPORT_UNCONFIRMED'], [[{ ...base, slot: 'destructive' }], 'PROVIDER_SUPPORT_UNCONFIRMED'],
  ] as const;
  for (const [grants, reason] of cases) {
    const t = await new SyntheticTenant('alpha', { grants }).healthy();
    const s = t.session();
    assert.deepEqual(t.authority.grants(s).unknown.map((g) => g.reason), [reason]);
    const opened = t.vault.opened.length;
    await refusesAsync('GRANT_NOT_VERIFIED', () => t.authority.lease(s, readApi(t, s)));
    assert.equal(t.vault.opened.length, opened);
  }
  // A grant on the account says nothing about the zones in it.
  const t = await new SyntheticTenant('alpha', { grants: [{ ...base, permissionGroup: 'DNS Read' }] }).healthy();
  const s = t.session();
  const www = t.authority.resolve(s, { kind: 'dns-record', alias: 'www' }).ref;
  await refusesAsync('GRANT_NOT_VERIFIED', () => t.authority.lease(s, { slot: 'read', permissionGroup: 'DNS Read', ref: www }));
});

test('no slot stands in for another, and reading works without the optional ones', async () => {
  const t = await new SyntheticTenant('alpha', { slots: ['read'], authority: allowAll }).healthy();
  const s = t.session();
  assert.ok(await t.authority.lease(s, readApi(t, s)));
  for (const slot of ['sensitive-read', 'development', 'production', 'destructive'] as const) {
    await refusesAsync('SLOT_NOT_CONFIGURED', () => t.authority.lease(s, readApi(t, s, { slot })));
    assert.equal(t.authority.slotState(s, slot).state, 'missing');
  }
  // Listed in the profile but gone from the store: the same answer, and reading still works.
  const u = await new SyntheticTenant('alpha', { authority: allowAll }).healthy();
  u.vault.remove(u.profile.credentialRefs.production!.ref);
  const v = u.session();
  await refusesAsync('SLOT_NOT_CONFIGURED', () => u.authority.lease(v, readApi(u, v, { slot: 'production', permissionGroup: 'Workers Scripts Write' })));
  await u.authority.checkTokenHealth('read');
  assert.ok(await u.authority.lease(v, readApi(u, v)));
});

test('without a policy, only the read slot opens', async () => {
  const t = await new SyntheticTenant('alpha').healthy();
  const s = t.session();
  for (const [slot, permissionGroup] of [['development', 'Workers Scripts Write'], ['production', 'Workers Scripts Write'], ['destructive', 'D1 Write'], ['sensitive-read', 'Zero Trust Read']] as const) {
    await refusesAsync('GATE_DENIED', () => t.authority.lease(s, readApi(t, s, { slot, permissionGroup })));
  }
  assert.equal(t.vault.opened.length, 5);
});

test('each token type has its own verify route, and only a sound answer counts as health', async () => {
  for (const [tokenType, path] of [['user', '/user/tokens/verify'], ['account', `/accounts/${syntheticId('acct-ref:alpha-development-main')}/tokens/verify`]] as const) {
    const t = new SyntheticTenant('alpha', { tokenType });
    await t.authority.checkTokenHealth('read');
    assert.deepEqual(t.calls, [{ method: 'GET', route: tokenType, path }]);
  }
  const t = new SyntheticTenant('alpha');
  const active = { id: 'x', status: 'active' };
  const cases: [unknown, string][] = [
    [{ success: true, result: active }, 'active'], [{ success: false, result: active }, 'unknown'], [{ result: active }, 'unknown'], [null, 'unknown'], ['active', 'unknown'],
    [{ success: true, result: null }, 'unknown'], [{ success: true, result: { status: 'ACTIVE' } }, 'unknown'],
    [{ success: true, result: { status: 'disabled' } }, 'inactive'], [{ success: true, result: { status: 'expired' } }, 'expired'],
    [{ success: true, result: { ...active, expires_on: '2025-12-31T00:00:00Z' } }, 'expired'], [{ success: true, result: { ...active, not_before: '2027-01-01T00:00:00Z' } }, 'inactive'],
    [{ success: true, result: { ...active, expires_on: 'soon' } }, 'unknown'],
  ];
  for (const [answer, state] of cases) {
    t.verifyAnswer = () => answer;
    assert.equal(await t.authority.checkTokenHealth('read'), state, JSON.stringify(answer));
    const s = t.session();
    if (state !== 'active') await assert.rejects(() => t.authority.lease(s, readApi(t, s)), IdentityRefusal);
  }
});

test('health goes stale, and an expired credential ends every session', async () => {
  const t = await new SyntheticTenant('alpha').healthy();
  const s = t.session();
  t.clock.advance(5 * MINUTE + 1);
  await refusesAsync('TOKEN_HEALTH_STALE', () => t.authority.lease(s, readApi(t, s)));
  const u = new SyntheticTenant('alpha');
  u.vault.rotate(u.profile.credentialRefs.read.ref, u.clock.now() + MINUTE);
  await u.healthy();
  const v = u.session();
  u.clock.advance(MINUTE);
  refuses('SESSION_STALE', () => u.authority.resolve(v, { kind: 'worker', alias: 'api' }));
  await refusesAsync('CREDENTIAL_EXPIRED', () => u.authority.checkTokenHealth('read'));
});

test('a health answer for a credential that was rotated meanwhile is thrown away', async () => {
  const t = new SyntheticTenant('alpha');
  t.verifyAnswer = () => { t.vault.rotate(t.profile.credentialRefs.read.ref, null); return { success: true, result: { status: 'active' } }; };
  await refusesAsync('SESSION_STALE', () => t.authority.checkTokenHealth('read'));
  assert.equal(t.authority.slotState(t.session(), 'read').state, 'unknown');
});

test('a moved zone, a wrong parent and an old or missing observation are all refused', () => {
  const setup = (): [SyntheticTenant, TrustedSession] => { const t = new SyntheticTenant('alpha'); return [t, t.session()]; };
  const zoneRef = 'zone-ref:alpha-development-site';
  const recordRef = 'res-ref:alpha-development-www';
  const record = { kind: 'dns-record', alias: 'www' } as const;
  {
    const [t, s] = setup();
    const h = t.authority.resolve(s, record);
    t.directory.set(zoneRef, { ...t.directory.get(zoneRef)!, accountId: syntheticId('another account') });
    refuses('OWNERSHIP_MISMATCH', () => t.authority.open(s, h.ref));
    refuses('OWNERSHIP_MISMATCH', () => t.authority.scope(s, h.ref));
    refuses('OWNERSHIP_MISMATCH', () => t.authority.ownershipCheckScope(s, record));
  }
  for (const change of [{ accountId: syntheticId('other') }, { zoneId: syntheticId('other') }, { zoneId: null }]) {
    const [t, s] = setup();
    t.directory.set(recordRef, { ...t.directory.get(recordRef)!, ...change });
    refuses('OWNERSHIP_MISMATCH', () => t.authority.resolve(s, record));
  }
  {
    const [t, s] = setup();
    t.directory.delete(recordRef);
    refuses('OWNERSHIP_UNKNOWN', () => t.authority.resolve(s, record));
  }
  const t = new SyntheticTenant('alpha');
  const s = t.session({ expiresAt: new Date(t.clock.now() + 3 * HOUR).toISOString() });
  t.clock.advance(HOUR + 1);
  refuses('OWNERSHIP_STALE', () => t.authority.resolve(s, record));
  const probe = t.authority.ownershipCheckScope(s, record);
  assert.deepEqual([probe.purpose, probe.id], ['verify-ownership', syntheticId(recordRef)]);
  t.observeAll();
  assert.equal(t.authority.resolve(s, record).alias, 'www');
});

test('a new profile version ends the old epoch; an old or equal one is refused', () => {
  const t = new SyntheticTenant('alpha');
  const s = t.session();
  const next = (version: number, change = {}): [unknown, unknown] => {
    const d = syntheticDocuments('alpha', t.clock.now(), { profile: { version, policyRevision: `policy-${version}`, ...change } });
    return [t.sign('installation', d.profile), t.sign('operator', d.manifest)];
  };
  refuses('PROFILE_ROLLBACK', () => t.authority.installProfile(...next(1)));
  const [p2, g2] = next(2, { resources: t.profile.resources.filter((r) => r.alias === 'api') , bindingEdges: [] });
  refuses('INSTALLATION_MISMATCH', () => t.authority.installProfile(p2, next(3)[1]));
  assert.ok(t.authority.assertSession(s), 'a refused installation changes nothing');
  t.authority.installProfile(p2, g2);
  refuses('SESSION_STALE', () => t.authority.assertSession(s));
  refuses('SESSION_STALE', () => t.session({ policyRevision: 'policy-1' }));
  const after = t.session();
  refuses('NOT_ASSIGNED', () => t.authority.resolve(after, { kind: 'd1', alias: 'scenes' }));
  refuses('PROFILE_ROLLBACK', () => t.start());
});

test('fewer grants or an expiring grant end the epoch, and an older manifest cannot return', async () => {
  const t = await new SyntheticTenant('alpha').healthy();
  const s = t.session();
  const manifest = (ms: number, grants = t.manifest.grants): unknown => t.sign('operator', { ...t.manifest, issuedAt: new Date(t.clock.now() + ms).toISOString(), grants });
  refuses('PROFILE_ROLLBACK', () => t.authority.installGrants(t.sign('operator', t.manifest)));
  t.authority.installGrants(manifest(0, t.manifest.grants.filter((g) => g.slot !== 'read')));
  refuses('SESSION_STALE', () => t.authority.assertSession(s));
  await t.authority.checkTokenHealth('read');
  const after = t.session();
  await refusesAsync('GRANT_NOT_VERIFIED', () => t.authority.lease(after, readApi(t, after)));
  refuses('PROFILE_ROLLBACK', () => t.start());

  const u = new SyntheticTenant('alpha', { grants: t.manifest.grants.map((g, i) => (i === 0 ? { ...g, expiresAt: new Date(t.clock.now() + MINUTE).toISOString() } : g)) });
  const v = u.session();
  u.clock.advance(MINUTE);
  refuses('SESSION_STALE', () => u.authority.assertSession(v));
});

test('documents need the right key for their kind, and an untouched body', () => {
  const t = new SyntheticTenant('alpha');
  const good = t.sign('installation', t.profile);
  const bad: [unknown, RefusalCode][] = [
    [t.sign('operator', t.profile), 'SIGNATURE_UNTRUSTED'], [{ ...t.sign('operator', t.profile), keyId: 'alpha-installation' }, 'SIGNATURE_UNTRUSTED'],
    [{ ...good, body: { ...t.profile, version: 2 } }, 'SIGNATURE_UNTRUSTED'], [{ ...good, keyId: 'nobody' }, 'SIGNATURE_UNTRUSTED'],
    [{ ...good, extra: 1 }, 'ENVELOPE_INVALID'], [{ ...good, signature: 'x' }, 'ENVELOPE_INVALID'], [null, 'ENVELOPE_INVALID'], [{ ...good, body: { f: () => 1 } }, 'ENVELOPE_INVALID'],
    [t.sign('installation', { ...t.profile, token: 'x' }), 'PROFILE_INVALID'],
  ];
  for (const [profile, code] of bad) refuses(code, () => t.start({ profile }));
  let deep: unknown = 1;
  for (let i = 0; i < 50_000; i++) deep = [deep];
  refuses('ENVELOPE_INVALID', () => t.authority.openSession({ ...good, body: deep }));
  const { publicKey } = syntheticKey('alpha operator');
  assert.throws(() => t.start({ trustedKeys: [...t.trustedKeys(), { keyId: 'again', role: 'session', issuer: 'x', publicKey }] }), TypeError);
});

test('a profile that is ambiguous, dangling, wildcarded or carries a provider id is refused', () => {
  const t = new SyntheticTenant('alpha');
  const p = t.profile;
  const res = p.resources[1]!;
  const cases: object[] = [
    { zoneAllowlist: [...p.zoneAllowlist, { alias: 'site', ref: 'zone-ref:second', accountAlias: 'main' }] },
    { resources: [...p.resources, { ...res, alias: 'site', ref: 'res-ref:clash' }] }, { resources: [...p.resources, { ...res, alias: 'copy' }] },
    { resources: [{ ...res, parentAlias: 'gone' }], bindingEdges: [] }, { resources: [{ ...res, alias: '*' }] }, { resources: [{ ...res, alias: 'a'.repeat(32) }], bindingEdges: [] },
    { resources: [{ ...res, kind: 'zone' }], bindingEdges: [] }, { bindingEdges: [{ from: 'api', to: 'gone', relation: 'binds' }] }, { bindingEdges: [{ from: 'api', to: 'api', relation: 'binds' }] },
    { credentialRefs: { read: p.credentialRefs.read, production: p.credentialRefs.read } }, { credentialRefs: { production: p.credentialRefs.read } },
    { credentialRefs: { read: { ...p.credentialRefs.read, accountAlias: 'gone' } } }, { allowedOps: [{ operation: '*', variant: 'all', maxRisk: 'X' }] },
    { allowedOps: [p.allowedOps[0], { ...p.allowedOps[0], maxRisk: 'X' }] }, { expiresAt: p.issuedAt }, { expiresAt: '2026-02-31T00:00:00.000Z' }, { accountAliases: [] },
    { budgets: { ...p.budgets, pagesPerJob: 11 } },
  ];
  for (const change of cases) refuses('PROFILE_INVALID', () => t.start({ profile: t.sign('installation', { ...p, ...change }) }));
});

test('operations must be listed exactly and stay under their ceiling', () => {
  const t = new SyntheticTenant('alpha');
  const s = t.session();
  assert.equal(t.authority.allowedOperation(s, 'worker.inspect', 'settings', 'R').maxRisk, 'R');
  for (const [op, variant, risk] of [['worker.inspect', 'settings', 'S'], ['worker.inspect', 'sourceDigest', 'R'], ['worker.*', 'settings', 'R'], ['worker.inspect', 'settings', 'Z']] as const) {
    refuses('OPERATION_NOT_ALLOWED', () => t.authority.allowedOperation(s, op, variant, risk as 'R'));
  }
});

test('identity.inspect keeps credential facts behind the entitlement and the grant', async () => {
  const t = await new SyntheticTenant('alpha', { grants: syntheticDocuments('alpha', 1_767_225_600_000).manifest.grants.slice(0, 1) }).healthy();
  const plain = t.session();
  const entitled = t.session({ entitlements: ['sensitive-read'] });
  const profile = inspectIdentity(t.authority, plain, { view: 'profile' });
  assert.equal(profile.active, true);
  assert.deepEqual([profile.verifiedGrants, profile.unknownGrants, profile.blockedReasons, profile.slots], [[], [], [], undefined]);
  refuses('GATE_DENIED', () => inspectIdentity(t.authority, plain, { view: 'tokenHealth' }, () => true));
  refuses('GATE_DENIED', () => inspectIdentity(t.authority, entitled, { view: 'tokenHealth' }));
  refuses('REQUEST_INVALID', () => inspectIdentity(t.authority, entitled, { view: 'token' as 'profile' }));
  const health = inspectIdentity(t.authority, entitled, { view: 'tokenHealth' }, () => true);
  assert.deepEqual(health.slots?.map((x) => x.state), ['active', 'active', 'active', 'active', 'active']);
  const permissions = inspectIdentity(t.authority, entitled, { view: 'permissions' }, () => true);
  assert.deepEqual(permissions.verifiedGrants.map((g) => [g.slot, g.permissionGroup, g.scopeAlias]), [['read', 'Workers Scripts Read', 'main']]);
});

test('an outage or a lost audit of the store denies everything and names no path', () => {
  const t = new SyntheticTenant('alpha');
  const s = t.session();
  t.vault.offline = true;
  assert.throws(() => t.authority.resolve(s, { kind: 'worker', alias: 'api' }), (e) => e instanceof IdentityRefusal && e.code === 'CREDENTIALS_UNAVAILABLE' && !e.message.includes('vault/path'));
  t.vault.offline = false;
  assert.ok(t.authority.resolve(s, { kind: 'worker', alias: 'api' }), 'an outage that ends without a change ends no session');
});

test('capacity is bounded, and expired entries make room', () => {
  const t = new SyntheticTenant('alpha', { limits: { maxSessions: 2, maxReferences: 5 } });
  const s = t.session();
  t.session({ expiresAt: new Date(t.clock.now() + MINUTE).toISOString() });
  refuses('CAPACITY', () => t.session());
  t.clock.advance(MINUTE);
  t.session();
  for (let i = 0; i < 5; i++) t.authority.issue(s, 'cursor', i, { boundTo: i, ttlMs: MINUTE });
  refuses('CAPACITY', () => t.authority.issue(s, 'cursor', 5, { boundTo: 5, ttlMs: MINUTE }));
  t.clock.advance(MINUTE);
  assert.ok(t.authority.issue(s, 'cursor', 6, { boundTo: 6, ttlMs: MINUTE }));
});

test('a result or error that repeats the credential is dropped', async () => {
  const t = await new SyntheticTenant('alpha').healthy();
  const s = t.session();
  const lease = await t.authority.lease(s, readApi(t, s));
  const echoes: ((m: string) => unknown)[] = [(m) => m, (m) => ({ a: [{ b: `Bearer ${m}` }] }), (m) => ({ [m]: 1 }), (m) => new Map([['h', m]]), (m) => new Headers({ x: m }), (m) => Buffer.from(m), (m) => new Set([m]), (m) => new Error(m)];
  for (const echo of echoes) await refusesAsync('CREDENTIAL_ECHOED', () => lease.use(echo));
  await assert.rejects(() => lease.use((m) => { throw new Error(`failed with ${m}`); }), (e) => e instanceof IdentityRefusal && e.code === 'CREDENTIAL_CALL_FAILED' && e.cause === undefined && !inspect(e).includes(CANARY));
  assert.deepEqual(await lease.use(() => ({ ok: true })), { ok: true });
});

test('support says which slot each permission group may serve', () => {
  assert.deepEqual(SYNTHETIC_SUPPORT.find((g) => g.permissionGroup === 'Workers Scripts Write')?.slots, ['development', 'production']);
});

test('each trust boundary holds by itself when the others agree', () => {
  const t = new SyntheticTenant('alpha');
  // A trusted operator key that signs a well-formed installation document.
  const forged = signDocument('installation', 'alpha-operator', syntheticKey('alpha operator').privateKey, t.profile);
  refuses('SIGNATURE_UNTRUSTED', () => t.start({ profile: forged }));
  // Grants attested for another version of the profile under the same policy.
  refuses('INSTALLATION_MISMATCH', () => t.start({ grants: t.sign('operator', { ...t.manifest, profileVersion: 2 }) }));
  // An account observation that is not about an account.
  t.start();
  const s = t.session();
  const ref = 'acct-ref:alpha-development-main';
  t.directory.set(ref, { ...t.directory.get(ref)!, id: syntheticId('something else') });
  refuses('OWNERSHIP_MISMATCH', () => t.authority.resolve(s, { kind: 'worker', alias: 'api' }));
});

test('nothing opens once the grant manifest has expired', () => {
  const t = new SyntheticTenant('alpha');
  const at = (ms: number): string => new Date(t.clock.now() + ms).toISOString();
  const grants = t.sign('operator', { ...t.manifest, issuedAt: at(0), expiresAt: at(MINUTE) });
  t.start({ grants });
  t.clock.advance(MINUTE);
  refuses('GRANTS_EXPIRED', () => t.authority.challenge());
  refuses('GRANTS_EXPIRED', () => t.start({ grants }));
  // A newer manifest repairs a running broker.
  t.start({ grants: t.sign('operator', { ...t.manifest, issuedAt: at(0), expiresAt: at(MINUTE) }) });
  t.clock.advance(MINUTE);
  refuses('GRANTS_EXPIRED', () => t.authority.challenge());
  t.authority.installGrants(t.sign('operator', { ...t.manifest, issuedAt: at(0) }));
  t.session();
});

test('a newer profile repairs a revoked or expired one without a restart, and grants alone do not', () => {
  const t = new SyntheticTenant('alpha');
  const next = { ...t.profile, version: 2 };
  const manifest = { ...t.manifest, profileVersion: 2, issuedAt: new Date(t.clock.now()).toISOString() };
  t.authority.revokeProfile();
  refuses('PROFILE_REVOKED', () => t.authority.installGrants(t.sign('operator', { ...t.manifest, issuedAt: manifest.issuedAt })));
  t.authority.installProfile(t.sign('installation', next), t.sign('operator', manifest));
  t.session();
});

test('a revoked generation never comes back, whatever the store says in between', async () => {
  const t = await new SyntheticTenant('alpha').healthy();
  const { ref } = t.profile.credentialRefs.read;
  t.vault.rotate(ref, null);
  t.authority.revokeCredential('read');
  const real = t.vault.status.bind(t.vault);
  t.vault.status = (r) => (r === ref ? { generation: 0, state: 'missing', expiresAt: null } : real(r));
  t.authority.revokeCredential('read');
  t.vault.status = real;
  await refusesAsync('CREDENTIAL_REVOKED', () => t.authority.checkTokenHealth('read'));
  t.vault.rotate(ref, null);
  assert.equal(await t.authority.checkTokenHealth('read'), 'active');
});

test('a store that has lost a credential for a while does not lower what is revoked', async () => {
  for (const restart of [false, true]) {
    const t = await new SyntheticTenant('alpha').healthy();
    const { ref } = t.profile.credentialRefs.read;
    t.vault.rotate(ref, null);
    t.authority.challenge();
    if (restart) t.authority.revokeCredential('read');
    const real = t.vault.status.bind(t.vault);
    t.vault.status = (r) => (r === ref ? { generation: 0, state: 'missing', expiresAt: null } : real(r));
    if (restart) t.start();
    t.authority.revokeCredential('read');
    t.vault.status = real;
    await refusesAsync('CREDENTIAL_REVOKED', () => t.authority.checkTokenHealth('read'));
  }
});

test('a revocation during an outage of the store is recorded', async () => {
  const t = await new SyntheticTenant('alpha').healthy();
  const s = t.session();
  t.vault.offline = true;
  t.authority.revokeCredential('read');
  t.vault.offline = false;
  refuses('SESSION_STALE', () => t.authority.resolve(s, { kind: 'worker', alias: 'api' }));
  await refusesAsync('CREDENTIAL_REVOKED', () => t.authority.checkTokenHealth('read'));
  t.start();
  await refusesAsync('CREDENTIAL_REVOKED', () => t.authority.checkTokenHealth('read'));
});

test('of two overlapping health checks, the one that started last counts', async () => {
  const answers: ((v: unknown) => void)[] = [];
  const t = await new SyntheticTenant('alpha').healthy();
  t.start({ verifier: () => new Promise((resolve) => { answers.push(resolve); }) });
  const [first, second] = [t.authority.checkTokenHealth('read'), t.authority.checkTokenHealth('read')];
  while (answers.length < 2) await Promise.resolve();
  const answer = (status: string): unknown => ({ success: true, result: { status } });
  answers[1]!(answer('disabled'));
  assert.equal(await second, 'inactive');
  answers[0]!(answer('active'));
  assert.equal(await first, 'inactive');
  const s = t.session({ entitlements: ['sensitive-read'] });
  assert.equal(t.authority.slotState(s, 'read').state, 'inactive');
  // A token that is known not to work supports no grant.
  assert.ok(t.authority.grants(s).verified.every((g) => g.slot !== 'read'));
  await refusesAsync('CREDENTIAL_INACTIVE', () => t.authority.lease(s, readApi(t, s)));
});

test('a credential that is revoked or rotated while a health check opens it is not sent', async () => {
  for (const change of [(t: SyntheticTenant) => t.authority.revokeCredential('read'), (t: SyntheticTenant) => t.vault.rotate(t.profile.credentialRefs.read.ref, null)]) {
    const t = new SyntheticTenant('alpha');
    t.vault.duringOpen = () => { t.vault.duringOpen = null; change(t); };
    await refusesAsync('SESSION_STALE', () => t.authority.checkTokenHealth('read'));
    assert.deepEqual(t.calls, []);
  }
});

test('a lease stays what it was asked for when the caller changes the request', async () => {
  let open = true;
  const t = await new SyntheticTenant('alpha', { authority: { gate: { permits: (_s, r) => r.slot === 'read' || open } } }).healthy();
  const s = t.session();
  const request = { slot: 'destructive', permissionGroup: 'D1 Write', ref: t.authority.resolve(s, { kind: 'd1', alias: 'scenes' }).ref } as { -readonly [K in keyof LeaseRequest]: LeaseRequest[K] };
  const lease = await t.authority.lease(s, request);
  open = false;
  Object.assign(request, { slot: 'read', permissionGroup: 'D1 Read' });
  await refusesAsync('GATE_DENIED', () => lease.use(() => 1));
});

test('a directory that fails says nothing about why', async () => {
  const t = await new SyntheticTenant('alpha').healthy();
  t.start({ directory: { lookup: () => { throw new Error('/vault/path acct-ref'); } } });
  const s = t.session();
  refuses('OWNERSHIP_UNKNOWN', () => t.authority.resolve(s, { kind: 'worker', alias: 'api' }));
  await refusesAsync('OWNERSHIP_UNKNOWN', () => t.authority.checkTokenHealth('read'));
});

test('a restart takes only the installation and the exact documents it had', () => {
  const t = new SyntheticTenant('alpha');
  const signed = (change: object, grants: object = {}): object => ({ profile: t.sign('installation', { ...t.profile, ...change }), grants: t.sign('operator', { ...t.manifest, ...change, ...grants }) });
  refuses('INSTALLATION_MISMATCH', () => t.start(signed({ environment: 'production' })));
  refuses('INSTALLATION_MISMATCH', () => t.start(signed({ project: 'other-stage' })));
  // The same version with other content, and the same time of issue with other grants.
  refuses('PROFILE_ROLLBACK', () => t.start({ profile: t.sign('installation', { ...t.profile, budgets: { ...t.profile.budgets, spendMicroUsd: 1 } }) }));
  refuses('PROFILE_ROLLBACK', () => t.start({ grants: t.sign('operator', { ...t.manifest, grants: [] }) }));
  t.start();
  t.session();
});

test('the token of one account cannot be granted for another account', () => {
  const extra = (tokenType: 'user' | 'account'): SyntheticTenant => new SyntheticTenant('alpha', {
    tokenType, profile: { accountAliases: [{ alias: 'main', ref: 'acct-ref:alpha-development-main' }, { alias: 'other', ref: 'acct-ref:alpha-development-other' }] },
    grants: [{ slot: 'read', permissionGroup: 'D1 Read', scopeAlias: 'other', status: 'verified', evidenceRef: 'evidence:synthetic-scope-review', expiresAt: '2026-01-02T00:00:00.000Z' }],
  });
  refuses('GRANTS_INVALID', () => extra('account'));
  extra('user');
});

test('two names for one thing are both refused, and a name keeps its first thing', () => {
  const zones = [{ alias: 'site', ref: 'zone-ref:alpha-development-site', accountAlias: 'main' }, { alias: 'shop', ref: 'zone-ref:alpha-development-shop', accountAlias: 'main' }];
  const t = new SyntheticTenant('alpha', { profile: { zoneAllowlist: zones } });
  const s = t.session();
  const site = t.directory.get(zones[0]!.ref)!;
  const other = syntheticId('another zone');
  t.directory.set(zones[1]!.ref, site);
  for (const alias of ['site', 'shop']) refuses('OWNERSHIP_MISMATCH', () => t.authority.resolve(s, { kind: 'zone', alias }));
  t.directory.set(zones[1]!.ref, { ...site, id: other, zoneId: other });
  const { ref } = t.authority.resolve(s, { kind: 'zone', alias: 'site' });
  const replaced = syntheticId('a replacement');
  t.directory.set(zones[0]!.ref, { ...site, id: replaced, zoneId: replaced });
  refuses('OWNERSHIP_MISMATCH', () => t.authority.scope(s, ref));
  refuses('OWNERSHIP_MISMATCH', () => t.authority.ownershipCheckScope(s, { kind: 'zone', alias: 'site' }));
  // A new profile version is how the operator accepts the replacement.
  t.authority.installProfile(t.sign('installation', { ...t.profile, version: 2 }), t.sign('operator', { ...t.manifest, profileVersion: 2 }));
  t.authority.resolve(t.session(), { kind: 'zone', alias: 'site' });
});

test('a caller without permission learns nothing about the state of a slot', async () => {
  const t = await new SyntheticTenant('alpha').healthy();
  t.vault.revoke(t.profile.credentialRefs.production!.ref);
  const s = t.session();
  await refusesAsync('GATE_DENIED', () => t.authority.lease(s, readApi(t, s, { slot: 'production', permissionGroup: 'Workers Scripts Write' })));
});

test('a result that cannot be searched for the credential is dropped', async () => {
  const t = await new SyntheticTenant('alpha').healthy();
  const s = t.session();
  const lease = await t.authority.lease(s, readApi(t, s));
  class Holder { readonly #kept: string; constructor(m: string) { this.#kept = m; } get size(): number { return this.#kept.length; } }
  const hidden: ((m: string) => unknown)[] = [(m) => new URL(`https://example.invalid/?t=${m}`), (m) => new URLSearchParams({ t: m }), (m) => new String(m), (m) => () => m, (m) => new Response(m), (m) => new Holder(m), (m) => ({ a: [new Holder(m)] }), (m) => ({ [Symbol(m)]: 1 }), (m) => Symbol(m)];
  for (const f of hidden) await refusesAsync('CREDENTIAL_ECHOED', () => lease.use(f));
  assert.deepEqual(await lease.use(() => ({ at: new Date(0), list: [1, null], none: undefined })), { at: new Date(0), list: [1, null], none: undefined });
});

test('a project handle names the installation and reaches no provider', async () => {
  const t = await new SyntheticTenant('alpha', { authority: allowAll }).healthy();
  const s = t.session();
  const { ref, kind } = t.authority.resolve(s, { kind: 'project', alias: 'alpha-stage' });
  assert.equal(kind, 'project');
  assert.equal(t.authority.open(s, ref).alias, 'alpha-stage');
  refuses('NOT_ASSIGNED', () => t.authority.resolve(s, { kind: 'project', alias: 'beta-stage' }));
  refuses('NO_PROVIDER_SCOPE', () => t.authority.scope(s, ref));
  await refusesAsync('NO_PROVIDER_SCOPE', () => t.authority.lease(s, readApi(t, s, { ref })));
  refuses('PROFILE_INVALID', () => t.start({ profile: t.sign('installation', { ...t.profile, project: 'api' }) }));
});

test('cursors and references have the prefixes of the operation catalogue', () => {
  const t = new SyntheticTenant('alpha');
  const s = t.session();
  assert.match(t.authority.issue(s, 'cursor', 1, { boundTo: 1, ttlMs: MINUTE }), /^cur_[0-9a-f]{32}$/);
  assert.match(t.authority.issue(s, 'plan', 1, { boundTo: 1, ttlMs: MINUTE }), /^ref_[0-9a-f]{32}$/);
  assert.match(t.authority.resolve(s, { kind: 'zone', alias: 'site' }).ref, /^ref_[0-9a-f]{32}$/);
});

test('a grant counts as verified only while its credential is known to be active', async () => {
  const t = new SyntheticTenant('alpha'), reasons = (): [number, string[]] => {
    const { verified, unknown } = t.authority.grants(t.session());
    return [verified.length, [...new Set(unknown.map((g) => g.reason))]];
  };
  // Attested, and never checked.
  assert.deepEqual(reasons(), [0, ['CREDENTIAL_NOT_ACTIVE']]);
  await t.healthy();
  assert.ok(reasons()[0] > 0);
  // Checked too long ago.
  t.clock.advance(24 * 3_600_000);
  t.observeAll();
  assert.deepEqual(reasons(), [0, ['CREDENTIAL_NOT_ACTIVE']]);
});
