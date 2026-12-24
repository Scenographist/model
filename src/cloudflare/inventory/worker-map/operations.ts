// worker.inspect (#86) as catalogue operations, one per view.
import type { JsonObject, Schema } from '../../../core/json-schema.ts';
import {
  CODE, DIGEST, type Fragment, FRAGMENT_SCHEMA, int, list, object, oneOf, operation, type OperationDraft, operationId, type OperationSpec, pair, REF, request, RESOURCE, text, UTC,
} from '../../architecture/catalog/index.ts';
import { ITEM, listOperations, OPENAPI, readGroups, WORKER_LIST } from '../graph/index.ts';

const base = RESOURCE['properties'] as Record<string, Schema>;
const COMMIT = text('^[0-9a-f]{40}$', 40);
/** Binding names are JavaScript identifiers. */
export const BINDING_NAME = text('^[A-Za-z_$][A-Za-z0-9_$]*$', 63);
const TYPE = text('^[a-z][a-z0-9_]*$', 40);
const PERCENT = { type: 'number', minimum: 0, maximum: 100 } as const;
const FINDING = object({ code: CODE, binding: BINDING_NAME }, ['binding']);
const bool = { type: 'boolean' } as const;

const child = (properties: Readonly<Record<string, Schema>>, optional: readonly string[] = []): Schema => object({ ...base, ...properties }, ['revision', ...optional]);
const exampleItem = (kind: string, more: JsonObject): JsonObject =>
  ({ ref: request(kind)['target'], kind, nameAlias: `stage-api.${kind}`, environment: 'preview', observedAt: '2026-01-01T00:00:00.000Z', source: 'fixture', relations: [], ...more }) as JsonObject;

const shared = { discriminator: 'view', tool: 'worker.inspect', effect: 'read', feature: { state: 'offline', reason: null }, source: OPENAPI } as const;
const onWorker = { scope: { boundary: 'account', targets: ['worker'] } } as const;
const script = { account_id: 'account.id', script_name: 'target.name' } as const;
/** Settings, versions and deployments. Metadata Read-Only does not reach the source. */
const metadata = readGroups('account', ['Workers Metadata Read-Only', 'Workers Scripts Read']);

const internal = (tool: string, description: string, draft: Pick<OperationDraft, 'provider' | 'permissions' | 'scope' | 'paging'> & { stable: string; collection: string; rateClass: string }): OperationSpec => {
  const { stable, collection, rateClass, ...rest } = draft;
  return operation({
    ...rest, tool, variant: 'default', discriminator: null, exposure: 'internal', description, data: object({ items: list(object({ seen: REF }), 100) }), effect: 'read',
    projection: { collection, fields: [{ from: stable, to: 'seen', transform: 'ref' }], supplied: [] }, feature: shared.feature, source: OPENAPI,
    budget: { rateClass, deadlineMs: 15_000, calls: (rest.paging?.maxPages ?? 1) * 3, responseBytes: 1_048_576 },
    examples: pair(request('worker'), { items: [{ seen: request('seen')['target'] as string }] }),
  });
};
const once = (stableId: string) => ({ codec: 'single', maxPages: 1, pageSize: 100, stableId }) as const;
const pages = (stableId: string) => ({ codec: 'page', maxPages: 10, pageSize: 100, stableId }) as const;

