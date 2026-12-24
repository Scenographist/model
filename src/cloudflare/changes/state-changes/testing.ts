// A made-up Cloudflare for the databases, buckets, namespaces and queues of one
// account, and everything else a change needs in a test. It opens no connection.
import type { ManualClock } from '../../../core/clock.ts';
import { isPlainObject, type JsonObject } from '../../../core/json-schema.ts';
import { catalogueOf, iso, type Action, type ApiAnswer, type ApiRequest, type ChangePlan, type ChangeRequest, type Desired, type Kind, type SendContext, type Snapshot, type Transport, type Value } from '../planner/index.ts';
import { ACTOR, MemoryLocks, PROJECT, SCOPE, World } from '../planner/testing.ts';
import { compileCatalog } from '../../architecture/catalog/index.ts';
import { StateAdapter, type Identity, type StateEntry, type StateKind, type StatePorts } from './adapter.ts';
import type { Recognition, StateContext } from './changes.ts';
import fragment from './fragment.ts';

export const ACCOUNT = 'ac00000000000000000000000000de01';
export const SECRET = 'synthetic-credential-dev';
export type LabFault = 'timeout-before' | 'timeout-after' | 'late' | 'delayed' | 'garbage-after' | { readonly status: number };
interface Item { readonly at: number; readonly kind: StateKind; readonly parent: string | null; readonly id: string; body: JsonObject; readonly contents: number }

const KIND_AT: Readonly<Record<string, StateKind>> = { 'd1/database': 'd1.database', 'r2/buckets': 'r2.bucket', 'storage/kv/namespaces': 'kv.namespace', queues: 'queue' };
const ID: Readonly<Record<StateKind, string>> = { 'd1.database': 'uuid', 'r2.bucket': 'name', 'kv.namespace': 'id', queue: 'queue_id', 'queue.consumer': 'consumer_id' };
const NAME: Readonly<Record<StateKind, string>> = { 'd1.database': 'name', 'r2.bucket': 'name', 'kv.namespace': 'title', queue: 'queue_name', 'queue.consumer': 'consumer_id' };

/** Counts what changes. `log` is the full list of outgoing calls. */
export class StateLab implements Transport {
  readonly clock: ManualClock;
  readonly log: { readonly method: string; readonly path: string; readonly body: JsonObject | null }[] = [];
  readonly effects: { readonly method: string; readonly kind: StateKind; readonly id: string }[] = [];
  readonly faults: { readonly fault: LabFault; readonly delayMs?: number; skip?: number }[] = [];
  #items: Item[] = [];
  #late: { at: number; run: () => void }[] = [];
  #n = 0;
  /** Cloudflare says something else about the next creation than what was asked. */
  answerWith: JsonObject | null = null;
  constructor(clock: ManualClock) { this.clock = clock; }

