import { type ChangeRequest, stateDigest } from '../../../../src/cloudflare/changes/planner/index.ts';
import { FakeGitHub, PublishingDesk, Response, type Alert, type Change, type EvidencePort, type LogLine, type Observation, type Service } from '../../../../src/cloudflare/governance/response/index.ts';
import { ConfigurationRepairs, SupervisedRepair, type Repairs } from '../../../../src/cloudflare/governance/supervised/index.ts';
import type { TrustedSession } from '../../../../src/cloudflare/identity/profile/index.ts';
import { openQueues } from '../../changes/hosted/queues.ts';

export const MIN = 60_000;
const NAME = 'queue-generation';

/** A queue got a delay of 40,000 seconds by a change, and its backlog grows. */
export async function incident(change: { readonly logs?: readonly string[]; readonly to?: string; readonly was?: string; readonly environment?: 'development' | 'preview'; readonly missing?: readonly ('metrics' | 'logs' | 'changes')[]; readonly wrap?: (r: Repairs) => Repairs } = {}) {
  const { environment = 'development' } = change;
  const q = await openQueues(), { w, h, refs, over, queue } = q, s = h.session(), now = (): number => w.clock.now();
  await h.wait(30 * MIN);
  const t = now(), queues = w.lab.items('queue').find((x) => x['queue_name'] === 'generation')!;
  const state = async (who: TrustedSession): Promise<string> => (await h.hosted.for(who).observer.read(refs.jobs, 'queue')).digest, good0 = await state(s);
  Object.assign(queues, { settings: { delivery_delay: 40_000, message_retention_period: 345_600 } });
  const left = await state(s);
  let unavailable: string[] = [];
  /** The state right now, by the same rule as the reader of the executor. */
  const live = (): string => { const { delivery_delay: delay, message_retention_period: retention } = w.lab.items('queue').find((x) => x['queue_name'] === 'generation')!['settings'] as Record<string, number>; return stateDigest('queue', { name: 'generation', deliveryDelaySeconds: delay!, messageRetentionSeconds: retention! }); };
  if (live() !== left) throw new Error('the fixture reads another state than the executor');
  const later: Change[] = [];
  let frozen: string | null = null;
  const alerts = new Map<string, Alert>([['alert-1', { ref: 'alert-1', environment, symptom: 'queue-backlog', resourceRef: NAME, releaseRef: null, at: t, threshold: 100 }]]);
  const values = (from: number, ...v: number[]): Observation[] => v.map((value, i) => ({ ref: `value-${from}-${i}`, environment, resourceRef: NAME, metric: 'queue-backlog', at: from + i * MIN, value, baseline: 10 }));
  const measured = values(t - 5 * MIN, 10, 500, 700, 900, 950);
  const port: EvidencePort = {
    alert: (r) => alerts.get(r) ?? null, window: () => ({ from: t - 60 * MIN, to: t + 10 * 60 * MIN }),
    services: (): Service[] => [{ ref: NAME, environment, kind: 'queue', dependsOn: [], stateDigest: frozen ?? live() }],
    evidence: () => ({
      observations: change.missing?.includes('metrics') ? [] : measured, unavailable: change.missing ?? [], logs: (change.logs ?? []).map((text, i): LogLine => ({ ref: `log-${i}`, environment, resourceRef: NAME, at: t - 2 * MIN, text })),
      changes: change.missing?.includes('changes') ? [] : [{ ref: 'change-1', environment, resourceRef: NAME, at: t - 5 * MIN, kind: 'configuration', releaseRef: null, previousRef: change.to ?? 'configuration-1', beforeDigest: change.was ?? good0, afterDigest: left } satisfies Change, ...later],
    }),
  };
  const earlier = async (to: string, targetRef: string): Promise<ChangeRequest | null> => (to === 'configuration-1' && targetRef === refs.jobs ? w.ask('configure', targetRef, queue(0)) : to === 'configuration-of-dead' ? w.ask('configure', refs.dead, { name: 'dead', deliveryDelaySeconds: 0, messageRetentionSeconds: 345_600 }) : null);
  const plain = new ConfigurationRepairs({ hosted: h.hosted, now, context: (x) => over(h, x), resources: new Map([[NAME, { ref: refs.jobs, kind: 'queue' as const }]]), earlier });
  const response = new Response(port, now), github = new FakeGitHub(), desk = new PublishingDesk(github);
  const work = new SupervisedRepair({
    response, repairs: change.wrap?.(plain) ?? plain, ledger: h.ledger, desk, now, requestApproval: (x, ref) => h.changes.requestApproval(x, ref), approval: (ref) => h.p.engine.approval(ref),
    metrics: { after: async () => ({ observations: measured, unavailable }) },
  });
  const input = (alertRef = 'alert-1') => ({ alertRef, windowRef: 'window-1', releaseRef: null });
  const publish = async (r: Awaited<ReturnType<typeof work.report>>): Promise<void> => { await desk.publish(r.packet!, desk.allow(r.packet!, 'person:reviewer', now()), now()); await work.published(r.incident.id); };
  const reported = async () => { const r = await work.report(s, input()); await publish(r); return r; };
  const signed = async (id: string): Promise<string> => { const { change: c, request } = await work.prepare(s, id); h.p.engine.submitApproval(h.p.sign(request)); return h.hosted.grantRef(s, c)!; };
  const good = async (...v: number[]): Promise<void> => { measured.push(...values(now() + MIN, ...v)); await h.wait((v.length + 1) * MIN); };
  w.lab.log.length = 0;
  return { ...q, s, work, response, github, alerts, input, publish, desk, reported, signed, good, later, /** The evidence lags from now on: it shows this state whatever happens. */ freeze: () => { frozen = live(); }, change: (at: number): Change => ({ ref: `change-${at}`, environment, resourceRef: NAME, at, kind: 'configuration', releaseRef: null, previousRef: 'configuration-1', beforeDigest: left, afterDigest: live() }), silence: () => { unavailable = ['metrics']; }, settings: () => w.lab.items('queue').find((q1) => q1['queue_name'] === 'generation')!['settings'] as Record<string, unknown> };
}
