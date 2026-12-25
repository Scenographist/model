// What the catalogue of #73 shows for stateful resources. Deletions, bucket
// changes and migrations are missing on purpose: the planner blocks what is not listed.
import { sha256 } from '../../../core/digest.ts';
import type { JsonObject } from '../../../core/json-schema.ts';
import { type Evidence, type Fragment, FRAGMENT_SCHEMA, type ScopeValue } from '../../architecture/catalog/index.ts';
import { applySpec, type Action, type Templates } from '../planner/index.ts';
import type { StateKind } from './adapter.ts';

const PROPOSED: Evidence = { kind: 'synthetic', source: 'Scenographist/model issue 97', readOn: '2026-12-24', sha256: sha256('Require D1 Write, Workers R2 Storage Write, Workers KV Storage Write or Queues Write per variant.') };
const consumer: JsonObject = {
  type: 'worker', script_name: '{desired.worker}', dead_letter_queue: '{desired.deadLetterQueueRef.name}',
  settings: { batch_size: '{desired.maxBatchSize}', max_retries: '{desired.maxRetries}', max_wait_time_ms: '{desired.maxBatchTimeoutSeconds * 1000}', max_concurrency: '{desired.maxConcurrency}', retry_delay: '{desired.retryDelaySeconds}' },
};
const settings: JsonObject = { delivery_delay: '{desired.deliveryDelaySeconds}', message_retention_period: '{desired.messageRetentionSeconds}' };
/** Fields in brackets are left out when the plan has none. */
export const TEMPLATES = {
  'state.create/d1': { name: '{desired.name}', '[jurisdiction]': '{desired.jurisdiction}', '[primary_location_hint]': '{desired.locationHint}' },
  'state.create/r2': { name: '{desired.name}', storageClass: '{desired.storageClass}', '[locationHint]': '{desired.locationHint}' },
  'state.create/kv': { title: '{desired.title}' },
  'state.create/queue': { queue_name: '{desired.name}', settings },
  'state.create/queue-consumer': consumer,
  'state.configure/d1': { read_replication: { mode: '{desired.readReplication}' } },
  'state.configure/queue': { settings },
  'state.configure/queue-consumer': consumer,
} as const satisfies Templates;

const account = { account_id: 'account.id' as const };
const spec = (kind: StateKind, action: Action, description: string, template: JsonObject, params: Readonly<Record<string, ScopeValue>> = {}) =>
  applySpec({ kind, action, discriminator: 'resource', description, template, params: { ...account, ...params }, evidence: PROPOSED });

const fragment: Fragment = {
  schema: FRAGMENT_SCHEMA, domain: 'state-changes', issue: 97, seed: false, extends: [],
  operations: [
    spec('d1.database', 'create', 'Create one empty database. A name that is taken is never adopted.', TEMPLATES['state.create/d1']),
    spec('r2.bucket', 'create', 'Create one private bucket. A name that is taken is never adopted.', TEMPLATES['state.create/r2']),
    spec('kv.namespace', 'create', 'Create one empty namespace. A title that is taken is never adopted.', TEMPLATES['state.create/kv']),
    spec('queue', 'create', 'Create one queue. It has no consumer yet.', TEMPLATES['state.create/queue']),
    spec('queue.consumer', 'create', 'Connect one Worker to a queue, with a dead letter queue that exists.', TEMPLATES['state.create/queue-consumer'], { queue_id: 'parent.id' }),
    spec('d1.database', 'configure', 'Change the read replication of one database.', TEMPLATES['state.configure/d1'], { database_id: 'target.id' }),
    spec('queue', 'configure', 'Change the delay and retention of one queue. Its consumer and messages stay.', TEMPLATES['state.configure/queue'], { queue_id: 'target.id' }),
    spec('queue.consumer', 'configure', 'Change retries, batches or the dead letter queue of one consumer.', TEMPLATES['state.configure/queue-consumer'], { queue_id: 'parent.id', consumer_id: 'target.id' }),
  ],
};
export default fragment;