export const SCHEDULES = internal('worker.schedules', 'Read the cron triggers of one Worker.', {
  provider: { kind: 'rest', method: 'GET', path: '/accounts/{account_id}/workers/scripts/{script_name}/schedules', params: script, query: {} }, permissions: metadata, ...onWorker,
  paging: once('/cron'), stable: '/cron', collection: '/schedules', rateClass: 'workers-read',
});
/** A binding names a queue, and the assignment holds its id. Only the provider can say which is which. */
export const QUEUE_NAMES = internal('worker.queue-names', 'Match queue names with the ids of assigned queues.', {
  provider: { kind: 'rest', method: 'GET', path: '/accounts/{account_id}/queues', params: { account_id: 'account.id' }, query: {} }, permissions: readGroups('account', ['Queues Metadata Read', 'Queues Read']),
  ...onWorker, paging: pages('/queue_id'), stable: '/queue_id', collection: '', rateClass: 'queues-read',
});
export const ROUTES = internal('worker.routes', 'Read the routes of one assigned zone.', {
  provider: { kind: 'rest', method: 'GET', path: '/zones/{zone_id}/workers/routes', params: { zone_id: 'zone.id' }, query: {} }, permissions: readGroups('zone', ['Workers Routes Read']),
  scope: { boundary: 'zone', targets: ['worker'] }, paging: once('/id'), stable: '/id', collection: '', rateClass: 'zones-read',
});
export const PAGES_PROJECT = internal('worker.pages-project', 'Read the service bindings and the live deployment of one Pages project.', {
  provider: { kind: 'rest', method: 'GET', path: '/accounts/{account_id}/pages/projects/{project_name}', params: { account_id: 'account.id', project_name: 'target.name' }, query: {} },
  permissions: readGroups('account', ['Pages Metadata Read', 'Pages Read']), scope: { boundary: 'account', targets: ['pages-project'] }, paging: once('/name'), stable: '/name', collection: '', rateClass: 'pages-read',
});

export const SETTINGS = operation({
  ...shared, ...onWorker, variant: 'settings', description: 'Compare the bindings, compatibility date and cron triggers of one Worker with the product configuration.',
  data: object({
    resource: ITEM, crons: list(text('^[0-9A-Za-z*/,# -]+$', 64), 20), cronState: oneOf('matched', 'drifted', 'undeclared', 'unknown'),
    bindings: list(object({
      name: BINDING_NAME, type: TYPE, state: oneOf('matched', 'drifted', 'undeclared', 'absent', 'unknown'), target: REF, targetState: oneOf('assigned', 'not-assigned', 'none', 'unknown'),
    }, ['target']), 200),
    /** Variables and secrets that the configuration does not name, by type. Neither names nor values are shown. */
    others: list(object({ type: TYPE, count: int(1, 1_000) }), 40), findings: list(FINDING, 100),
  }),
  projection: { collection: null, fields: [{ from: '/bindings', to: 'bindings', transform: 'code' }], supplied: ['resource', 'crons', 'cronState', 'others', 'findings'] },
  provider: { kind: 'rest', method: 'GET', path: '/accounts/{account_id}/workers/scripts/{script_name}/settings', params: script, query: {} }, permissions: metadata, paging: null,
  budget: { rateClass: 'workers-read', deadlineMs: 15_000, calls: 3, responseBytes: 1_048_576 }, uses: [operationId(SCHEDULES), operationId(QUEUE_NAMES)],
  examples: pair(request('worker', { view: 'settings' }), {
    resource: exampleItem('worker', { state: 'matched', freshness: 'current', drift: [], reasons: [] }), crons: ['17 * * * *'], cronState: 'matched',
    bindings: [{ name: 'DB', type: 'd1', state: 'matched', target: request('d1')['target'] as string, targetState: 'assigned' }], others: [{ type: 'secret_text', count: 2 }], findings: [{ code: 'not-inherited', binding: 'AI' }],
  }),
});

interface View { readonly view: string; readonly description: string; readonly item: Schema; readonly from: string; readonly collection: string; readonly example: JsonObject }
const listing = ({ view, description, item, from, collection, example }: View, draft: Pick<OperationDraft, 'provider' | 'permissions' | 'paging' | 'scope' | 'budget'> & { uses?: readonly string[] }): OperationSpec => operation({
  ...shared, ...draft, variant: view, description, data: object({ items: list(item, 100) }), examples: pair(request('worker', { view }), { items: [example] }),
  projection: { collection, fields: [{ from, to: 'ref', transform: 'ref' }], supplied: Object.keys(item['properties'] as object).filter((k) => k !== 'ref') },
});
const budget = (rateClass: string) => ({ rateClass, deadlineMs: 15_000, calls: 30, responseBytes: 1_048_576 });

