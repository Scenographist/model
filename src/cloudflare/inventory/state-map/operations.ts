// state.inspect (#87), its provider reads, and five more inventory kinds.
import type { JsonObject, Schema } from '../../../core/json-schema.ts';
import {
  CODE, DIGEST, type Fragment, FRAGMENT_SCHEMA, int, list, object, oneOf, operation, type OperationSpec, pair, REF, request, RESOURCE, type ResourceKind, text, UTC,
} from '../../architecture/catalog/index.ts';
import { composed, exampleItem, internalRead, ITEM, listOperations, localBudget, OPENAPI, R2_TOKENS, readGroups } from '../graph/index.ts';
import { type QueryId, ROW_LIMIT, TEMPLATES } from './queries.ts';
import { OBJECT_TYPES } from './shape.ts';

const SENSITIVE = { development: 'S', preview: 'S', production: 'S' } as const;
const account = { account_id: 'account.id' } as const;

export const DATABASES = listOperations({
  kind: 'd1', plural: 'D1 databases', path: '/accounts/{account_id}/d1/database', permissions: readGroups('account', ['D1 Metadata Read', 'D1 Read']), rateClass: 'd1-read', codec: 'page', stableId: '/uuid',
});
export const BUCKETS = listOperations({
  kind: 'r2', plural: 'R2 buckets', path: '/accounts/{account_id}/r2/buckets', permissions: readGroups('account', ['Workers R2 Storage Metadata Read', 'Workers R2 Storage Read']), rateClass: 'r2-read', codec: 'cursor',
  collection: '/buckets', stableId: '/name',
});
export const NAMESPACES = listOperations({
  kind: 'kv', plural: 'KV namespaces', path: '/accounts/{account_id}/storage/kv/namespaces', permissions: readGroups('account', ['Workers KV Storage Metadata Read', 'Workers KV Storage Read']), rateClass: 'kv-read', codec: 'page',
});
export const QUEUES = listOperations({
  kind: 'queue', plural: 'queues', path: '/accounts/{account_id}/queues', permissions: readGroups('account', ['Queues Metadata Read', 'Queues Read']), rateClass: 'queues-read', codec: 'page', stableId: '/queue_id',
});
export const OBJECTS = listOperations({
  kind: 'durable-object', plural: 'Durable Object namespaces', path: '/accounts/{account_id}/workers/durable_objects/namespaces', permissions: readGroups('account', ['Workers Metadata Read-Only', 'Workers Scripts Read']),
  rateClass: 'workers-read', codec: 'page',
});

export const CONSUMERS_READ = internalRead({
  tool: 'state.read-consumers', description: 'Read the consumers of one queue.', path: '/accounts/{account_id}/queues/{queue_id}/consumers', params: { ...account, queue_id: 'target.id' },
  scope: { boundary: 'account', targets: ['queue'] }, permissions: readGroups('account', ['Queues Metadata Read', 'Queues Read']), codec: 'single', stableId: '/consumer_id', rateClass: 'queues-read',
});
/** Neither has a permission group in the description. The page about R2 tokens says which one may see the configuration of a bucket. */
const bucket = {
  params: { ...account, bucket_name: 'target.name' }, scope: { boundary: 'account', targets: ['r2'] }, permissions: readGroups('account', ['Workers R2 Storage Read'], R2_TOKENS), codec: 'single', rateClass: 'r2-read',
} as const;
export const DEVELOPMENT_URL = internalRead({
  ...bucket, tool: 'state.read-bucket-development-url', description: 'Read whether one bucket is public on its r2.dev address.', path: '/accounts/{account_id}/r2/buckets/{bucket_name}/domains/managed', one: true, stableId: '/enabled',
});
export const BUCKET_DOMAINS = internalRead({
  ...bucket, tool: 'state.read-bucket-domains', description: 'Read which custom domains make one bucket public.', path: '/accounts/{account_id}/r2/buckets/{bucket_name}/domains/custom', collection: '/domains', stableId: '/domain',
});
/** For the two listings the target is one approved prefix, and its parent is the bucket or namespace. */
export const OBJECTS_READ = internalRead({
  tool: 'state.read-objects', description: 'List object headers under one approved prefix.', path: '/accounts/{account_id}/r2/buckets/{bucket_name}/objects', params: { ...account, bucket_name: 'parent.name' },
  query: { prefix: { from: 'target.name' } }, scope: { boundary: 'account', targets: ['r2'] }, permissions: readGroups('account', ['Workers R2 Storage Bucket Item Read', 'Workers R2 Storage Read']),
  codec: 'cursor', stableId: '/key', rateClass: 'r2-read', atLeast: SENSITIVE,
});
export const KEYS_READ = internalRead({
  tool: 'state.read-keys', description: 'List key metadata under one approved prefix.', path: '/accounts/{account_id}/storage/kv/namespaces/{namespace_id}/keys', params: { ...account, namespace_id: 'parent.id' },
  query: { prefix: { from: 'target.name' } }, scope: { boundary: 'account', targets: ['kv'] }, permissions: readGroups('account', ['Workers KV Storage Read']), codec: 'cursor', sizeParam: 'limit', stableId: '/name', rateClass: 'kv-read',
  atLeast: SENSITIVE,
});

