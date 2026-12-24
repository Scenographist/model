// The inventory tools (#85) as catalogue operations.
//
// inventory.list reads the provider when what is known is too old.
// inventory.search and inventory.get answer from the graph and never read.
import type { JsonObject, Schema } from '../../../core/json-schema.ts';
import {
  ALIAS, CODE, type Evidence, type Fragment, FRAGMENT_SCHEMA, list, object, oneOf, operation, operationId, type OperationSpec, pair, REF, request,
  RESOURCE, type ResourceKind, text,
} from '../../architecture/catalog/index.ts';
import { EDGE_KINDS, EDGE_STATES, NODE_STATES } from './graph.ts';
import { OPENAPI } from './sources.ts';

const FACT = text('^[a-z][A-Za-z0-9.]*$', 64);
const unique = { uniqueItems: true };
/** The shared resource, with what the graph knows about it. */
export const ITEM: Schema = object({
  ...(RESOURCE['properties'] as Record<string, Schema>), state: oneOf(...NODE_STATES), freshness: oneOf('current', 'stale', 'never'), drift: list(FACT, 40, unique), reasons: list(CODE, 20, unique),
}, ['revision']);
const EDGE = object({
  kind: oneOf(...EDGE_KINDS), direction: oneOf('out', 'in'), ref: REF, label: text('^[A-Za-z0-9][A-Za-z0-9._-]*$', 63), state: oneOf(...EDGE_STATES),
  source: oneOf('profile', 'declared', 'observed', 'both'), confidence: oneOf('confirmed', 'single-source', 'contradicted'),
}, ['label']);
const ITEMS = object({ items: list(ITEM, 100) });
const FILTER = { nameAlias: ALIAS, state: oneOf(...NODE_STATES) };
const FIELDS = Object.keys(ITEM['properties'] as object);

const exampleItem = (kind: ResourceKind, more: JsonObject = {}): JsonObject => ({
  ref: request(kind)['target'], kind, nameAlias: `stage-${kind}`, environment: 'preview', observedAt: '2026-01-01T00:00:00.000Z', source: 'fixture', relations: [],
  state: 'matched', freshness: 'current', drift: [], reasons: [], ...more,
});

/** Any one of these groups is enough. Names are Cloudflare's own. */
export const readGroups = (scope: 'account' | 'zone', groups: readonly string[], evidence: Evidence | null = OPENAPI): OperationSpec['permissions'] =>
  ({ auth: 'account-token', candidates: groups.map((group) => ({ group, scope })), evidence });

export interface ListSource {
  readonly kind: ResourceKind;
  readonly plural: string;
  readonly path: string;
  readonly query?: Readonly<Record<string, { readonly from: 'account.id' }>>;
  /** Permission groups, any one of which is enough. */
  readonly permissions: OperationSpec['permissions'];
  readonly rateClass: string;
  readonly codec: NonNullable<OperationSpec['paging']>['codec'];
  readonly pageSize?: number;
  /** JSON pointers to the list in the provider's result, and to the identity in an item. */
  readonly collection?: string;
  readonly stableId?: string;
  readonly uses?: readonly string[];
}

/** The two inventory operations for one kind. Adapters of other issues use this to add their kinds. */
export function listOperations({ kind, plural, path, query = {}, permissions, rateClass, codec, pageSize = 100, collection = '', stableId = '/id', uses = [] }: ListSource): readonly [OperationSpec, OperationSpec] {
  const maxPages = codec === 'single' ? 1 : 10;
  const params: Readonly<Record<string, 'account.id'>> = path.includes('{account_id}') ? { account_id: 'account.id' } : {};
  const shared = {
    discriminator: 'kind', variant: kind, data: ITEMS, scope: { boundary: 'account', targets: ['project'] }, effect: 'read', feature: { state: 'offline', reason: null }, source: OPENAPI, permissions,
    projection: { collection, fields: [{ from: stableId, to: 'ref', transform: 'ref' }], supplied: FIELDS.filter((f) => f !== 'ref') },
    provider: { kind: 'rest', method: 'GET', path, params, query }, paging: { codec, maxPages, pageSize, stableId },
  } as const;
  const listing = operation({
    ...shared, tool: 'inventory.list', description: `List the ${plural} assigned to this project.`, input: { properties: { parentRef: REF }, optional: ['parentRef'], filter: FILTER }, uses,
    budget: { rateClass, deadlineMs: 15_000, calls: maxPages * 3, responseBytes: 1_048_576 }, examples: pair(request('project', { kind }), { items: [exampleItem(kind)] }),
  });
  // Answered from the graph, without a call. The catalogue cannot describe a paged local tool yet, so
  // this names the listing that the answer comes from. It asks for the same grants, never for fewer.
  const search = operation({
    ...shared, tool: 'inventory.search', description: `Find assigned ${plural} by the start of their alias. Reads nothing new.`, input: { properties: { aliasPrefix: ALIAS }, filter: { state: FILTER.state } },
    uses: [operationId(listing)], budget: { rateClass, deadlineMs: 15_000, calls: 1, responseBytes: 262_144 }, examples: pair(request('project', { kind, aliasPrefix: 'stage' }), { items: [exampleItem(kind)] }),
  });
  return [listing, search];
}

