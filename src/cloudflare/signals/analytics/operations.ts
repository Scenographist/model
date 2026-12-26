// metrics.query (#91) and its provider reads.
import type { JsonObject, Schema } from '../../../core/json-schema.ts';
import {
  type Evidence, type Fragment, FRAGMENT_SCHEMA, int, list, object, oneOf, operation, operationId, type OperationSpec, pair, REF, request, type ResourceKind, UTC,
} from '../../architecture/catalog/index.ts';
import { composed, internalRead, localBudget, OPENAPI } from '../../inventory/graph/index.ts';
import { DOCUMENTS, FAMILIES, type Family, type Resolution, RESOLUTIONS, SOURCES } from './documents.ts';
import { POINT_STATES } from './series.ts';

/** The names of the two analytics groups. The OpenAPI description does not cover GraphQL. */
export const PERMISSIONS_PAGE: Evidence = Object.freeze({
  kind: 'provider', source: 'github.com/cloudflare/cloudflare-docs fundamentals/api/reference/permissions.mdx', readOn: '2026-12-24', sha256: '0d0e13c524dedfec4cea5a854d70c7fbbc289c48677a0a6c4ba42d5aac5b807c',
});
const SECURITY: ReadonlySet<Family> = new Set(['security-actions']);
const S = { preview: 'S', production: 'S', development: 'S' } as const;

const WINDOW = { from: '2026-01-01T00:00:00.000Z', to: '2026-01-01T02:00:00.000Z' } as const;
type Kind = Resolution | 'limits';
/** One stored document. Agents cannot call it, and its rows stay in the broker. */
function stored(family: Family, which: Kind): OperationSpec {
  const { side } = SOURCES[family];
  const d = DOCUMENTS[family][which];
  const account = side === 'accounts';
  const rows = which !== 'limits';
  return operation({
    tool: `metrics.read-${family}-${which}`, variant: 'default', discriminator: null, exposure: 'internal', description: rows ? `Read ${family} by ${which} for one target.` : `Read how much of the data behind ${family} may be asked for.`,
    provider: {
      kind: 'graphql', documentId: d.id, documentSha256: d.sha256,
      variables: { ...(account ? { accountTag: 'account.id' as const } : { zoneTag: 'zone.id' as const }), ...(rows ? { ...(account ? { scriptName: 'target.name' as const } : {}), from: 'request.window.from' as const, to: 'request.window.to' as const } : {}) },
    },
    permissions: { auth: 'account-token', candidates: [account ? { group: 'Account Analytics Read', scope: 'account' } : { group: 'Analytics Read', scope: 'zone' }], evidence: PERMISSIONS_PAGE },
    scope: { boundary: account ? 'account' : 'zone', targets: [account ? 'worker' : 'zone'] }, effect: 'read', ...(rows ? { windowHours: 24 } : {}), ...(SECURITY.has(family) ? { atLeast: S } : {}),
    data: object({ seen: REF }), projection: { collection: null, fields: [{ from: '/viewer', to: 'seen', transform: 'ref' }], supplied: [] }, paging: null,
    budget: { rateClass: 'graphql-read', deadlineMs: 20_000, calls: 3, responseBytes: 1_048_576 }, feature: { state: 'offline', reason: null }, source: PERMISSIONS_PAGE,
    examples: pair(request(account ? 'worker' : 'zone', rows ? { window: WINDOW } : {}), { seen: request('seen')['target'] as string }),
  });
}
export const READS = Object.freeze(Object.fromEntries(FAMILIES.map((f) => [f, { limits: stored(f, 'limits'), minute: stored(f, 'minute'), hour: stored(f, 'hour') }])) as Record<Family, Readonly<Record<Kind, OperationSpec>>>);

