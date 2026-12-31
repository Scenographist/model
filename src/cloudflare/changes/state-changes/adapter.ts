// Turns an approved change of a database, bucket, namespace or queue into one
// fixed Cloudflare call. The transport is injected, and this repository only
// has simulated ones. Paths come from handles, never from a request.
import type { JsonObject } from '../../../core/json-schema.ts';
import {
  asArray, asObject, asText, iso, KINDS, refFor, Refused, segment, stateDigest, valueProblems, Wire, type Action, type ApiRequest, type DispatchRequest, type DispatchResult, type Environment, type Kind, type Observer, type Provider, type Snapshot, type Value, type WirePorts,
} from '../planner/index.ts';

export const STATE_KINDS = ['d1.database', 'r2.bucket', 'kv.namespace', 'queue', 'queue.consumer'] as const;
export type StateKind = (typeof STATE_KINDS)[number];
export const isStateKind = (k: Kind): k is StateKind => (STATE_KINDS as readonly string[]).includes(k);

/** What a handle stands for. The inventory (#85) attests all of it. */
export interface StateEntry {
  readonly ref: string;
  readonly kind: StateKind;
  /** Its name at Cloudflare. For a consumer, the name of its queue. */
  readonly alias: string;
  readonly environment: Environment;
  readonly scopeRef: string;
  readonly accountId: string;
  readonly isolated: boolean;
  /** A resource that exists only to be tested on. Nothing else can ever be deleted here. */
  readonly disposable: boolean;
  /** Only for a consumer: the queue it reads. */
  readonly queueRef: string | null;
  readonly credentialRef: string;
}
export interface StateDirectory {
  find(ref: string): Promise<StateEntry | null>;
  named(kind: StateKind, accountId: string, alias: string): Promise<StateEntry | null>;
  /** Where a Worker of this account belongs. Null when nobody knows it. */
  worker(accountId: string, name: string): Promise<{ readonly environment: Environment; readonly isolated: boolean } | null>;
}

/** Which provider resource a handle is, and who said so. */
export interface Identity {
  readonly id: string;
  /** `receipt`: Cloudflare answered our own creation with this identifier. */
  readonly by: 'inventory' | 'receipt' | 'person';
  /** What Cloudflare says about its age. The identifier of a bucket is its name, so only this tells two buckets apart. */
  readonly createdAt: string | null;
  /** What was asked for at creation. A location is a wish; Cloudflare may put the resource elsewhere. */
  readonly fixed: { readonly jurisdiction: string | null; readonly locationHint: string | null };
}
export interface Identities {
  get(ref: string): Promise<Identity | null>;
  put(ref: string, identity: Identity): Promise<void>;
  /** Stored before a creation is sent. */
  begin(ref: string, key: string): Promise<void>;
  begun(ref: string): Promise<string | null>;
  /** The creation with this key certainly made nothing. Another key means a newer creation, and then this does nothing. */
  end(ref: string, key: string): Promise<void>;
}
/** Who uses a resource, from the graph of #85. `complete` is false when a part of the account was not read. */
export interface Graph { dependents(ref: string): Promise<{ readonly complete: boolean; readonly refs: readonly string[] }> }

export interface StatePorts extends WirePorts {
  readonly directory: StateDirectory;
  readonly identities: Identities;
  readonly graph: Graph;
  /** Deletion exists for simulators only. A real transport must never set this. */
  readonly deletion?: 'simulator';
}

/** Reads, under the names of #87. Its fragment does not have all of them yet. */
export const READS = { list: 'state.inspect/list', metadata: 'state.inspect/metadata', consumers: 'state.inspect/consumers', contents: 'state.inspect/contents' } as const;

const NONE = { jurisdiction: null, locationHint: null };
const COLLECTION = { 'd1.database': 'd1/database', 'r2.bucket': 'r2/buckets', 'kv.namespace': 'storage/kv/namespaces', queue: 'queues' } as const;
const ID_FIELD = { 'd1.database': 'uuid', 'r2.bucket': 'name', 'kv.namespace': 'id', queue: 'queue_id', 'queue.consumer': 'consumer_id' } as const;
const NAME_FIELD = { 'd1.database': 'name', 'r2.bucket': 'name', 'kv.namespace': 'title', queue: 'queue_name' } as const;

