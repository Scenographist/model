/**
 * The provider's endpoints, as the simulator plays them.
 *
 * Paths, page formats, page sizes, result containers and permission names follow
 * Cloudflare's public OpenAPI description 4.0.0 (github.com/cloudflare/api-schemas),
 * read on 2026-12-24. One mark:
 *   unverified  the path is there, but the answer has another shape than here
 * A permission is one group that is enough. #73 owns the reviewed mapping.
 */
import type { Method } from './contract.ts';
import type { Kind } from './world.ts';

/** page: page and per_page. cursor: result_info.cursor. after: result_info.cursors.after. none: everything at once. */
export type Codec = 'page' | 'cursor' | 'after' | 'none';
export type Action = 'list' | 'get' | 'create' | 'update' | 'delete' | 'verify-token' | 'sql' | 'restore' | 'bookmark' | 'logs' | 'graphql' | 'rollback' | 'put-secret' | 'content' | 'metrics' | 'builds-of-versions' | 'add-rule' | 'edit-rule' | 'edit-settings' | 'secret-names';
export interface Route {
  readonly method: Method;
  readonly template: string;
  readonly action: Action;
  readonly kind: Kind | 'token' | 'analytics' | 'log';
  readonly permission: string;
  readonly codec: Codec;
  /** The largest page the provider gives. */
  readonly largest: number;
  /** What the page size is called. The other name is ignored, as by the provider. */
  readonly size: 'per_page' | 'limit';
  /** Where a list sits inside `result`. Null when `result` is the array. */
  readonly container: string | null;
  /** The field of a resource that the last path part names. */
  readonly key: string;
  readonly unverified: boolean;
  /** For a path that ends in a fixed word, the resource that it means. */
  readonly fixed: string | null;
}
const A = '/accounts/{account_id}', Z = '/zones/{zone_id}', W = `${A}/workers/scripts/{script}`;
type More = Partial<Pick<Route, 'codec' | 'largest' | 'size' | 'container' | 'key' | 'unverified' | 'fixed'>>;
const r = (method: Method, template: string, action: Action, kind: Route['kind'], permission: string, more: More = {}): Route => ({ method, template, action, kind, permission, codec: 'none', largest: 1000, size: 'per_page', container: null, key: 'id', unverified: false, fixed: null, ...more });
const list = (t: string, kind: Kind, permission: string, codec: Codec = 'none', more: More = {}) => r('GET', t, 'list', kind, permission, { codec, ...more });
const get = (t: string, kind: Kind, permission: string, key = 'id') => r('GET', t, 'get', kind, permission, { key });