  get writes(): number { return this.log.filter((l) => l.method !== 'GET').length; }
  #settle(): void { const now = this.clock.now(); for (const l of this.#late.filter((x) => x.at <= now)) l.run(); this.#late = this.#late.filter((x) => x.at > now); }
  items(kind: StateKind): readonly JsonObject[] { this.#settle(); return this.#items.filter((i) => i.kind === kind && i.at <= this.clock.now()).map((i) => i.body); }
  count(kind?: StateKind): number { this.#settle(); return this.effects.filter((e) => kind === undefined || e.kind === kind).length; }

  /** Puts something there without a call, as the inventory's past or as someone else. */
  seed(kind: StateKind, body: JsonObject, o: { parent?: string; contents?: number; at?: number } = {}): string {
    const id = kind === 'r2.bucket' ? String(body['name']) : `${kind.replace('.', '-')}-${String(++this.#n).padStart(4, '0')}`;
    this.#items.push({ at: o.at ?? this.clock.now(), kind, parent: o.parent ?? null, id, contents: o.contents ?? 0, body: { ...body, [ID[kind]]: id, [kind === 'r2.bucket' ? 'creation_date' : 'created_at']: iso(this.clock.now()) } });
    return id;
  }
  drop(id: string): void { this.#items = this.#items.filter((i) => i.id !== id); }
  fill(id: string, contents: number): void { this.#items = this.#items.map((i) => (i.id === id ? { ...i, contents } : i)); }
  edit(id: string, body: JsonObject): void { const i = this.#items.find((x) => x.id === id); if (i) i.body = { ...i.body, ...body }; }

  async send(q: ApiRequest, context: SendContext): Promise<ApiAnswer> {
    this.log.push({ method: q.method, path: q.path, body: q.body ?? null });
    this.#settle();
    const reply = (status: number, result: unknown): ApiAnswer => ({ status, headers: {}, body: JSON.stringify({ success: status < 300, errors: status < 300 ? [] : [{ code: 1, message: `refused for ${SECRET}` }], messages: [], result }) });
    const silent = (): Promise<never> => { queueMicrotask(() => this.clock.advance(context.timeoutMs ?? 5_000)); return new Promise(() => { /* no answer */ }); };
    if (context.credential.secret !== SECRET) return reply(403, null);
    if (q.method === 'GET') return this.#get(q, reply);
    let script = this.faults[0] ?? null;
    if (script?.skip) { script.skip -= 1; script = null; } else if (script) this.faults.shift();
    const fault = script?.fault ?? null;
    const delay = script?.delayMs ?? 30_000;
    if (fault !== null && typeof fault === 'object') return reply(fault.status, null);
    if (fault === 'timeout-before') return silent();
    if (fault === 'late') { this.#late.push({ at: this.clock.now() + delay, run: () => { this.#write(q, 0, reply); } }); return silent(); }
    const answer = this.#write(q, fault === 'delayed' ? delay : 0, reply);
    if (fault === 'timeout-after') return silent();
    return fault === 'garbage-after' ? { status: 200, headers: {}, body: '<html>' } : answer;
  }
  #where(path: string): { kind: StateKind; parent: string | null; id: string | null; inside: string | null } | null {
    const consumer = /^\/accounts\/[^/]+\/queues\/([^/]+)\/consumers(?:\/([^/]+))?$/.exec(path);
    if (consumer) return { kind: 'queue.consumer', parent: consumer[1] as string, id: consumer[2] ?? null, inside: null };
    const m = new RegExp(`^/accounts/${ACCOUNT}/(${Object.keys(KIND_AT).join('|')})(?:/([^/]+))?(?:/(objects|keys))?$`).exec(path);
    return m ? { kind: KIND_AT[m[1] as string] as StateKind, parent: null, id: m[2] ?? null, inside: m[3] ?? null } : null;
  }
  #get(q: ApiRequest, reply: (s: number, r: unknown) => ApiAnswer): ApiAnswer {
    const w = this.#where(q.path);
    if (!w) return reply(404, null);
    const all = this.#items.filter((i) => i.kind === w.kind && i.parent === w.parent && i.at <= this.clock.now());
    if (w.id === null) { const per = Number(q.query?.['per_page'] ?? 100); const from = (Number(q.query?.['page'] ?? 1) - 1) * per; return reply(200, all.map((i) => i.body).slice(from, from + per)); }
    const one = all.find((i) => i.id === w.id);
    if (!one) return reply(404, null);
    if (w.inside) return reply(200, Array.from({ length: Math.min(one.contents, 10) }, () => ({ name: 'private-name' })));
    return reply(200, w.kind === 'd1.database' ? { ...one.body, num_tables: one.contents } : one.body);
  }
  #makeDeadLetters(kind: StateKind, body: JsonObject): void {
    const dlq = body['dead_letter_queue'];
    if (kind === 'queue.consumer' && typeof dlq === 'string' && !this.#items.some((i) => i.kind === 'queue' && i.body['queue_name'] === dlq)) this.seed('queue', { queue_name: dlq, settings: {} });
  }
  #write(q: ApiRequest, delay: number, reply: (s: number, r: unknown) => ApiAnswer): ApiAnswer {
    const w = this.#where(q.path);
    const body = q.body ?? {};
    if (!w || w.inside) return reply(404, null);
    const siblings = this.#items.filter((i) => i.kind === w.kind && i.parent === w.parent);
    if (q.method === 'POST' && w.id === null) {
      if (siblings.some((i) => i.body[NAME[w.kind]] === body[NAME[w.kind]]) || (w.kind === 'queue.consumer' && siblings.length)) return reply(409, null);
      // Cloudflare makes a dead letter queue that does not exist. Nothing here may ever get that far.
      this.#makeDeadLetters(w.kind, body);
      const id = this.seed(w.kind, w.kind === 'r2.bucket' ? { name: body['name'], storage_class: body['storageClass'], location: body['locationHint'] ?? null } : { ...body, ...this.answerWith }, { at: this.clock.now() + delay, ...(w.parent ? { parent: w.parent } : {}) });
      this.effects.push({ method: q.method, kind: w.kind, id });
      return reply(200, this.#items.find((i) => i.id === id)?.body);
    }
    const one = siblings.find((i) => i.id === w.id);
    if (!one) return reply(404, null);
    this.effects.push({ method: q.method, kind: w.kind, id: one.id });
    if (q.method === 'DELETE') { this.drop(one.id); return reply(200, null); }
    this.#makeDeadLetters(w.kind, body);
    const edit = (): void => {
      const old = one.body['settings'];
      // A PUT keeps nothing but the identity.
      if (q.method === 'PUT') { one.body = { ...body, [ID[w.kind]]: one.id, created_at: one.body['created_at'] ?? null }; return; }
      one.body = { ...one.body, ...body, ...(q.method === 'PATCH' && isPlainObject(old) && isPlainObject(body['settings']) ? { settings: { ...old, ...body['settings'] } } : {}) };
    };
    if (delay) this.#late.push({ at: this.clock.now() + delay, run: edit }); else edit();
    return reply(200, one.body);
  }
}

export const REFS = {
  db: 'ref_dev-lab-d1-000001', newDb: 'ref_dev-lab-d1-000002', bucket: 'ref_dev-lab-r2-000001', newBucket: 'ref_dev-lab-r2-000002', kv: 'ref_dev-lab-kv-000001', newKv: 'ref_dev-lab-kv-000002',
  jobs: 'ref_dev-lab-queue-0001', dead: 'ref_dev-lab-queue-0002', newQueue: 'ref_dev-lab-queue-0003', newDead: 'ref_dev-lab-queue-0004', consumer: 'ref_dev-lab-consumer-1', newConsumer: 'ref_dev-lab-consumer-2',
} as const;
export const CONSUMER = { script_name: 'dev-lab', type: 'worker', dead_letter_queue: 'dev-lab-dead', settings: { batch_size: 5, max_retries: 3, max_wait_time_ms: 5000, max_concurrency: null, retry_delay: 0 } } as const;
/** What the seeded consumer looks like to the planner. */
export const consumerValue = (change: Value = {}): Value => ({ queueRef: REFS.jobs, worker: 'dev-lab', deadLetterQueueRef: REFS.dead, maxRetries: 3, maxBatchSize: 5, maxBatchTimeoutSeconds: 5, maxConcurrency: null, retryDelaySeconds: 0, ...change });

/** One development account with a database, a bucket, a namespace, and a queue with its consumer and dead letters. */
export class StateWorld {
  readonly world = new World();
  readonly clock = this.world.clock;
  readonly lab = new StateLab(this.clock);
  readonly entries = new Map<string, StateEntry>();
  readonly ids = new Map<string, Identity>();
  readonly begun = new Map<string, string>();
  readonly users = new Map<string, readonly string[]>();
  readonly locks = new MemoryLocks();
  readonly workers = new Map<string, { environment: 'development' | 'production'; isolated: boolean }>([['dev-lab', { environment: 'development', isolated: true }], ['app-production', { environment: 'production', isolated: false }]]);
  readonly recognitionDocs = new Map<string, Recognition>();
  graphComplete = true;
  /** Breaks the next save of an identity. */
  failIdentity = false;
  readonly adapter: StateAdapter;
  readonly statePorts: StatePorts;
  readonly ctx: StateContext & { recognitions: { get(ref: string): Promise<Recognition | null> } };

  constructor() {
    const fixed = { jurisdiction: null, locationHint: null };
    const add = (ref: string, kind: StateKind, alias: string, body: JsonObject | null, more: Partial<StateEntry> & { contents?: number } = {}): void => {
      const { contents, ...rest } = more;
      this.entries.set(ref, { ref, kind, alias, environment: 'development', scopeRef: SCOPE, accountId: ACCOUNT, isolated: true, disposable: false, queueRef: null, credentialRef: 'ref_credential-dev-00001', ...rest });
      if (body) this.ids.set(ref, { id: this.lab.seed(kind, body, { ...(contents === undefined ? {} : { contents }), ...(rest.queueRef ? { parent: this.ids.get(rest.queueRef)?.id ?? '' } : {}) }), by: 'inventory', createdAt: iso(this.clock.now()), fixed });
    };
    add(REFS.db, 'd1.database', 'dev-lab-db', { name: 'dev-lab-db', read_replication: { mode: 'disabled' } }, { contents: 12 });
    add(REFS.newDb, 'd1.database', 'dev-lab-extra', null);
    add(REFS.bucket, 'r2.bucket', 'dev-lab-files', { name: 'dev-lab-files', storage_class: 'Standard' }, { contents: 3 });
    add(REFS.newBucket, 'r2.bucket', 'dev-lab-more', null);
    add(REFS.kv, 'kv.namespace', 'dev-lab-cache', { title: 'dev-lab-cache' }, { disposable: true });
    add(REFS.newKv, 'kv.namespace', 'dev-lab-flags', null);
    add(REFS.jobs, 'queue', 'dev-lab-jobs', { queue_name: 'dev-lab-jobs', settings: { delivery_delay: 0, message_retention_period: 345_600 } });
    add(REFS.dead, 'queue', 'dev-lab-dead', { queue_name: 'dev-lab-dead', settings: { delivery_delay: 0, message_retention_period: 345_600 } });
    add(REFS.newQueue, 'queue', 'dev-lab-mail', null);
    add(REFS.newDead, 'queue', 'dev-lab-mail-dead', null);
    add(REFS.consumer, 'queue.consumer', 'dev-lab-jobs', CONSUMER, { queueRef: REFS.jobs });
    add(REFS.newConsumer, 'queue.consumer', 'dev-lab-mail', null, { queueRef: REFS.newQueue });
    this.users.set(REFS.jobs, [REFS.consumer]);
    this.users.set(REFS.dead, [REFS.consumer]);
    const w = this.world;
    const ports = {
      clock: this.clock, transport: this.lab, requestId: '00000000-0000-4000-8000-000000000001', deletion: 'simulator' as const,
      credentials: { resolve: (ref: string) => (ref === 'ref_credential-dev-00001' ? { ref, secret: SECRET } : null) },
      directory: { find: async (ref: string) => this.entries.get(ref) ?? null, named: async (kind: StateKind, accountId: string, alias: string) => [...this.entries.values()].find((e) => e.kind === kind && e.accountId === accountId && e.alias === alias) ?? null, worker: async (_account: string, name: string) => this.workers.get(name) ?? null },
      identities: {
        get: async (ref: string) => this.ids.get(ref) ?? null, begin: async (ref: string, key: string) => { this.begun.set(ref, key); }, begun: async (ref: string) => this.begun.get(ref) ?? null, end: async (ref: string, key: string) => { if (this.begun.get(ref) === key) this.begun.delete(ref); },
        put: async (ref: string, i: Identity) => { if (this.failIdentity) { this.failIdentity = false; throw new Error('synthetic store failure'); } this.ids.set(ref, i); },
      },
      graph: { dependents: async (ref: string) => ({ complete: this.graphComplete, refs: this.users.get(ref) ?? [] }) },
    };
    this.statePorts = ports;
    this.adapter = new StateAdapter(ports);
    const mine = (ref: string): boolean => this.entries.has(ref);
    this.ctx = {
      clock: this.clock, ledger: w.ledger, approvals: w.approvals, catalogue: w.catalogue, policy: w.policy, prices: w.prices, desired: w.desired, evidence: w.evidence, plans: w.plans, projectRef: PROJECT, actorRef: ACTOR,
      ownership: { claims: (ref) => this.#owned(ref) }, observer: this.adapter, provider: this.adapter, adapter: this.adapter, directory: ports.directory, identities: ports.identities, graph: ports.graph, locks: this.locks,
      snapshots: { get: w.snapshots.get, latest: async (ref) => (mine(ref) ? this.adapter.read(ref, (this.entries.get(ref) as StateEntry).kind) : null) },
      recognitions: { get: async (ref) => this.recognitionDocs.get(ref) ?? null },
    };
  }
  #owned(ref: string): ReturnType<StateContext['ownership']['claims']> {
    const e = this.entries.get(ref);
    if (e) this.world.cloud.resources.set(ref, { ref, kind: e.kind, alias: e.alias, value: null, environment: e.environment, scopeRef: e.scopeRef, isolated: e.isolated, dependents: [], manager: 'api' });
    return this.world.ownership.claims(ref);
  }
  /** The real catalogue with only this issue's operations. */
  get published(): StateContext['catalogue'] { return catalogueOf(compileCatalog([fragment], { ungated: true })); }

  async snap(ref: string): Promise<Snapshot> { const s = await this.adapter.read(ref, (this.entries.get(ref) as StateEntry).kind); this.world.addSnapshot(s); return s; }
  /** A request on what is there now, by its true owner. */
  async ask(action: Action, ref: string, value: Value | null, extra: Partial<Desired> = {}): Promise<ChangeRequest> {
    const kind = (this.entries.get(ref) as StateEntry).kind as Kind;
    const s = await this.snap(ref);
    return { action, kind, targetRef: ref, desiredRef: this.world.want(kind, value, extra), snapshotRef: s.ref, ownerRef: (await this.ctx.ownership.claims(ref)).claims[0]?.ref ?? '' };
  }
  approve(plan: ChangePlan): string { return this.world.approve(plan); }
  createdAt(id: string): string | null { const b = [...['d1.database', 'r2.bucket', 'kv.namespace', 'queue', 'queue.consumer'] as const].flatMap((k) => this.lab.items(k)).find((x) => Object.values(ID).some((f) => x[f] === id)); return (b?.['creation_date'] ?? b?.['created_at'] ?? null) as string | null; }
  recognize(targetRef: string, entryRef: string, resourceId: string, change: Partial<Recognition> = {}): string {
    const ref = `ref_recognition-${String(this.recognitionDocs.size + 1).padStart(6, '0')}`;
    this.recognitionDocs.set(ref, { targetRef, entryRef, resourceId, resourceCreatedAt: this.createdAt(resourceId), principalRef: 'ref_person-reviewer01', principalKind: 'human', at: iso(this.clock.now()), ...change });
    return ref;
  }
}