export const QUEUE_NOW = internalRead({
  tool: 'metrics.read-queue', description: 'Read how full one assigned queue is now.', path: '/accounts/{account_id}/queues/{queue_id}/metrics', params: { account_id: 'account.id', queue_id: 'target.id' },
  permissions: { auth: 'account-token', candidates: ['Queues Metadata Read', 'Queues Read'].map((group) => ({ group, scope: 'account' as const })), evidence: OPENAPI },
  scope: { boundary: 'account', targets: ['queue'] }, codec: 'single', one: true, stableId: '/backlog_count', rateClass: 'queues-read',
});

/** Documented invocation statuses. A new one counts as `other`. */
export const OUTCOMES = ['success', 'client-disconnected', 'script-threw-exception', 'exceeded-resources', 'internal-error', 'other'] as const;
export const STATUS_CLASSES = ['1xx', '2xx', '3xx', '4xx', '5xx', 'no-response'] as const;
export const ACTIONS = ['block', 'challenge', 'js-challenge', 'managed-challenge', 'log', 'skip', 'allow', 'other'] as const;
export const UNITS = ['requests', 'errors', 'errors-per-request', 'cpu-time-unconfirmed', 'events', 'messages'] as const;
export type Unit = (typeof UNITS)[number];

const count = int(0, Number.MAX_SAFE_INTEGER);
const amount = { type: 'number', minimum: 0, maximum: Number.MAX_SAFE_INTEGER } as const;
const ratio = { numerator: count, denominator: count, value: { type: 'number', minimum: 0, maximum: 1 } } as const;
const by = (names: readonly string[]) => ({ value: count, groups: list(object({ name: oneOf(...names), value: count }), names.length) });
/** A higher sample interval is not believed. */
export const MAX_INTERVAL = 1_000_000;
const interval = { sampleInterval: { type: 'number', minimum: 1, maximum: MAX_INTERVAL } } as const;

interface Series { readonly target: ResourceKind; readonly unit: Unit; readonly family: Family | null; readonly description: string; readonly fields: Readonly<Record<string, Schema>>; readonly total: readonly string[]; readonly example: JsonObject }
export const SERIES = {
  requests: { target: 'worker', unit: 'requests', family: 'worker-requests', description: 'Requests to one Worker.', fields: { value: count }, total: ['value'], example: { value: 12 } },
  errors: { target: 'worker', unit: 'errors', family: 'worker-requests', description: 'Failed requests to one Worker.', fields: { value: count }, total: ['value'], example: { value: 3 } },
  'error-rate': { target: 'worker', unit: 'errors-per-request', family: 'worker-requests', description: 'Share of requests to one Worker that failed, with both counts.', fields: ratio, total: Object.keys(ratio), example: { numerator: 3, denominator: 12, value: 0.25 } },
  cpu: { target: 'worker', unit: 'cpu-time-unconfirmed', family: 'worker-cpu', description: 'CPU time of one Worker, median and 99th percentile. The provider does not state the unit.', fields: { p50: amount, p99: amount, requests: count }, total: [], example: { p50: 206, p99: 261.5, requests: 12 } },
  outcomes: { target: 'worker', unit: 'requests', family: 'worker-outcomes', description: 'How the requests to one Worker ended.', fields: by(OUTCOMES), total: ['value', 'groups'], example: { value: 12, groups: [{ name: 'success', value: 12 }] } },
  'http-status': { target: 'zone', unit: 'requests', family: 'http-status', description: 'Requests by visitors to one zone, by class of HTTP status.', fields: { ...by(STATUS_CLASSES), ...interval }, total: ['value', 'groups'], example: { value: 12, groups: [{ name: '2xx', value: 12 }], sampleInterval: 1 } },
  'security-events': { target: 'zone', unit: 'events', family: 'security-actions', description: 'Security events of one zone by action. Counts only, never single events.', fields: { ...by(ACTIONS), ...interval }, total: ['value', 'groups'], example: { value: 2, groups: [{ name: 'block', value: 2 }], sampleInterval: 1 } },
  'queue-backlog': {
    target: 'queue', unit: 'messages', family: null, description: 'How full one queue is now, with earlier looks of this session. Values are approximate.', fields: { value: count, bytes: count, oldestAgeSeconds: count }, total: [], example: { value: 5, bytes: 1024, oldestAgeSeconds: 30 },
  },
} as const satisfies Readonly<Record<string, Series>>;
export type SeriesName = keyof typeof SERIES;
export const SERIES_NAMES = Object.keys(SERIES) as readonly SeriesName[];