export const ROUTES: readonly Route[] = [
  r('GET', '/user/tokens/verify', 'verify-token', 'token', 'API Tokens Read'),
  r('GET', `${A}/tokens/verify`, 'verify-token', 'token', 'API Tokens Read'),
  list('/accounts', 'account', 'Account Settings Read', 'page', { largest: 50 }), get(A, 'account', 'Account Settings Read'),
  list('/zones', 'zone', 'Zone Read', 'page', { largest: 50 }), get(Z, 'zone', 'Zone Read'),

  list(`${A}/workers/scripts`, 'worker', 'Workers Scripts Read'),
  r('GET', `${W}/settings`, 'get', 'worker', 'Workers Scripts Read', { key: 'name' }),
  list(`${W}/versions`, 'version', 'Workers Scripts Read', 'page', { container: 'items' }), get(`${W}/versions/{id}`, 'version', 'Workers Scripts Read'),
  r('POST', `${W}/versions`, 'create', 'version', 'Workers Scripts Write'),
  list(`${W}/deployments`, 'deployment', 'Workers Scripts Read', 'page', { container: 'deployments', largest: 100 }), get(`${W}/deployments/{id}`, 'deployment', 'Workers Scripts Read'),
  r('POST', `${W}/deployments`, 'create', 'deployment', 'Workers Scripts Write'),
  list(`${W}/schedules`, 'schedule', 'Workers Scripts Read', 'none', { container: 'schedules' }),
  r('PUT', `${W}/secrets`, 'put-secret', 'worker', 'Workers Scripts Write', { key: 'name' }), r('GET', `${W}/secrets`, 'secret-names', 'worker', 'Workers Scripts Read', { key: 'name' }),
  r('PATCH', `${W}/settings`, 'edit-settings', 'worker', 'Workers Scripts Write', { key: 'name' }),
  // The description calls this path deprecated.
  r('GET', `${W}/subdomain`, 'get', 'worker', 'Workers Scripts Read', { key: 'name' }),
  r('GET', `${W}/content/v2`, 'content', 'worker', 'Workers Scripts Read', { key: 'name' }),
  list(`${A}/workers/domains`, 'domain', 'Workers Scripts Read'),
  // Builds hang on the Worker's tag, not on its name.
  list(`${A}/builds/workers/{external_script_id}/builds`, 'build', 'Workers CI Read', 'page', { largest: 200 }),
  r('GET', `${A}/builds/builds`, 'builds-of-versions', 'build', 'Workers CI Read'),
  list(`${Z}/workers/routes`, 'route', 'Workers Routes Read'), get(`${Z}/workers/routes/{id}`, 'route', 'Workers Routes Read'), r('PUT', `${Z}/workers/routes/{id}`, 'update', 'route', 'Workers Routes Write'), r('POST', `${Z}/workers/routes`, 'create', 'route', 'Workers Routes Write'), r('DELETE', `${Z}/workers/routes/{id}`, 'delete', 'route', 'Workers Routes Write'),
  r('POST', `${A}/workers/observability/telemetry/query`, 'logs', 'log', 'Workers Observability Read'),

  list(`${A}/pages/projects`, 'pages', 'Pages Read', 'page', { largest: 10 }), get(`${A}/pages/projects/{project}`, 'pages', 'Pages Read', 'name'),
  list(`${A}/pages/projects/{project}/deployments`, 'pages-deployment', 'Pages Read', 'page'), get(`${A}/pages/projects/{project}/deployments/{id}`, 'pages-deployment', 'Pages Read'),
  r('POST', `${A}/pages/projects/{project}/deployments/{id}/rollback`, 'rollback', 'pages-deployment', 'Pages Write'),

  list(`${A}/d1/database`, 'd1', 'D1 Read', 'page', { largest: 10_000 }), get(`${A}/d1/database/{id}`, 'd1', 'D1 Read'),
  r('POST', `${A}/d1/database`, 'create', 'd1', 'D1 Write'), r('PATCH', `${A}/d1/database/{id}`, 'update', 'd1', 'D1 Write'), r('DELETE', `${A}/d1/database/{id}`, 'delete', 'd1', 'D1 Write'),
  r('POST', `${A}/d1/database/{id}/query`, 'sql', 'd1', 'D1 Read'),
  r('GET', `${A}/d1/database/{id}/time_travel/bookmark`, 'bookmark', 'd1', 'D1 Read'), r('POST', `${A}/d1/database/{id}/time_travel/restore`, 'restore', 'd1', 'D1 Write'),
  list(`${A}/r2/buckets`, 'r2', 'Workers R2 Storage Read', 'cursor', { container: 'buckets' }), get(`${A}/r2/buckets/{name}`, 'r2', 'Workers R2 Storage Read', 'name'),
  r('POST', `${A}/r2/buckets`, 'create', 'r2', 'Workers R2 Storage Write'), r('DELETE', `${A}/r2/buckets/{name}`, 'delete', 'r2', 'Workers R2 Storage Write', { key: 'name' }),
  get(`${A}/r2/buckets/{name}/domains/managed`, 'r2', 'Workers R2 Storage Read', 'name'), list(`${A}/r2/buckets/{bucket}/domains/custom`, 'r2-domain', 'Workers R2 Storage Read', 'none', { container: 'domains' }),
  list(`${A}/r2/buckets/{bucket}/objects`, 'r2-object', 'Workers R2 Storage Read', 'cursor'),
  list(`${A}/storage/kv/namespaces`, 'kv', 'Workers KV Storage Read', 'page'), get(`${A}/storage/kv/namespaces/{id}`, 'kv', 'Workers KV Storage Read'),
  list(`${A}/storage/kv/namespaces/{namespace}/keys`, 'kv-key', 'Workers KV Storage Read', 'cursor', { size: 'limit' }),
  r('POST', `${A}/storage/kv/namespaces`, 'create', 'kv', 'Workers KV Storage Write'), r('DELETE', `${A}/storage/kv/namespaces/{id}`, 'delete', 'kv', 'Workers KV Storage Write'),
  list(`${A}/queues`, 'queue', 'Queues Read', 'page', { largest: 500 }), get(`${A}/queues/{id}`, 'queue', 'Queues Read'), list(`${A}/queues/{queue}/consumers`, 'consumer', 'Queues Read'),
  r('GET', `${A}/queues/{id}/metrics`, 'metrics', 'queue', 'Queues Read'),
  r('POST', `${A}/queues`, 'create', 'queue', 'Queues Write'), r('PATCH', `${A}/queues/{id}`, 'update', 'queue', 'Queues Write'), r('POST', `${A}/queues/{queue}/consumers`, 'create', 'consumer', 'Queues Write'), r('PUT', `${A}/queues/{queue}/consumers/{id}`, 'update', 'consumer', 'Queues Write'), r('DELETE', `${A}/queues/{id}`, 'delete', 'queue', 'Queues Write'),
  list(`${A}/workers/durable_objects/namespaces`, 'do-namespace', 'Workers Scripts Read', 'page'), list(`${A}/workers/durable_objects/namespaces/{namespace}/objects`, 'do-object', 'Workers Scripts Read', 'cursor', { size: 'limit', largest: 10_000 }),

  list(`${Z}/dns_records`, 'dns', 'DNS Read', 'page', { largest: 5_000_000 }), get(`${Z}/dns_records/{id}`, 'dns', 'DNS Read'),
  r('POST', `${Z}/dns_records`, 'create', 'dns', 'DNS Write'), r('PATCH', `${Z}/dns_records/{id}`, 'update', 'dns', 'DNS Write'), r('DELETE', `${Z}/dns_records/{id}`, 'delete', 'dns', 'DNS Write'),
  get(`${Z}/settings/{name}`, 'setting', 'Zone Settings Read', 'name'), r('PATCH', `${Z}/settings/{name}`, 'update', 'setting', 'Zone Settings Write', { key: 'name' }),
  r('GET', `${Z}/dnssec`, 'get', 'setting', 'DNS Read', { key: 'name', fixed: 'dnssec' }),
  list(`${Z}/rulesets`, 'ruleset', 'Zone WAF Read', 'after', { largest: 50 }), get(`${Z}/rulesets/{id}`, 'ruleset', 'Zone WAF Read'), r('PUT', `${Z}/rulesets/{id}`, 'update', 'ruleset', 'Zone WAF Write'),
  r('POST', `${Z}/rulesets/{id}/rules`, 'add-rule', 'ruleset', 'Zone WAF Write'), r('PATCH', `${Z}/rulesets/{id}/rules/{rule}`, 'edit-rule', 'ruleset', 'Zone WAF Write'),
  list(`${Z}/ssl/certificate_packs`, 'certificate', 'SSL and Certificates Read', 'page', { largest: 50 }),
  list(`${A}/access/apps`, 'access-app', 'Access: Apps and Policies Read', 'page'), get(`${A}/access/apps/{id}`, 'access-app', 'Access: Apps and Policies Read'),
  get(`${A}/access/policies/{id}`, 'access-policy', 'Access: Apps and Policies Read'), r('PUT', `${A}/access/policies/{id}`, 'update', 'access-policy', 'Access: Apps and Policies Write'),
  list(`${A}/access/apps/{app}/policies`, 'access-policy', 'Access: Apps and Policies Read', 'page'), r('PUT', `${A}/access/apps/{app}/policies/{id}`, 'update', 'access-policy', 'Access: Apps and Policies Write'),

  list(`${Z}/api_gateway/operations`, 'api-operation', 'Domain API Gateway Read', 'page', { largest: 50 }), list(`${A}/gateway/rules`, 'gateway-rule', 'Zero Trust Read'),
  // Only in a world with `optionalServices`. Vectorize gives all its indexes at once. The listing of containers names no permission, so it is not here.
  list(`${A}/vectorize/v2/indexes`, 'vectorize', 'Vectorize Read'), list(`${A}/ai/models/search`, 'ai-model', 'Workers AI Read', 'page'), list(`${A}/ai-gateway/gateways`, 'ai-gateway', 'AI Gateway Read', 'page', { largest: 100 }),
  list(`${A}/workflows`, 'workflow', 'Workers Scripts Read', 'page', { largest: 100 }), list(`${A}/workflows/{workflow}/versions`, 'workflow-version', 'Workers Scripts Read', 'page', { largest: 100 }), get(`${A}/containers/applications/{id}`, 'container', 'Workers Containers Read'),
  list(`${A}/logs/audit`, 'audit-log', 'Audit Logs Read', 'cursor', { size: 'limit' }),
  list(`${A}/billing/usage`, 'usage', 'Billing Read', 'none', { unverified: true }),
  r('POST', '/graphql', 'graphql', 'analytics', 'Account Analytics Read'),
];

export interface Matched { readonly route: Route; readonly params: Readonly<Record<string, string>> }
const compiled = ROUTES.map((route) => ({ route, names: [...route.template.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!), re: new RegExp(`^${route.template.replace(/\{\w+\}/g, '([^/]+)')}$`) }));
/** Only a plain path matches: no host, query, fragment, dot segment or escaped slash. */
export function matchRoute(method: Method, path: string): Matched | null {
  if (!/^\/[A-Za-z0-9._~%/-]*$/.test(path) || /(^|\/)\.{1,2}(\/|$)|%2f|%2e|%5c|\/\//i.test(path)) return null;
  for (const { route, names, re } of compiled) {
    const m = route.method === method ? re.exec(path) : null;
    if (m) { try { return { route, params: Object.fromEntries(names.map((n, i) => [n, decodeURIComponent(m[i + 1]!)])) }; } catch { return null; } }
  }
  return null;
}
