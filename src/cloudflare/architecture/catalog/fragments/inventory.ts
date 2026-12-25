// Stand-in until #85 publishes its own inventory fragment.
import { exampleCursor, exampleRef, AT, pair, request } from '../examples.ts';
import { ALIAS, list, object, oneOf, RESOURCE } from '../primitives.ts';
import { proposedIn, sdk } from '../sources.ts';
import { type Fragment, FRAGMENT_SCHEMA, operation } from '../spec.ts';

const RESOURCES = object({ items: list(RESOURCE, 100) });
const supplied = ['environment', 'kind', 'observedAt', 'relations', 'source'];
const example = (kind: string, nameAlias: string) => ({ items: [{ ref: exampleRef(kind), kind, nameAlias, environment: 'development', observedAt: AT, source: 'fixture', relations: [] }] });

const fragment: Fragment = {
  schema: FRAGMENT_SCHEMA, domain: 'inventory-seed', issue: 73, seed: true, extends: [],
  operations: [
    operation({
      tool: 'inventory.list', variant: 'zone', discriminator: 'kind', description: 'List the zones that this project may see.',
      input: { filter: { nameAlias: ALIAS, environment: oneOf('development', 'preview', 'production') } }, data: RESOURCES,
      projection: { collection: '', fields: [{ from: '/id', to: 'ref', transform: 'ref' }, { from: '/name', to: 'nameAlias', transform: 'alias' }, { from: '/modified_on', to: 'revision', transform: 'digest' }], supplied },
      provider: { kind: 'rest', method: 'GET', path: '/zones', params: {}, query: { 'account.id': { from: 'account.id' } } },
      permissions: { auth: 'account-token', candidates: [{ group: 'Zone Read', scope: 'zone' }], evidence: proposedIn(85, 'Require attested account metadata and zone read grants.') },
      scope: { boundary: 'account', targets: ['account', 'project'] }, effect: 'read',
      paging: { codec: 'page', maxPages: 10, pageSize: 50, stableId: '/id' },
      budget: { rateClass: 'zones-read', deadlineMs: 15_000, calls: 30, responseBytes: 1_048_576 },
      feature: { state: 'offline', reason: null }, source: sdk('zones/zones.ts'),
      examples: pair(request('project', { kind: 'zone', page: { limit: 50 } }), example('zone', 'stage.example'), { next: exampleCursor('zones') }),
    }),
    operation({
      tool: 'inventory.list', variant: 'worker', discriminator: 'kind', description: 'List the Workers that this project may see.',
      input: { filter: { nameAlias: ALIAS, environment: oneOf('development', 'preview', 'production') } }, data: RESOURCES,
      projection: { collection: '', fields: [{ from: '/id', to: 'ref', transform: 'ref' }, { from: '/etag', to: 'revision', transform: 'digest' }], supplied: [...supplied, 'nameAlias'] },
      provider: { kind: 'rest', method: 'GET', path: '/accounts/{account_id}/workers/scripts', params: { account_id: 'account.id' }, query: {} },
      permissions: { auth: 'account-token', candidates: [{ group: 'Workers Scripts Read', scope: 'account' }], evidence: proposedIn(86, 'Require operation-specific Workers Scripts Read.') },
      scope: { boundary: 'account', targets: ['account', 'project'] }, effect: 'read',
      paging: { codec: 'single', maxPages: 10, pageSize: 100, stableId: '/id' },
      budget: { rateClass: 'workers-read', deadlineMs: 15_000, calls: 30, responseBytes: 1_048_576 },
      feature: { state: 'offline', reason: null }, source: sdk('workers/scripts/scripts.ts'),
      examples: pair(request('project', { kind: 'worker' }), example('worker', 'stage-api')),
    }),
  ],
};
export default fragment;
