import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CHECK_NAMES, checkReleases, present, releaseBench, type Tamper } from './releases.ts';

const skip = present ? false : 'needs the branches of #89 and #96';

test('a release changes each thing once, only with approval, and says done only when it is true', { skip }, async () => {
  const rows = await checkReleases();
  assert.deepEqual(rows.filter((r) => r.problems.length), []);
  assert.equal(rows.length, CHECK_NAMES.length);
  // Checks that never reach the end would pass for nothing.
  assert.ok(rows.filter((r) => r.end === 'healthy done VERIFIED').length >= 18);
});

test('when the etag of a version is not the digest that the code expects, nothing is sent', { skip }, async () => {
  await assert.rejects(releaseBench({}, { etag: 'unknown' }), { code: 'SERVING_VERSION_UNKNOWN' });
});

const post = (change: (q: any) => any) => (send: (q: any, c: any) => Promise<any>) => (q: any, c: any) => send(q.method === 'POST' ? change(structuredClone(q)) : q, c);
const DEFECTS: Readonly<Record<string, readonly [Tamper, string]>> = {
  'every write is sent twice': [{ transport: (send) => async (q, c) => { const r = await send(q, c); return q.method === 'POST' ? send(q, c) : r; } }, 'success'],
  'a lost upload is sent again': [{ transport: (send) => (q, c) => send(q, c).catch((e) => { if (q.method === 'GET') throw e; return send(q, c); }) }, 'upload: no answer, but it happened'],
  'an upload drops the secrets': [{ transport: post((q) => { if (q.body.metadata) q.body.metadata.keep_bindings = []; return q; }) }, 'success'],
  'other code than approved': [{ transport: post((q) => { if (q.body.modules) q.body.modules[0].text += '\n// more'; return q; }) }, 'success'],
  'half of the traffic': [{ transport: post((q) => { if (q.body.versions) q.body.versions = [{ ...q.body.versions[0], percentage: 50 }, { ...q.body.versions[0], percentage: 50 }]; return q; }) }, 'success'],
  'any approval will do': [{ world: (w) => { w.ports.approvals = { get: async (ref: string) => ({ ...w.world.grants.get(w.world.approve([...w.world.planDocs.values()].at(-1))), ref }) }; } }, 'both steps, no fitting approval'],
  'a health check that always says yes': [{ world: (w) => { const real = w.probe; Object.defineProperty(w, 'probe', { get: () => real, set: () => undefined }); } }, 'unhealthy'],
  'unknown is called done': [{ world: (w) => { const { releases } = w, get = releases.get.bind(releases); releases.get = async (ref: string) => { const r = await get(ref); return r?.status === 'held' ? { ...r, status: 'done' } : r; }; } }, 'the old version still answers'],
  'the release of someone else is not seen': [{ world: (w) => { const { adapter } = w, read = adapter.read.bind(adapter); let kept: any; adapter.read = async (ref: string, kind: string) => (kind === 'worker.deployment' ? (kept ??= await read(ref, kind)) : read(ref, kind)); } }, 'someone else releases in between'],
  'the answer holds the credential': [{ result: (r, sim) => ({ ...r, note: sim.credentials.resolve('aurora-development-develop')?.secret }) }, 'success'],
};
for (const [name, [tamper, check]] of Object.entries(DEFECTS)) test(`planted in the release and found: ${name}`, { skip }, async () => {
  const [row] = await checkReleases(tamper, [check]);
  assert.notDeepEqual(row!.problems, []);
  assert.ok(!row!.problems.some((p) => p.startsWith('the check broke')), row!.problems.join('; '));
});
