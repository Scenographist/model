import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { loadErrorMap, loadExpectations, loadRequests, runConformance, type Broker, type Envelope } from '../../../../src/cloudflare/verification/conformance/index.ts';
import * as locals from './locals.ts';
import * as recoveries from './recoveries.ts';
import * as releases from './releases.ts';
import { againstKnown, loadSiblings, partsPresent } from './siblings.ts';
import * as writes from './writes.ts';

const dir = 'contracts/cloudflare/verification/conformance/', siblings = await loadSiblings(), expectations = loadExpectations(`${dir}expectations.catalog.json`);

const NOT_ASKED = ['change.plan', 'change.validate', 'edge.configure', 'health.inspect', 'identity.inspect', 'job.cancel', 'job.get', 'posture.assess', 'posture.compare', 'release.promote', 'state.configure', 'state.create', 'usage.inspect', 'worker.build', 'worker.deploy', 'worker.rollback'];
test('in a tree with every branch, no part is left out', { skip: process.env['CLOUDFLARE_ALL_BRANCHES'] === '1' ? false : 'only for the integration run' }, async () => {
  assert.ok(siblings); assert.ok(await loadSiblings({ identity: true })); assert.ok(partsPresent()); assert.deepEqual([writes.present, releases.present, recoveries.present, locals.present], [true, true, true, true]);
});

const missing = siblings ? false : 'needs the branches of #73, #82, #85 and #86';
test('the real reading tools fail only where it is known', { skip: missing }, async () => {
  const { fresh, gone, totals, blocked } = await againstKnown(siblings!, { subject: 'reading tools', profiles: ['borealis-development'] });
  assert.deepEqual(fresh, []);
  assert.deepEqual(gone, [], 'fixed, so take it off the list');
  assert.ok(totals.tested > 700);
  // What is not tested at all, by tool. A tool that drops out here without a word would look like a pass.
  const tools = Object.entries(blocked).filter(([, why]) => why.some((w) => !w.startsWith('the permission'))).map(([o]) => o.split('/')[0]!);
  assert.deepEqual([...new Set(tools)].filter((t) => !NOT_ASKED.includes(t)), []);
});

test('defects planted in the real code are each found', { skip: missing }, async () => {
  const { specs, make } = siblings!, base = { expectations, errors: loadErrorMap(`${dir}errors.json`), requests: loadRequests(`${dir}requests.json`), profiles: ['aurora-production'] };
  const found = async (name: string, checks: string[], change: { specs?: typeof specs; call?: (b: Broker, e: Envelope, s: unknown, signal: AbortSignal) => Promise<unknown> }) => {
    const only = change.specs ?? specs, r = await runConformance({ ...base, subject: name, specs: only, checks, make: (g) => { const b = make(g); if (change.call) { const call = b.call.bind(b); b.call = (e, s, signal) => change.call!({ ...b, call, approve: b.approve.bind(b) } as Broker, e, s, signal); } return b; } });
    return r.rows.filter((x) => x.outcome === 'failed').map((x) => `${x.operation} ${x.check}`);
  };
  const [content, zones, internal, path, whole] = await Promise.all([
    found('source without approval', ['approval-to-read'], { call: (b, e, s, x) => { b.approve(s, e, { validMs: 1000 }); return b.call(e, s, x); } }),
    found('a failed read says absent', ['errors'], { call: async (b, e, s, x) => JSON.parse(JSON.stringify(await b.call(e, s, x)).replaceAll('"state":"unavailable"', '"state":"absent"')) }),
    found('an internal read is open', [], { call: async (b, e, s, x) => (e.tool === 'inventory.read-zone' ? { status: 'ok' } : b.call(e, s, x)) }),
    found('a changed provider path', [], { specs: specs.map((o) => (o.tool === 'worker.read-queue-names' && o.provider.kind === 'rest' ? { ...o, provider: { ...o.provider, path: '/accounts/{account_id}/tokens' } } : o)) }),
    found('one of many reads fails and nobody is told', ['one-of-many'], { call: async (b, e, s, x) => { const { error, ...r } = await b.call(e, s, x) as { status: string; error?: unknown }; return r.status === 'partial' ? { ...r, status: 'ok', warnings: [] } : error ? { ...r, error } : r; } }),
  ]);
  assert.ok(content.includes('worker.inspect/sourceDigest approval-to-read')); assert.ok(zones.includes('inventory.list/zone errors') && zones.includes('inventory.list/worker errors'));
  assert.deepEqual(internal, ['inventory.read-zone/default not-a-tool']); assert.deepEqual(path, ['worker.read-queue-names/default provider-request']);
  assert.ok(whole.includes('controls.inspect/access one-of-many'), whole.join());
});

test('every expectation names real calls and stays free of provider ids in its reasons', () => {
  for (const [name, e] of Object.entries(expectations.operations)) {
    assert.ok(e.why.startsWith('#'), name); assert.ok(e.data !== undefined, name);
    for (const c of e.calls ?? []) assert.match(c, /^(GET \/(accounts\/\{account\}|zones)|POST \/(graphql$|accounts\/\{account\}\/d1\/database\/\{d1\}\/query$))/, name);
  }
  for (const [name, call] of Object.entries(expectations.internal!)) assert.match(call, /^(GET|POST) \/(accounts\/\{\}|zones|graphql$)/, name);
});

test('integration receipts name whole commits and add up', () => {
  const at = `${dir}receipts/`, files = readdirSync(at); assert.ok(files.length >= 3);
  for (const f of files) {
    const r = JSON.parse(readFileSync(at + f, 'utf8')) as { evidence: string; tree: string; heads: Record<string, string>; tests: Record<string, number>; causes: unknown[] };
    assert.equal(r.evidence, 'simulated', f); for (const sha of [r.tree, ...Object.values(r.heads)]) assert.match(sha, /^[0-9a-f]{40}$/, f);
    assert.equal(r.tests['passed']! + r.tests['failed']! + r.tests['skipped']!, r.tests['total'], f); assert.ok(r.causes.length > 0 || r.tests['failed'] === 0, f);
  }
});
