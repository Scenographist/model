// Reads about storage and queues. A stranger is skipped before anything else is
// looked at. Names of queues, objects and keys are matched here and not passed on.
import { isPlainObject } from '../../../core/json-schema.ts';
import type { OperationSpec, ResourceKind } from '../../architecture/catalog/index.ts';
import {
  asArray, type AssignedResource, boolAt, countAt, type Coverage, type Facts, HEX32, nameAt, type Observation, type ObservedEdge, type ObservedNode, type Read, type ReadContext, type Reader, SKIP, stringAt,
  type Subject, timeAt,
} from '../graph/index.ts';
import { BUCKET_DOMAINS, BUCKETS, CONSUMERS_READ, DATABASES, DEVELOPMENT_URL, KEYS_READ, MIGRATION_TABLE_QUERY, MIGRATIONS_QUERY, NAMESPACES, OBJECTS, OBJECTS_READ, QUEUES, SCHEMA_QUERY } from './operations.ts';
import { ROW_LIMIT } from './queries.ts';
import { objectId, schemaObject, type SchemaObject } from './shape.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const NAME = /^[\x21-\x7e]{1,255}$/;
const at = (v: unknown, key: string): unknown => (isPlainObject(v) && Object.hasOwn(v, key) ? v[key] : undefined);
/** Provider words such as `InfrequentAccess` or `fedramp-high` as shared codes. */
const code = (v: unknown, key: string): string | undefined => stringAt(v, key, /^[A-Za-z][A-Za-z0-9-]{0,39}$/)?.replace(/(?<=[a-z])(?=[A-Z])/g, '-').toLowerCase();
const given = (o: Readonly<Record<string, Facts[string] | undefined>>): Facts => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Facts;
const listAt = (key: string) => (v: unknown): readonly unknown[] | null => { const l = at(v, key); return Array.isArray(l) ? l : null; };

interface Kind {
  readonly kind: ResourceKind;
  readonly operation: OperationSpec;
  readonly items: (result: unknown) => readonly unknown[] | null;
  readonly id: (item: unknown) => string | undefined;
  /** The field behind it. An item without one could be ours. */
  readonly key: string;
  /** What the configuration calls it. Compared with `declaredAs`, and never shown. */
  readonly name?: (item: unknown) => string | undefined;
  readonly facts: (item: unknown) => Facts;
}
/** The one way to turn an item into a node. Null when it is not assigned. */
const nodeFrom = (k: Kind, held: ReadonlyMap<string, AssignedResource>, item: unknown): ObservedNode | null | typeof SKIP => {
  const id = k.id(item);
  const on = id === undefined ? undefined : held.get(id);
  if (!on) return nameAt(item, k.key) === undefined ? null : SKIP;
  const name = k.name?.(item);
  return { kind: k.kind, providerId: id!, facts: { ...k.facts(item), ...(k.name && on.declaredAs !== undefined ? { nameMatches: name === undefined ? null : name === on.declaredAs } : {}) } };
};
const heldOf = ({ scope }: ReadContext, account: string, kind: ResourceKind) => new Map(scope.resources.filter((r) => r.account === account && r.kind === kind).map((r) => [r.providerId, r]));
const readerOf = (k: Kind): Reader => async (context) => {
  const out: Observation[] = [];
  for (const { alias: account } of context.scope.accounts) {
    const held = heldOf(context, account, k.kind);
    if (!held.size) continue;
    const { items: nodes, coverage } = await context.read({ operation: k.operation, place: { account }, items: k.items, identity: (n: ObservedNode) => n.providerId, project: (item) => nodeFrom(k, held, item) });
    out.push({ kind: k.kind, account, coverage, nodes });
  }
  return out;
};