export const ZONE_CHECK = operation({
  tool: 'inventory.zone', variant: 'default', discriminator: null, exposure: 'internal', description: 'Check which account holds an assigned zone.',
  data: object({ belongs: { type: 'boolean' } }), projection: { collection: null, fields: [{ from: '/account/id', to: 'belongs', transform: 'code' }], supplied: [] },
  provider: { kind: 'rest', method: 'GET', path: '/zones/{zone_id}', params: { zone_id: 'zone.id' }, query: {} },
  permissions: readGroups('zone', ['Zone Read', 'Zone Settings Read']), scope: { boundary: 'zone', targets: ['zone'] }, effect: 'read', paging: null,
  budget: { rateClass: 'zones-read', deadlineMs: 10_000, calls: 3, responseBytes: 65_536 }, feature: { state: 'offline', reason: null }, source: OPENAPI,
  examples: pair(request('zone'), { belongs: true }),
});

/** One read per assigned account. There is no operation that lists accounts: its description names no permission group. */
export const [ACCOUNT_LIST, ACCOUNT_SEARCH] = listOperations({
  kind: 'account', plural: 'accounts', path: '/accounts/{account_id}', permissions: readGroups('account', ['Account Settings Read']), rateClass: 'accounts-read', codec: 'single',
});
export const [ZONE_LIST, ZONE_SEARCH] = listOperations({
  // The description names the group "Zone Zone Read". The permissions page calls it "Zone Read".
  kind: 'zone', plural: 'zones', path: '/zones', query: { 'account.id': { from: 'account.id' } }, permissions: readGroups('account', ['Zone Read', 'Zone Zone Read']), rateClass: 'zones-read',
  codec: 'page', pageSize: 50, uses: [operationId(ZONE_CHECK)],
});
export const [WORKER_LIST, WORKER_SEARCH] = listOperations({
  kind: 'worker', plural: 'Workers', path: '/accounts/{account_id}/workers/scripts', permissions: readGroups('account', ['Workers Metadata Read-Only', 'Workers Scripts Read']), rateClass: 'workers-read', codec: 'single',
});

const example = exampleItem('worker', { relations: [request('d1')['target']] });
const GET = operation({
  tool: 'inventory.get', variant: 'default', discriminator: null, description: 'Show one assigned resource and its edges. Reads nothing new.',
  data: object({ resource: ITEM, edges: list(EDGE, 100), moreEdges: { type: 'boolean' } }), projection: { collection: null, fields: [], supplied: ['resource', 'edges', 'moreEdges'] },
  provider: { kind: 'local' }, permissions: { auth: 'none', candidates: [], evidence: null }, scope: { boundary: 'project', targets: ['account', 'zone', 'worker'] }, effect: 'read',
  paging: null, budget: { rateClass: 'local-graph', deadlineMs: 15_000, calls: 0, responseBytes: 262_144 }, errors: ['DENIED', 'INVALID', 'PARTIAL', 'STALE'], uses: [operationId(ACCOUNT_LIST), operationId(ZONE_LIST), operationId(WORKER_LIST)],
  feature: { state: 'offline', reason: null }, source: OPENAPI,
  examples: pair(request('worker'), { resource: example, edges: [{ kind: 'binds', direction: 'out', ref: request('d1')['target'], label: 'DB', state: 'matched', source: 'both', confidence: 'confirmed' }], moreEdges: false }),
});

export const INVENTORY_FRAGMENT: Fragment = {
  schema: FRAGMENT_SCHEMA, domain: 'inventory', issue: 85, seed: false, extends: [],
  operations: [ZONE_CHECK, ACCOUNT_LIST, ACCOUNT_SEARCH, ZONE_LIST, ZONE_SEARCH, WORKER_LIST, WORKER_SEARCH, GET],
};
