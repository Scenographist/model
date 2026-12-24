import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { loadErrorMap, loadExpectations, runConformance, type Broker, type Envelope } from '../../../../src/cloudflare/verification/conformance/index.ts';
import { loadSiblings } from './siblings.ts';

const dir = 'contracts/cloudflare/verification/conformance/', siblings = await loadSiblings(), expectations = loadExpectations(`${dir}expectations.catalog.json`);

test('the real reading tools fail only where it is known', { skip: siblings ? false : 'needs the branches of #73, #85 and #86' }, async () => {
  const known = (JSON.parse(readFileSync(`${dir}known-failures.json`, 'utf8')) as { failures: { operations: string[] | '*'; check: string; details: string[] }[] }).failures, met = new Set<string>();
  const report = await runConformance({ subject: 'reading tools', ...siblings!, expectations, errors: loadErrorMap(`${dir}errors.json`), profiles: ['aurora-production', 'borealis-development'] });
  const fresh = report.rows.filter((r) => r.outcome === 'failed').flatMap((r) => r.detail!.split('; ').filter((d) => !known.some((k) => {
    const same = (k.operations === '*' || k.operations.includes(r.operation)) && k.check === r.check && k.details.includes(d); if (same) met.add(`${k.check}: ${d}`); return same;
  })).map((d) => `${r.operation} ${r.check}: ${d}`));
  assert.deepEqual([...new Set(fresh)], []);
  assert.deepEqual(known.flatMap((k) => k.details.map((d) => `${k.check}: ${d}`)).filter((k) => !met.has(k)), [], 'fixed, so take it off the list');
  assert.ok(report.totals.tested > 700);
});

test('defects planted in the real code are each found', { skip: siblings ? false : 'needs the branches of #73, #85 and #86' }, async () => {
  const { specs, make } = siblings!, base = { expectations, errors: loadErrorMap(`${dir}errors.json`), profiles: ['aurora-production'] };
  const found = async (name: string, checks: string[], change: { specs?: typeof specs; call?: (b: Broker, e: Envelope, s: unknown, signal: AbortSignal) => Promise<unknown> }) => {
    const only = change.specs ?? specs, r = await runConformance({ ...base, subject: name, specs: only, checks, make: (g) => { const b = make(g); if (change.call) { const call = b.call.bind(b); b.call = (e, s, signal) => change.call!({ ...b, call, approve: b.approve.bind(b) } as Broker, e, s, signal); } return b; } });
    return r.rows.filter((x) => x.outcome === 'failed').map((x) => `${x.operation} ${x.check}`);
  };
  const [content, zones, internal, path] = await Promise.all([
    found('source without approval', ['approval-to-read'], { call: (b, e, s, x) => { b.approve(s, e, { validMs: 1000 }); return b.call(e, s, x); } }),
    found('a failed read says absent', ['errors'], { call: async (b, e, s, x) => JSON.parse(JSON.stringify(await b.call(e, s, x)).replaceAll('"state":"unavailable"', '"state":"absent"')) }),
    found('an internal read is open', [], { call: async (b, e, s, x) => (e.tool === 'inventory.read-zone' ? { status: 'ok' } : b.call(e, s, x)) }),
    found('a changed provider path', [], { specs: specs.map((o) => (o.tool === 'worker.read-queue-names' && o.provider.kind === 'rest' ? { ...o, provider: { ...o.provider, path: '/accounts/{account_id}/tokens' } } : o)) }),
  ]);
  assert.ok(content.includes('worker.inspect/sourceDigest approval-to-read')); assert.ok(zones.includes('inventory.list/zone errors') && zones.includes('inventory.list/worker errors'));
  assert.deepEqual(internal, ['inventory.read-zone/default not-a-tool']); assert.deepEqual(path, ['worker.read-queue-names/default provider-request']);
});

test('every expectation names real calls and stays free of provider ids in its reasons', () => {
  for (const [name, e] of Object.entries(expectations.operations)) {
    assert.ok(e.why.startsWith('#'), name); assert.ok(e.data !== undefined, name);
    for (const c of e.calls ?? []) assert.match(c, /^(GET \/(accounts\/\{account\}|zones)|POST \/(graphql$|accounts\/\{account\}\/d1\/database\/\{d1\}\/query$))/, name);
  }
  for (const [name, call] of Object.entries(expectations.internal!)) assert.match(call, /^(GET|POST) \/(accounts\/\{\}|zones|graphql$)/, name);
});
