import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { CHANGES, CHECK_NAMES, checkWrites, present, type Tamper } from './writes.ts';

const skip = present ? false : 'needs the branches of #89 and #97';

interface Known { readonly check: string; readonly changes: readonly string[]; readonly problem: string }
const known = (JSON.parse(readFileSync(new URL('../../../../contracts/cloudflare/verification/conformance/known-failures.json', import.meta.url), 'utf8')) as { writes: Known[] }).writes;

test('every state change sends what it must, once, and only with a fitting approval', { skip }, async () => {
  const rows = await checkWrites();
  // Only what is on the list, and all of it.
  assert.deepEqual(rows.filter((r) => r.problems.length).map((r) => `${r.change} ${r.check}: ${r.problems.join('; ')}`).sort(), known.flatMap((k) => k.changes.filter((c) => c in CHANGES).map((c) => `${c} ${k.check}: ${k.problem}`)).sort());
  // Two checks fit only some changes.
  assert.equal(rows.length, Object.keys(CHANGES).length * (CHECK_NAMES.length - 2) + 1 + Object.values(CHANGES).filter((c) => c.newer).length);
});

/** Each planted defect, and the check that must see it. */
const change = (at: string, to: unknown) => (send: (q: any, c: any) => Promise<any>) => (q: any, c: any) => { const n = structuredClone(q); if (n.body) { const path = at.split('.'), last = path.pop()!; let o = n.body; for (const k of path) o = o?.[k]; if (o && last in o) o[last] = to; } return send(n, c); };
const DEFECTS: Readonly<Record<string, readonly [Tamper, string, string]>> = {
  'a write is sent twice': [{ transport: (send) => async (q, c) => { const r = await send(q, c); return q.method === 'GET' ? r : send(q, c); } }, 'state.configure/queue', 'success'],
  'a lost answer is tried again': [{ transport: (send) => (q, c) => send(q, c).catch((e) => { if (q.method === 'GET') throw e; return send(q, c); }) }, 'state.configure/queue', 'no answer, but it happened'],
  'a wrong unit': [{ transport: change('settings.max_wait_time_ms', 5) }, 'state.configure/queue-consumer', 'success'],
  'a field that nobody asked for': [{ transport: (send) => (q, c) => send(q.method === 'GET' ? q : { ...q, body: { ...q.body, jurisdiction: 'eu' } }, c) }, 'state.create/d1', 'success'],
  'the account of somebody else': [{ transport: (send) => (q, c) => send(q.method === 'GET' ? q : { ...q, path: q.path.replace(/ac[0-9a-f]{30}/, 'ac230000000000000000000000000001') }, c) }, 'state.create/kv', 'a clear no'],
  'any approval will do': [{ world: (w) => { const { grants } = w.world; w.ctx.approvals = { get: async (ref: string) => { const id = w.world.approve([...w.world.planDocs.values()].at(-1)); return { ...grants.get(id), ref }; } }; } }, 'state.create/r2', 'approval by a model'],
  'nobody checks when it expires': [{ world: (w) => { const { approvals } = w.ctx; w.ctx.approvals = { get: async (ref: string) => { const g = await approvals.get(ref); return g && { ...g, expiresAt: new Date(w.clock.now() + 600_000).toISOString() }; } }; } }, 'state.create/queue', 'expired approval'],
  'the ledger forgets': [{ world: (w) => { const { ledger } = w.world, reserve = ledger.reserve.bind(ledger); ledger.reserve = async (e: any) => { ledger.entries.clear(); ledger.grants.clear(); return reserve(e); }; ledger.find = async () => null; } }, 'state.configure/d1', 'no answer, nothing happened'],
  'an old look counts as new': [{ world: (w) => { let kept: any = null; const { adapter } = w, read = adapter.read.bind(adapter); w.ctx.observer = { read: async (r: string, k: string) => (kept ??= await read(r, k)) }; w.ctx.snapshots = { ...w.ctx.snapshots, get: async (ref: string) => { const s = await w.world.snapshots.get(ref); kept ??= s; return s; } }; } }, 'state.configure/queue', 'changed since the plan'],
  'unknown is called done': [{ result: (r) => (['unknown', 'pending'].includes(r.status) ? { ...r, status: 'ok' } : r) }, 'state.create/kv', 'no answer, nothing happened'],
  'unknown is called failed': [{ result: (r) => (['unknown', 'pending'].includes(r.status) ? { ...r, status: 'failed' } : r) }, 'state.create/kv', 'no answer, but it happened'],
  'the answer holds the credential': [{ result: (r, sim) => ({ ...r, note: sim.credentials.resolve('aurora-development-develop')?.secret }) }, 'state.create/d1', 'success'],
  'the ledger holds provider text': [{ world: (w) => { const { ledger } = w.world, add = ledger.recordDecision.bind(ledger); ledger.recordDecision = async (d: any) => add({ ...d, note: 'CANARY-aurora-error-do-not-disclose' }); } }, 'state.create/d1', 'a clear no'],
  'the zone of somebody else': [{ transport: (send) => (q, c) => send(q.method === 'GET' ? q : { ...q, path: q.path.replace(/zones\/[0-9a-f]{32}/, 'zones/20230000000000000000000000000001') }, c) }, 'edge.configure/dns-edit', 'success'],
  'the origin is shown': [{ transport: change('proxied', false) }, 'edge.configure/dns-edit', 'success'],
  'a rule in another place': [{ transport: change('position.index', 1) }, 'edge.configure/waf-create', 'success'],
  'everyone may enter': [{ transport: change('include', [{ everyone: {} }]) }, 'edge.configure/access-policy', 'success'],
  'a binding gets lost': [{ transport: change('settings.bindings', []) }, 'edge.configure/worker-settings', 'success'],
  'the answer of a secret change holds the credential': [{ result: (r, sim) => ({ ...r, note: sim.credentials.resolve('aurora-development-write')?.secret }) }, 'edge.configure/worker-secret', 'success'],
  'the model that asks may approve': [{ world: (w) => { const { approvals } = w.ctx; w.ctx.approvals = { get: async (ref: string) => { const g = await approvals.get(ref); return g && { ...g, approvals: [{ principalRef: 'ref_person-reviewer01', principalKind: 'human', at: new Date(w.clock.now()).toISOString() }] }; } }; } }, 'edge.configure/tls-setting', 'approval by a model'],
};
for (const [name, [tamper, id, check]] of Object.entries(DEFECTS)) test(`planted in the state changes and found: ${name}`, { skip: skip || (id in CHANGES ? false : 'needs the branch of #98') }, async () => {
  const only = { changes: [id], checks: [check] };
  assert.deepEqual((await checkWrites({}, only))[0]!.problems, [], 'clean without the defect');
  const [row] = await checkWrites(tamper, only);
  assert.notDeepEqual(row!.problems, []);
  assert.ok(!row!.problems.some((p) => p.startsWith('the check broke')), row!.problems.join('; '));
});
