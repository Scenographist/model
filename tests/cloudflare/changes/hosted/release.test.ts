import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HANDLES, type LeasedTransport } from '../../../../src/cloudflare/changes/hosted/index.ts';
import type { Transport } from '../../../../src/cloudflare/changes/planner/index.ts';
import { SCOPE } from '../../../../src/cloudflare/changes/planner/testing.ts';
import { accountRef, resourceRef } from '../../../../src/cloudflare/architecture/broker-release/host/index.ts';
import { advance, type Advance, nextWrite, prepare, type Release, type ReleasePorts } from '../../../../src/cloudflare/changes/dev-release/index.ts';
import { ReleaseWorld, SECRET, TARGETS } from '../../../../src/cloudflare/changes/dev-release/testing.ts';
import type { TrustedSession } from '../../../../src/cloudflare/identity/profile/index.ts';
import { catalogue, HostedWorld, requestId } from './support.ts';

const where = { project: 'alpha-stage', environment: 'development' as const };
const NAMES = new Map<string, string>([
  [TARGETS.version, resourceRef(where, 'worker-version', 'api')], [TARGETS.deployment, resourceRef(where, 'worker-deployment', 'api')], [TARGETS.trigger, resourceRef(where, 'worker-build', 'api')], [SCOPE, accountRef(where, 'main')],
  ['ref_dev-lab-d1-000001', resourceRef(where, 'd1', 'scenes')], ['ref_dev-lab-r2-000001', resourceRef(where, 'r2', 'assets')], ['ref_dev-lab-queue-0001', resourceRef(where, 'queue', 'generation')], ['ref_dev-lab-do-job-001', resourceRef(where, 'durable-object', 'scene-graph')],
]);
const target = { ref: NAMES.get(TARGETS.deployment)!, kind: 'worker.deployment' } as const;

async function open() {
  // The world needs the wire of the host, and the host needs the world.
  let leased: LeasedTransport | null = null, n = 0;
  const transport: Transport = { send: (q, c) => leased!.send(q, c) }, w = new ReleaseWorld({ names: NAMES, wire: { transport, credentials: HANDLES } });
  const h = await HostedWorld.open({
    environment: 'development', world: w.world, lab: w.lab, secret: SECRET, ownership: w.ports.ownership, grants: [['read', 'Workers CI Read', 'main'], ['development', 'Workers CI Write', 'main']],
    // What a version is bound to is read from the planner's stand-in, which takes no request.
    executors: (t) => { leased = t; return [{ kinds: ['worker.version', 'worker.deployment', 'worker.build'], adapter: w.adapter }, { kinds: ['d1.database', 'r2.bucket', 'queue', 'do.namespace'], adapter: w.world.cloud }]; },
  });
  const over = (host: HostedWorld, s: TrustedSession): ReleasePorts => ({ ...w.ports, catalogue, ...host.hosted.for(s) });
  const reading = <T>(host: HostedWorld, s: TrustedSession, work: () => Promise<T>): Promise<T> => host.hosted.reading(s, target, work);
  /** One look, or one approved step. */
  const step = async (host: HostedWorld, s: TrustedSession, ref: string): Promise<Advance> => {
    const now = await w.releases.get(ref) as Release, write = now.steps.some((x) => x.outcome === 'open') ? null : nextWrite(now), ports = over(host, s);
    if (!write) return reading(host, s, () => advance(ref, null, ports));
    const { plan } = await reading(host, s, () => w.approved(write.kind, write.value));
    // The plan of the lab, made again with the published catalogue.
    const { planChange } = await import('../../../../src/cloudflare/changes/planner/index.ts');
    const snapshot = await reading(host, s, () => w.adapter.read(plan.target.ref, plan.target.kind));
    w.world.addSnapshot(snapshot);
    const mine = await planChange({ action: plan.action, kind: plan.target.kind, targetRef: plan.target.ref, desiredRef: plan.desiredRef, snapshotRef: snapshot.ref, ownerRef: plan.owner.ref }, { ...w.world, ownership: w.ports.ownership, catalogue, projectRef: ports.host ? host.project : '', actorRef: host.hosted.for(s).actorRef } as never);
    await host.plans.put(mine);
    const grantRef = await host.approve(s, mine);
    return reading(host, s, () => advance(ref, { requestId: requestId(++n), projectRef: host.project, actorRef: host.hosted.for(s).actorRef, planRef: mine.ref, grantRef }, ports));
  };
  const finish = async (host: HostedWorld, s: TrustedSession, ref: string): Promise<Release> => {
    for (let i = 0; i < 40; i++) {
      const done = await step(host, s, ref), r = await w.releases.get(ref) as Release;
      if (['done', 'failed', 'held'].includes(r.status)) return r;
      if (done.status !== 'ok') w.clock.advance(30_000);
    }
    return await w.releases.get(ref) as Release;
  };
  const begin = (s: TrustedSession) => reading(h, s, () => prepare(w.input(), over(h, s)));
  return { w, h, over, step, finish, begin };
}

test('a development release goes through under policy: one upload, one traffic change, two approvals', async () => {
  const { w, h, finish, begin } = await open(), s = h.session(), { ref } = await begin(s);
  const r = await finish(h, s, ref);
  assert.deepEqual([r.status, r.phase, w.lab.count('upload'), w.lab.count('traffic'), w.lab.writes], ['done', 'healthy', 1, 1, 2]);
  assert.deepEqual(h.events().filter((e) => e.startsWith('succeeded')).length, 2);
  assert.deepEqual([...new Set(h.wire.lent)].sort(), ['read read', 'write development']);
  assert.equal(w.world.ledger.entries.size, 0, 'the stand-in ledger was not used');
});

test('twenty releases with every kind of lost answer change traffic at most once each', async () => {
  const faults = [null, 'timeout-before', 'timeout-after', 'late', 'delayed', 'garbage-after', { status: 429 }, { status: 502 }] as const;
  const runs = Array.from({ length: 20 }, (_, i) => ({ fault: faults[i % faults.length]!, on: i % 2 ? 'traffic' as const : 'upload' as const }));
  await Promise.all(runs.map(async ({ fault, on }, i) => {
    const { w, h, step, begin } = await open(), s = h.session(), { ref } = await begin(s);
    if (fault) w.lab.faults.push({ on, fault, delayMs: 60_000 });
    for (let k = 0; k < 25 && !['done', 'failed', 'held'].includes((await w.releases.get(ref) as Release).status); k++) {
      const r = await step(h, s, ref).catch((e: { code?: string }) => { assert.ok(e.code, String(e)); return null; });
      if (r?.status !== 'ok') w.clock.advance(30_000);
    }
    assert.ok(w.lab.count('traffic') <= 1 && w.lab.count('upload') <= 1, `${i} ${JSON.stringify(fault)} ${on}`);
    const sent = h.ledger.records.filter((x) => x.event === 'started').length;
    assert.ok(w.lab.writes <= sent, 'every request has its own line in the ledger');
  }));
});

test('a new process finds the release where the old one left it, and does not send again', async () => {
  const { w, h, step, finish, begin } = await open(), s = h.session(), { ref } = await begin(s);
  while (!nextWrite(await w.releases.get(ref) as Release)) await step(h, s, ref);
  w.lab.faults.push({ on: 'upload', fault: 'late', delayMs: 60_000 });
  assert.equal((await step(h, s, ref)).status, 'pending');
  w.clock.advance(120_000);
  const next = await h.restart(), r = await finish(next, next.session(), ref);
  assert.deepEqual([r.status, w.lab.count('upload'), w.lab.count('traffic'), w.lab.writes], ['done', 1, 1, 2]);
});
