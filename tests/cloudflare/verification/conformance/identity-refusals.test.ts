// One of three files: they run side by side, and together they take longer than one file may.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { againstKnown, loadSiblings } from './siblings.ts';

const real = await loadSiblings({ identity: true });
/** Checks that these parts can change. All checks on all profiles are in the receipts, since a signed profile for each case takes minutes. */
const checks = ['invalid-target', 'redaction', 'audit', 'approval-to-read'];

test(`under the real profile, policy engine and ledger, the reading tools fail only where it is known: ${checks.join(', ')}`, { skip: real ? false : 'needs the branches of #75, #83, #84 and #85' }, async () => {
  const { fresh, gone, totals } = await againstKnown(real!, { subject: 'reading tools under identity', profiles: ['aurora-production'], checks, identity: true });
  assert.deepEqual(fresh, []);
  assert.deepEqual(gone, [], 'fixed, so take it off the list');
  assert.ok(totals.tested > 100);
});
