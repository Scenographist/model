// Stand-in until #86 publishes its own Worker fragment.
import { AT, exampleRef, pair, request } from '../examples.ts';
import { ALIAS, ENVIRONMENTS, list, object, oneOf, REF, RESOURCE, text, UTC } from '../primitives.ts';
import { proposedIn, sdk } from '../sources.ts';
import { type Fragment, FRAGMENT_SCHEMA, operation } from '../spec.ts';

const permissions = { auth: 'account-token' as const, candidates: [{ group: 'Workers Scripts Read', scope: 'account' as const }], evidence: proposedIn(86, 'Require operation-specific Workers Scripts Read.') };
const scope = { boundary: 'account' as const, targets: ['worker' as const] };
const params = { account_id: 'account.id' as const, script_name: 'target.name' as const };
const feature = { state: 'offline' as const, reason: null };

const fragment: Fragment = {
  schema: FRAGMENT_SCHEMA, domain: 'worker-seed', issue: 73, seed: true, extends: [],
  operations: [
    operation({
      tool: 'worker.inspect', variant: 'settings', discriminator: 'view', description: 'Show the settings of one Worker, with its bindings as references.',
      data: object({
        ref: REF, kind: { const: 'worker' }, nameAlias: ALIAS, environment: oneOf(...ENVIRONMENTS), observedAt: UTC, source: oneOf('observed', 'fixture'), relations: list(REF, 100, { uniqueItems: true }),
        compatibilityDate: text('^20[0-9]{2}-[01][0-9]-[0-3][0-9]$', 10),
      }, ['compatibilityDate']),
      projection: {
        collection: null, fields: [{ from: '/bindings', to: 'relations', transform: 'ref' }, { from: '/compatibility_date', to: 'compatibilityDate', transform: 'copy' }],
        supplied: ['environment', 'kind', 'nameAlias', 'observedAt', 'ref', 'source'],
      },
      provider: { kind: 'rest', method: 'GET', path: '/accounts/{account_id}/workers/scripts/{script_name}/settings', params, query: {} },
      permissions, scope, effect: 'read', paging: null, budget: { rateClass: 'workers-read', deadlineMs: 10_000, calls: 3, responseBytes: 262_144 },
      feature, source: sdk('workers/scripts/script-and-version-settings.ts'),
      examples: pair(request('worker', { view: 'settings' }), {
        ref: exampleRef('worker'), kind: 'worker', nameAlias: 'stage-api', environment: 'development', observedAt: AT, source: 'fixture', relations: [exampleRef('d1'), exampleRef('queue')], compatibilityDate: '2026-01-01',
      }),
    }),
    operation({
      tool: 'worker.inspect', variant: 'versions', discriminator: 'view', description: 'List the uploaded versions of one Worker.',
      data: object({ items: list(RESOURCE, 100) }),
      projection: { collection: '/items', fields: [{ from: '/id', to: 'ref', transform: 'ref' }, { from: '/number', to: 'revision', transform: 'digest' }], supplied: ['environment', 'kind', 'nameAlias', 'observedAt', 'relations', 'source'] },
      provider: { kind: 'rest', method: 'GET', path: '/accounts/{account_id}/workers/scripts/{script_name}/versions', params, query: {} },
      permissions, scope, effect: 'read', paging: { codec: 'page', maxPages: 10, pageSize: 100, stableId: '/id' }, budget: { rateClass: 'workers-read', deadlineMs: 15_000, calls: 30, responseBytes: 1_048_576 },
      feature, source: sdk('workers/scripts/versions.ts'),
      examples: pair(request('worker', { view: 'versions', page: { limit: 10 } }), {
        items: [{ ref: exampleRef('version'), kind: 'worker-version', nameAlias: 'stage-api', environment: 'development', observedAt: AT, source: 'fixture', relations: [exampleRef('worker')] }],
      }),
    }),
  ],
};
export default fragment;
