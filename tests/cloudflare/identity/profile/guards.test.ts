// Rules of the profile that could be broken without any other test noticing. Each test fails when its rule is damaged.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { IdentityRefusal, verifyRequest } from '../../../../src/cloudflare/identity/profile/index.ts';
import { syntheticDocuments, syntheticId, SyntheticTenant } from '../../../../src/cloudflare/identity/profile/synthetic.ts';

const refuses = (code: string, run: () => unknown, what = code): void => { assert.throws(run, (e) => e instanceof IdentityRefusal && e.code === code, what); };

test('two resources of one kind are both reached, until they turn out to be the same thing', () => {
  const { resources } = syntheticDocuments('alpha', 0).profile, ref = 'res-ref:alpha-development-second';
  const t = new SyntheticTenant('alpha', { profile: { resources: [...resources, { alias: 'second', kind: 'worker', ref, parentAlias: 'main' }] } }), s = t.session();
  const ids = (['api', 'second'] as const).map((alias) => t.authority.scope(s, t.authority.resolve(s, { kind: 'worker', alias }).ref).id);
  assert.deepEqual(ids, [syntheticId('res-ref:alpha-development-api'), syntheticId(ref)]);
  const fresh = new SyntheticTenant('alpha', { profile: { resources: [...resources, { alias: 'second', kind: 'worker', ref, parentAlias: 'main' }] } }), u = fresh.session();
  fresh.directory.set(ref, { ...fresh.directory.get('res-ref:alpha-development-api')! });
  for (const alias of ['api', 'second']) refuses('OWNERSHIP_MISMATCH', () => fresh.authority.resolve(u, { kind: 'worker', alias }), alias);
});

test('each part of the revocation record has to be whole', () => {
  const t = new SyntheticTenant('alpha');
  t.session();
  const good = JSON.parse(t.state.text!), { installation } = good;
  const wrong = [{ installation: 'alpha' }, { installation: {} }, { installation: { ...installation, project: 1 } }, { installation: { ...installation, more: 'x' } }, { profileVersion: '1' }, { profileVersion: 0.5 }, { grantsIssuedAt: 1 }, { grantsIssuedAt: 'soon' },
    { profileRevoked: 'no' }, { subjects: 'agent:x' }, { subjects: [null] }, { credentials: {} }, { credentials: [{ ref: 'x' }] }, { credentials: [{ ref: 1, generation: 1 }] }, { credentials: [{ ref: 'x', generation: '1' }] }, { more: 1 }];
  for (const change of wrong) { t.state.text = JSON.stringify({ ...good, ...change }); refuses('STATE_UNAVAILABLE', () => t.start(), JSON.stringify(change)); }
  t.state.text = JSON.stringify(good);
  t.start();
});

test('an account id goes into an address only when it looks like one', () => {
  const id = 'a'.repeat(32);
  assert.equal(verifyRequest('account', id).path, `/accounts/${id}/tokens/verify`);
  for (const bad of ['', 'main', `${id}/../${id}`, `${id}0`, id.toUpperCase(), `${id}\n`, '../user']) refuses('OWNERSHIP_UNKNOWN', () => verifyRequest('account', bad), bad);
  // The other route holds no id at all.
  assert.equal(verifyRequest('user', '../x').path, '/user/tokens/verify');
});
