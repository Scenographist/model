// A development release of #96 on the real policy engine, ledger and its own journal.
import { HANDLES, type LeasedTransport, ReleaseDocuments } from '../../../../src/cloudflare/changes/hosted/index.ts';
import { planChange, type Transport } from '../../../../src/cloudflare/changes/planner/index.ts';
import { SCOPE } from '../../../../src/cloudflare/changes/planner/testing.ts';
import { accountRef, resourceRef } from '../../../../src/cloudflare/architecture/broker-release/host/index.ts';
import { advance, type Advance, nextWrite, prepare, type Release, type ReleasePorts } from '../../../../src/cloudflare/changes/dev-release/index.ts';
import { ReleaseWorld, SECRET, TARGETS } from '../../../../src/cloudflare/changes/dev-release/testing.ts';
import { type JournalStore, MemoryJournal } from '../../../../src/cloudflare/identity/audit/index.ts';
import type { TrustedSession } from '../../../../src/cloudflare/identity/profile/index.ts';
import { catalogue, HostedWorld, requestId } from './support.ts';

const where = { project: 'alpha-stage', environment: 'development' as const };
const NAMES = new Map<string, string>([
  [TARGETS.version, resourceRef(where, 'worker-version', 'api')], [TARGETS.deployment, resourceRef(where, 'worker-deployment', 'api')], [TARGETS.trigger, resourceRef(where, 'worker-build', 'api')], [SCOPE, accountRef(where, 'main')],
  ['ref_dev-lab-d1-000001', resourceRef(where, 'd1', 'scenes')], ['ref_dev-lab-r2-000001', resourceRef(where, 'r2', 'assets')], ['ref_dev-lab-queue-0001', resourceRef(where, 'queue', 'generation')], ['ref_dev-lab-do-job-001', resourceRef(where, 'durable-object', 'scene-graph')],
]);
const target = { ref: NAMES.get(TARGETS.deployment)!, kind: 'worker.deployment' } as const;

/** `documents` survive a restart as lines, like the ledger does. */
export async function openReleases({ documents = new MemoryJournal() }: { readonly documents?: JournalStore } = {}) {
  // The world needs the wire of the host, and the host needs the world.
  let leased: LeasedTransport | null = null, n = 0;
  const transport: Transport = { send: (q, c) => leased!.send(q, c) }, w = new ReleaseWorld({ names: NAMES, wire: { transport, credentials: HANDLES } });
  const h = await HostedWorld.open({
    environment: 'development', world: w.world, lab: w.lab, secret: SECRET, ownership: w.ports.ownership, grants: [['read', 'Workers CI Read', 'main'], ['development', 'Workers CI Write', 'main']],
    // What a version is bound to is read from the planner's stand-in, which takes no request.
    executors: (t) => { leased = t; return [{ kinds: ['worker.version', 'worker.deployment', 'worker.build'], adapter: w.adapter }, { kinds: ['d1.database', 'r2.bucket', 'queue', 'do.namespace'], adapter: w.world.cloud }]; },
  });
  const journal = (): Promise<ReleaseDocuments> => ReleaseDocuments.open({ store: documents, ...where }), kept = new WeakMap<HostedWorld, ReleaseDocuments>(), docsOf = (host: HostedWorld): ReleaseDocuments => kept.get(host)!;
  kept.set(h, await journal());
  const restart = async (): Promise<HostedWorld> => { const next = await h.restart(); kept.set(next, await journal()); return next; };
  const over = (host: HostedWorld, s: TrustedSession): ReleasePorts => ({ ...w.ports, releases: docsOf(host).releases, catalogue, ...host.hosted.for(s) });
  const reading = <T>(host: HostedWorld, s: TrustedSession, work: () => Promise<T>): Promise<T> => host.hosted.reading(s, target, work);
  const ports = (host: HostedWorld, s: TrustedSession): ReleasePorts & { projectRef: string; actorRef: string } => ({ ...over(host, s), projectRef: host.project, actorRef: host.hosted.for(s).actorRef });
  const look = (host: HostedWorld, s: TrustedSession, ref: string): Promise<Advance> => reading(host, s, () => advance(ref, null, over(host, s)));
  /** A plan for the next writing step, and the approval that a person signed. */
  const approved = async (host: HostedWorld, s: TrustedSession, write: NonNullable<ReturnType<typeof nextWrite>>) => {
    const { plan } = await reading(host, s, () => w.approved(write.kind, write.value));
    // The plan of the lab, made again with the published catalogue.
    const snapshot = await reading(host, s, () => w.adapter.read(plan.target.ref, plan.target.kind));
    w.world.addSnapshot(snapshot);
    const mine = await planChange({ action: plan.action, kind: plan.target.kind, targetRef: plan.target.ref, desiredRef: plan.desiredRef, snapshotRef: snapshot.ref, ownerRef: plan.owner.ref }, { ...w.world, ownership: w.ports.ownership, catalogue, projectRef: host.project, actorRef: host.hosted.for(s).actorRef } as never);
    await host.plans.put(mine);
    return { plan: mine, grantRef: await host.approve(s, mine) };
  };
  /** One look, or one approved step. */
  const step = async (host: HostedWorld, s: TrustedSession, ref: string): Promise<Advance> => {
    const now = await docsOf(host).releases.get(ref) as Release, write = now.steps.some((x) => x.outcome === 'open') ? null : nextWrite(now);
    if (!write) return look(host, s, ref);
    const { plan, grantRef } = await approved(host, s, write);
    return reading(host, s, () => advance(ref, { requestId: requestId(++n), projectRef: host.project, actorRef: host.hosted.for(s).actorRef, planRef: plan.ref, grantRef }, over(host, s)));
  };
  const finish = async (host: HostedWorld, s: TrustedSession, ref: string): Promise<Release> => {
    for (let i = 0; i < 40; i++) {
      const done = await step(host, s, ref), r = await docsOf(host).releases.get(ref) as Release;
      if (['done', 'failed', 'held'].includes(r.status)) return r;
      if (done.status !== 'ok') w.clock.advance(30_000);
    }
    return await docsOf(host).releases.get(ref) as Release;
  };
  const begin = (s: TrustedSession) => reading(h, s, () => prepare(w.input(), over(h, s)));
  return { w, h, documents, docsOf, restart, ports, look, approved, over, step, finish, begin };
}
