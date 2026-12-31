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
  for (const { broker, read, gateway } of deployments) {
    assert.ok(gateway.discover().some(tool => tool.wire.name === 'dns_records'));
    const first = await read(broker.input(1, { page: { limit: 4 } }));
    assert.equal(first.status, 'ok');
    assert.ok(first.next);
    cursors.push(first.next);
    const second = await read(broker.input(2, { page: { limit: 4, cursor: first.next } }));
    assert.equal(second.status, 'ok');
    assert.equal(second.next, undefined);
    const items = (value: unknown) => (value as { items: { ref: string }[] }).items;
    const refs = [...items(first.data), ...items(second.data)].map(item => item.ref);
    assert.equal(refs.length, 6);
    assert.equal(new Set(refs).size, refs.length);
    counts.push(refs.length);
    assert.deepEqual(leaks(sim, [first, second]), []);
  }
  assert.notEqual(cursors[0], cursors[1]);
  const tenantA = deployments[0]!, tenantB = deployments[1]!;
  const attempts = sim.attempts.length;
  const wrongTarget = await tenantB.read(tenantB.broker.input(3, { target: tenantA.broker.input().target }));
  assert.equal(wrongTarget.status, 'denied');
  const wrongCursor = await tenantB.read(tenantB.broker.input(4, { page: { limit: 4, cursor: cursors[0]! } }));
  assert.ok(['denied', 'stale'].includes(wrongCursor.status) || wrongCursor.error?.code === 'STALE');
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
  assert.deepEqual(fixed.counts, [6, 6]);
  assert.equal(fixed.attempts, 4);
  assert.deepEqual(sdk, fixed);
  assert.deepEqual(mcp, fixed);
});
