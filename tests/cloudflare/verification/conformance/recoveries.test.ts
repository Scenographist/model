import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CHECK_NAMES, checkRecoveries, present } from './recoveries.ts';
import type { Tamper } from './releases.ts';

const skip = present ? false : 'needs the branches of #89, #96 and #99';

test('a release and a rollback change each side once, only with approval, and count as healthy only when they are', { skip }, async () => {
  const rows = await checkRecoveries();
  assert.deepEqual(rows.filter((r) => r.problems.length), []);
  assert.equal(rows.length, CHECK_NAMES.length);
  // Checks that never reach the end would pass for nothing.
  assert.ok(rows.filter((r) => r.end === 'verified HEALTHY').length >= 18);
});

const post = (change: (q: any) => any) => (send: (q: any, c: any) => Promise<any>) => (q: any, c: any) => send(q.method === 'POST' ? change(structuredClone(q)) : q, c);
const DEFECTS: Readonly<Record<string, readonly [Tamper, string]>> = {
  'every write is sent twice': [{ transport: (send) => async (q, c) => { const r = await send(q, c); return q.method === 'POST' ? send(q, c) : r; } }, 'a rollback of both sides'],
  'a lost change is sent again': [{ transport: (send) => (q, c) => send(q, c).catch((e) => { if (q.method === 'GET') throw e; return send(q, c); }) }, 'API: no answer, but it happened'],
  'a lost frontend rollback is sent again': [{ transport: (send) => (q, c) => send(q, c).catch((e) => { if (q.method === 'GET') throw e; return send(q, c); }) }, 'frontend: no answer, but it happened'],
  'the first share is too large': [{ transport: post((q) => { if (q.body.versions?.length === 2) q.body.versions = q.body.versions.map((v: any) => ({ ...v, percentage: 50 })); return q; }) }, 'a release in two shares'],
  'any approval will do': [{ world: ({ w }) => { w.ctx.approvals = { get: async (ref: string) => ({ ...w.world.grants.get(w.world.approve([...w.world.planDocs.values()].at(-1))), ref }) }; } }, 'no fitting approval'],
  'the database is taken for older than it is': [{ world: ({ w }) => { const { state } = w; w.ctx.state = { read: async () => state }; for (const p of w.packages.values()) p.d1 = state.d1; } }, 'a rollback across a new migration'],
  'a failed frontend counts as a success': [{ transport: (send) => async (q, c) => { const r = await send(q, c); return { ...r, body: r.body.replaceAll('"status":"failure"', '"status":"success"') }; } }, 'the earlier frontend is broken'],
  'the probe always answers for the version that was asked': [{ world: ({ w, service }) => { const real = w.ctx.probe; w.ctx.probe = { look: async (q: any) => { const p = await real.look(q); return p && { ...p, window: { ...p.window, versionRef: q.versionRef } }; } }; void service; } }, 'numbers of another version'],
  'errors are not counted': [{ world: ({ w }) => { const real = w.ctx.probe; w.ctx.probe = { look: async (q: any) => { const p = await real.look(q); return p && { ...p, window: { ...p.window, errors: 0 } }; } }; } }, 'errors in the first share'],
  'the answer holds the credential': [{ result: (r, sim) => ({ ...r, note: sim.credentials.resolve('aurora-production-write')?.secret }) }, 'a rollback of both sides'],
};
for (const [name, [tamper, check]] of Object.entries(DEFECTS)) test(`planted in the recovery and found: ${name}`, { skip }, async () => {
  const [row] = await checkRecoveries(tamper, [check]);
  assert.notDeepEqual(row!.problems, []);
  assert.ok(!row!.problems.some((p) => p.startsWith('the check broke')), row!.problems.join('; '));
});
