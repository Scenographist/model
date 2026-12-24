// The six views against the #74 simulator, through a small transport adapter.
import assert from 'node:assert/strict';
import test from 'node:test';
import { type AssignedScope, createInventory, READERS, type TransportPort } from '../../../../src/cloudflare/inventory/graph/index.ts';
import { createControls, VIEWS } from '../../../../src/cloudflare/posture/controls/index.ts';
import { accountOf, assertNoViolations, idFor, Simulator, zoneOf } from '../../../../src/cloudflare/verification/simulator/index.ts';
import { counter, REF_KEY, REQUEST_ID } from '../../inventory/graph/support/fakes.ts';
import { ACCOUNT_GRANTS, catalog, dataOf, exact, line, OPS, ZONE_GRANTS } from './support.ts';

type Env = 'production' | 'preview' | 'development';
type Tenant = 'aurora' | 'borealis';

/** One request per page, with the paging that each operation names. */
function adapter(sim: Simulator, credential: string): TransportPort {
  let n = 0;
  return {
    async request(operationId, scope, _params, signal, next) {
      const spec = catalog.operations.find((o) => `${o.tool}/${o.variant}` === operationId)!;
      assert.ok(spec.provider.kind === 'rest');
      const path = spec.provider.path.replace(/\{([a-z_]+)\}/g, (_, name: string) => (name === 'account_id' ? scope.accountId : name === 'zone_id' ? scope.zoneId! : scope.path[name]!));
      // The simulator does not have these two products, and calls outside its routes are violations.
      if (/\/api_gateway\/|\/gateway\/rules$/.test(path)) return { ok: false, code: 'NOT_FOUND', requestId: null };
      const paging = spec.paging!;
      const query: Record<string, string | number> = paging.codec === 'single' ? {} : { per_page: paging.pageSize, ...(next === undefined ? {} : { [paging.codec]: next }) };
      const { secret } = sim.credentials.resolve(credential)!;
      const reply = await sim.settle(sim.transport.send({ operationId, method: 'GET', path, ...(Object.keys(query).length ? { query } : {}) }, { credential: { ref: credential, secret }, requestId: `r${++n}`, signal }));
      const requestId = reply.headers['cf-ray'] ?? null;
      if (reply.status !== 200) return { ok: false, code: reply.status === 404 ? 'NOT_FOUND' : reply.status === 403 ? 'DENIED' : reply.status === 429 ? 'THROTTLED' : 'PROVIDER', requestId };
      const { result, result_info: info } = JSON.parse(reply.body) as { result: unknown; result_info?: { page?: number; total_pages?: number; cursors?: { after?: string } } };
      const more = paging.codec === 'cursor' ? info?.cursors?.after || null : info?.page !== undefined && info.page < (info.total_pages ?? 1) ? String(info.page + 1) : null;
      return { ok: true, result, next: more, requestId };
    },
  };
}

function on(tenant: Tenant, environment: Env, sim = new Simulator({ seed: 90, operations: catalog.operations.flatMap((o) => (o.provider.kind === 'rest' ? [{ operationId: `${o.tool}/${o.variant}`, method: o.provider.method, path: o.provider.path }] : [])) })) {
  const id = (kind: Parameters<typeof idFor>[0], n = 1): string => idFor(kind, tenant, environment, n);
  const zone = { account: 'main', zone: 'site' };
  const scope: AssignedScope = {
    project: tenant, environment, policyRevision: 'p1', credentialGeneration: 1, expiresAt: Number.MAX_SAFE_INTEGER, allowedOps: OPS,
    accounts: [{ alias: 'main', accountId: accountOf(tenant, environment), grants: ACCOUNT_GRANTS }], zones: [{ alias: 'site', zoneId: zoneOf(tenant, environment), account: 'main', grants: ZONE_GRANTS }],
    resources: [
      { alias: 'apex', kind: 'dns-record', providerId: id('dns'), ...zone }, { alias: 'api', kind: 'dns-record', providerId: id('dns', 2), ...zone }, { alias: 'managed', kind: 'ruleset', providerId: id('ruleset'), ...zone },
      { alias: 'rate', kind: 'ruleset', providerId: id('ruleset', 2), ...zone }, { alias: 'admin', kind: 'access-app', providerId: id('access-app'), account: 'main' },
      { alias: 'create', kind: 'api-operation', providerId: '00000000-0000-4000-8000-0000000000a1', ...zone }, { alias: 'malware', kind: 'gateway-rule', providerId: '00000000-0000-4000-8000-0000000000b1', account: 'main' },
    ],
  };
  const inventory = createInventory({
    clock: sim.clock, session: { subject: 'agent', project: tenant, environment, expiresAt: Number.MAX_SAFE_INTEGER }, scopes: { current: () => scope }, policy: { authorize: () => 'approved' }, audit: { record: () => 'ref_audit-0000000000000001' },
    transport: adapter(sim, `${tenant}-${environment}-read`), catalog, readers: READERS, declaration: null, refKey: REF_KEY, random: counter(),
  });
  const controls = createControls({ session: inventory.session });
  const ref = (alias: string): string => inventory.session.refOf([...inventory.graph().nodes.values()].find((n) => n.alias === alias)!.key);
  return { sim, ask: (view: string) => controls.call('controls.inspect', { v: 1, requestId: REQUEST_ID, target: ref(view === 'access' || view === 'gateway' ? 'main' : 'site'), view }) };
}

