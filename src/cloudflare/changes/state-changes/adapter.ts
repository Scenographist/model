// Turns an approved change of a database, bucket, namespace or queue into one
// fixed Cloudflare call. The transport is injected, and this repository only
// has simulated ones. Paths come from handles, never from a request.
import type { JsonObject } from '../../../core/json-schema.ts';
import {
  asArray, asObject, asText, iso, KINDS, refFor, Refused, segment, stateDigest, Wire, type Action, type ApiRequest, type DispatchRequest, type DispatchResult, type Environment, type Kind, type Observer, type Provider, type Snapshot, type Value, type WirePorts,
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
export interface StateDirectory { find(ref: string): Promise<StateEntry | null>; named(kind: StateKind, accountId: string, alias: string): Promise<StateEntry | null> }

/** Which provider resource a handle is, and who said so. */
export interface Identity {
  readonly id: string;
  /** `receipt`: Cloudflare answered our own creation with this identifier. */
  readonly by: 'inventory' | 'receipt' | 'person';
  /** Chosen at creation. Cloudflare does not show them later in the same form. */
  readonly fixed: { readonly jurisdiction: string | null; readonly locationHint: string | null };
}
export interface Identities {
  get(ref: string): Promise<Identity | null>;
  put(ref: string, identity: Identity): Promise<void>;
  /** Stored before a creation is sent. */
  begin(ref: string, key: string): Promise<void>;
  begun(ref: string): Promise<string | null>;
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

  async #seen(e: StateEntry, r: JsonObject, identity: Identity): Promise<Seen> {
    const unknown: string[] = [];
    const { jurisdiction, locationHint } = identity.fixed;
    // When Cloudflare names a jurisdiction, it must be the one that was asked for.
    if (typeof r['jurisdiction'] === 'string' && r['jurisdiction'] !== 'default' && r['jurisdiction'] !== jurisdiction) unknown.push('/jurisdiction');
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
        return {
          value: {
            queueRef: e.queueRef, worker: asText(r['script_name'] ?? r['script'] ?? 'unknown'), deadLetterQueueRef: dlq?.ref ?? e.queueRef, maxRetries: s['max_retries'] ?? 3, maxBatchSize: s['batch_size'] ?? 10,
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
      const r = await this.#byId(e, identity.id);
      if (r) { state = 'present'; seen = await this.#seen(e, r, identity); }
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
      targetRef, kind, environment: e.environment, scopeRef: e.scopeRef, alias: e.alias, state, aliasTaken, complete: state !== 'inaccessible' && users.complete, value: seen?.value ?? null, digest: stateDigest(kind, seen?.value ?? null),
      observedAt: iso(this.#p.clock.now()), isolated: e.isolated, unknownFields: seen?.unknownFields ?? [], dependents: [...users.refs].sort(),
    };
    return { ref: refFor('snap', body), ...body };
  }

  /** The resource that has the name of this handle now, for the person who decides whose it is. */
  async candidate(targetRef: string): Promise<{ readonly id: string; readonly value: Value; readonly createdAt: string | null } | null> {
    const e = await this.#entry(targetRef);
    const r = await this.#byName(e);
    if (!r) return null;
    const created = r['created_at'] ?? r['creation_date'] ?? r['created_on'];
    return { id: segment(asText(r[ID_FIELD[e.kind]])), value: (await this.#seen(e, r, { id: '', by: 'person', fixed: NONE })).value, createdAt: typeof created === 'string' ? created : null };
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

  /** Where the dead letters of a queue go, by handle. Null when it has no consumer. */
  async deadLetters(queueRef: string): Promise<string | null> {
    const queue = await this.#entry(queueRef, 'queue');
    const c = (await this.#consumers({ ...queue, kind: 'queue.consumer', queueRef }))[0];
    if (!c) return null;
    const name = c['dead_letter_queue'];
    return typeof name === 'string' && name ? (await this.#p.directory.named('queue', queue.accountId, name))?.ref ?? null : null;
  }

  // --- the one write ---
  async dispatch(q: DispatchRequest): Promise<DispatchResult> {
    let entry: StateEntry | null = null;
    const creates = q.operationId.startsWith('state.create/');
    return this.#wire.write(q, async () => {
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
      await this.#p.identities.put(entry.ref, { id, by: 'receipt', fixed: { jurisdiction: (q.value?.['jurisdiction'] ?? null) as string | null, locationHint: (q.value?.['locationHint'] ?? null) as string | null } });
      return id;
    });
  }

  async #call(e: StateEntry, q: DispatchRequest): Promise<Pick<ApiRequest, 'method' | 'path' | 'body'>> {
    const ops = KINDS[e.kind].operations;
    const action = (['create', 'configure', 'delete'] as const).find((a) => ops[a]?.id === q.operationId);
    if (!action || q.environment !== 'development' || variantProblems(e.kind, action, q.value).length) throw new Refused('not a recipe of this adapter');
    const base = await this.#base(e);
    if (action === 'delete') {
      if (this.#p.deletion !== 'simulator' || !e.disposable || q.value !== null) throw new Refused('nothing real is deleted');
      return { method: 'DELETE', path: `${base}/${await this.#id(e.ref)}` };
    }
    const v = q.value;
    if (v === null) throw new Refused('nothing to write');
    const name = e.kind === 'queue.consumer' ? null : v[e.kind === 'kv.namespace' ? 'title' : 'name'];
    if (name !== null && name !== e.alias) throw new Refused('another name');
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
