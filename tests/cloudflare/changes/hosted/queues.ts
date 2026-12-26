import { HANDLES } from '../../../../src/cloudflare/changes/hosted/index.ts';
import type { ChangePlan, Observer, Value } from '../../../../src/cloudflare/changes/planner/index.ts';
import { planState, StateAdapter, type StateContext, type StateEntry, type StateKind } from '../../../../src/cloudflare/changes/state-changes/index.ts';
import { CONSUMER, consumerValue, SECRET, StateWorld } from '../../../../src/cloudflare/changes/state-changes/testing.ts';
import type { TrustedSession } from '../../../../src/cloudflare/identity/profile/index.ts';
import { catalogue, HostedWorld, type Setup } from './support.ts';

/** The queues, databases, buckets and namespaces of the assigned project in the lab, under the handles that its profile gives them. */
export async function openQueues() {
  const w = new StateWorld();
  let adapter!: StateAdapter;
  const setup: Setup = {
    environment: 'development', world: w.world, lab: w.lab, secret: SECRET, ownership: w.ctx.ownership, resources: [['queue', 'dead'], ['queue', 'mail'], ['kv', 'flags'], ['d1', 'extra'], ['r2', 'more'], ['d1', 'main-db']],
    grants: [['read', 'Queues Read', 'main'], ['read', 'Workers KV Storage Read', 'main'], ['read', 'Workers R2 Storage Read', 'main'], ['development', 'Queues Write', 'main'], ['development', 'Workers KV Storage Write', 'main'], ['development', 'D1 Write', 'main'], ['development', 'Workers R2 Storage Write', 'main']],
    executors: (transport) => { adapter = new StateAdapter({ ...w.statePorts, transport, credentials: HANDLES }); return [{ kinds: ['queue', 'queue.consumer', 'kv.namespace', 'd1.database', 'r2.bucket'], adapter }]; },
  };
  const h = await HostedWorld.open(setup), fixed = { jurisdiction: null, locationHint: null };
  const refs = { jobs: h.ref('queue', 'generation'), dead: h.ref('queue', 'dead'), consumer: h.ref('queue-consumer', 'generation'), flags: h.ref('kv', 'flags'), mail: h.ref('queue', 'mail'), extra: h.ref('d1', 'extra'), more: h.ref('r2', 'more'), db: h.ref('d1', 'main-db') };
  const add = (ref: string, kind: StateKind, alias: string, id: string | null, queueRef: string | null = null): void => {
    w.entries.set(ref, { ...w.entries.get([...w.entries.keys()][0]!)!, ref, kind, alias, scopeRef: h.account, disposable: false, queueRef } as StateEntry);
    if (id !== null) w.ids.set(ref, { id, by: 'inventory', createdAt: new Date(w.clock.now()).toISOString(), fixed });
  };
  const jobs = w.lab.seed('queue', { queue_name: 'generation', settings: { delivery_delay: 0, message_retention_period: 345_600 } }), dead = w.lab.seed('queue', { queue_name: 'dead', settings: { delivery_delay: 0, message_retention_period: 345_600 } });
  add(refs.jobs, 'queue', 'generation', jobs); add(refs.dead, 'queue', 'dead', dead);
  add(refs.consumer, 'queue.consumer', 'generation', w.lab.seed('queue.consumer', { ...CONSUMER, dead_letter_queue: 'dead' }, { parent: jobs }), refs.jobs);
  for (const [ref, kind, alias] of [[refs.flags, 'kv.namespace', 'flags'], [refs.mail, 'queue', 'mail'], [refs.extra, 'd1.database', 'extra'], [refs.more, 'r2.bucket', 'more']] as const) add(ref, kind, alias, null);
  add(refs.db, 'd1.database', 'main-db', w.lab.seed('d1.database', { name: 'main-db', read_replication: { mode: 'disabled' } }));
  const over = (host: HostedWorld, s: TrustedSession): StateContext & { readonly observer: Observer } => { const { ledger, approvals, plans, projectRef, actorRef, host: runner, observer } = host.hosted.for(s); return { ...w.ctx, catalogue, ledger, approvals, plans, projectRef, actorRef, host: runner, observer, adapter }; };
  const plan = (host: HostedWorld, s: TrustedSession, action: 'configure' | 'create' | 'delete', ref: string, value: Value | null): Promise<ChangePlan> => {
    const target = { ref, kind: w.entries.get(ref)!.kind };
    return host.hosted.reading(s, target, async () => planState(await w.ask(action, ref, value), over(host, s)), [{ ref: refs.jobs, kind: 'queue' }]);
  };
  w.lab.log.length = 0;
  return { w, h, refs, over, plan, queue: (delay: number): Value => ({ name: 'generation', deliveryDelaySeconds: delay, messageRetentionSeconds: 345_600 }), consumer: (change: Value = {}): Value => consumerValue({ queueRef: refs.jobs, deadLetterQueueRef: refs.dead, ...change }) };
}
