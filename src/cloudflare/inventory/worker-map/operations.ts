// worker.inspect (#86) as catalogue operations, one per view.
import type { JsonObject, Schema } from '../../../core/json-schema.ts';
import {
  CODE, DIGEST, type Fragment, FRAGMENT_SCHEMA, int, list, object, oneOf, operation, type OperationDraft, type OperationSpec, pair, REF, request, RESOURCE, text, UTC,
} from '../../architecture/catalog/index.ts';
import { composed, internalRead, ITEM, listOperations, localBudget, OPENAPI, readGroups, WORKERS } from '../graph/index.ts';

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

const once = { codec: 'single', rateClass: 'workers-read', permissions: metadata } as const;
export const SETTINGS_READ = internalRead({
  ...once, ...onWorker, tool: 'worker.read-settings', description: 'Read the bindings and the compatibility date of one Worker.', path: '/accounts/{account_id}/workers/scripts/{script_name}/settings', params: script,
  collection: '/bindings', stableId: '/name',
});
export const SCHEDULES = internalRead({
  ...once, ...onWorker, tool: 'worker.read-schedules', description: 'Read the cron triggers of one Worker.', path: '/accounts/{account_id}/workers/scripts/{script_name}/schedules', params: script, collection: '/schedules', stableId: '/cron',
});
/** Whether the Worker answers under the account's workers.dev name. Such an address is outside every assigned zone. */
export const SUBDOMAIN = internalRead({
  ...once, ...onWorker, tool: 'worker.read-subdomain', description: 'Read whether one Worker has public workers.dev and version addresses.', path: '/accounts/{account_id}/workers/scripts/{script_name}/subdomain', params: script, one: true, stableId: '/enabled',
});
/** A binding names a queue, and the assignment holds its id. Only the provider can say which is which. */
export const QUEUE_NAMES = internalRead({
  ...onWorker, tool: 'worker.read-queue-names', description: 'Match queue names with the ids of assigned queues.', path: '/accounts/{account_id}/queues', params: { account_id: 'account.id' },
  permissions: readGroups('account', ['Queues Metadata Read', 'Queues Read']), codec: 'page', stableId: '/queue_id', rateClass: 'queues-read',
});
export const BUILDS_READ = internalRead({
  ...onWorker, tool: 'worker.read-builds', description: 'Read the Workers Builds runs of one Worker.', path: '/accounts/{account_id}/builds/workers/{external_script_id}/builds', params: { account_id: 'account.id', external_script_id: 'target.id' },
  permissions: readGroups('account', ['Workers CI Read', 'Workers Metadata Read-Only']), codec: 'page', stableId: '/build_uuid', rateClass: 'builds-read',
});
/** Which build made one version. The answer is a map by version, and only its reader looks inside. */
export const VERSION_BUILDS = internalRead({
  ...onWorker, tool: 'worker.read-version-builds', description: 'Read which Workers Builds run made one version.', path: '/accounts/{account_id}/builds/builds', params: { account_id: 'account.id' },
  query: { version_ids: { from: 'target.id' } }, permissions: readGroups('account', ['Workers CI Read', 'Workers Metadata Read-Only']), codec: 'single', one: true, stableId: '/builds', rateClass: 'builds-read',
});
export const DOMAINS = internalRead({
  ...onWorker, tool: 'worker.read-domains', description: 'Read the custom domains of one Worker.', path: '/accounts/{account_id}/workers/domains', params: { account_id: 'account.id' }, query: { service: { from: 'target.name' } },
  // It pages in the answer only: no page can be asked for.
  permissions: metadata, codec: 'single', stableId: '/id', rateClass: 'workers-read',
});
export const ROUTES = internalRead({
  tool: 'worker.read-routes', description: 'Read the routes of one assigned zone.', path: '/zones/{zone_id}/workers/routes', params: { zone_id: 'zone.id' }, scope: { boundary: 'zone', targets: ['worker', 'zone'] },
  permissions: readGroups('zone', ['Workers Routes Read']), codec: 'single', stableId: '/id', rateClass: 'zones-read',
});
export const PAGES_PROJECT = internalRead({
  tool: 'worker.read-pages-project', description: 'Read the service bindings and the live deployment of one Pages project.', path: '/accounts/{account_id}/pages/projects/{project_name}',
  params: { account_id: 'account.id', project_name: 'target.name' }, scope: { boundary: 'account', targets: ['pages-project'] }, permissions: readGroups('account', ['Pages Metadata Read', 'Pages Read']),
  codec: 'single', one: true, stableId: '/name', rateClass: 'pages-read',
});
const paged = { ...onWorker, params: script, permissions: metadata, codec: 'page', stableId: '/id', rateClass: 'workers-read' } as const;
export const VERSIONS_READ = internalRead({
  ...paged, tool: 'worker.read-versions', description: 'Read the uploaded versions of one Worker.', path: '/accounts/{account_id}/workers/scripts/{script_name}/versions', collection: '/items',
});
export const DEPLOYMENTS_READ = internalRead({
  ...paged, tool: 'worker.read-deployments', description: 'Read the deployments of one Worker.', path: '/accounts/{account_id}/workers/scripts/{script_name}/deployments', collection: '/deployments',
});
export const PAGES_READ = internalRead({
  tool: 'worker.read-pages-deployments', description: 'Read the deployments of one Pages project.', path: '/accounts/{account_id}/pages/projects/{project_name}/deployments',
  params: { account_id: 'account.id', project_name: 'target.name' }, scope: { boundary: 'account', targets: ['pages-project'] }, permissions: readGroups('account', ['Pages Metadata Read', 'Pages Read']),
  codec: 'page', pageSize: 25, stableId: '/id', rateClass: 'pages-read',
});
/** The answer is content and not JSON. Only its reader sees it, and gives a digest and sizes. */
export const SOURCE_READ = internalRead({
  ...onWorker, tool: 'worker.read-source', description: 'Read the deployed source of one Worker, to digest it.', path: '/accounts/{account_id}/workers/scripts/{script_name}/content/v2', params: script,
  // Read-only names, and still sensitive: these groups can read the code itself.
  permissions: readGroups('account', ['Workers Content Read-Only', 'Workers Scripts Read']), atLeast: { development: 'S', preview: 'S', production: 'S' },
  codec: 'single', one: true, stableId: '/contentType', rateClass: 'workers-content',
});