const D1: Kind = {
  kind: 'd1', key: 'uuid', operation: DATABASES.read, items: asArray, id: (i) => stringAt(i, 'uuid', UUID), name: (i) => stringAt(i, 'name', NAME),
  facts: (i) => given({ createdAt: timeAt(i, 'created_at'), sizeBytes: countAt(i, 'file_size'), tables: countAt(i, 'num_tables'), jurisdiction: code(i, 'jurisdiction'), engine: code(i, 'version') }),
};
const R2: Kind = {
  kind: 'r2', key: 'name', operation: BUCKETS.read, items: listAt('buckets'),
  // One name can exist once in every jurisdiction, so both make the identity.
  id: (i) => { const [name, where] = [stringAt(i, 'name', NAME), at(i, 'jurisdiction')]; return where === undefined || where === 'default' ? name : name !== undefined && code(i, 'jurisdiction') !== undefined ? `${where as string}/${name}` : undefined; },
  facts: (i) => given({ createdAt: timeAt(i, 'creation_date'), location: code(i, 'location'), storageClass: code(i, 'storage_class'), jurisdiction: code(i, 'jurisdiction') }),
};
const KV: Kind = {
  kind: 'kv', key: 'id', operation: NAMESPACES.read, items: asArray, id: (i) => stringAt(i, 'id', HEX32), facts: (i) => given({ urlEncoding: boolAt(i, 'supports_url_encoding'), jurisdiction: code(i, 'jurisdiction') }),
};
const QUEUE: Kind = {
  kind: 'queue', key: 'queue_id', operation: QUEUES.read, items: asArray, id: (i) => stringAt(i, 'queue_id', HEX32), name: (i) => stringAt(i, 'queue_name', NAME),
  facts: (i) => given({
    createdAt: timeAt(i, 'created_on'), producers: countAt(i, 'producers_total_count'), consumers: countAt(i, 'consumers_total_count'), jurisdiction: code(i, 'jurisdiction'), deliveryPaused: boolAt(at(i, 'settings'), 'delivery_paused'),
    deliveryDelaySeconds: countAt(at(i, 'settings'), 'delivery_delay'), retentionSeconds: countAt(at(i, 'settings'), 'message_retention_period'),
  }),
};
export const CLASS = /^[A-Za-z_$][A-Za-z0-9_$]{0,62}$/;
const classOf = (i: unknown): string | undefined => stringAt(i, 'class', CLASS);
const OBJECT: Kind = {
  kind: 'durable-object', key: 'id', operation: OBJECTS.read, items: asArray, id: (i) => stringAt(i, 'id', HEX32), facts: (i) => given({ className: classOf(i), sqlite: boolAt(i, 'use_sqlite') }),
};

export interface Consumer {
  readonly id: string;
  readonly type: 'worker' | 'http-pull';
  /** Provider names. They stay inside the broker. */
  readonly script: string | null | 'unknown';
  readonly deadLetter: string | null | 'unknown';
  readonly settings: Facts;
}
function consumer(item: unknown): Consumer | null {
  const [id, type, letters] = [stringAt(item, 'consumer_id', /^[0-9A-Za-z-]{1,64}$/), stringAt(item, 'type', /^(worker|http_pull)$/), at(item, 'dead_letter_queue')];
  if (id === undefined || type === undefined) return null;
  const s = at(item, 'settings');
  return {
    id, type: type === 'worker' ? 'worker' : 'http-pull', script: type === 'worker' ? stringAt(item, 'script_name', NAME) ?? 'unknown' : null,
    deadLetter: letters === undefined || letters === null || letters === '' ? null : stringAt(item, 'dead_letter_queue', NAME) ?? 'unknown',
    settings: given({
      maxRetries: countAt(s, 'max_retries'), batchSize: countAt(s, 'batch_size'), maxWaitMs: countAt(s, 'max_wait_time_ms'), maxConcurrency: countAt(s, 'max_concurrency'), retryDelaySeconds: countAt(s, 'retry_delay'),
      visibilityTimeoutMs: countAt(s, 'visibility_timeout_ms'),
    }),
  };
}
export interface Producer { readonly type: 'worker' | 'r2-bucket'; readonly name: string }
interface SeenQueue { readonly node: ObservedNode; readonly name: string | null; readonly consumers: readonly Consumer[] | null; readonly producers: readonly Producer[] | null }
/** A nested list, or null when an entry is unreadable or the provider counts more than it shows. */
const nested = <T>(item: unknown, key: string, read: (v: unknown) => T | null): readonly T[] | null => {
  const all = at(item, key);
  if (!Array.isArray(all) || (countAt(item, `${key}_total_count`) ?? all.length) > all.length) return null;
  const out = all.map(read);
  return out.includes(null) ? null : (out as T[]);
};
const producer = (v: unknown): Producer | null => {
  const [script, bucket] = [stringAt(v, 'script', NAME), stringAt(v, 'bucket_name', NAME)];
  return at(v, 'type') === 'worker' && script !== undefined ? { type: 'worker', name: script } : at(v, 'type') === 'r2_bucket' && bucket !== undefined ? { type: 'r2-bucket', name: bucket } : null;
};