test('production and preview of one product, as the simulator holds them', async () => {
  const lines = async (env: Env) => {
    const s = on('aurora', env);
    const out: string[] = [];
    for (const view of VIEWS) { const { items } = dataOf(await s.ask(view)); exact(view, items); out.push(...items.map((c) => line(c, 'alias', 'value', 'recordType', 'proxied', 'phase', 'action', 'decision', 'admits').replaceAll(' -', ''))); }
    assertNoViolations(s.sim);
    assert.ok(s.sim.journal.filter((j) => j.type === 'attempt').length === 8 && s.sim.journal.every((j) => j.method === 'GET'));
    return out;
  };
  const rest = ['api-operation unknown not-found create', 'api-enforcement unknown not-read', 'gateway-rule unknown not-found malware'];
  assert.deepEqual(await lines('production'), [
    'dns-record observed apex CNAME true', 'dns-record observed api AAAA true', 'tls-mode observed strict', 'tls-minimum observed 1.2', 'certificate unknown not-read',
    'waf-phase absent http_request_firewall_custom', 'waf-phase observed http_request_firewall_managed',
    'waf-rule unknown parent-policy-not-visible http_request_firewall_managed execute', 'waf-phase observed http_ratelimit', 'waf-rule observed http_ratelimit block', 'access-app observed admin', 'access-policy observed allow email_domain', ...rest,
  ]);
  assert.deepEqual(await lines('preview'), [
    'dns-record observed apex CNAME true', 'dns-record observed api AAAA true', 'tls-mode observed flexible', 'tls-minimum observed 1.0', 'certificate unknown not-read',
    'waf-phase absent http_request_firewall_custom', 'waf-phase observed http_request_firewall_managed', 'waf-phase observed http_ratelimit', 'access-app observed admin', 'access-policy observed bypass everyone', ...rest,
  ]);
});

test('nothing private of either tenant is shown', async () => {
  for (const tenant of ['aurora', 'borealis'] as const) for (const env of ['production', 'development'] as const) {
    const s = on(tenant, env);
    for (const view of VIEWS) {
      const shown = JSON.stringify(await s.ask(view));
      for (const hidden of [/canary/i, /ignore (all )?previous/i, /example/, /192\.0\.2/, /100::/, /\b[0-9a-f]{32}\b/, /Crew|Everyone|Admin/, /spf1/]) assert.doesNotMatch(shown, hidden, `${tenant} ${env} ${view}`);
    }
    assertNoViolations(s.sim);
  }
});

test('a credential with fewer permissions gives unknown, not absent', async () => {
  const s = on('aurora', 'production');
  s.sim.reduce('aurora-production-read', ['DNS Read']);
  for (const view of ['tls', 'waf', 'access'] as const) assert.ok(dataOf(await s.ask(view)).items.every((c) => c.state === 'unknown'), view);
  assert.ok(dataOf(await s.ask('dns')).items.every((c) => c.state === 'observed'));
});