export const SETTINGS = operation({
  ...shared, ...composed([SETTINGS_READ, SCHEDULES, QUEUE_NAMES]), ...onWorker, variant: 'settings', description: 'Compare the bindings, compatibility date and cron triggers of one Worker with the product configuration.',
  data: object({
    resource: ITEM, crons: list(text('^[0-9A-Za-z*/,# -]+$', 64), 20), cronState: oneOf('matched', 'drifted', 'undeclared', 'unknown'),
    bindings: list(object({
      name: BINDING_NAME, type: TYPE, state: oneOf('matched', 'drifted', 'undeclared', 'absent', 'unknown'), target: REF, targetState: oneOf('assigned', 'not-assigned', 'none', 'unknown'),
    }, ['target']), 200),
    /** Variables and secrets that the configuration does not name, by type. Neither names nor values are shown. */
    others: list(object({ type: TYPE, count: int(1, 1_000) }), 40), findings: list(FINDING, 100),
  }),
  projection: { collection: null, fields: [], supplied: ['resource', 'bindings', 'crons', 'cronState', 'others', 'findings'] }, paging: null, budget: localBudget,
  examples: pair(request('worker', { view: 'settings' }), {
    resource: exampleItem('worker', { state: 'matched', freshness: 'current', drift: [], reasons: [] }), crons: ['17 * * * *'], cronState: 'matched',
    bindings: [{ name: 'DB', type: 'd1', state: 'matched', target: request('d1')['target'] as string, targetState: 'assigned' }], others: [{ type: 'secret_text', count: 2 }], findings: [{ code: 'not-inherited', binding: 'AI' }],
  }),
});