export interface Queues { readonly queues: readonly SeenQueue[]; readonly coverage: Coverage; readonly observation: Observation; /** Id of an assigned queue by its name. */ readonly ids: ReadonlyMap<string, string> }
/** The queues of one account, and what connects them. A configuration names a queue, and only this list has both name and id. */
export async function readQueues(context: ReadContext, account: string): Promise<Queues> {
  const held = heldOf(context, account, 'queue');
  const { items: queues, coverage } = await context.read({
    operation: QUEUES.read, place: { account }, items: asArray, identity: (q: SeenQueue) => q.node.providerId,
    project: (item): SeenQueue | null | typeof SKIP => {
      const node = nodeFrom(QUEUE, held, item);
      return node === null || node === SKIP ? node : { node, name: QUEUE.name!(item) ?? null, consumers: nested(item, 'consumers', consumer), producers: nested(item, 'producers', producer) };
    },
  });
  const ids = new Map(queues.flatMap((q) => (q.name === null ? [] : [[q.name, q.node.providerId] as const])));
  const complete = coverage.state === 'complete';
  const readable = queues.filter((q) => q.consumers !== null);
  // A consumer that does not say which Worker it is could be any of them, and a dead letter queue without a name any queue.
  const named = readable.every((q) => q.consumers!.every((c) => c.script !== 'unknown'));
  const lettersKnown = queues.every((q) => q.name !== null);
  return {
    queues, coverage, ids,
    observation: {
      kind: 'queue', account, coverage, nodes: queues.map((q) => q.node), edges: readable.flatMap((q) => consumerEdges(q.node.providerId, q.consumers!, ids)),
      edgesComplete: [
        ...(complete && lettersKnown ? readable.filter((q) => q.consumers!.every((c) => c.deadLetter !== 'unknown')).map((q) => ({ from: { kind: 'queue', providerId: q.node.providerId } as const, kinds: ['dependsOn'] as const })) : []),
        ...(complete && named && readable.length === queues.length ? [...heldOf(context, account, 'worker').keys()].map((providerId) => ({ from: { kind: 'worker', providerId } as const, kinds: ['consumes'] as const })) : []),
      ],
    },
  };
}
const consumerEdges = (queue: string, consumers: readonly Consumer[], ids: ReadonlyMap<string, string>): ObservedEdge[] => {
  const from = { kind: 'queue', providerId: queue } as const;
  return consumers.flatMap((c): ObservedEdge[] => {
    const letters = c.deadLetter === null ? undefined : ids.get(c.deadLetter);
    return [
      ...(c.script === null || c.script === 'unknown' ? [] : [{ kind: 'consumes', from: { kind: 'worker', providerId: c.script }, to: from } as const]),
      ...(letters === undefined ? [] : [{ kind: 'dependsOn', from, to: { kind: 'queue', providerId: letters }, label: 'dead-letter' } as const]),
    ];
  });
};

export const readQueueInventory: Reader = async (context) => {
  const out: Observation[] = [];
  for (const { alias } of context.scope.accounts) if (heldOf(context, alias, 'queue').size) out.push((await readQueues(context, alias)).observation);
  return out;
};
/** Buckets one by one: the listing may leave out other jurisdictions, so it cannot show that such a bucket is gone. */
const readBuckets: Reader = async (context) => (await readerOf(R2)(context)).flatMap((o) =>
  [...heldOf(context, o.account, 'r2').keys()].map((subject): Observation => {
    const nodes = o.nodes.filter((n) => n.providerId === subject);
    const unsure = !nodes.length && subject.includes('/') && o.coverage.state === 'complete';
    return { ...o, subject, nodes, coverage: unsure ? { ...o.coverage, state: 'partial', reasons: ['LISTING_INCOMPLETE'] } : o.coverage };
  }));
export const STATE_READERS: Readonly<Partial<Record<ResourceKind, Reader>>> = Object.freeze({
  d1: readerOf(D1), r2: readBuckets, kv: readerOf(KV), queue: readQueueInventory, 'durable-object': readerOf(OBJECT),
});

export const readConsumers = ({ read, on }: Subject) =>
  read({ operation: CONSUMERS_READ, place: { account: on.account, path: { queue_id: on.providerId } }, items: asArray, identity: (c: Consumer) => c.id, project: consumer });

const bucketAt = ({ on }: Subject) => ({ account: on.account, path: { bucket_name: on.providerId } });
/** Null when the answer does not say it. */
export const readDevelopmentUrl = (s: Subject) =>
  s.read({ operation: DEVELOPMENT_URL, place: bucketAt(s), items: (v) => [v], single: true, identity: () => 'development-url', project: (i): { readonly on: boolean } | null => { const on = boolAt(i, 'enabled'); return on === undefined ? null : { on }; } });