/** Why a change that the planner's schema allows has no recipe here. Codes only. */
export function variantProblems(kind: Kind, action: Action, value: Value | null): string[] {
  if (!isStateKind(kind) || !['create', 'configure', 'delete'].includes(action) || !KINDS[kind].operations[action]) return ['VARIANT_UNAVAILABLE'];
  // The storage class and the jurisdiction of a bucket are request headers, which the transport does not carry.
  if (kind === 'r2.bucket' && (action === 'configure' || (value !== null && typeof value['jurisdiction'] === 'string'))) return ['VARIANT_UNAVAILABLE'];
  // Nothing shows how many messages wait in a queue, so none can be called empty.
  if (action === 'delete' && !['d1.database', 'r2.bucket', 'kv.namespace'].includes(kind)) return ['VARIANT_UNAVAILABLE'];
  if (kind === 'd1.database' && action === 'create' && value?.['readReplication'] === 'auto') return ['REPLICATION_IS_A_SECOND_CHANGE'];
  return [];
}

/** Everything a consumer or queue may show without being "unknown". A PUT replaces the whole consumer. */
const CONSUMER_KEYS: ReadonlySet<string> = new Set(['type', 'script', 'script_name', 'dead_letter_queue', 'settings', 'consumer_id', 'queue_id', 'queue_name', 'created_on', 'created_at']);
const CONSUMER_SETTINGS = { batch_size: '/maxBatchSize', max_retries: '/maxRetries', max_wait_time_ms: '/maxBatchTimeoutSeconds', max_concurrency: null, retry_delay: null } as const;
const QUEUE_SETTINGS: ReadonlySet<string> = new Set(['delivery_delay', 'delivery_paused', 'message_retention_period']);
const createdAt = (r: JsonObject): string | null => { const t = r['creation_date'] ?? r['created_at'] ?? r['created_on']; return typeof t === 'string' && t.length <= 40 && !Number.isNaN(Date.parse(t)) ? t : null; };

/** A field that does not fit its schema. A broken rule between good fields is still readable. */
const unreadable = (kind: StateKind, value: Value): boolean => valueProblems(kind, value).some((p) => !/^\/: [A-Z]/.test(p));

interface Seen { readonly value: Value; readonly unknownFields: readonly string[] }

