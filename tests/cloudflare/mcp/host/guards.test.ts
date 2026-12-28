// Rules of the host that could be broken without any other test noticing. Each test fails when its rule is damaged.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Action } from '../../../../src/cloudflare/mcp/server/contract.ts';
import { hostWorld } from './support.ts';

test('only a change may name a plan, and only one', async () => {
  const w = await hostWorld(), c = w.connect(w.p.session()), target = c.target('api');
  const [one, two] = [w.p.planned(c.real, 'preview.release/traffic', 'api').planRef, w.p.planned(c.real, 'preview.release/traffic', 'api').planRef];
  const ask = async (tool: string, variant: string, risk: Action['risk'], refs: string[]) => { const d = await w.policy.authorize(c.session, { tool, variant, target, refs, risk, inputDigest: '0'.repeat(64) }); return [d.effect, d.reason]; };
  assert.deepEqual(await ask('test.read', 'settings', 'R', []), ['allow', 'read']);
  assert.deepEqual(await ask('test.read', 'settings', 'R', [one!]), ['deny', 'TARGET_NOT_AVAILABLE']);
  assert.deepEqual(await ask('preview.release', 'traffic', 'H', [one!]), ['needs-approval', 'APPROVAL_REQUIRED']);
  assert.deepEqual(await ask('preview.release', 'traffic', 'H', [one!, two!]), ['deny', 'TARGET_NOT_AVAILABLE']);
});