const SWITCH = object({ live: oneOf('on', 'off', 'unknown'), declared: oneOf('on', 'off', 'not-stated'), state: oneOf('matched', 'drifted', 'undeclared', 'unknown') });
export const EXPOSURE = operation({
  ...shared, ...composed([SUBDOMAIN]), ...onWorker, variant: 'exposure', description: 'Say whether one Worker is public on workers.dev and on addresses of single versions, and whether the configuration says so. Does not call them.',
  data: object({ target: REF, workersDev: SWITCH, previewUrls: SWITCH }), projection: { collection: null, fields: [], supplied: ['target', 'workersDev', 'previewUrls'] }, paging: null, budget: localBudget,
  examples: pair(request('worker', { view: 'exposure' }), {
    target: request('worker')['target'] as string, workersDev: { live: 'on', declared: 'off', state: 'drifted' }, previewUrls: { live: 'off', declared: 'off', state: 'matched' },
  }),
});

interface View { readonly view: string; readonly description: string; readonly item: Schema; readonly example: JsonObject }
/** A list put together from internal reads. */
const listing = ({ view, description, item, example }: View, from: readonly OperationSpec[], scope: OperationDraft['scope'] = onWorker.scope): OperationSpec => operation({
  ...shared, ...composed(from), scope, variant: view, description, data: object({ items: list(item, 100) }), examples: pair(request('worker', { view }), { items: [example] }),
  projection: { collection: null, fields: [], supplied: Object.keys(item['properties'] as object) }, paging: { codec: 'single', maxPages: 1, pageSize: 100, stableId: '/ref' }, budget: localBudget,
});

export const VERSIONS = listing({
  view: 'versions', description: 'List the uploaded versions of one Worker.',
  item: child({ number: int(0, 1_000_000_000), createdAt: UTC, origin: CODE }, ['number', 'createdAt', 'origin']), example: exampleItem('worker-version', { number: 7, createdAt: '2026-01-01T00:00:00.000Z', origin: 'wrangler' }),
}, [VERSIONS_READ]);
export const DEPLOYMENTS = listing({
  view: 'deployments', description: 'List the deployments of one Worker, with the traffic share of every version.',
  item: child({ createdAt: UTC, active: oneOf('yes', 'no', 'unknown'), traffic: list(object({ version: REF, percentage: PERCENT }), 20) }, ['createdAt']),
  example: exampleItem('worker-deployment', { createdAt: '2026-01-01T00:00:00.000Z', active: 'yes', traffic: [{ version: request('version-a')['target'] as string, percentage: 90 }, { version: request('version-b')['target'] as string, percentage: 10 }] }),
}, [DEPLOYMENTS_READ]);
export const BUILDS = listing({
  view: 'builds', description: 'List the Workers Builds runs of one Worker. A build does not show that anything was deployed.',
  item: child({ createdAt: UTC, status: CODE, outcome: CODE, commit: COMMIT }, ['createdAt', 'outcome', 'commit']), example: exampleItem('worker-build', { createdAt: '2026-01-01T00:00:00.000Z', status: 'stopped', outcome: 'success', commit: 'a'.repeat(40) }),
}, [WORKERS.read, BUILDS_READ]);
export const ROUTING = listing({
  view: 'routes', description: 'List the custom domains and the routes of one Worker in assigned zones.',
  item: child({ zoneRef: REF, path: text('^/[A-Za-z0-9*._/-]*$', 128), wildcardHost: bool, enabled: bool }, ['path', 'enabled']), example: exampleItem('route', { zoneRef: request('zone')['target'] as string, path: '/api/*', wildcardHost: false }),
}, [DOMAINS, ROUTES]);
export const PAGES = listing({
  view: 'pages', description: 'List the deployments of one Pages project for this environment.',
  item: child({ createdAt: UTC, stage: CODE, status: CODE, skipped: bool, commit: COMMIT }, ['createdAt', 'stage', 'status', 'commit']),
  example: exampleItem('pages-deployment', { createdAt: '2026-01-01T00:00:00.000Z', stage: 'deploy', status: 'success', skipped: false, commit: 'a'.repeat(40) }),
}, [PAGES_READ], PAGES_READ.scope);