export class StateAdapter implements Provider, Observer {
  readonly #p: StatePorts;
  readonly #wire: Wire;
  constructor(ports: StatePorts) { this.#p = ports; this.#wire = new Wire(ports); }

  async #entry(ref: string, kind?: Kind): Promise<StateEntry> {
    const e = await this.#p.directory.find(ref);
    if (!e || e.ref !== ref || (kind !== undefined && e.kind !== kind)) throw new Refused('unknown handle');
    // Checked here again: nothing in this file may ever reach another environment.
    if (e.environment !== 'development' || !e.isolated) throw new Refused('not an isolated development resource');
    return e;
  }
  async #id(ref: string): Promise<string> {
    const i = await this.#p.identities.get(ref);
    if (!i) throw new Refused('the resource is not identified');
    return segment(i.id);
  }
  /** The collection a resource of this kind lives in. */
  async #base(e: StateEntry): Promise<string> {
    const a = `/accounts/${segment(e.accountId)}`;
    if (e.kind !== 'queue.consumer') return `${a}/${COLLECTION[e.kind]}`;
    const queue = await this.#entry(e.queueRef ?? '', 'queue');
    if (queue.accountId !== e.accountId) throw new Refused('the queue is in another account');
    return `${a}/queues/${await this.#id(queue.ref)}/consumers`;
  }

  async #consumers(e: StateEntry): Promise<JsonObject[]> { return asArray(await this.#wire.call(e.credentialRef, READS.consumers, 'GET', await this.#base(e))).map(asObject); }
  /** What has the name of this resource, if anything. */
  async #byName(e: StateEntry): Promise<JsonObject | null> {
    const base = await this.#base(e);
    // A queue has one consumer, so any consumer stands in the way.
    if (e.kind === 'queue.consumer') return (await this.#consumers(e))[0] ?? null;
    if (e.kind === 'r2.bucket') return this.#wire.find(e.credentialRef, READS.metadata, `${base}/${segment(e.alias)}`);
    const field = NAME_FIELD[e.kind];
    return (await this.#wire.all(e.credentialRef, READS.list, base)).find((r) => r[field] === e.alias) ?? null;
  }
  async #byId(e: StateEntry, id: string): Promise<JsonObject | null> {
    const found = e.kind === 'queue.consumer' ? (await this.#consumers(e)).find((c) => c['consumer_id'] === id) ?? null : await this.#wire.find(e.credentialRef, READS.metadata, `${await this.#base(e)}/${segment(id)}`);
    if (found && found[ID_FIELD[e.kind]] !== id) throw new Error('unexpected answer');
    return found;
  }
  /** The resource of this handle, and not a bucket that someone else made under the same name. */
  async #own(e: StateEntry, i: Identity): Promise<JsonObject | null> {
    const r = await this.#byId(e, i.id);
    return r && (e.kind !== 'r2.bucket' || (i.createdAt !== null && createdAt(r) === i.createdAt)) ? r : null;
  }

  async #seen(e: StateEntry, r: JsonObject, identity: Identity): Promise<Seen> {
    const unknown: string[] = [];
    const { jurisdiction, locationHint } = identity.fixed;
    // Data that has to stay in one place: silence about it is not a yes.
    const place = typeof r['jurisdiction'] === 'string' && r['jurisdiction'] !== 'default' ? r['jurisdiction'] : null;
    if (place !== jurisdiction) unknown.push('/jurisdiction');
    switch (e.kind) {
      case 'd1.database': {
        const mode = r['read_replication'] === undefined || r['read_replication'] === null ? 'disabled' : asObject(r['read_replication'])['mode'];
        return { value: { name: asText(r['name']), jurisdiction, locationHint, readReplication: asText(mode) }, unknownFields: unknown };
      }
      case 'r2.bucket': return { value: { name: asText(r['name']), jurisdiction, locationHint, storageClass: r['storage_class'] ?? 'Standard' }, unknownFields: unknown };
      case 'kv.namespace': return { value: { title: asText(r['title']) }, unknownFields: unknown };
      case 'queue': {
        const s = asObject(r['settings'] ?? {});
        // A paused queue is a state someone chose. No recipe here knows it.
        if (s['delivery_paused'] === true) unknown.push('/deliveryPaused');
        if (Object.keys(s).some((k) => !QUEUE_SETTINGS.has(k))) unknown.push('/other');
        return { value: { name: asText(r['queue_name']), deliveryDelaySeconds: s['delivery_delay'] ?? 0, messageRetentionSeconds: s['message_retention_period'] ?? 345_600 }, unknownFields: unknown };
      }
      case 'queue.consumer': {
        const s = asObject(r['settings'] ?? {});
        const dlq = typeof r['dead_letter_queue'] === 'string' && r['dead_letter_queue'] ? await this.#p.directory.named('queue', e.accountId, r['dead_letter_queue']) : null;
        // Without a known dead letter queue, messages past their retries are gone.
        if (!dlq) unknown.push('/deadLetterQueueRef');
        if (r['type'] !== 'worker') unknown.push('/type');
        const wait = Number(s['max_wait_time_ms'] ?? 0);
        if (wait % 1000) unknown.push('/maxBatchTimeoutSeconds');
        const worker = r['script_name'] ?? r['script'];
        if (typeof worker !== 'string') unknown.push('/worker');
        for (const [field, path] of Object.entries(CONSUMER_SETTINGS)) if (path && typeof s[field] !== 'number') unknown.push(path);
        if (Object.keys(r).some((k) => !CONSUMER_KEYS.has(k)) || Object.keys(s).some((k) => !(k in CONSUMER_SETTINGS))) unknown.push('/other');
        return {
          value: {
            queueRef: e.queueRef, worker: worker ?? 'unknown', deadLetterQueueRef: dlq?.ref ?? e.queueRef, maxRetries: s['max_retries'] ?? 3, maxBatchSize: s['batch_size'] ?? 10,
            maxBatchTimeoutSeconds: Math.floor(wait / 1000), maxConcurrency: s['max_concurrency'] ?? null, retryDelaySeconds: s['retry_delay'] ?? 0,
          }, unknownFields: unknown,
        };
      }
    }
  }

  async read(targetRef: string, kind: Kind): Promise<Snapshot> {
    const e = await this.#entry(targetRef, kind);
    const identity = await this.#p.identities.get(targetRef);
    let state: Snapshot['state'] = 'absent';
    let seen: Seen | null = null;
    let aliasTaken = false;
    if (identity) {
      const r = await this.#own(e, identity);
      if (r) {
        seen = await this.#seen(e, r, identity);
        state = 'present';
        // Text that does not fit the schema could be anything, so none of it is kept.
        if (unreadable(e.kind, seen.value)) { state = 'inaccessible'; seen = { value: {}, unknownFields: seen.unknownFields }; }
      }
    }
    // A queue that does not exist yet has no consumer. One whose creation is open may have.
    const parent = e.kind === 'queue.consumer' ? (await this.#entry(e.queueRef ?? '', 'queue')).ref : null;
    if (!seen && parent !== null && !await this.#p.identities.get(parent)) {
      if (await this.#p.identities.begun(parent) !== null) state = 'inaccessible';
    } else if (!seen) {
      aliasTaken = await this.#byName(e) !== null;
      // Perhaps ours, perhaps someone else's: a creation was sent and no identifier came back. A person decides.
      if (aliasTaken && !identity && await this.#p.identities.begun(targetRef) !== null) state = 'inaccessible';
    }
    const users = await this.#p.graph.dependents(targetRef);
    const body = {
      targetRef, kind, environment: e.environment, scopeRef: e.scopeRef, alias: e.alias, state, aliasTaken, complete: state !== 'inaccessible' && users.complete, value: state === 'present' ? seen?.value ?? null : null, digest: stateDigest(kind, state === 'present' ? seen?.value ?? null : null),
      observedAt: iso(this.#p.clock.now()), isolated: e.isolated, unknownFields: seen?.unknownFields ?? [], dependents: [...users.refs].sort(),
    };
    return { ref: refFor('snap', body), ...body };
  }

  /** The resource that has the name of this handle now, for the person who decides whose it is. */
  async candidate(targetRef: string, fixed: Identity['fixed'] = NONE): Promise<{ readonly id: string; readonly value: Value; readonly unknownFields: readonly string[]; readonly createdAt: string | null } | null> {
    const e = await this.#entry(targetRef);
    const r = await this.#byName(e);
    if (!r) return null;
    const { value, unknownFields } = await this.#seen(e, r, { id: '', by: 'person', createdAt: null, fixed });
    // What is not known is shown as not known, never as the default that stands in for it.
    const shown = unreadable(e.kind, value) ? {} : Object.fromEntries(Object.entries(value).map(([k, v]) => [k, unknownFields.includes(`/${k}`) ? null : v]));
    return { id: segment(asText(r[ID_FIELD[e.kind]])), value: shown, unknownFields, createdAt: createdAt(r) };
  }

  /** Whether there is nothing in it. Null when nobody can tell. */
  async empty(targetRef: string): Promise<boolean | null> {
    const e = await this.#entry(targetRef);
    const id = await this.#id(targetRef);
    const base = await this.#base(e);
    const none = async (path: string): Promise<boolean> => asArray(await this.#wire.call(e.credentialRef, READS.contents, 'GET', path, { query: { per_page: 10 } })).length === 0;
    if (e.kind === 'd1.database') { const n = (await this.#byId(e, id))?.['num_tables']; return typeof n === 'number' ? n === 0 : null; }
    if (e.kind === 'r2.bucket') return none(`${base}/${id}/objects`);
    if (e.kind === 'kv.namespace') return none(`${base}/${id}/keys`);
    return null;
  }

  /** Where the dead letters go. Null means the provider reported no destination. */
  async deadLetters(queueRef: string): Promise<string | null> {
    const queue = await this.#entry(queueRef, 'queue');
    const consumers = await this.#consumers({ ...queue, kind: 'queue.consumer', queueRef });
    if (consumers.length > 1) throw new Error('the queue has more than one consumer');
    const [c] = consumers;
    if (!c) return null;
    const name = c['dead_letter_queue'];
    if (name === null) return null;
    if (typeof name !== 'string' || !name) throw new Error('the dead letter destination was not reported');
    const next = await this.#p.directory.named('queue', queue.accountId, name);
    if (!next) throw new Error('the dead letters go to an unknown queue');
    return next.ref;
  }

  async isolatedWorker(consumerRef: string, name: unknown): Promise<boolean> {
    const w = await this.#p.directory.worker((await this.#entry(consumerRef, 'queue.consumer')).accountId, String(name));
    return w?.environment === 'development' && w.isolated;
  }

  // --- the one write ---
  async dispatch(q: DispatchRequest): Promise<DispatchResult> {
    let entry: StateEntry | null = null;
    const creates = q.operationId.startsWith('state.create/');
    const sent = await this.#wire.write(q, async () => {
      entry = await this.#entry(q.targetRef);
      const call = await this.#call(entry, q);
      if (creates) {
        if (await this.#p.identities.get(q.targetRef)) throw new Refused('the handle already stands for a resource');
        await this.#p.identities.begin(q.targetRef, q.idempotencyDigest);
      }
      return { ...call, credentialRef: entry.credentialRef };
    }, async (result) => {
      if (!creates || !entry) return null;
      const id = segment(asText(asObject(result)[ID_FIELD[entry.kind]]));
      // When this fails the outcome is unknown, and a person has to say whose resource it is.
      await this.#p.identities.put(entry.ref, { id, by: 'receipt', createdAt: createdAt(asObject(result)), fixed: { jurisdiction: (q.value?.['jurisdiction'] ?? null) as string | null, locationHint: (q.value?.['locationHint'] ?? null) as string | null } });
      return id;
    });
    // Refused or never sent, so there is nothing that could be ours. A lost answer throws and never gets here.
    if (creates && sent.kind !== 'accepted') await this.#p.identities.end(q.targetRef, q.idempotencyDigest);
    return sent;
  }

  async #call(e: StateEntry, q: DispatchRequest): Promise<Pick<ApiRequest, 'method' | 'path' | 'body'>> {
    const ops = KINDS[e.kind].operations;
    const action = (['create', 'configure', 'delete'] as const).find((a) => ops[a]?.id === q.operationId);
    if (!action || q.environment !== 'development' || variantProblems(e.kind, action, q.value).length) throw new Refused('not a recipe of this adapter');
    const base = await this.#base(e);
    if (action === 'delete') {
      if (this.#p.deletion !== 'simulator' || !e.disposable || q.value !== null) throw new Refused('nothing real is deleted');
      const mine = await this.#p.identities.get(e.ref);
      if (!mine || !await this.#own(e, mine)) throw new Refused('another resource has this name now');
      // The guard asks this too, but a deletion must not depend on a caller that remembers it.
      if (await this.empty(e.ref) !== true) throw new Refused('there is something in it');
      return { method: 'DELETE', path: `${base}/${segment(mine.id)}` };
    }
    const v = q.value;
    if (v === null) throw new Refused('nothing to write');
    const name = e.kind === 'queue.consumer' ? null : v[e.kind === 'kv.namespace' ? 'title' : 'name'];
    if (name !== null && name !== e.alias) throw new Refused('another name');
    const identity = action === 'create' ? null : await this.#p.identities.get(e.ref);
    if (identity && !await this.#own(e, identity)) throw new Refused('another resource has this name now');
    const at = action === 'create' ? { method: 'POST' as const, path: base } : { method: KINDS[e.kind].operations.configure?.method ?? 'PATCH', path: `${base}/${await this.#id(e.ref)}` };
    switch (e.kind) {
      case 'd1.database':
        return { ...at, body: action === 'create' ? { name, ...(v['jurisdiction'] ? { jurisdiction: v['jurisdiction'] } : {}), ...(v['locationHint'] ? { primary_location_hint: v['locationHint'] } : {}) } : { read_replication: { mode: v['readReplication'] } } };
      case 'r2.bucket': return { ...at, body: { name, storageClass: v['storageClass'], ...(v['locationHint'] ? { locationHint: v['locationHint'] } : {}) } };
      case 'kv.namespace': return { ...at, body: { title: name } };
      case 'queue': {
        const settings = { delivery_delay: v['deliveryDelaySeconds'], message_retention_period: v['messageRetentionSeconds'] };
        // Only settings: neither consumers nor a paused state are ever part of it.
        return { ...at, body: action === 'create' ? { queue_name: name, settings } : { settings } };
      }
      case 'queue.consumer': {
        if (v['queueRef'] !== e.queueRef) throw new Refused('another queue');
        // Messages go to this Worker, so it is as much a target as the queue.
        if (!await this.isolatedWorker(e.ref, v['worker'])) throw new Refused('not a Worker of the isolated development environment');
        const dlq = await this.#entry(String(v['deadLetterQueueRef']), 'queue');
        // Cloudflare makes a missing dead letter queue by itself. It must be there already, and be the known one.
        const there = await this.#byId(dlq, await this.#id(dlq.ref));
        if (dlq.accountId !== e.accountId || there?.['queue_name'] !== dlq.alias) throw new Refused('the dead letter queue is not there');
        return {
          ...at, body: {
            type: 'worker', script_name: v['worker'], dead_letter_queue: dlq.alias,
            settings: { batch_size: v['maxBatchSize'], max_retries: v['maxRetries'], max_wait_time_ms: Number(v['maxBatchTimeoutSeconds']) * 1000, max_concurrency: v['maxConcurrency'], retry_delay: v['retryDelaySeconds'] },
          },
        };
      }
    }
  }
}