/** One constant statement. "D1 Read" could read every row, so nothing but the reviewed template may be sent with it. */
const query = (id: QueryId, description: string): OperationSpec => operation({
  tool: `state.query-${id}`, variant: 'default', discriminator: null, exposure: 'internal', description, data: object({ items: list(object({ seen: REF }), 100) }), effect: 'read', feature: { state: 'offline', reason: null },
  projection: { collection: '/0/results', fields: [{ from: '/name', to: 'seen', transform: 'ref' }], supplied: [] },
  provider: {
    kind: 'rest', method: 'POST', path: '/accounts/{account_id}/d1/database/{database_id}/query', params: { ...account, database_id: 'target.id' }, query: {}, body: { templateId: id, templateSha256: TEMPLATES[id].sha256, values: {} },
  },
  permissions: readGroups('account', ['D1 Read']), scope: { boundary: 'account', targets: ['d1'] }, paging: null, budget: { rateClass: 'd1-query', deadlineMs: 15_000, calls: 3, responseBytes: 1_048_576 }, source: OPENAPI,
  examples: pair(request('d1'), { items: [{ seen: request('seen')['target'] as string }] }),
});
export const SCHEMA_QUERY = query('d1-schema', 'Read names and definitions of schema objects, with one constant statement.');
export const MIGRATION_TABLE_QUERY = query('d1-migration-table', 'Ask whether the migration table exists, with one constant statement.');
export const MIGRATIONS_QUERY = query('d1-migrations', 'Read the names of applied migrations, with one constant statement.');

const count = int(0, 1_000_000_000);
const size = int(0, 1_000_000_000_000_000);
const bool = { type: 'boolean' } as const;
const COMPARED = oneOf('matched', 'drifted', 'undeclared', 'absent', 'unknown');
const TARGET_STATE = oneOf('assigned', 'not-assigned', 'none', 'unknown');
const CLASS_NAME = text('^[A-Za-z_$][A-Za-z0-9_$]*$', 63);
const FINDINGS = list(object({ code: CODE }), 20);
const child = (properties: Readonly<Record<string, Schema>>, optional: readonly string[] = []): Schema => object({ ...(RESOURCE['properties'] as Record<string, Schema>), ...properties }, ['revision', ...optional]);

export const DETAILS = {
  createdAt: UTC, jurisdiction: CODE, sizeBytes: size, tables: count, engine: CODE, location: CODE, storageClass: CODE, urlEncoding: bool, producers: count, consumers: count, deliveryPaused: bool, deliveryDelaySeconds: count,
  retentionSeconds: count, className: CLASS_NAME, sqlite: bool,
} as const satisfies Readonly<Record<string, Schema>>;

