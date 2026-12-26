// Which Cloudflare service is covered by which operations, and how each call behaves.
// Everything about a call is taken from the catalogue. Only the grouping and the gaps are written here.
import { type OperationSpec, operationId } from '../../architecture/catalog/index.ts';
import type { OfficialCall } from './official.ts';

interface Service { readonly service: string; readonly tools: readonly string[]; readonly gaps: readonly string[] }
const kinds = (...k: string[]): string[] => k.map((x) => `inventory.list/${x}`);
const views = (tool: string, ...v: string[]): string[] => v.map((x) => `${tool}/${x}`);
/** The tools that cover a service. What they call follows from their `uses`. */
export const SERVICES: readonly Service[] = [
  { service: 'accounts', tools: kinds('account'), gaps: ['Only the assigned account is read. Accounts are never searched.'] },
  { service: 'zones', tools: kinds('zone'), gaps: [] },
  { service: 'domains', tools: ['worker.inspect/routes', 'worker.inspect/pages', 'state.inspect/publicAccess'], gaps: ['Domains of Workers, Pages and buckets only. Registrar data such as owner and expiry is not read.'] },
  { service: 'dns', tools: views('controls.inspect', 'dns'), gaps: ['Assigned records only. Names of other records are not shown.'] },
  { service: 'tls', tools: views('controls.inspect', 'tls'), gaps: ['Mode and lowest version only. Certificates, HSTS and ciphers are not read.'] },
  { service: 'waf', tools: views('controls.inspect', 'waf'), gaps: ['Rulesets of the zone only. Rulesets of the account that run before them are not read.'] },
  { service: 'access', tools: views('controls.inspect', 'access'), gaps: ['Groups that a policy names are not opened.'] },
  { service: 'api-shield', tools: views('controls.inspect', 'apiShield'), gaps: [] },
  { service: 'gateway', tools: views('controls.inspect', 'gateway'), gaps: [] },
  { service: 'workers', tools: [...kinds('worker'), ...views('worker.inspect', 'settings', 'exposure', 'builds', 'sourceDigest')], gaps: ['The address of workers.dev comes from a call that the provider groups under legacy.'] },
  { service: 'routes-and-custom-domains', tools: views('worker.inspect', 'routes'), gaps: [] },
  { service: 'versions-and-deployments', tools: views('worker.inspect', 'versions', 'deployments', 'release'), gaps: [] },
  { service: 'pages', tools: [...kinds('pages-project'), ...views('worker.inspect', 'pages')], gaps: [] },
  { service: 'd1', tools: [...kinds('d1'), ...views('state.inspect', 'metadata', 'schema', 'migrations')], gaps: ['The schema needs a query with a sensitive approval. No rows are read.'] },
  { service: 'r2', tools: [...kinds('r2'), ...views('state.inspect', 'metadata', 'publicAccess', 'objectHeaders')], gaps: ['Lifecycle, CORS and lock rules are not read.'] },
  { service: 'kv', tools: [...kinds('kv'), ...views('state.inspect', 'metadata', 'keyMetadata')], gaps: [] },
  { service: 'queues', tools: [...kinds('queue'), ...views('state.inspect', 'metadata', 'consumers'), 'metrics.query/queue-backlog'], gaps: ['The backlog is one look at the present. There is no history.'] },
  { service: 'durable-objects', tools: [...kinds('durable-object'), ...views('state.inspect', 'namespace')], gaps: ['Objects and what they store are not read.'] },
  { service: 'vectorize', tools: views('capability.inspect', 'vectorize'), gaps: [] },
  { service: 'ai-gateway', tools: views('capability.inspect', 'aiGateway'), gaps: ['Logs of a gateway are not read.'] },
  { service: 'workers-ai', tools: views('capability.inspect', 'workersAI'), gaps: ['The catalogue of models only. It does not show what is in use.'] },
  { service: 'workflows', tools: views('capability.inspect', 'workflows'), gaps: [] },
  { service: 'containers', tools: views('capability.inspect', 'containers'), gaps: [] },
  { service: 'analytics', tools: views('metrics.query', 'requests', 'errors', 'error-rate', 'cpu', 'outcomes', 'http-status', 'security-events'), gaps: ['The queries are GraphQL, so the published API description cannot confirm them. The provider does not state the unit of CPU time.'] },
  { service: 'health', tools: ['health.inspect/default'], gaps: ['Works on signals that were read before. It calls nobody.'] },
  { service: 'logs', tools: ['logs.query/default'], gaps: ['Switched off. The security owner has to decide which permission is acceptable.'] },
  { service: 'usage-and-cost', tools: views('usage.inspect', 'usage', 'history', 'estimate', 'anomaly'), gaps: ['Works on usage and prices that a person gives it. The billing API is not called.'] },
];
/** Services without any operation. A binding to one is still shown by its type. */
export const NOT_COVERED: readonly string[] = ['browser-rendering', 'email-routing', 'hyperdrive', 'images', 'load-balancing', 'pipelines', 'registrar', 'secrets-store', 'stream', 'tunnels', 'turnstile'];

/** What is known about a call. `simulated`: it ran against the simulator of #74. `provider-verified`: it answered a real account, and a record says so. */
export type Known = 'documented' | 'simulated' | 'provider-verified';
export interface Proven { readonly simulated: (method: string, path: string) => boolean; /** Operations that a person has tried on a real account. */ readonly verified: readonly string[] }
/** A change. The matrix says that it exists and is not a capability: it needs a plan and an approval, and was never sent to a provider. */
export interface ProposalRow { readonly operation: string; readonly issue: number; readonly call: string; readonly level: 'proposal-only'; readonly evidence: readonly Known[]; readonly risk: string; readonly state: string }

