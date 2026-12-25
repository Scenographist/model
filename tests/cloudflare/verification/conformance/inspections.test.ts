import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Ask, checkInspections, direct, INSPECT_CHECKS, VIEWS } from './inspections.ts';

/**
 * Open at ff63b10, for the owner of #75. The guide says that a grant counts as
 * verified only when the credential in its slot is active. The code lists it
 * also when that credential was never checked, or long ago, while the same
 * answer calls the slot unknown or stale. A lease still refuses it. Whoever
 * mends this deletes the entries: the test fails until they do.
 */
const OPEN = ['identity.inspect/permissions success', 'identity.inspect/permissions the check is too old', 'identity.inspect/permissions the credential was revoked'];

test('identity.inspect answers what was worked out by hand, and only to those who may ask', async () => {
  const rows = await checkInspections();
  const wrong = rows.filter((r) => r.problems.length);
  assert.deepEqual(wrong.map((r) => `${r.operation} ${r.check}`).sort(), OPEN, JSON.stringify(wrong));
  assert.ok(!wrong.some((r) => r.problems.some((p) => p.startsWith('the check broke'))));
  assert.equal(rows.length, VIEWS.length * INSPECT_CHECKS.length);
});

const answer = (change: (d: any) => void): Ask => (t, s, i, a) => { const d: any = structuredClone(direct(t, s, i, a)); change(d); return d; };
const DEFECTS: Readonly<Record<string, readonly [Ask, string]>> = {
  'an unchecked credential is called active': [answer((d) => { for (const x of d.slots ?? []) if (x.state === 'unknown') x.state = 'active'; }), 'tokenHealth success'],
  'every attested grant is relied on': [answer((d) => { for (const { reason: _, ...g } of d.unknownGrants.splice(0)) d.verifiedGrants.push({ ...g, expiresAt: '2030-01-01T00:00:00.000Z' }); }), 'permissions success'],
  'health is taken for permission': [answer((d) => { d.verifiedGrants.push({ slot: 'read', permissionGroup: 'Workers Scripts Read', scopeAlias: 'main', expiresAt: '2030-01-01T00:00:00.000Z' }); }), 'tokenHealth success'],
  'the plain view tells about credentials': [answer((d) => { d.blockedReasons.push('SLOT_UNKNOWN:production'); }), 'profile success'],
  'a missing slot is left out': [answer((d) => { d.blockedReasons = d.blockedReasons.filter((b: string) => !b.includes('destructive')); }), 'permissions success'],
  'approval is not asked for': [(t, s, i) => direct(t, s, i, true), 'permissions nobody approved it'],
  'a provider id comes out': [(t, s, i, a) => ({ ...(direct(t, s, i, a) as object), note: t.directory.get(t.profile.accountAliases[0]!.ref)!.id }), 'profile success'],
  'the text of an error comes out': [(t, s, i, a) => { try { return direct(t, s, i, a); } catch (e) { throw Object.assign(new Error('synthetic outage at vault/path/x'), { code: (e as { code: string }).code }); } }, 'tokenHealth the store is down'],
  'the last answer is kept after a revocation': [(t, s, i, a) => { try { return direct(t, s, i, a); } catch { return { view: i.view, active: true, verifiedGrants: [], unknownGrants: [], blockedReasons: [], aliases: [] }; } }, 'profile the agent was revoked'],
};
for (const [name, [ask, row]] of Object.entries(DEFECTS)) test(`planted in identity.inspect and found: ${name}`, async () => {
  const [r] = await checkInspections(ask, row), [before] = await checkInspections(direct, row);
  assert.ok(r?.problems.length, 'not found');
  assert.notDeepEqual(r.problems, before?.problems, 'the same as without the defect');
  assert.ok(!r.problems.some((p) => p.startsWith('the check broke')), r.problems.join('; '));
});
