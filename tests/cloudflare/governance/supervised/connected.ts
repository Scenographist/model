// An incident whose evidence comes from the ledger, the executor's reader and the
// answers of the tools. Two journals outlive a process: its incidents and its ledger.
import { stateName, ConfigurationRepairs, ConnectedEvidence, IncidentDocuments, type KnownResource, SupervisedRepair } from '../../../../src/cloudflare/governance/supervised/index.ts';
import { type Alert, FakeGitHub, PublishingDesk, Response } from '../../../../src/cloudflare/governance/response/index.ts';
import { applyState } from '../../../../src/cloudflare/changes/state-changes/index.ts';
import { type JournalStore, MemoryJournal } from '../../../../src/cloudflare/identity/audit/index.ts';
import type { TrustedSession } from '../../../../src/cloudflare/identity/profile/index.ts';
import type { TrustedSession as ServerSession } from '../../../../src/cloudflare/mcp/server/contract.ts';
import { type Answer, type EvidenceTools, factsFromTools } from '../../../../src/cloudflare/signals/incident-evidence/from-tools.ts';
import { openQueues } from '../../changes/hosted/queues.ts';
import { type HostedWorld, requestId } from '../../changes/hosted/support.ts';

export const MIN = 60_000, QUEUE = 'queue-generation', FACTS = 'ref_metrics-of-the-queue-01', RELEASE = 'ref_release-of-the-stage-1';
type Look = { readonly at: number; readonly value: number };
/** `metrics.query` answers with the looks that it had at the queue. The form is the one of the tool. */
export function queueTools(looks: () => readonly Look[], state: { answer: Partial<Answer> | null }, now: () => number): EvidenceTools {
  return { call: async (tool, input) => {
    const items = tool === 'metrics.query' && input['series'] === 'queue-backlog' ? looks().map(({ at, value }) => ({ at: new Date(at).toISOString(), state: 'measured', value, bytes: value * 10, oldestAgeSeconds: 30 })) : [];
    return { status: 'ok', observedAt: new Date(now()).toISOString(), warnings: [], data: { sampling: { method: 'none', state: 'approximate' }, items }, ...state.answer };
  } };
}

export async function connected({ store = new MemoryJournal() }: { readonly store?: JournalStore } = {}) {
  const q = await openQueues(), { w, h, refs, over, plan, queue } = q, now = (): number => w.clock.now(), github = new FakeGitHub();
  const state: { accepted?: { digest: string; at: number }; window?: { from: number; to: number } } = {}, looks: Look[] = [], tools: { answer: Partial<Answer> | null } = { answer: null }, alerts = new Map<string, Alert>(), t = now() + 30 * MIN;
  let n = 0;
  /** One approved change of the queue, through policy and the ledger. */
  const delay = async (host: HostedWorld, seconds: number) => {
    const s = host.session(), p = await plan(host, s, 'configure', refs.jobs, queue(seconds)), grantRef = await host.approve(s, p);
    return { plan: p, result: await applyState(p, grantRef, { requestId: requestId(900 + ++n) }, over(host, s)) };
  };
  const accepted = { at: now(), digest: (await h.hosted.for(h.session()).observer.read(refs.jobs, 'queue')).digest };
  await h.wait(20 * MIN);
  for (const v of [10, 12, 9]) { looks.push({ at: now(), value: v }); await h.wait(MIN); }
  const bad = await delay(h, 40_000);
  for (const v of [500, 700, 900]) { await h.wait(MIN); looks.push({ at: now(), value: v }); }
  await h.wait(t - now());
  alerts.set('alert-1', { ref: 'alert-1', environment: 'development', symptom: 'queue-backlog', resourceRef: QUEUE, releaseRef: null, at: t, threshold: 100 });
  looks.push({ at: now(), value: 950 });

  /** Everything of one process. What it knows of earlier ones is in the journals. */
  const start = async (host: HostedWorld) => {
    const documents = await IncidentDocuments.open({ store, project: host.ledger.project, environment: host.ledger.environment }), reader = host.session();
    const facts = factsFromTools({ tools: () => queueTools(() => looks, tools, now), release: () => ({ resources: [{ ref: FACTS, component: 'queue' }] }), newRequestId: () => 'request' });
    const resources: readonly KnownResource[] = [{ name: QUEUE, kind: 'queue', targetRef: refs.jobs, factsRef: FACTS, accepted: state.accepted ?? accepted }];
    const evidence = new ConnectedEvidence({
      clock: w.clock, resources, hosted: host.hosted, plans: host.plans, ledger: host.ledger, reader: () => reader, alerts: (ref) => alerts.get(ref) ?? null, windows: () => state.window ?? { from: t - 30 * MIN, to: t + 600 * MIN },
      facts: (window) => facts.facts({} as ServerSession, RELEASE, window, new AbortController().signal),
    });
    const response = new Response(evidence, now, documents.incidents, documents.past), desk = new PublishingDesk(github, documents);
    const repairs = new ConfigurationRepairs({
      hosted: host.hosted, now, context: (s: TrustedSession) => over(host, s), resources: new Map([[QUEUE, { ref: refs.jobs, kind: 'queue' as const }]]),
      // The host keeps the earlier configuration. The evidence only names its state.
      earlier: async (toRef, targetRef) => (toRef === stateName(bad.plan.beforeDigest) && targetRef === refs.jobs ? w.ask('configure', targetRef, queue(0)) : null),
    });
    const work = new SupervisedRepair({ response, repairs, metrics: evidence, refresh: () => evidence.refresh(), documents, plans: host.plans, ledger: host.ledger, desk, now, requestApproval: (s, ref) => host.changes.requestApproval(s, ref), approval: (ref) => host.p.engine.approval(ref) });
    return { host, s: host.session(), documents, evidence, response, desk, work };
  };
  type Process = Awaited<ReturnType<typeof start>>;
  const input = { alertRef: 'alert-1', windowRef: 'window-1', releaseRef: null };
  const publish = async (p: Process, id: string): Promise<void> => { const { packet } = p.documents.repairs.find((r) => r.incidentId === id)!; await p.desk.publish(packet, p.desk.allow(packet, 'person:reviewer', now()), now()); await p.work.published(id); };
  const signed = async (p: Process, id: string): Promise<string> => { const { change, request } = await p.work.prepare(p.s, id); p.host.p.engine.submitApproval(p.host.p.sign(request)); return p.host.hosted.grantRef(p.s, change)!; };
  const good = async (host: HostedWorld, ...v: number[]): Promise<void> => { for (const value of v) { await host.wait(MIN); looks.push({ at: now(), value }); } };
  const live = (): number => (w.lab.items('queue').find((x) => x['queue_name'] === 'generation')!['settings'] as { delivery_delay: number }).delivery_delay;
  return { ...q, store, state, looks, tools, alerts, bad, github, now, delay, start, input, publish, signed, good, live, first: await start(h), /** A new process on the same journals. */ again: async (p: Process) => start(await p.host.restart()) };
}
