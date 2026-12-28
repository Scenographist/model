// The recovery of #99 on the real policy engine, ledger and its own journal, with one simulated service.
import assert from 'node:assert/strict';
import { HANDLES, type LeasedTransport, ReleaseDocuments } from '../../../../src/cloudflare/changes/hosted/index.ts';
import { accountRef, resourceRef } from '../../../../src/cloudflare/architecture/broker-release/host/index.ts';
import { iso, type Kind, planChange, type Transport } from '../../../../src/cloudflare/changes/planner/index.ts';
import { SCOPE } from '../../../../src/cloudflare/changes/planner/testing.ts';
import { evidenceRef, look, openCase, type RecoveryCase, type RecoveryPorts, releaseEvidence, releasePromote, workerRollback } from '../../../../src/cloudflare/changes/recovery/index.ts';
import { RecoveryWorld, SECRET, TARGETS } from '../../../../src/cloudflare/changes/recovery/testing.ts';
import { type JournalStore, MemoryJournal } from '../../../../src/cloudflare/identity/audit/index.ts';
import type { TrustedSession } from '../../../../src/cloudflare/identity/profile/index.ts';
import { APPROVER, catalogue, HostedWorld, requestId } from './support.ts';

export const MINUTE = 60_000;
const where = { project: 'alpha-stage', environment: 'production' as const };
const NAMES = new Map<string, string>([[TARGETS.worker, resourceRef(where, 'worker-deployment', 'api')], [TARGETS.web, resourceRef(where, 'pages-deployment', 'web')], [SCOPE, accountRef(where, 'main')]]);

/** `documents` survive a restart as lines, like the ledger does. */
export async function openRecoveries({ documents = new MemoryJournal() }: { readonly documents?: JournalStore } = {}) {
  let leased: LeasedTransport | null = null, n = 0;
  const transport: Transport = { send: (q, c) => leased!.send(q, c) }, w = new RecoveryWorld({ n: 1 }, 'simulator', { names: NAMES, wire: { transport, credentials: HANDLES } });
  const journal = (): Promise<ReleaseDocuments> => ReleaseDocuments.open({ store: documents, ...where });
  const kept = new WeakMap<HostedWorld, ReleaseDocuments>(), docsOf = (host: HostedWorld): ReleaseDocuments => kept.get(host)!, first = await journal();
  const sides = [{ ref: w.targets.worker, kind: 'worker.deployment' }, { ref: w.targets.web, kind: 'pages.deployment' }] as const;
  const h = await HostedWorld.open({
    environment: 'production', world: w.world, lab: w.lab, secret: SECRET, ownership: w.ctx.ownership as never, evidence: releaseEvidence(first.knownGood, w.world.evidence) as never, grants: [['read', 'Pages Read', 'main'], ['production', 'Pages Write', 'main']],
    executors: (t) => { leased = t; return [{ kinds: ['worker.deployment', 'pages.deployment'], adapter: w.ctx.adapter, around: () => sides }]; },
  });
  kept.set(h, first);
  /** Another process: everything it knows comes from the two journals and the plans. */
  const restart = async (host = h): Promise<HostedWorld> => { const docs = await journal(), next = await host.restart({ evidence: releaseEvidence(docs.knownGood, w.world.evidence) as never }); kept.set(next, docs); return next; };
  const over = (host: HostedWorld, s: TrustedSession): RecoveryPorts => ({ ...w.ctx, cases: docsOf(host).cases, knownGood: docsOf(host).knownGood, evidence: releaseEvidence(docsOf(host).knownGood, w.world.evidence), catalogue, ...host.hosted.for(s) });
  const reading = <T>(host: HostedWorld, s: TrustedSession, work: () => Promise<T>): Promise<T> => host.hosted.reading(s, sides[0], work, sides);
  const again = async (host: HostedWorld, s: TrustedSession, c: RecoveryCase, minutes = 0): Promise<RecoveryCase> => { await host.wait(minutes * MINUTE); return reading(host, s, () => look(c.ref, over(host, s))); };
  const start = (host: HostedWorld, s: TrustedSession, input: Parameters<typeof openCase>[0]): Promise<RecoveryCase> => reading(host, s, () => openCase(input, over(host, s)));
  /** Plans the next step, and has it signed by the person who read its risks. */
  const approved = async (host: HostedWorld, s: TrustedSession, c: RecoveryCase) => {
    const step = c.packet.steps[c.done]!, kind: Kind = step.side === 'web' ? 'pages.deployment' : 'worker.deployment', target = w.targets[step.side], mine = host.hosted.for(s);
    const plan = await reading(host, s, async () => {
      const snapshot = await w.ctx.adapter.read(target, kind);
      w.world.addSnapshot(snapshot);
      const recoveryRef = step.action === 'rollback' ? evidenceRef(String(c.packet.knownGoodRef), step.side) : null;
      return planChange({ action: step.action, kind, targetRef: target, desiredRef: w.world.want(kind, step.value, { recoveryRef }), snapshotRef: snapshot.ref, ownerRef: (await w.world.ownership.claims(target)).claims[0]!.ref }, { ...over(host, s), snapshots: w.world.snapshots, catalogue, projectRef: mine.projectRef, actorRef: mine.actorRef } as never);
    });
    await host.plans.put(plan);
    w.confirmed.set(plan.ref, { planRef: plan.ref, caseRef: c.ref, codes: c.packet.findings.map((f) => f.code), principalRef: APPROVER, principalKind: 'human', at: iso(w.clock.now()) });
    return { plan, grantRef: await host.approve(s, plan) };
  };
  /** The same, and calls the tool. */
  const run = async (host: HostedWorld, s: TrustedSession, c: RecoveryCase) => {
    const { plan, grantRef } = await approved(host, s, c), input = w.input(c, { plan, grantRef }, { requestId: requestId(++n) });
    return { plan, result: await reading(host, s, () => (plan.operation!.id.startsWith('worker.') ? workerRollback : releasePromote)(input, over(host, s))) };
  };
  const baseline = async (host: HostedWorld, s: TrustedSession): Promise<string> => { const done = await again(host, s, await start(host, s, { purpose: 'verify', workerTarget: w.targets.worker }), 6); assert.equal(done.status, 'verified', done.code); return done.receipt!.knownGood.ref; };
  return { w, h, documents, docsOf, restart, sides, approved, over, again, start, run, baseline };
}
