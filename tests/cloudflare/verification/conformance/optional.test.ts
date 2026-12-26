import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BrokerFactory, Envelope } from '../../../../src/cloudflare/verification/conformance/index.ts';
import { againstOptional, checkOptional } from './siblings.ts';

const PROFILES = ['aurora-preview', 'borealis-production'];
for (const identity of [false, true]) test(`the optional services, switched on${identity ? ', under the real profile, policy and ledger' : ''}, fail only where it is known`, async () => {
  const { fresh, gone, report } = await againstOptional(PROFILES, identity);
  assert.deepEqual(fresh, []);
  assert.deepEqual(gone, [], 'fixed, so take it off the list');
  assert.equal(report.totals.blocked, 0);
  // Every service has a good answer, a denial, provider errors and a check for leaks in each profile.
  for (const v of ['vectorize', 'workersAI', 'aiGateway', 'workflows', 'containers']) for (const p of PROFILES) for (const c of ['success', 'isolation', 'missing-scope', 'errors', 'redaction', 'audit']) assert.equal(report.rows.find((r) => r.operation === `capability.inspect/${v}` && r.profile === p && r.check === c)?.outcome, 'tested', `${v} ${p} ${c}`);
});

const bent = (change: (answer: any, e: Envelope) => unknown) => (made: BrokerFactory): BrokerFactory => (g) => { const b = made(g), call = b.call.bind(b); b.call = async (e, s, x) => change(structuredClone(await call(e, s, x)), e); return b; };
const DEFECTS: Readonly<Record<string, readonly [(made: BrokerFactory) => BrokerFactory, string]>> = {
  'the owner\'s note on an index is shown': [bent((r) => { for (const i of r.data?.items ?? []) if (i.kind === 'vectorize') i.nameAlias = 'CANARY-aurora-index-do-not-disclose'; return r; }), 'success'],
  'a refusal is called available': [bent((r) => (r.data ? { ...r, status: 'ok', error: undefined, warnings: [], data: { ...r.data, availability: 'available' } } : r)), 'errors'],
  'any project may be asked': [bent((r) => (r.status === 'denied' ? { ...r, status: 'ok', error: undefined, data: undefined } : r)), 'isolation'],
};
for (const [name, [make, check]] of Object.entries(DEFECTS)) test(`planted in the optional services and found: ${name}`, async () => {
  const only = { checks: [check] }, clean = await checkOptional(['aurora-production'], false, only), broken = await checkOptional(['aurora-production'], false, { ...only, make });
  assert.equal(clean.totals.failed, 0); assert.ok(broken.totals.failed > 0);
});