const shared = { discriminator: 'view', tool: 'state.inspect', feature: { state: 'offline', reason: null }, source: OPENAPI, budget: localBudget } as const;
const KINDS: readonly ResourceKind[] = ['d1', 'r2', 'kv', 'queue', 'durable-object'];
export const METADATA = operation({
  ...shared, ...composed([DATABASES.read, BUCKETS.read, NAMESPACES.read, QUEUES.read, OBJECTS.read]), variant: 'metadata', description: 'Show the configuration of one assigned database, bucket, namespace or queue.',
  data: object({ resource: ITEM, details: object(DETAILS, Object.keys(DETAILS)), findings: FINDINGS }), projection: { collection: null, fields: [], supplied: ['resource', 'details', 'findings'] },
  scope: { boundary: 'account', targets: [...KINDS] }, paging: null,
  examples: pair(request('d1', { view: 'metadata' }), { resource: exampleItem('d1'), details: { tables: 3, sizeBytes: 4096, createdAt: '2026-01-01T00:00:00.000Z' }, findings: [] }),
});

export const PUBLIC_ACCESS = operation({
  ...shared, ...composed([DEVELOPMENT_URL, BUCKET_DOMAINS]), variant: 'publicAccess', description: 'Say whether anybody can read one bucket on its r2.dev address or on custom domains. Shows no address, and calls none.',
  data: object({
    target: REF, developmentUrl: oneOf('on', 'off', 'unknown'), domainsKnown: bool,
    domains: list(object({ domainRef: REF, enabled: oneOf('yes', 'no', 'unknown'), zoneState: oneOf('assigned', 'not-assigned', 'unknown'), zoneRef: REF }, ['zoneRef']), 100),
  }),
  projection: { collection: null, fields: [], supplied: ['target', 'developmentUrl', 'domainsKnown', 'domains'] }, scope: { boundary: 'account', targets: ['r2'] }, paging: null,
  examples: pair(request('r2', { view: 'publicAccess' }), { target: request('r2')['target'] as string, developmentUrl: 'off', domainsKnown: true, domains: [{ domainRef: request('bucket-domain')['target'] as string, enabled: 'yes', zoneState: 'assigned', zoneRef: request('zone')['target'] as string }] }),
});

interface View { readonly view: string; readonly description: string; readonly kind: ResourceKind; readonly item: Schema; readonly stableId: string; readonly beside?: Readonly<Record<string, Schema>>; readonly example: JsonObject }
const listing = (parts: readonly OperationSpec[], { view, description, kind, item, stableId, beside = {}, example }: View): OperationSpec => operation({
  ...shared, ...composed(parts), variant: view, description, data: object({ items: list(item, 100), ...beside }), scope: { boundary: 'account', targets: [kind] },
  projection: { collection: null, fields: [], supplied: Object.keys(item['properties'] as object), beside: Object.keys(beside) }, paging: { codec: 'single', maxPages: 1, pageSize: 100, stableId },
  examples: pair(request(kind, { view }), example),
});
const { state: _s, freshness: _f, drift: _d, reasons: _r, ...plainItem } = exampleItem('queue-consumer');

