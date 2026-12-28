// Rules of the policy engine that could be broken without any other test noticing. Each test fails when its rule is damaged.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadFragments, type Plan } from '../../../../src/cloudflare/architecture/catalog/index.ts';
import { type Decision, PolicyGate } from '../../../../src/cloudflare/identity/policy/index.ts';
import { reviewedCatalog, SyntheticPolicy } from '../../../../src/cloudflare/identity/policy/synthetic.ts';

const verdict = (d: Decision): string => (d.outcome === 'deny' ? d.code : d.outcome);

test('a stored plan that is not in the shared form is no plan, whatever is wrong with it', () => {
  const p = new SyntheticPolicy('alpha', { environment: 'production' }), s = p.session(), action = p.planned(s, 'test.write/plain', 'api'), good = p.plans.get(action.planRef)!;
  const ask = (plan: unknown): string => { p.plans.set(action.planRef, plan as Plan); return verdict(p.engine.authorize(s, action, good.beforeDigest)); };
  assert.equal(ask(good), 'needsGrant');
  const { rollbackRef: _, ...short } = good;
  for (const plan of [{ ...good, approved: true }, short, { ...good, afterDigest: 'later' }, { ...good, risk: 'none' }, { ...good, estimatedCost: { currency: 'USD', amount: 'little' } }]) assert.equal(ask(plan), 'PLAN_INVALID', JSON.stringify(plan));
});

test('the look at a target opens the reads of its zone only when it is in that zone', async () => {
  const p = new SyntheticPolicy('alpha', { catalog: reviewedCatalog(await loadFragments()) });
  await p.t.healthy();
  const s = p.session(), may = (alias: string): Promise<boolean> => p.engine.reading(s, p.target(s, alias), (lease) => lease('DNS Read')).then(() => true, () => false);
  // The record can be seen only in the list of its zone. The Worker is in no zone.
  assert.deepEqual([await may('www'), await may('api')], [true, false]);
});

test('a gate has one engine for good', () => {
  const p = new SyntheticPolicy('alpha'), gate = new PolicyGate();
  gate.connect(p.engine);
  assert.throws(() => gate.connect(new SyntheticPolicy('beta').engine), /already connected/);
});

test('a signature does not help an approval that is not whole', () => {
  const p = new SyntheticPolicy('alpha', { environment: 'production' }), s = p.session(), action = p.planned(s, 'test.write/plain', 'api'), before = p.plans.get(action.planRef)!.beforeDigest, r = p.engine.requestApproval(s, action, before);
  for (const change of [{ request: null }, { request: {} }, { request: { ...r, nonce: 7 } }, { decidedAt: 'today' }, { decidedAt: 0 }, { decidedAt: null }, { decision: 'yes' }, { decision: null }, { schema: null }, { more: true }]) {
    assert.throws(() => p.engine.submitApproval(p.sign(r, 'person:owner', 'approve', change as never)), { code: 'APPROVAL_INVALID' }, JSON.stringify(change));
  }
  assert.equal(verdict(p.engine.authorize(s, action, before)), 'needsGrant');
  p.engine.submitApproval(p.sign(r));
  assert.equal(verdict(p.engine.authorize(s, action, before)), 'approved');
});
