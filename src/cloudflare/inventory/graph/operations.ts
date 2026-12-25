// The inventory tools (#85) as catalogue operations.
//
// inventory.list reads the provider when what is known is too old.
// inventory.search and inventory.get answer from the graph and never read.
import type { JsonObject, Schema } from '../../../core/json-schema.ts';
import {
  ALIAS, CODE, type Environment, ENVIRONMENTS, type ErrorCode, type Evidence, type Fragment, FRAGMENT_SCHEMA, list, maxRisk, object, oneOf, operation, type OperationDraft, operationId, type OperationSpec, pair, REF, request,
  RESOURCE, type ResourceKind, type Risk, type ScopeValue, text, UTC,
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
  kind: oneOf(...EDGE_KINDS), direction: oneOf('out', 'in'), ref: REF, label: text('^[A-Za-z0-9_$][A-Za-z0-9._$-]*$', 63), state: oneOf(...EDGE_STATES),
  source: oneOf('profile', 'declared', 'observed', 'both'), confidence: oneOf('confirmed', 'single-source', 'contradicted'), observedAt: UTC,
}, ['label', 'observedAt']);
const ITEMS = object({ items: list(ITEM, 100) });
const FILTER = { nameAlias: ALIAS, state: oneOf(...NODE_STATES) };
const FIELDS = Object.keys(ITEM['properties'] as object);

