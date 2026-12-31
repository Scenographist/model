import assert from 'node:assert/strict';
import { test } from 'node:test';
import { digestJson } from '../../../src/core/digest.ts';
import { Gateway } from '../../../src/cloudflare/mcp/server/gateway.ts';
import { compileRegistry, fromCatalog } from '../../../src/cloudflare/mcp/server/registry.ts';
import { assertNoViolations, leaks } from '../../../src/cloudflare/verification/simulator/index.ts';
import { catalog, deploy, newSim } from './broker-release/support.ts';

const tenants = ['aurora', 'borealis'] as const;

async function replay(kind: 'fixed' | 'sdk', client: 'library' | 'mcp') {
  const sim = newSim({ seed: 35, extraDnsRecords: 3 });
  const deployments = tenants.map(tenant => {
    const broker = deploy(sim, tenant, { kind });
    let count = 0;
    const gateway = new Gateway({
      registry: compileRegistry(fromCatalog(catalog, 'production')),
      session: { current: () => broker.mine },
      broker: broker.deployment.port,
      clock: sim.clock,
      newId: () => digestJson([tenant, count++]).slice(0, 32),
      policy: { epoch: () => 'fixture-epoch', offers: () => true, authorize: () => ({ effect: 'allow', reason: 'fixture' }) },
      audit: { decide: () => `ref_fixture-audit-${tenant}-${count}`, finish: () => {} },
    });
    const read = async (input: object) => client === 'library'
      ? broker.call('dns.records', input)
      : (await sim.settle(gateway.invoke('dns_records', input))).result;
    return { tenant, broker, read, gateway };
  });
  const counts: number[] = [];
  const cursors: string[] = [];
  for (const { tenant, broker, read, gateway } of deployments) {
    assert.ok(gateway.discover().some(tool => tool.wire.name === 'dns_records'));
    const expected = tenant === 'aurora' ? 6 : 3;
    const refs: string[] = [];
    let cursor: string | undefined;
    for (let page = 1; page <= Math.ceil(expected / 2); page++) {
      const result = await read(broker.input(page, { page: { limit: 2, ...(cursor ? { cursor } : {}) } }));
      assert.equal(result.status, 'ok');
      const items = (result.data as { items: { ref: string }[] }).items;
      refs.push(...items.map(item => item.ref));
      assert.deepEqual(leaks(sim, result), []);
      cursor = result.next;
      if (page === 1) {
        assert.ok(cursor);
        cursors.push(cursor);
      }
    }
    assert.equal(cursor, undefined);
    assert.equal(refs.length, expected);
    assert.equal(new Set(refs).size, refs.length);
    counts.push(refs.length);
  }
  assert.notEqual(cursors[0], cursors[1]);
  const tenantA = deployments[0]!, tenantB = deployments[1]!;
  const attempts = sim.attempts.length;
  const wrongTarget = await tenantB.read(tenantB.broker.input(3, { target: tenantA.broker.input().target }));
  assert.equal(wrongTarget.status, 'denied');
  const wrongCursor = await tenantB.read(tenantB.broker.input(4, { page: { limit: 4, cursor: cursors[0]! } }));
  assert.ok(wrongCursor.status === 'denied' || wrongCursor.error?.code === 'STALE');
  assert.equal(sim.attempts.length, attempts, 'both refusals must happen before provider dispatch');
  assert.deepEqual(leaks(sim, [...deployments.flatMap(d => d.broker.audits), wrongTarget, wrongCursor]), []);
  assertNoViolations(sim);
  assert.equal(sim.effects.length, 0);
  return { counts, attempts, effects: sim.effects.length, wrongTarget: wrongTarget.status, wrongCursor: wrongCursor.error?.code };
}

test('the same two-project discovery and refusal trace holds across fixed REST, fake SDK and MCP', async () => {
  const fixed = await replay('fixed', 'library');
  const sdk = await replay('sdk', 'library');
  const mcp = await replay('sdk', 'mcp');
  assert.deepEqual(fixed.counts, [6, 3]);
  assert.equal(fixed.attempts, 5);
  assert.deepEqual(sdk, fixed);
  assert.deepEqual(mcp, fixed);
});
