// Releases, edge changes and recoveries as jobs of the MCP server. The agent gets a
// job at once, and the executor of each still makes every check of its own.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { carries } from '../../../../src/cloudflare/changes/hosted/index.ts';
import { nextWrite, type Release } from '../../../../src/cloudflare/changes/dev-release/index.ts';
import type { ChangePlan } from '../../../../src/cloudflare/changes/planner/index.ts';
import { commitOf } from '../../../../src/cloudflare/changes/recovery/testing.ts';
import { MemoryJournal } from '../../../../src/cloudflare/identity/audit/index.ts';
import type { ResourceKind, TrustedSession } from '../../../../src/cloudflare/identity/profile/index.ts';
import { openEdge, VARIANTS } from './edges.ts';
import { MINUTE, openRecoveries } from './recoveries.ts';
import { openReleases } from './releases.ts';
import { refOf, serveChanges, steps } from './serving.ts';
import type { HostedWorld } from './support.ts';

const at = (h: HostedWorld, s: TrustedSession, kind: string, alias: string): string => h.p.t.authority.resolve(s, { kind: kind as ResourceKind, alias }).ref;
const DONE = ['queued', 'started', 'sending', 'done:change-observed'];

/** One edge change that a person confirmed and signed, and the server of its host. */
async function edge(name: string) {
  const v = VARIANTS.find((x) => x.name === name)!, e = await openEdge(v), { h, w } = e, s = h.session(), made = await e.plan(s);
  e.confirm(made);
  const p = made.plan, grantRef = await h.approve(s, p), store = new MemoryJournal(), serveOn = (host: HostedWorld) => serveChanges({ clock: w.clock, h: host, store, carry: carries({ hosted: host.hosted, edge: (t) => e.over(host, t) }) });
  const x = await serveOn(h), call = x.connect(s), [tool, change] = p.operation!.id.split('/') as [string, string], target = at(h, s, v.listed[0], v.listed[1]);
  return { ...e, s, p, x, serveOn, ask: (n = 1) => call(tool, { change, target, planRef: p.ref, grantRef }, n), writes: () => w.lab.log.filter((l) => l.method !== 'GET').length };
}

test('every edge change that policy can approve runs as a job, once', async () => {
  await Promise.all(VARIANTS.filter((v) => v.name !== 'access-policy').map(async ({ name }) => {
    const e = await edge(name), before = e.writes(), asked = await e.ask();
    assert.equal(asked.status, 'pending', `${name} ${JSON.stringify(asked)}`);
    assert.equal(e.writes(), before, `${name}: nothing is sent while the agent asks`);
    assert.equal(await e.x.runOne(), 'done', name);
    assert.deepEqual([e.writes() - before, steps(e.x.queue, e.h, refOf(asked))], [1, DONE], name);
    // The same request again is the same job.
    await e.ask();
    assert.deepEqual([await e.x.runOne(), e.writes() - before], [null, 1], name);
  }));
});

test('an edge job stops when the zone changed after the approval, and its lost answer is only looked up', async () => {
  const moved = await edge('dns-edit'), ref = refOf(await moved.ask()), n = moved.writes();
  for (const r of moved.w.lab.records) Object.assign(r, { content: '192.0.2.99' });
  assert.equal(await moved.x.runOne(), 'failed');
  assert.deepEqual([moved.writes(), moved.h.ledger.unresolved().length], [n, 0]);
  assert.match(steps(moved.x.queue, moved.h, ref).at(-1)!, /^failed:/);

  const lost = await edge('dns-edit'), job = refOf(await lost.ask()), before = lost.writes();
  lost.w.lab.faults.push({ fault: 'late', delayMs: 5 * MINUTE });
  assert.equal(await lost.x.runOne(), 'unknown');
  const h = await lost.h.restart(), y = await lost.serveOn(h);
  assert.equal(await y.runOne(), 'unknown', 'a new process takes the job only to look');
  assert.deepEqual([lost.writes() - before, h.ledger.unresolved().length, steps(y.queue, h, job).at(-1)], [1, 1, 'unknown:no-clear-answer']);
});

test('a development release goes through as two jobs, each with its own approval', async () => {
  const x = await openReleases(), { h, w, docsOf, ports, approved, look } = x, s = h.session(), { ref } = await x.begin(s), documents = docsOf(h);
  const server = await serveChanges({ clock: w.clock, h, store: new MemoryJournal(), documents, carry: carries({ hosted: h.hosted, release: (t) => ports(h, t) }) }), call = server.connect(s);
  let n = 0;
  const jobs: string[] = [];
  for (let i = 0; i < 40 && (await documents.releases.get(ref) as Release).status !== 'done'; i++) {
    const now = await documents.releases.get(ref) as Release, write = nextWrite(now);
    if (!write) { if ((await look(h, s, ref)).status !== 'ok') w.clock.advance(30_000); continue; }
    const { plan, grantRef } = await approved(h, s, write), [, step] = plan.operation!.id.split('/') as [string, string], kind = write.kind === 'worker.version' ? 'worker-version' : 'worker-deployment';
    const input = { step, target: at(h, s, kind, 'api'), releaseRef: ref, planRef: plan.ref, grantRef };
    // A release that this project does not have is no release, and looks like any other wrong handle.
    assert.equal((await call('worker.deploy', { ...input, releaseRef: 'ref_release-of-somebody-else' }, ++n)).status, 'denied');
    const asked = await call('worker.deploy', input, ++n);
    assert.equal(asked.status, 'pending', JSON.stringify(asked));
    assert.equal(await server.runOne(), 'done');
    jobs.push(steps(server.queue, h, refOf(asked)).join());
  }
  assert.deepEqual([jobs, w.lab.count('upload'), w.lab.count('traffic'), w.lab.writes], [[DONE.join(), DONE.join()], 1, 1, 2]);
});

