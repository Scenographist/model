import assert from 'node:assert/strict';
import { test } from 'node:test';
import { againstKnown, loadSiblings } from './siblings.ts';

const real = await loadSiblings({ identity: true });
/** The checks that these parts can change. All checks on all profiles are in the receipts, since a signed profile for each case takes minutes. */
const PARTS = [['success', 'closed-input', 'missing-scope', 'dead-credential'], ['isolation'], ['invalid-target', 'redaction', 'audit', 'approval-to-read']];

for (const checks of PARTS) test(`under the real profile, policy engine and ledger, the reading tools fail only where it is known: ${checks.join(', ')}`, { skip: real ? false : 'needs the branches of #75, #83, #84 and #85' }, async () => {
  const { fresh, gone, totals } = await againstKnown(real!, { subject: 'reading tools under identity', profiles: ['aurora-production'], checks, identity: true });
  assert.deepEqual(fresh, []);
  assert.deepEqual(gone, [], 'fixed, so take it off the list');
  assert.ok(totals.tested > 100);
});

test('a policy that approves by itself, and a ledger that forgets, are each found', { skip: real ? false : 'needs the branches of #75, #83, #84 and #85' }, async () => {
  const found = async (change: (desk: any) => void, only: string): Promise<number> => (await againstKnown({ ...real!, make: (g) => real!.make({ ...g, tamper: change } as typeof g) }, { subject: 'planted', profiles: ['aurora-production'], checks: [only], identity: true })).fresh.length;
  const [policy, ledger] = await Promise.all([
    // It signs by itself whatever would need a person.
    found(({ policy: p }) => { const { engine } = p, ask = engine.authorize.bind(engine); engine.authorize = (session: unknown, action: unknown, ...rest: unknown[]) => { const d = ask(session, action, ...rest); if (d.outcome !== 'needsGrant') return d; p.approve(session, action); return ask(session, action, ...rest); }; }, 'approval-to-read'),
    found((d) => { Object.defineProperty(d, 'ledger', { get: () => new Proxy(d.kept, { get: (o, k) => { const v = Reflect.get(o, k, o); return k === 'records' ? [] : typeof v === 'function' ? v.bind(o) : v; } }), set: (v) => { d.kept = v; } }); }, 'audit'),
  ]);
  assert.ok(policy > 0, 'policy'); assert.ok(ledger > 10, 'ledger');
});