const PAIR_STATE = oneOf('compatible', 'incompatible', 'unknown');
export const RELEASE = operation({
  ...shared, ...composed([PAGES_PROJECT, PAGES_READ, DEPLOYMENTS_READ, WORKERS.read, BUILDS_READ, VERSION_BUILDS]), variant: 'release', description: 'Say whether the live frontend and every live API version of one Worker belong together.', scope: { boundary: 'account', targets: ['worker'] },
  data: object({
    state: PAIR_STATE, reasons: list(CODE, 20), frontend: REF, frontendCommit: COMMIT,
    pairs: list(object({ version: REF, percentage: PERCENT, state: PAIR_STATE, reason: CODE, commit: COMMIT, build: REF, buildCommit: COMMIT }, ['commit', 'build', 'buildCommit']), 20),
  }, ['frontend', 'frontendCommit']),
  projection: { collection: null, fields: [], supplied: ['state', 'reasons', 'frontend', 'frontendCommit', 'pairs'] }, paging: null, budget: localBudget,
  examples: pair(request('worker', { view: 'release' }), {
    state: 'unknown', reasons: ['attribution-unknown', 'mixed-traffic'], frontend: request('frontend')['target'] as string,
    pairs: [
      { version: request('version-a')['target'] as string, percentage: 90, state: 'compatible', reason: 'contracts-match', build: request('build')['target'] as string, buildCommit: 'a'.repeat(40) },
      { version: request('version-b')['target'] as string, percentage: 10, state: 'unknown', reason: 'attribution-unknown' },
    ],
  }),
});

export const SOURCE = operation({
  ...shared, ...composed([SOURCE_READ]), ...onWorker, variant: 'sourceDigest', description: 'Give a digest of the deployed source of one Worker, and compare it with a trusted artifact. Never shows the source.',
  data: object({
    digest: DIGEST, bytes: int(0, 1_048_576), modules: list(object({ kind: CODE, count: int(1, 1_000), bytes: int(0, 1_048_576) }), 12), comparison: oneOf('match', 'differs', 'no-reference'), commit: COMMIT,
  }, ['commit']),
  projection: { collection: null, fields: [], supplied: ['digest', 'bytes', 'modules', 'comparison', 'commit'] }, paging: null, budget: localBudget,
  examples: pair(request('worker', { view: 'sourceDigest' }), { digest: 'c'.repeat(64), bytes: 2048, modules: [{ kind: 'esm', count: 1, bytes: 2048 }], comparison: 'no-reference' }),
});

export const PAGES_PROJECTS = listOperations({
  kind: 'pages-project', plural: 'Pages projects', path: '/accounts/{account_id}/pages/projects', permissions: readGroups('account', ['Pages Metadata Read', 'Pages Read']), rateClass: 'pages-read', codec: 'page', pageSize: 10, stableId: '/name',
});

export const WORKER_FRAGMENT: Fragment = {
  schema: FRAGMENT_SCHEMA, domain: 'worker', issue: 86, seed: false, extends: ['inventory.list', 'inventory.search'],
  operations: [SETTINGS_READ, SCHEDULES, SUBDOMAIN, QUEUE_NAMES, BUILDS_READ, VERSION_BUILDS, DOMAINS, ROUTES, PAGES_PROJECT, VERSIONS_READ, DEPLOYMENTS_READ, PAGES_READ, SOURCE_READ, SETTINGS, EXPOSURE, VERSIONS, DEPLOYMENTS, BUILDS, ROUTING, PAGES, RELEASE, SOURCE, ...PAGES_PROJECTS.all],
};