test('a job for another step of the release, or for another plan than its approval, sends nothing', async () => {
  const x = await openReleases(), { h, w, docsOf, ports, approved } = x, s = h.session(), { ref } = await x.begin(s), documents = docsOf(h);
  const server = await serveChanges({ clock: w.clock, h, store: new MemoryJournal(), documents, carry: carries({ hosted: h.hosted, release: (t) => ports(h, t) }) }), call = server.connect(s);
  while (!nextWrite(await documents.releases.get(ref) as Release)) await x.look(h, s, ref);
  const { plan, grantRef } = await approved(h, s, nextWrite(await documents.releases.get(ref) as Release)!), input = { target: at(h, s, 'worker-version', 'api'), releaseRef: ref, planRef: plan.ref, grantRef };
  // The plan uploads a version. The agent asks for traffic with it.
  const wrong = await call('worker.deploy', { ...input, step: 'traffic', target: at(h, s, 'worker-deployment', 'api') }, 1);
  if (wrong.status === 'pending') await server.runOne();
  // The target of the release was changed by hand meanwhile, so the approved upload is not sent either.
  w.migrations = null;
  assert.equal((await call('worker.deploy', { ...input, step: 'version-upload' }, 2)).status, 'pending');
  assert.equal(await server.runOne(), 'failed');
  assert.equal(w.lab.writes, 0);
});

/** A service with one known release, and a second one that waits. */
async function promotion() {
  const x = await openRecoveries(), { h, w, start, baseline } = x, s = h.session(), good = await baseline(h, s);
  w.upload({ n: 2 });
  const c = await start(h, s, { purpose: 'promote', workerTarget: w.targets.worker, candidate: { api: commitOf(2), web: commitOf(2) }, knownGoodRef: good }), store = new MemoryJournal();
  const serveOn = (host: HostedWorld) => serveChanges({ clock: w.clock, h: host, store, documents: x.docsOf(host), carry: carries({ hosted: host.hosted, recovery: (t) => x.over(host, t), around: () => x.sides }) });
  const ask = (server: Awaited<ReturnType<typeof serveOn>>, host: HostedWorld, t: TrustedSession, plan: ChangePlan, grantRef: string, n: number) => {
    const [tool, change] = plan.operation!.id.split('/') as [string, string];
    return server.connect(t)(tool, { change, target: at(host, t, plan.target.kind === 'pages.deployment' ? 'pages-deployment' : 'worker-deployment', plan.target.kind === 'pages.deployment' ? 'web' : 'api'), planRef: plan.ref, grantRef, knownGoodRef: good }, n);
  };
  return { ...x, s, good, c, serveOn, ask, writes: () => w.lab.log.filter((l) => l.method !== 'GET').length };
}

test('a step of a promotion runs as a job, and its end does not call the release healthy', async () => {
  const x = await promotion(), { h, s, c } = x, server = await x.serveOn(h), { plan, grantRef } = await x.approved(h, s, c), before = x.writes(), asked = await x.ask(server, h, s, plan, grantRef, 1);
  assert.equal(asked.status, 'pending', JSON.stringify(asked));
  assert.equal(await server.runOne(), 'done');
  assert.deepEqual([x.writes() - before, steps(server.queue, h, refOf(asked))], [1, DONE]);
  const now = (await x.docsOf(h).cases.get(c.ref))!;
  assert.deepEqual([now.status, now.done, now.receipt], ['open', 1, null]);
});

test('a job of a recovery whose answer is lost is unknown, and a new process finds the case and the change', async () => {
  const x = await promotion(), { h, s, c, w } = x, server = await x.serveOn(h), { plan, grantRef } = await x.approved(h, s, c), before = x.writes(), job = refOf(await x.ask(server, h, s, plan, grantRef, 1));
  w.lab.faults.push({ on: 'traffic', fault: 'late', delayMs: 2 * MINUTE });
  assert.equal(await server.runOne(), 'unknown');
  w.clock.advance(3 * MINUTE);
  const next = await x.restart(), t = next.session(), again = await x.serveOn(next);
  // The change is there now, so a look is enough.
  assert.equal(await again.runOne(), 'done');
  const after = await x.again(next, t, c);
  assert.deepEqual([after.done, x.writes() - before, next.ledger.unresolved().length], [1, 1, 0]);
  assert.equal(steps(again.queue, next, job).at(-1), 'done:change-observed');
});

test('a kind of change without an executor on this host is never sent', async () => {
  const x = await promotion(), { h, s, c, w } = x, { plan, grantRef } = await x.approved(h, s, c), before = x.writes();
  const server = await serveChanges({ clock: w.clock, h, store: new MemoryJournal(), documents: x.docsOf(h), carry: carries({ hosted: h.hosted }) });
  assert.equal((await x.ask(server, h, s, plan, grantRef, 1)).status, 'pending');
  assert.equal(await server.runOne(), 'failed');
  assert.deepEqual([x.writes() - before, h.ledger.unresolved().length], [0, 0]);
});