export interface BucketDomain { /** Stays inside the broker. */ readonly host: string; readonly enabled: boolean | null; readonly zoneId: string | null }
export const readBucketDomains = (s: Subject) => s.read({
  operation: BUCKET_DOMAINS, place: bucketAt(s), items: listAt('domains'), identity: (d: BucketDomain) => d.host,
  project: (i): BucketDomain | null => { const host = stringAt(i, 'domain', NAME)?.toLowerCase(); return host === undefined ? null : { host, enabled: boolAt(i, 'enabled') ?? null, zoneId: stringAt(i, 'zoneId', HEX32) ?? null }; },
});

export interface ObjectClass { readonly id: string; readonly className: string; readonly sqlite: boolean | null }
/** The Durable Object namespaces of one Worker. Those of other Workers are skipped, whoever they belong to. */
export const readClasses = ({ read, on }: Subject) => read({
  operation: OBJECTS.read, place: { account: on.account }, items: asArray, identity: (c: ObjectClass) => c.id,
  project: (item): ObjectClass | null | typeof SKIP => {
    if (stringAt(item, 'script', NAME) !== on.providerId) return nameAt(item, 'script') === undefined ? null : SKIP;
    const [id, className] = [stringAt(item, 'id', HEX32), classOf(item)];
    return id === undefined || className === undefined ? null : { id, className, sqlite: boolAt(item, 'use_sqlite') ?? null };
  },
});

/** Rows of the one statement that was sent. Anything else is not an answer. */
const rows = (result: unknown): readonly unknown[] | null => {
  const one = Array.isArray(result) && result.length === 1 ? (result as unknown[])[0] : undefined;
  return at(one, 'success') === true ? listAt('results')(one) : null;
};
const ask = <T>({ read, on }: Subject, operation: OperationSpec, project: (row: unknown) => T | null, identity: (row: T) => string) =>
  read({ operation, place: { account: on.account, path: { database_id: on.providerId } }, items: rows, project, identity });
export const readSchema = (s: Subject) => ask<SchemaObject>(s, SCHEMA_QUERY, schemaObject, objectId);
export const readMigrationTable = (s: Subject) => ask(s, MIGRATION_TABLE_QUERY, (r) => stringAt(r, 'name', /^d1_migrations$/) ?? null, (n: string) => n);
export const readMigrations = (s: Subject) => ask(s, MIGRATIONS_QUERY, (r): { id: number; name: string } | null => {
  const [id, name] = [countAt(r, 'id'), stringAt(r, 'name', /^[^\0]{1,1000}$/)];
  return id === undefined || name === undefined ? null : { id, name };
}, (m) => String(m.id));
/** The statements stop at a limit, and a list that reaches it may go on. */
export const isFull = (items: readonly unknown[]): boolean => items.length >= ROW_LIMIT;

const MEDIA = /^(image|model|video|audio|text|application)\//;
export interface Header { readonly key: string; readonly facts: Facts }
type Listing = (read: Read, on: AssignedResource, prefix: string, maxPages: number) => ReturnType<typeof listing>;
const listing = (read: Read, operation: OperationSpec, on: AssignedResource, path: Readonly<Record<string, string>>, prefix: string, maxPages: number, keyName: string, facts: (item: unknown) => Facts | null) => read({
  operation, maxPages, place: { account: on.account, path }, params: { prefix }, items: asArray, identity: (h: Header) => h.key,
  // The prefix was sent, and is checked again. A key outside it was never approved.
  project: (item): Header | null => { const key = at(item, keyName); const f = facts(item); return typeof key === 'string' && key.startsWith(prefix) && f ? { key, facts: f } : null; },
});
export const readObjects: Listing = (read, on, prefix, maxPages) => listing(read, OBJECTS_READ, on, { bucket_name: on.providerId }, prefix, maxPages, 'key', (i) => {
  const type = at(at(i, 'http_metadata'), 'contentType');
  return given({
    sizeBytes: countAt(i, 'size'), modifiedAt: timeAt(i, 'last_modified'), storageClass: code(i, 'storage_class'), media: type === undefined ? 'unknown' : typeof type === 'string' ? MEDIA.exec(type.toLowerCase())?.[1] ?? 'other' : 'other',
  });
});
export const readKeys: Listing = (read, on, prefix, maxPages) => listing(read, KEYS_READ, on, { namespace_id: on.providerId }, prefix, maxPages, 'name', (i) => {
  const [end, metadata] = [countAt(i, 'expiration'), at(i, 'metadata')];
  // In seconds, and before the year 10000. Without this check a key that expires would look like one that does not.
  if (at(i, 'expiration') !== undefined && at(i, 'expiration') !== null && (end === undefined || end > 253_402_300_799)) return null;
  return given({ expiresAt: end === undefined ? undefined : new Date(end * 1_000).toISOString(), hasMetadata: metadata !== undefined && metadata !== null });
});