/** Steps in one answer. */
export const MAX_POINTS = 300;
const STATES = object(Object.fromEntries(POINT_STATES.map((s) => [s, int(0, MAX_POINTS)])));

function query(name: SeriesName): OperationSpec {
  const s: Series = SERIES[name];
  const reads = s.family === null ? [QUEUE_NOW] : [READS[s.family].limits, READS[s.family].minute, READS[s.family].hour];
  const history = s.family !== null;
  const dataset = s.family === null ? 'queue-metrics' : SOURCES[s.family].dataset;
  const queries = s.family === null ? ['queue-now'] : [DOCUMENTS[s.family].minute.id, DOCUMENTS[s.family].hour.id];
  const beside = {
    unit: oneOf(s.unit), sampling: object({ method: oneOf('adaptive', 'none'), state: oneOf('exact', 'estimated', 'approximate', 'unknown'), interval: interval.sampleInterval }, ['interval']), completeness: oneOf('complete', 'partial'), states: STATES,
    lagSeconds: count, source: object({ dataset: { const: dataset }, queryId: oneOf(...queries) }), ...(history ? { resolution: oneOf(...Object.keys(RESOLUTIONS)), retainedFrom: UTC } : {}),
    ...(s.total.length ? { total: object(Object.fromEntries(s.total.map((k) => [k, s.fields[k]!])), s.total.includes('numerator') ? ['value'] : []), totalOf: oneOf('every-step', 'some-steps') } : {}),
  } as Readonly<Record<string, Schema>>;
  const item = object({ at: UTC, state: oneOf(...POINT_STATES), ...s.fields }, Object.keys(s.fields));
  const example = {
    items: [{ at: WINDOW.from, state: 'measured', ...s.example }], unit: s.unit, sampling: { method: history ? 'adaptive' : 'none', state: history ? 'unknown' : 'approximate' }, completeness: 'complete',
    states: Object.fromEntries(POINT_STATES.map((x) => [x, x === 'measured' ? 1 : 0])), source: { dataset, queryId: queries.at(-1)! }, ...(history ? { resolution: 'hour' } : {}),
  };
  return operation({
    ...composed(reads), tool: 'metrics.query', discriminator: 'series', variant: name, description: s.description, data: object({ items: list(item, 100), ...beside }, ['lagSeconds', 'retainedFrom', 'total', 'totalOf'].filter((k) => k in beside)),
    ...(history ? { windowHours: 24, input: { properties: { resolution: oneOf(...Object.keys(RESOLUTIONS)) } } } : {}), scope: { boundary: 'project', targets: [s.target] }, source: PERMISSIONS_PAGE, budget: { ...localBudget, rateClass: 'local-metrics' },
    feature: { state: 'offline', reason: null }, projection: { collection: null, fields: [], supplied: Object.keys(item['properties'] as object), beside: Object.keys(beside) }, paging: { codec: 'single', maxPages: 1, pageSize: 100, stableId: '/at' },
    examples: pair(request(s.target, { series: name, ...(history ? { window: WINDOW, resolution: 'hour' } : {}) }), example as unknown as JsonObject),
  });
}

export const METRICS_FRAGMENT: Fragment = {
  schema: FRAGMENT_SCHEMA, domain: 'metrics', issue: 91, seed: false, extends: [],
  operations: [...FAMILIES.flatMap((f) => [READS[f].limits, READS[f].minute, READS[f].hour]), QUEUE_NOW, ...SERIES_NAMES.map(query)],
};
export const METRICS_OPS: readonly string[] = METRICS_FRAGMENT.operations.map(operationId);
