import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import { Refusal } from '../../../../src/core/refusal.ts';
import { checkResult, compileCatalog, loadFragments, loadReviewed, resolveCall } from '../../../../src/cloudflare/architecture/catalog/index.ts';
import { catalogueOf } from '../../../../src/cloudflare/changes/planner/index.ts';
import { advance, nextWrite, prepare, TEMPLATES, workerBuild, workerDeploy, type Release, type ReleaseContext } from '../../../../src/cloudflare/changes/dev-release/index.ts';
import { ReleaseWorld, SECRET, TARGETS } from '../../../../src/cloudflare/changes/dev-release/testing.ts';

const id = '00000000-0000-4000-8000-000000000001';
const context = (w: ReleaseWorld): ReleaseContext => ({ ...w.ports, projectRef: 'ref_project-synthetic01', actorRef: 'ref_agent-executor01' });
async function release(): Promise<{ w: ReleaseWorld; ref: string; ask: (kind: 'worker.version' | 'worker.deployment') => Promise<Record<string, unknown>> }> {
  const w = new ReleaseWorld();
  const { ref } = await prepare(w.input(), w.ports);
  await advance(ref, null, w.ports);
  await advance(ref, null, w.ports);
  const ask = async (kind: 'worker.version' | 'worker.deployment') => {
    const { planRef, grantRef } = await w.approved(kind, nextWrite(await w.releases.get(ref) as Release)?.value ?? {});
    return { v: 1, requestId: id, target: kind === 'worker.version' ? TARGETS.version : TARGETS.deployment, step: kind === 'worker.version' ? 'version-upload' : 'traffic', releaseRef: ref, planRef, grantRef };
  };
  return { w, ref, ask };
}

test('the tools run a release, and their answers fit the catalogue', async () => {
  const { w, ref, ask } = await release();
  const catalog = compileCatalog(await loadFragments(), { ungated: true });
  const first = await ask('worker.version');
  const upload = await workerDeploy(first, context(w));
  assert.deepEqual([upload.status, upload.data], ['ok', { releaseRef: ref, phase: 'version-uploaded', state: 'ready' }]);
  await advance(ref, null, w.ports);
  w.lab.faults.push({ on: 'traffic', fault: 'delayed' });
  const second = await ask('worker.deployment');
  const traffic = await workerDeploy(second, context(w));
  assert.deepEqual([traffic.status, traffic.warnings], ['pending', ['propagating']]);
  for (const [q, r] of [[first, upload], [second, traffic]] as const) checkResult(resolveCall(catalog, 'worker.deploy', q), r);
});

test('the wrong step, target, plan or release is denied, audited and sends nothing', async (t) => {
  const { w, ask } = await release();
  const good = await ask('worker.version');
  const cases: [string, Record<string, unknown>, string][] = [
    ['another step', { step: 'traffic', target: TARGETS.deployment }, 'wrong-step'], ['another target', { target: TARGETS.deployment }, 'wrong-step'], ['an unknown release', { releaseRef: 'ref_release-of-nobody' }, 'release-unknown'],
    ['an unknown plan', { planRef: 'ref_plan-of-nobody-01' }, 'plan-mismatch'],
  ];
  for (const [name, change, warning] of cases) await t.test(name, async () => {
    const [calls, decisions] = [w.lab.log.length, w.world.ledger.decisions.length];
    const r = await workerDeploy({ ...good, ...change }, context(w));
    assert.deepEqual([r.status, r.warnings, w.lab.log.length - calls, w.world.ledger.decisions.length - decisions], ['denied', [warning], 0, 1]);
  });
  await t.test('input that fits no schema', async () => {
    for (const bad of [null, { ...good, url: 'https://evil.test' }, { ...good, step: 'force' }, { ...good, planRef: 'canary secret' }]) {
      await assert.rejects(workerDeploy(bad, context(w)), (e) => e instanceof Refusal && e.code === 'INVALID' && !e.message.includes('canary') && !e.message.includes('evil'));
    }
    await assert.rejects(workerBuild(good, context(w)), Refusal);
  });
  assert.equal(w.lab.writes, 0);
});

test('the catalogue lists exactly the calls that the adapter makes', async () => {
  const reviewed = new URL('../../../../contracts/cloudflare/changes/dev-release/reviewed.v1.json', import.meta.url);
  const catalog = compileCatalog(await loadFragments(), existsSync(reviewed) ? { reviewed: loadReviewed() } : { ungated: true });
  // Another issue on the same branch may still wait for its review.
  assert.deepEqual(catalog.unavailable.filter((u) => /^worker\.(build|deploy)\//.test(u.operation)), []);
  const known = catalogueOf(catalog);
  for (const op of ['worker.build/trigger', 'worker.deploy/version-upload', 'worker.deploy/traffic']) assert.deepEqual([known.operation(op, 'development')?.active, known.operation(op, 'production')?.riskFloor], [true, 'H'], op);
  // What is sent has the shape of the reviewed templates: the same fields, and the same fixed values.
  const w = new ReleaseWorld();
  const { ref } = await prepare(w.input(), w.ports);
  for (let i = 0; i < 5; i++) {
    const write = nextWrite(await w.releases.get(ref) as Release);
    const p = write ? await w.approved(write.kind, write.value) : null;
    await advance(ref, p ? { requestId: id, projectRef: 'ref_project-synthetic01', actorRef: 'ref_agent-executor01', planRef: p.planRef, grantRef: p.grantRef } : null, w.ports);
  }
  const fits = (template: unknown, sent: unknown): boolean => (typeof template === 'string' && template.includes('{') ? sent !== undefined
    : template !== null && typeof template === 'object' && !Array.isArray(template) ? JSON.stringify(Object.keys(template).sort()) === JSON.stringify(Object.keys(sent as object).sort()) && Object.entries(template).every(([k, v]) => fits(v, (sent as Record<string, unknown>)[k]))
      : JSON.stringify(template) === JSON.stringify(sent));
  const posts = w.lab.log.filter((l) => l.method === 'POST');
  assert.deepEqual(posts.map((p) => p.operationId), ['worker.deploy/version-upload', 'worker.deploy/traffic']);
  assert.ok(fits(TEMPLATES.upload, posts[0]?.body) && fits(TEMPLATES.traffic, posts[1]?.body));
  assert.ok(!JSON.stringify(posts).includes(SECRET));
});