export const CONSUMERS = listing([CONSUMERS_READ, QUEUES.read], {
  view: 'consumers', description: 'List who reads one queue, with retries and dead letters, and who writes to it.', kind: 'queue', stableId: '/ref',
  item: child({
    consumerType: oneOf('worker', 'http-pull'), state: COMPARED, drift: list(oneOf('maxRetries', 'deadLetter'), 2), workerRef: REF, workerState: TARGET_STATE, deadLetterRef: REF, deadLetterState: TARGET_STATE,
    maxRetries: count, batchSize: count, maxWaitMs: count, maxConcurrency: count, retryDelaySeconds: count, visibilityTimeoutMs: count,
  }, ['workerRef', 'deadLetterRef', 'maxRetries', 'batchSize', 'maxWaitMs', 'maxConcurrency', 'retryDelaySeconds', 'visibilityTimeoutMs']),
  beside: { producers: list(object({ producerType: oneOf('worker', 'r2-bucket'), state: TARGET_STATE, ref: REF }, ['ref']), 40), producersKnown: bool, findings: FINDINGS },
  example: {
    items: [{ ...plainItem, consumerType: 'worker', state: 'matched', drift: [], workerRef: request('worker')['target'] as string, workerState: 'assigned', deadLetterState: 'none', maxRetries: 3 }],
    producers: [{ producerType: 'worker', state: 'assigned', ref: request('worker')['target'] as string }], producersKnown: true, findings: [{ code: 'no-dead-letter' }],
  },
});
export const NAMESPACE = listing([OBJECTS.read], {
  view: 'namespace', description: 'Compare the Durable Object classes of one Worker with the product. Reads no object state.', kind: 'worker', stableId: '/className',
  item: object({ className: CLASS_NAME, state: COMPARED, drift: list(oneOf('sqlite'), 1), sqlite: bool, assigned: bool, ref: REF }, ['sqlite', 'ref']),
  example: { items: [{ className: 'Room', state: 'matched', drift: [], sqlite: true, assigned: true, ref: request('durable-object')['target'] as string }] },
});
export const SCHEMA = listing([SCHEMA_QUERY], {
  view: 'schema', description: 'Compare tables, indexes, triggers and views of one database with the reviewed migrations. Shows no definitions and no rows.', kind: 'd1', stableId: '/name',
  item: object({ name: text('^[A-Za-z_][A-Za-z0-9_]*$', 100), objectType: oneOf(...OBJECT_TYPES), state: oneOf('matched', 'drifted', 'absent', 'unknown') }),
  beside: { undeclared: int(0, ROW_LIMIT), comparison: oneOf('match', 'differs', 'incomplete', 'no-reference') },
  example: { items: [{ name: 'projects', objectType: 'table', state: 'matched' }], undeclared: 0, comparison: 'match' },
});
export const MIGRATIONS = listing([MIGRATION_TABLE_QUERY, MIGRATIONS_QUERY], {
  view: 'migrations', description: 'Compare the names of applied migrations with the history in the product.', kind: 'd1', stableId: '/name',
  item: object({ name: text('^[0-9A-Za-z][0-9A-Za-z._-]*$', 120), sha256: DIGEST, state: oneOf('applied', 'pending', 'unknown') }),
  beside: { unexpected: int(0, ROW_LIMIT), table: oneOf('present', 'absent'), findings: FINDINGS },
  example: { items: [{ name: '0001_first.sql', sha256: 'c'.repeat(64), state: 'applied' }], unexpected: 0, table: 'present', findings: [] },
});
const GROUP = int(1, 20);
export const OBJECT_HEADERS = listing([OBJECTS_READ], {
  view: 'objectHeaders', description: 'List sizes, dates and types of objects under approved prefixes. Shows no keys and no content.', kind: 'r2', stableId: '/ref',
  item: object({ ref: REF, prefix: GROUP, sizeBytes: size, modifiedAt: UTC, media: oneOf('image', 'model', 'video', 'audio', 'text', 'application', 'other', 'unknown'), storageClass: CODE }, ['sizeBytes', 'modifiedAt', 'storageClass']),
  example: { items: [{ ref: request('object')['target'] as string, prefix: 1, sizeBytes: 2048, modifiedAt: '2026-01-01T00:00:00.000Z', media: 'model', storageClass: 'standard' }] },
});
export const KEY_METADATA = listing([KEYS_READ], {
  view: 'keyMetadata', description: 'List which keys under approved prefixes expire or carry metadata. Shows no keys, metadata or values.', kind: 'kv', stableId: '/ref',
  item: object({ ref: REF, prefix: GROUP, expiresAt: UTC, hasMetadata: bool }, ['expiresAt']), example: { items: [{ ref: request('key')['target'] as string, prefix: 1, hasMetadata: false }] },
});

export const STATE_FRAGMENT: Fragment = {
  schema: FRAGMENT_SCHEMA, domain: 'state', issue: 87, seed: false, extends: ['inventory.list', 'inventory.search'],
  operations: [
    ...[DATABASES, BUCKETS, NAMESPACES, QUEUES, OBJECTS].flatMap((l) => l.all), CONSUMERS_READ, DEVELOPMENT_URL, BUCKET_DOMAINS, OBJECTS_READ, KEYS_READ, SCHEMA_QUERY, MIGRATION_TABLE_QUERY, MIGRATIONS_QUERY,
    METADATA, PUBLIC_ACCESS, CONSUMERS, NAMESPACE, SCHEMA, MIGRATIONS, OBJECT_HEADERS, KEY_METADATA,
  ],
};