export type Confirmation = 'documented' | 'documented-without-permission' | 'graphql-not-checked' | 'not-found';
export interface CallRow {
  readonly operation: string; readonly issue: number; readonly call: string; readonly official: Confirmation; readonly evidence: readonly Known[]; readonly identity: string; readonly freshness: string; readonly errors: readonly string[]; readonly permissions: readonly string[];
  readonly scope: string; readonly risk: string; readonly paging: string; readonly retries: string; readonly rateClass: string; readonly calls: number; readonly deadlineMs: number; readonly state: string; readonly gives: readonly string[];
}
export interface ServiceRow { readonly service: string; readonly tools: readonly string[]; readonly calls: readonly string[]; readonly state: 'offline' | 'partly-disabled' | 'disabled'; readonly gaps: readonly string[] }
export interface Matrix { readonly schema: typeof MATRIX_SCHEMA; readonly services: readonly ServiceRow[]; readonly notCovered: readonly string[]; readonly calls: readonly CallRow[]; readonly proposals: readonly ProposalRow[] }
export const MATRIX_SCHEMA = 'sceno.cloudflare.capability-matrix/v1';

export interface Owned { readonly issue: number; readonly spec: OperationSpec }
/** Every call to the provider that these operations can cause, and the services that need them. */
export function capabilityMatrix(owned: readonly Owned[], official: readonly OfficialCall[], proven: Proven, changes: readonly Owned[] = []): Matrix {
  const specs = new Map(owned.map((o) => [operationId(o.spec), o])), known = new Map(official.map((c) => [c.call, c]));
  const reach = (id: string, seen = new Set<string>()): string[] => {
    const own = specs.get(id)?.spec;
    if (!own) throw new Error(`not in the catalogue: ${id}`);
    if (seen.has(id)) return [];
    seen.add(id);
    return [...(own.provider.kind === 'rest' || own.provider.kind === 'graphql' ? [id] : []), ...own.uses.flatMap((u) => reach(u, seen))];
  };
  const evidence = (o: OperationSpec): Known[] => {
    const p = o.provider;
    if (p.kind !== 'rest' && p.kind !== 'graphql') return [];
    // The simulator does not know what a query means, so a document says nothing about the provider's datasets.
    const [method, path] = p.kind === 'rest' ? [p.method, p.path] : ['POST', '/graphql'];
    return [...(p.kind === 'rest' && known.get(`${method} ${path}`)?.path ? ['documented' as const] : []), ...(proven.simulated(method, path) ? ['simulated' as const] : []), ...(proven.verified.includes(operationId(o)) ? ['provider-verified' as const] : [])];
  };
  const calls = owned.flatMap(({ issue, spec: o }): CallRow[] => {
    const p = o.provider;
    if (p.kind !== 'rest' && p.kind !== 'graphql') return [];
    const call = p.kind === 'rest' ? `${p.method} ${p.path}` : `POST /graphql ${p.documentId}`, said = known.get(call);
    return [{
      operation: operationId(o), issue, call, official: p.kind === 'graphql' ? 'graphql-not-checked' : !said || said.path === null ? 'not-found' : said.groups === null ? 'documented-without-permission' : 'documented',
      evidence: evidence(o), identity: o.paging ? `${o.paging.stableId} of each item` : 'the assigned resource that was asked for',
      // Lists of the inventory are kept by the session. Everything else is read for the call that needs it.
      freshness: o.feature.state === 'disabled' ? 'never read' : /^inventory\.read-/.test(operationId(o)) ? 'read again after 5 minutes' : 'read for each call', errors: [...o.errors].sort(),
      permissions: o.permissions.candidates.map((c) => `${c.group} (${c.scope})`), scope: o.scope.boundary, risk: o.risk.production, paging: o.paging ? `${o.paging.codec}, at most ${o.paging.maxPages} pages of ${o.paging.pageSize}` : 'one object',
      retries: `${o.retries.max} on ${o.retries.on.join(', ') || 'nothing'}`, rateClass: o.budget.rateClass, calls: o.budget.calls, deadlineMs: o.budget.deadlineMs, state: o.feature.state, gives: [...o.projection.fields.map((f) => f.to), ...o.projection.supplied].sort(),
    }];
  }).sort((a, b) => (a.operation < b.operation ? -1 : 1));
  const services = SERVICES.map((s): ServiceRow => {
    const off = s.tools.filter((t) => specs.get(t)?.spec.feature.state === 'disabled').length;
    return { ...s, calls: [...new Set(s.tools.flatMap((t) => reach(t)))].sort(), state: off === 0 ? 'offline' : off === s.tools.length ? 'disabled' : 'partly-disabled' };
  });
  const proposals = changes.flatMap(({ issue, spec: o }): ProposalRow[] => (o.effect === 'write' && o.provider.kind === 'rest'
    ? [{ operation: operationId(o), issue, call: `${o.provider.method} ${o.provider.path}`, level: 'proposal-only', evidence: evidence(o), risk: o.risk.production, state: o.feature.state }] : [])).sort((a, b) => (a.operation < b.operation ? -1 : 1));
  return { schema: MATRIX_SCHEMA, services, notCovered: NOT_COVERED, calls, proposals };
}