export const VERSIONS = listing({
  view: 'versions', description: 'List the uploaded versions of one Worker.', from: '/id', collection: '/items',
  item: child({ number: int(0, 1_000_000_000), createdAt: UTC, origin: CODE }, ['number', 'createdAt', 'origin']), example: exampleItem('worker-version', { number: 7, createdAt: '2026-01-01T00:00:00.000Z', origin: 'wrangler' }),
}, {
  ...onWorker, provider: { kind: 'rest', method: 'GET', path: '/accounts/{account_id}/workers/scripts/{script_name}/versions', params: script, query: {} }, permissions: metadata, paging: pages('/id'), budget: budget('workers-read'),
});
export const DEPLOYMENTS = listing({
  view: 'deployments', description: 'List the deployments of one Worker, with the traffic share of every version.', from: '/id', collection: '/deployments',
  item: child({ createdAt: UTC, active: oneOf('yes', 'no', 'unknown'), traffic: list(object({ version: REF, percentage: PERCENT }), 20) }, ['createdAt']),
  example: exampleItem('worker-deployment', { createdAt: '2026-01-01T00:00:00.000Z', active: 'yes', traffic: [{ version: request('version-a')['target'] as string, percentage: 90 }, { version: request('version-b')['target'] as string, percentage: 10 }] }),
}, {
  ...onWorker, provider: { kind: 'rest', method: 'GET', path: '/accounts/{account_id}/workers/scripts/{script_name}/deployments', params: script, query: {} }, permissions: metadata, paging: pages('/id'), budget: budget('workers-read'),
});
export const BUILDS = listing({
  view: 'builds', description: 'List the Workers Builds runs of one Worker. A build does not show that anything was deployed.', from: '/build_uuid', collection: '',
  item: child({ createdAt: UTC, status: CODE, outcome: CODE, commit: COMMIT }, ['createdAt', 'outcome', 'commit']), example: exampleItem('worker-build', { createdAt: '2026-01-01T00:00:00.000Z', status: 'stopped', outcome: 'success', commit: 'a'.repeat(40) }),
}, {
  ...onWorker, provider: { kind: 'rest', method: 'GET', path: '/accounts/{account_id}/builds/workers/{external_script_id}/builds', params: { account_id: 'account.id', external_script_id: 'target.id' }, query: {} },
  permissions: readGroups('account', ['Workers CI Read', 'Workers Metadata Read-Only']), paging: pages('/build_uuid'), budget: budget('builds-read'), uses: [operationId(WORKER_LIST)],
});
export const ROUTING = listing({
  view: 'routes', description: 'List the custom domains and the routes of one Worker in assigned zones.', from: '/id', collection: '',
  item: child({ zone: REF, path: text('^/[A-Za-z0-9*._/-]*$', 128), wildcardHost: bool, enabled: bool }, ['path', 'enabled']), example: exampleItem('route', { zone: request('zone')['target'] as string, path: '/api/*', wildcardHost: false }),
}, {
  ...onWorker, provider: { kind: 'rest', method: 'GET', path: '/accounts/{account_id}/workers/domains', params: { account_id: 'account.id' }, query: { service: { from: 'target.name' } } },
  permissions: readGroups('account', ['Workers Metadata Read-Only', 'Workers Scripts Read']), paging: pages('/id'), budget: budget('workers-read'), uses: [operationId(ROUTES)],
});
export const PAGES = listing({
  view: 'pages', description: 'List the deployments of one Pages project for this environment.', from: '/id', collection: '',
  item: child({ createdAt: UTC, stage: CODE, status: CODE, skipped: bool, commit: COMMIT }, ['createdAt', 'stage', 'status', 'commit']),
  example: exampleItem('pages-deployment', { createdAt: '2026-01-01T00:00:00.000Z', stage: 'deploy', status: 'success', skipped: false, commit: 'a'.repeat(40) }),
}, {
  scope: { boundary: 'account', targets: ['pages-project'] },
  provider: { kind: 'rest', method: 'GET', path: '/accounts/{account_id}/pages/projects/{project_name}/deployments', params: { account_id: 'account.id', project_name: 'target.name' }, query: {} },
  permissions: readGroups('account', ['Pages Metadata Read', 'Pages Read']), paging: pages('/id'), budget: budget('pages-read'),
});

