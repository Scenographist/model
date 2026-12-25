// The composition with the parts of #94 and #102, and with a stand-in for #84. `policed.test.ts` has the real one.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { digestJson } from '../../../../src/core/digest.ts';
import { loadExpectations, loadErrorMap, type Report, runConformance, type Spec, summarize } from '../../../../src/cloudflare/verification/conformance/index.ts';
import { compileCatalog, loadFragments, reviewedAs } from '../../../../src/cloudflare/architecture/catalog/index.ts';
import { compileRegistry, fromCatalog } from '../../../../src/cloudflare/mcp/server/registry.ts';
import { Gateway } from '../../../../src/cloudflare/mcp/server/gateway.ts';
import { leaks } from '../../../../src/cloudflare/verification/simulator/index.ts';
import { ledgerAudit, type LedgerPort } from '../../../../src/cloudflare/architecture/broker-release/index.ts';
import { deployments } from './conformance-broker.ts';
import { catalog, configuration, deploy, type Kind, newSim, PR, release } from './support.ts';

const dir = 'contracts/cloudflare/verification/conformance/';
const fragments = await loadFragments({ seedsOnly: true });
const seeds = compileCatalog(fragments, { reviewed: compileCatalog(fragments, { ungated: true }).operations.map((o) => reviewedAs(o, PR)) });
const conform = (kind: Kind, profiles?: string[]): Promise<Report> => runConformance({ subject: 'composed broker', make: deployments(seeds, kind), specs: seeds.operations as unknown as Spec[], expectations: loadExpectations(`${dir}expectations.json`), errors: loadErrorMap(`${dir}errors.json`), ...(profiles ? { profiles } : {}) });

test('the composed broker passes the conformance suite with either client', async () => {
  const all = await conform('fixed');
  assert.deepEqual(all.rows.filter((r) => r.outcome === 'failed'), [], summarize(all));
  assert.deepEqual([...new Set(all.rows.filter((r) => r.outcome === 'blocked').map((r) => r.detail))].sort(), ['the permission is a proposal, not provider evidence', 'the planner belongs to issue 89']);
  assert.ok(all.totals.tested >= 300, String(all.totals.tested));
  const [fixed, sdk] = await Promise.all((['fixed', 'sdk'] as const).map((k) => conform(k, ['aurora-production'])));
  assert.equal(sdk!.digest, fixed!.digest, 'and there is no difference between the two');
});

test('the MCP server of #94 calls through the composed broker', async () => {
  const sim = newSim({ extraDnsRecords: 3 }), d = deploy(sim, 'aurora', { kind: 'sdk' });
  let session: typeof d.mine | null = d.mine, n = 0;
  const decisions: unknown[] = [];
  const gateway = new Gateway({
    registry: compileRegistry(fromCatalog(catalog, 'production')), session: { current: () => session }, broker: d.deployment.port, clock: sim.clock, newId: () => digestJson(n++).slice(0, 32),
    policy: { epoch: () => 'epoch-1', offers: () => true, authorize: () => ({ effect: 'allow', reason: 'test' }) },
    audit: { decide: (r) => { decisions.push(r); return `ref_${digestJson(`audit ${decisions.length}`).slice(0, 32)}`; }, finish: () => {} },
  });
  assert.ok(gateway.discover().some((t) => t.wire.name === 'dns_records'));
  const call = (input: object) => sim.settle(gateway.invoke('dns_records', input));
  const first = (await call(d.input(1, { page: { limit: 4 } }))).result, second = (await call(d.input(2, { page: { limit: 4, cursor: first.next } }))).result;
  assert.deepEqual([first.status, second.status, (first.data as any).items.length + (second.data as any).items.length, second.next], ['ok', 'ok', 6, undefined]);
  assert.ok(first.evidenceRefs.includes(d.audits[0]!.intent.auditId), 'the record of the broker is evidence for that of the server');
  assert.deepEqual(leaks(sim, [first, second, decisions, d.audits]), []);
  const sent = sim.attempts.length;
  // The server has no way around a deployment that was replaced.
  d.installation.upgrade(release({ version: '1.0.1' }), configuration('aurora', { revision: 2 }), d.installation.running!);
  assert.equal((await call(d.input(3))).result.status, 'denied');
  session = null;
  assert.equal((await call(d.input(4))).result.status, 'denied');
  assert.equal(sim.attempts.length, sent);
});

test('the ledger of #84 keeps the trail, and takes no write that was not reserved', async () => {
  const sim = newSim(), entries: { facts: any; decision: string; end?: any }[] = [];
  let works = true;
  // Test only. It keeps what it is given, as the real one does; it makes a broken journal easy to play.
  const ledger = (project = 'aurora'): LedgerPort => ({ project, environment: 'production', recordDecision: async (i) => { if (!works) throw new Error('disk'); entries.push({ facts: i.facts, decision: i.decision }); return `ledger ${entries.length - 1}`; }, finalize: async (id, end) => { entries[Number(id.slice(7))]!.end = end; } });
  const direct = ledgerAudit(ledger(), catalog), intent = { auditId: 'ref_partial-record-0', operation: 'dns.records/default', requestId: 'x', tenant: 'aurora', subject: 'agent', environment: 'production' as const, policyRevision: 'policy-1', inputDigest: '0'.repeat(64), at: 0 };
  await direct.begin(intent);
  await direct.end(intent.auditId, { status: 'partial', code: 'PARTIAL', attempts: [], resultDigest: null, at: 0 });
  assert.deepEqual([entries[0]!.end.status, entries.shift()!.end.reason], ['succeeded', 'OTHER'], 'a part is not told as a whole');
  const d = deploy(sim, 'aurora', { slot: 'write', ports: { audit: ledgerAudit(ledger(), catalog) } });
  const good = await d.call('dns.records'), bad = await d.call('dns.records', { ...d.input(2), target: 'ref_somebody-elses-0' });
  assert.deepEqual([good.status, bad.status], ['ok', 'denied']);
  assert.deepEqual(entries.map((e) => [e.decision, e.facts.receiptRef, e.facts.operation, e.end?.status]), [['read', good.auditId, 'dns.records/default', 'succeeded'], ['deny', bad.auditId, 'dns.records/default', undefined]]);
  sim.fault({ match: { times: 1 }, fault: { kind: 'status', status: 403 } });
  await d.call('dns.records', d.input(3));
  assert.deepEqual([entries[2]!.end.status, entries[2]!.end.reason], ['failed', 'READ_FAILED']);
  assert.equal((await d.call('dns.records', d.input(9), { ...d.mine })).status, 'denied');
  assert.equal(entries.at(-1)!.facts.actor, 'broker:unknown-caller', 'a form that the ledger takes');
  assert.deepEqual(leaks(sim, entries), []);
  const sent = sim.attempts.length, count = entries.length;
  const stopped = [await d.call('worker.upload', d.input(4)), await deploy(sim, 'aurora', { ports: { audit: ledgerAudit(ledger('borealis'), catalog) } }).call('dns.records')];
  works = false;
  stopped.push(await d.call('dns.records', d.input(5)));
  for (const r of stopped) assert.deepEqual([r.status, r.warnings], ['unavailable', ['audit-unavailable']]);
  assert.deepEqual([sim.attempts.length, entries.length], [sent, count]);
});