export const exampleItem = (kind: ResourceKind, more: JsonObject = {}): JsonObject => ({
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
  /** The largest page that the provider gives. */
  readonly pageSize?: number;
  /** The provider answers with one object, not with a list. */
  readonly one?: true;
  /** JSON pointers to the list in the provider's result, and to the identity in an item. */
  readonly collection?: string;
  readonly stableId?: string;
  /** Other provider reads that the list needs. */
  readonly uses?: readonly OperationSpec[];
}

const highest = (parts: readonly OperationSpec[]): Record<Environment, Risk> =>
  Object.fromEntries(ENVIRONMENTS.map((e) => [e, maxRisk('R', ...parts.map((p) => p.risk[e]))])) as Record<Environment, Risk>;
const everything = <T extends { readonly errors: readonly ErrorCode[] }>(parts: readonly T[]): ErrorCode[] => [...new Set<ErrorCode>(['DENIED', 'INVALID', 'PARTIAL', 'STALE', ...parts.flatMap((p) => p.errors)])];
/** The parts of an operation that is put together from provider reads. It can fail in every way they can, and is as sensitive as the most sensitive. */
export const composed = (parts: readonly OperationSpec[]) =>
  ({ provider: { kind: 'local' }, permissions: { auth: 'none', candidates: [], evidence: null }, effect: 'read', uses: parts.map(operationId), errors: everything(parts), atLeast: highest(parts) }) as const;
const onePage = { codec: 'single', maxPages: 1, pageSize: 100, stableId: '/ref' } as const;
export const localBudget = { rateClass: 'local-graph', deadlineMs: 15_000, calls: 30, responseBytes: 262_144 } as const;

type InternalRead = Pick<OperationDraft, 'permissions' | 'scope'> & {
  readonly tool: string; readonly description: string; readonly path: string; readonly params: Readonly<Record<string, ScopeValue>>; readonly query?: Readonly<Record<string, { readonly from: ScopeValue }>>;
  readonly codec: ListSource['codec']; readonly pageSize?: number; readonly sizeParam?: 'per_page' | 'limit'; readonly one?: true; readonly stableId: string; readonly collection?: string; readonly rateClass: string; readonly atLeast?: Readonly<Record<Environment, Risk>>;
};
/** One provider listing that agents cannot call. What it projects stays in the broker. */
export function internalRead({ tool, description, path, params, query = {}, codec, pageSize = 100, sizeParam, one, stableId, collection = '', rateClass, permissions, scope, atLeast }: InternalRead): OperationSpec {
  const maxPages = codec === 'single' ? 1 : 10;
  return operation({
    tool, variant: 'default', discriminator: null, exposure: 'internal', description, data: one ? object({ seen: REF }) : object({ items: list(object({ seen: REF }), 100) }), effect: 'read', feature: { state: 'offline', reason: null },
    projection: { collection: one ? null : collection, fields: [{ from: stableId, to: 'seen', transform: 'ref' }], supplied: [] }, provider: { kind: 'rest', method: 'GET', path, params, query }, permissions, scope, ...(atLeast ? { atLeast } : {}),
    paging: one ? null : { codec, maxPages, pageSize, stableId, ...(sizeParam ? { sizeParam } : {}) }, budget: { rateClass, deadlineMs: 15_000, calls: maxPages * 3, responseBytes: 1_048_576 }, source: OPENAPI,
    examples: pair(request('project'), one ? { seen: request('seen')['target'] as string } : { items: [{ seen: request('seen')['target'] as string }] }),
  });
}

export interface ListOperations { /** The provider call. */ readonly read: OperationSpec; readonly list: OperationSpec; readonly search: OperationSpec; readonly all: readonly OperationSpec[] }
/** The inventory operations for one kind. Adapters of other issues use this to add their kinds. */
export function listOperations({ kind, plural, path, query, permissions, rateClass, codec, pageSize, one, collection, stableId = '/id', uses = [] }: ListSource): ListOperations {
  const read = internalRead({
    tool: `inventory.read-${kind}`, description: `Read the ${plural} of one assigned account.`, path, params: path.includes('{account_id}') ? { account_id: 'account.id' } : {}, stableId, codec, rateClass, permissions,
    scope: { boundary: 'account', targets: ['project'] }, ...(query ? { query } : {}), ...(pageSize === undefined ? {} : { pageSize }), ...(one ? { one } : {}), ...(collection === undefined ? {} : { collection }),
  });
  const shared = {
    discriminator: 'kind', variant: kind, data: ITEMS, scope: { boundary: 'project', targets: ['project'] }, feature: { state: 'offline', reason: null }, source: OPENAPI,
    projection: { collection: null, fields: [], supplied: FIELDS }, paging: onePage, budget: localBudget,
  } as const;
  const listing = operation({
    ...shared, ...composed([read, ...uses]), tool: 'inventory.list', description: `List the ${plural} assigned to this project.`, input: { properties: { parentRef: REF }, optional: ['parentRef'], filter: FILTER },
    examples: pair(request('project', { kind }), { items: [exampleItem(kind)] }),
  });
  const search = operation({
    ...shared, ...composed([listing]), tool: 'inventory.search', description: `Find assigned ${plural} by the start of their alias. Reads nothing new.`, input: { properties: { aliasPrefix: ALIAS }, filter: { state: FILTER.state } },
    examples: pair(request('project', { kind, aliasPrefix: 'stage' }), { items: [exampleItem(kind)] }),
  });
  return { read, list: listing, search, all: [read, listing, search] };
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
export const ACCOUNTS = listOperations({
  kind: 'account', plural: 'accounts', path: '/accounts/{account_id}', permissions: readGroups('account', ['Account Settings Read']), rateClass: 'accounts-read', codec: 'single', one: true,
});
export const ZONES = listOperations({
  // The description names the group "Zone Zone Read". The permissions page calls it "Zone Read".
  kind: 'zone', plural: 'zones', path: '/zones', query: { 'account.id': { from: 'account.id' } }, permissions: readGroups('account', ['Zone Read', 'Zone Zone Read']), rateClass: 'zones-read',
  codec: 'page', pageSize: 50, uses: [ZONE_CHECK],
});
export const WORKERS = listOperations({
  kind: 'worker', plural: 'Workers', path: '/accounts/{account_id}/workers/scripts', permissions: readGroups('account', ['Workers Metadata Read-Only', 'Workers Scripts Read']), rateClass: 'workers-read', codec: 'single',
});

const example = exampleItem('worker', { relations: [request('d1')['target']] });
const GET = operation({
  ...composed([ACCOUNTS.list, ZONES.list, WORKERS.list]), tool: 'inventory.get', variant: 'default', discriminator: null, description: 'Show one assigned resource and its edges. Reads nothing new.',
  data: object({ resource: ITEM, edges: list(EDGE, 100), moreEdges: { type: 'boolean' } }), projection: { collection: null, fields: [], supplied: ['resource', 'edges', 'moreEdges'] },
  scope: { boundary: 'project', targets: ['account', 'zone', 'worker'] }, paging: null, budget: localBudget, feature: { state: 'offline', reason: null }, source: OPENAPI,
  examples: pair(request('worker'), { resource: example, edges: [{ kind: 'binds', direction: 'out', ref: request('d1')['target'], label: 'DB', state: 'matched', source: 'both', confidence: 'confirmed' }], moreEdges: false }),
});

export const INVENTORY_FRAGMENT: Fragment = {
  schema: FRAGMENT_SCHEMA, domain: 'inventory', issue: 85, seed: false, extends: [],
  operations: [ZONE_CHECK, ...ACCOUNTS.all, ...ZONES.all, ...WORKERS.all, GET],
};
