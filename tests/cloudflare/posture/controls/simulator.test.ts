// The six views on the real transport (#82) and the simulator (#74).
import assert from 'node:assert/strict';
import test from 'node:test';
import { INVENTORY_FRAGMENT, READERS } from '../../../../src/cloudflare/inventory/graph/index.ts';
import { CONTROLS_FRAGMENT, createControls, VIEWS } from '../../../../src/cloudflare/posture/controls/index.ts';
import { assertNoViolations } from '../../../../src/cloudflare/verification/simulator/index.ts';
import { integrated, type World } from '../../inventory/graph/support/integrated.ts';
import { dataOf, exact, line } from './support.ts';

const PRODUCTION: readonly string[] = [];
const PREVIEW: readonly string[] = [];

type Env = 'production' | 'preview' | 'development';
async function on(environment: Env, more: Partial<World> = {}) {
  const inZone = { account: 'main', zone: 'site' }, inAccount = { account: 'main' };
  const w = await integrated({
    fragments: [INVENTORY_FRAGMENT, CONTROLS_FRAGMENT], readers: READERS, environment, ...more,
    resources: (id) => [
      { alias: 'apex', kind: 'dns-record', providerId: id('dns'), ...inZone }, { alias: 'api-record', kind: 'dns-record', providerId: id('dns', 2), ...inZone }, { alias: 'managed', kind: 'ruleset', providerId: id('ruleset'), ...inZone },
      { alias: 'rate', kind: 'ruleset', providerId: id('ruleset', 2), ...inZone }, { alias: 'admin', kind: 'access-app', providerId: id('access-app'), ...inAccount },
      { alias: 'create', kind: 'api-operation', providerId: id('api-operation', 2), ...inZone }, { alias: 'read', kind: 'api-operation', providerId: id('api-operation'), ...inZone },
      { alias: 'uploads', kind: 'gateway-rule', providerId: id('gateway-rule'), ...inAccount }, { alias: 'names', kind: 'gateway-rule', providerId: id('gateway-rule', 2), ...inAccount },
    ],
  });
  const controls = createControls({ session: w.session });
  return { ...w, look: (view: string) => w.ask(controls, 'controls.inspect', { target: w.ref(view === 'access' || view === 'gateway' ? 'main' : 'site'), view }) };
}

test('production and preview of one product, as the simulator holds them', async () => {
  const lines = async (env: Env): Promise<readonly string[]> => {
    const s = await on(env);
    const out: string[] = [];
    for (const view of VIEWS) { const { items } = dataOf(await s.look(view)); exact(view, items); out.push(...items.map((c) => line(c, 'alias', 'value', 'recordType', 'proxied', 'phase', 'action', 'decision', 'admits', 'verb', 'enabled').replaceAll(' -', ''))); }
    assertNoViolations(s.sim);
    assert.deepEqual(s.failed, []);
    assert.ok(s.sim.journal.every((j: { method: string }) => j.method === 'GET'));
    return out;
  };
  const strong = await lines('production'), weak = await lines('preview');
  assert.deepEqual(strong, PRODUCTION);
  assert.deepEqual(weak, PREVIEW);
});

test('nothing private is shown', async () => {
  for (const env of ['production', 'development'] as const) {
    const s = await on(env);
    for (const view of VIEWS) {
      const shown = JSON.stringify(await s.look(view));
      for (const hidden of [/canary/i, /ignore (all )?previous/i, /example/, /192\.0\.2/, /100::/, /\b[0-9a-f]{32}\b/, /Crew|Everyone|Admin/, /spf1/, /\/api\//]) assert.doesNotMatch(shown, hidden, `${env} ${view}`);
    }
    assertNoViolations(s.sim);
  }
});

test('a credential with fewer permissions gives unknown, not absent', async () => {
  const s = await on('production');
  s.sim.reduce('aurora-production-read', ['DNS Read']);
  for (const view of ['tls', 'waf', 'access', 'apiShield', 'gateway']) assert.ok(dataOf(await s.look(view)).items.every((c) => c.state === 'unknown'), view);
  assert.ok(dataOf(await s.look('dns')).items.every((c) => c.state === 'observed'));
});

test('behind the real profile, policy and ledger, sensitive views wait for a person and send nothing before', async () => {
  const s = await on('production', { identity: { entitlements: ['posture.read', 'inventory.read'] } });
  for (const view of ['waf', 'access', 'gateway']) {
    const r = await s.look(view);
    assert.deepEqual([r.status, r.warnings, r.data], ['denied', ['approval-required'], undefined], view);
  }
  assert.deepEqual(s.calls(), []);
  for (const view of ['dns', 'tls', 'apiShield']) { const r = await s.look(view); assert.ok(dataOf(r).items.some((c) => c.state === 'observed'), view); assert.equal(r.auditId, s.ledger.records.at(-1).auditId); }
  assertNoViolations(s.sim);
});

test('behind the real profile, policy and ledger, a signed sensitive view runs whole, as one record', async () => {
  const s = await on('production', { identity: { entitlements: ['posture.read', 'inventory.read'], signs: true } });
  for (const view of ['waf', 'access', 'gateway']) { const r = await s.look(view); assert.ok(dataOf(r).items.some((c) => c.state === 'observed'), view); assert.equal(r.auditId, s.ledger.records.at(-1).auditId); }
  assert.deepEqual(s.approved, ['controls.inspect/waf', 'controls.inspect/access', 'controls.inspect/gateway']);
  assert.deepEqual(s.failed, []);
  assertNoViolations(s.sim);
});
