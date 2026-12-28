// identity.inspect behind the real server, sessions, policy and ledger. Nothing is sent to a provider.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import identity from '../../../../src/cloudflare/identity/profile/fragment.ts';
import { identityBroker } from '../../../../src/cloudflare/mcp/server/identity.ts';
import { hostWorld } from './support.ts';

const world = async () => {
  const w = await hostWorld({ extra: [identity] });
  w.back.read = identityBroker({ authority: w.p.t.authority, engine: w.p.engine, sessions: w.sessions, clock: w.clock, auditRef: () => 'ref_identity-record-000' });
  const connect = (entitled: boolean) => { const c = w.connect(w.p.session('operator', entitled ? { entitlements: ['sensitive-read'] } : {})); const own = c.project(); return { c, ask: (view: string, target = own) => c.call('identity.inspect', { view, target }) }; };
  return { w, connect };
};
type Report = { view: string; aliases: { alias: string }[]; active: boolean; verifiedGrants: unknown[]; unknownGrants: unknown[]; blockedReasons: string[]; slots?: unknown[] };

test('the plain view is answered, recorded twice, and says nothing about credentials', async () => {
  const { w, connect } = await world(), { ask } = connect(false), r = await ask('profile'), data = r.data as Report;
  assert.equal(r.status, 'ok', JSON.stringify(r));
  assert.deepEqual([data.view, data.verifiedGrants, data.unknownGrants, data.slots, data.aliases[0]!.alias], ['profile', [], [], undefined, w.p.t.profile.project]);
  assert.equal(w.ledger.records.filter((x) => x.event === 'succeeded').length, 2);
  // No id of the provider and no name of a credential, only aliases.
  const said = JSON.stringify([r, w.ledger.records]);
  for (const a of w.p.t.profile.accountAliases) { const real = w.p.t.directory.get(a.ref)!; assert.ok(!said.includes(real.id) && !said.includes(a.ref)); }
  assert.deepEqual(w.p.provider, []);
});

for (const view of ['permissions', 'tokenHealth']) test(`${view} needs the right and a person, for this view only, and ends with the approval`, async () => {
  const { w, connect } = await world(), plain = connect(false), { c, ask } = connect(true), other = view === 'permissions' ? 'tokenHealth' : 'permissions';
  assert.equal((await plain.ask(view)).status, 'denied');
  assert.deepEqual([(await ask(view)).status, (await ask(view)).warnings], ['denied', ['approval-required']]);
  w.p.approve(c.real, { operation: `identity.inspect/${view}`, target: c.project() });
  const r = await ask(view), data = r.data as Report;
  assert.equal(r.status, 'ok', JSON.stringify(r));
  assert.ok(view === 'tokenHealth' ? data.slots!.length > 0 : data.slots === undefined);
  assert.equal((await ask(other)).status, 'denied', 'the approval is for one view');
  w.clock.advance(3_600_000);
  assert.notEqual((await ask(view)).status, 'ok');
});

test('another project, another session and a session that has ended get the same nothing', async () => {
  const { w, connect } = await world(), a = connect(false), b = connect(false);
  assert.notEqual(a.c.project(), b.c.project(), 'each session has names of its own');
  const foreign = await a.ask('profile', b.c.project()), worker = await a.ask('profile', a.c.target('api'));
  for (const r of [foreign, worker]) assert.deepEqual([r.status, r.data], ['denied', undefined]);
  w.p.t.authority.revokeSession(a.c.real);
  const ended = await a.ask('profile', b.c.project());
  assert.deepEqual([ended.status === 'ok', ended.data], [false, undefined]);
  assert.equal((await b.ask('profile')).status, 'ok', 'the other session goes on');
});

test('the adapter asks for the approval itself, so that nobody can go around the policy in front of it', async () => {
  const { w, connect } = await world(), { c } = connect(true), requestId = '00000000-0000-4000-8000-000000000001', signal = new AbortController().signal;
  const call = (tool: string, view: string, session: unknown = c.session) => w.back.read.call({ tool, input: { requestId, view, target: c.project() } } as never, session as never, signal);
  assert.equal((await call('identity.inspect', 'profile')).status, 'ok');
  for (const view of ['permissions', 'tokenHealth']) assert.equal((await call('identity.inspect', view)).error?.code, 'DENIED');
  assert.equal((await call('identity.inspect', 'everything')).error?.code, 'INVALID');
  assert.equal((await call('usage.inspect', 'profile')).error?.code, 'INVALID');
  assert.equal((await call('identity.inspect', 'profile', { ...c.session })).error?.code, 'DENIED', 'a copy of a session is none');
});