const PAIR_STATE = oneOf('compatible', 'incompatible', 'unknown');
export const RELEASE = operation({
  ...shared, variant: 'release', description: 'Say whether the live frontend and every live API version of one Worker belong together.', scope: { boundary: 'account', targets: ['worker'] },
  data: object({
    state: PAIR_STATE, reasons: list(CODE, 20), frontend: REF, frontendCommit: COMMIT,
    pairs: list(object({ version: REF, percentage: PERCENT, state: PAIR_STATE, reason: CODE, commit: COMMIT }, ['commit']), 20),
  }, ['frontend', 'frontendCommit']),
  projection: { collection: null, fields: [], supplied: ['state', 'reasons', 'frontend', 'frontendCommit', 'pairs'] }, provider: { kind: 'local' }, permissions: { auth: 'none', candidates: [], evidence: null }, paging: null,
  budget: { rateClass: 'local-graph', deadlineMs: 15_000, calls: 0, responseBytes: 262_144 }, errors: ['DENIED', 'INVALID', 'PARTIAL', 'PROVIDER', 'STALE', 'THROTTLED', 'TIMEOUT', 'UNAVAILABLE'],
  uses: [operationId(PAGES_PROJECT), operationId(PAGES), operationId(DEPLOYMENTS), operationId(BUILDS), operationId(WORKER_LIST)],
  examples: pair(request('worker', { view: 'release' }), {
    state: 'unknown', reasons: ['attribution-unknown', 'mixed-traffic'], frontend: request('frontend')['target'] as string,
    pairs: [
      { version: request('version-a')['target'] as string, percentage: 90, state: 'compatible', reason: 'contracts-match' },
      { version: request('version-b')['target'] as string, percentage: 10, state: 'unknown', reason: 'attribution-unknown' },
    ],
  }),
});

export const SOURCE = operation({
  ...shared, ...onWorker, variant: 'sourceDigest', description: 'Give a digest of the deployed source of one Worker, and compare it with a trusted artifact. Never shows the source.',
  // Read-only names, and still sensitive: these groups can read the code itself.
  atLeast: { development: 'S', preview: 'S', production: 'S' },
  data: object({
    digest: DIGEST, bytes: int(0, 1_048_576), modules: list(object({ kind: CODE, count: int(1, 1_000), bytes: int(0, 1_048_576) }), 12), comparison: oneOf('match', 'differs', 'no-reference'), commit: COMMIT,
  }, ['commit']),
  projection: { collection: null, fields: [{ from: '', to: 'digest', transform: 'digest' }], supplied: ['bytes', 'modules', 'comparison', 'commit'] },
  provider: { kind: 'rest', method: 'GET', path: '/accounts/{account_id}/workers/scripts/{script_name}/content/v2', params: script, query: {} },
  permissions: readGroups('account', ['Workers Content Read-Only', 'Workers Scripts Read']), paging: null, budget: { rateClass: 'workers-content', deadlineMs: 20_000, calls: 3, responseBytes: 1_048_576 },
  examples: pair(request('worker', { view: 'sourceDigest' }), { digest: 'c'.repeat(64), bytes: 2048, modules: [{ kind: 'esm', count: 1, bytes: 2048 }], comparison: 'no-reference' }),
});

export const [PAGES_LIST, PAGES_SEARCH] = listOperations({
  kind: 'pages-project', plural: 'Pages projects', path: '/accounts/{account_id}/pages/projects', permissions: readGroups('account', ['Pages Metadata Read', 'Pages Read']), rateClass: 'pages-read', codec: 'page', stableId: '/name',
});

export const WORKER_FRAGMENT: Fragment = {
  schema: FRAGMENT_SCHEMA, domain: 'worker', issue: 86, seed: false, extends: ['inventory.list', 'inventory.search'],
  operations: [SCHEDULES, QUEUE_NAMES, ROUTES, PAGES_PROJECT, SETTINGS, VERSIONS, DEPLOYMENTS, BUILDS, ROUTING, PAGES, RELEASE, SOURCE, PAGES_LIST, PAGES_SEARCH],
};
