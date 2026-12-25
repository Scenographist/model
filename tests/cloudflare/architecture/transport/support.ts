import { createHmac } from 'node:crypto';
import { FIXTURE_EPOCH, ManualClock } from '../../../../src/core/clock.ts';
import { sha256 } from '../../../../src/core/digest.ts';
import { ALIAS, compileCatalog, DIGEST, type Fragment, FRAGMENT_SCHEMA, list, object, operation, operationId, pair, REF, request } from '../../../../src/cloudflare/architecture/catalog/index.ts';
import { exampleRef } from '../../../../src/cloudflare/architecture/catalog/examples.ts';
import { type AuditIntent, type AuditOutcome, BoundedTransport, type ResolvedScope, type TransportOptions, type Wire, type WireContext, type WireRequest, type WireResponse } from '../../../../src/cloudflare/architecture/transport/index.ts';
import { type Environment, scopeOf, Simulator, SimulatorClock, type SimulatorOptions, type Tenant } from '../../../../src/cloudflare/verification/simulator/index.ts';

const seen = { kind: 'synthetic' as const, source: 'the simulator of issue 74', readOn: '2026-12-24', sha256: '1'.repeat(64) };
const ROW = object({ ref: REF, nameAlias: ALIAS }, ['nameAlias']);
const ref = exampleRef('row');
export const QUERY = 'query Requests($accountTag: string, $from: Time, $to: Time) { viewer { accounts(filter: { accountTag: $accountTag }) { workersInvocationsAdaptive(limit: 100) { sum { requests } } } } }';
export const UPLOAD = '{"metadata":{"main_module":"index.js"},"artifact":"{{artifact}}"}';
const common = { variant: 'default', discriminator: null, description: 'For a test of the transport.', source: seen, feature: { state: 'offline' as const, reason: null }, scope: { boundary: 'account' as const, targets: ['project' as const] } };
const token = (group: string) => ({ auth: 'account-token' as const, candidates: [{ group, scope: 'account' as const }], evidence: seen });
const budget = { rateClass: 'test', deadlineMs: 10_000, calls: 30, responseBytes: 200_000 };
const fields = (name: string, id = '/id') => [{ from: id, to: 'ref', transform: 'ref' as const }, ...(name ? [{ from: name, to: 'nameAlias', transform: 'alias' as const }] : [])];
const listOf = (tool: string, path: string, collection: string, codec: 'page' | 'cursor' | 'page_token' | 'single', more: { params?: object; sizeParam?: 'limit' | 'per_page'; name?: string; stableId?: string; group?: string } = {}) => operation({
  ...common, tool, input: more.name === '' ? {} : { filter: { nameAlias: ALIAS } }, data: object({ items: list(more.name === '' ? object({ ref: REF }) : ROW, 100) }), provider: { kind: 'rest', method: 'GET', path, params: { ...(path.includes('{account_id}') ? { account_id: 'account.id' as const } : { zone_id: 'zone.id' as const }), ...more.params }, query: {} },
  ...(path.includes('{zone_id}') ? { scope: { boundary: 'zone' as const, targets: ['zone' as const] } } : {}),
  permissions: more.group ? { ...token(more.group), candidates: [{ group: more.group, scope: 'zone' as const }] } : token('Workers Scripts Read'), effect: 'read', projection: { collection, fields: fields(more.name ?? '/name', more.stableId), supplied: [] },
  paging: { codec, maxPages: 10, pageSize: 100, stableId: more.stableId ?? '/id', ...(more.sizeParam ? { sizeParam: more.sizeParam } : {}) }, budget, examples: pair(request('x'), { items: [{ ref }] }),
});
export const DNS = 'dns.records/default', BUCKETS = 'state.buckets/default', KEYS = 'state.keys/default', BUILDS = 'build.list/default', WORKERS = 'worker.names/default', USAGE = 'metrics.usage/default', UP = 'worker.upload/default', ONE = 'd1.database/default';
export const fragment: Fragment = {
  schema: FRAGMENT_SCHEMA, domain: 'transport-tests', issue: 82, seed: false, extends: [],
  operations: [
    listOf('dns.records', '/zones/{zone_id}/dns_records', '', 'page', { group: 'DNS Read' }),
    listOf('state.buckets', '/accounts/{account_id}/r2/buckets', '/buckets', 'cursor', { stableId: '/name' }),
    listOf('state.keys', '/accounts/{account_id}/storage/kv/namespaces/{namespace_id}/keys', '', 'cursor', { params: { namespace_id: 'target.id' }, sizeParam: 'limit', stableId: '/name', name: '' }) /* key names are data, so they are not shown */,
    listOf('build.list', '/accounts/{account_id}/builds/workers/{script}/builds', '', 'page_token', { params: { script: 'target.name' }, name: '/branch' }),
    listOf('worker.names', '/accounts/{account_id}/workers/scripts', '', 'single', { name: '/id' }),
    operation({ ...common, tool: 'd1.database', data: ROW, provider: { kind: 'rest', method: 'GET', path: '/accounts/{account_id}/d1/database/{id}', params: { account_id: 'account.id', id: 'target.id' }, query: {} }, permissions: token('D1 Read'), effect: 'read', projection: { collection: null, fields: [{ from: '/uuid', to: 'ref', transform: 'ref' }, { from: '/name', to: 'nameAlias', transform: 'alias' }], supplied: [] }, paging: null, budget: { ...budget, calls: 3 }, examples: pair(request('x'), { ref }) }),
    operation({ ...common, tool: 'metrics.usage', windowHours: 24, data: object({ items: list(object({ sampleDigest: DIGEST }), 100), unit: { enum: ['requests'] } }), provider: { kind: 'graphql', documentId: 'requests', documentSha256: sha256(QUERY), variables: { accountTag: 'account.id', from: 'request.window.from', to: 'request.window.to' } }, permissions: token('Account Analytics Read'), effect: 'read', projection: { collection: '/viewer/accounts/0/workersInvocationsAdaptive', fields: [{ from: '/sum', to: 'sampleDigest', transform: 'digest' }], supplied: [], beside: ['unit'] }, paging: null, budget: { ...budget, calls: 3 }, examples: pair(request('x', { window: { from: '2026-01-01T00:00:00.000Z', to: '2026-01-01T01:00:00.000Z' } }), { items: [{ sampleDigest: '0'.repeat(64) }], unit: 'requests' }) }),
    operation({ ...common, tool: 'worker.upload', data: object({ ref: REF }), provider: { kind: 'rest', method: 'POST', path: '/accounts/{account_id}/workers/scripts/{script}/versions', params: { account_id: 'account.id', script: 'target.name' }, query: {}, body: { templateId: 'upload', templateSha256: sha256(UPLOAD), values: { artifact: 'plan.artifact' } } }, permissions: token('Workers Scripts Write'), effect: 'write', projection: { collection: null, fields: [{ from: '/id', to: 'ref', transform: 'ref' }], supplied: [] }, paging: null, budget: { ...budget, calls: 1 }, examples: pair(request('x'), { ref }) }),
  ],
};
export const catalog = compileCatalog([fragment], { ungated: true });

const ids = (seed: string): (() => string) => { let n = 0; return () => createHmac('sha256', seed).update(String(n++)).digest('base64url').slice(0, 32); };
export type Audit = { intent: AuditIntent; outcome: AuditOutcome | null };
export function transportOver(wire: Wire, clock: ManualClock, more: Partial<TransportOptions> = {}): { transport: BoundedTransport; audits: Audit[]; claims: string[] } {
  const audits: Audit[] = [], claims: string[] = [], refs = new Map<string, string>(), next = ids('refs');
  const transport = new BoundedTransport({
    catalog, wire, clock, templates: { requests: QUERY, upload: UPLOAD },
    credentials: { lease: async (s) => ({ ref: s.credentialRef, secret: 'scripted-secret' }) },
    refs: { mint: (_s, _o, _f, v) => { const k = JSON.stringify(v); if (!refs.has(k)) refs.set(k, `ref_${next()}`); return refs.get(k)!; } },
    supply: { item: () => ({}), beside: () => ({ unit: 'requests' }) },
    audit: { begin: (intent) => { audits.push({ intent, outcome: null }); }, end: (id, outcome) => { audits.find((a) => a.intent.auditId === id)!.outcome = outcome; } },
    writes: { claim: (_s, o, r) => { if (claims.includes(`${o} ${r}`)) return false; claims.push(`${o} ${r}`); return true; } },
    random: () => 0.5, newId: ids('handles'), ...more,
  });
  return { transport, audits, claims };
}

export const scope = (tenant: Tenant = 'aurora', environment: Environment = 'production', slot = 'read', values: ResolvedScope['values'] = {}): ResolvedScope => {
  const { accountId, zoneId } = scopeOf(tenant, environment);
  return { tenant, subject: 'agent', environment, credentialRef: `${tenant}-${environment}-${slot}`, credentialGeneration: 1, policyRevision: 'policy-1', values: { 'account.id': accountId, 'zone.id': zoneId, 'target.name': 'stage-app', 'plan.artifact': '7'.repeat(64), ...values } };
};
export const params = (n = 1, more: object = {}) => ({ v: 1, requestId: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, target: exampleRef('target'), ...more });

export function simulated(options: SimulatorOptions = {}, more: Partial<TransportOptions> = {}) {
  const clock = new SimulatorClock();
  const sim = new Simulator({ seed: 82, clock, operations: catalog.operations.flatMap((o) => (o.provider.kind === 'rest' ? [{ operationId: operationId(o), method: o.provider.method, path: o.provider.path }] : [{ operationId: operationId(o), method: 'POST', path: '/graphql' }])), ...options });
  const made = transportOver(sim.transport as Wire, clock, { credentials: { lease: async (s) => sim.credentials.resolve(s.credentialRef) }, ...more });
  const run = (op: string, s = scope(), p: object = params(), signal = new AbortController().signal) => sim.settle(made.transport.request(op, s, p as any, signal));
  return { clock, sim, run, ...made };
}

type Reply = Partial<WireResponse> | Error | 'hang' | ((request: WireRequest, context: WireContext) => Partial<WireResponse>);
/** A provider that answers from a script. The last entry repeats. */
export function scripted(replies: readonly Reply[], more: Partial<TransportOptions> = {}) {
  const clock = new ManualClock(FIXTURE_EPOCH), sent: { at: number; request: WireRequest; context: WireContext }[] = [];
  const wire: Wire = {
    async send(r, context) {
      const reply = replies[Math.min(sent.length, replies.length - 1)]!;
      sent.push({ at: clock.now() - FIXTURE_EPOCH, request: r, context });
      if (reply instanceof Error) throw reply;
      if (reply === 'hang') return new Promise(() => {});
      return { status: 200, headers: {}, body: '', ...(typeof reply === 'function' ? reply(r, context) : reply) };
    },
  };
  const made = transportOver(wire, clock, more);
  /** Advances the clock until the call has settled. */
  const run = async (op: string, p: object = params(), signal = new AbortController().signal, s = scope()) => {
    let done = false;
    const result = made.transport.request(op, s, p as any, signal).finally(() => { done = true; });
    result.catch(() => {});
    for (let n = 0; !done && n < 3000; n++) { await new Promise((r) => setImmediate(r)); if (!done) clock.advance(10); }
    if (!done) throw new Error('the call never settled');
    return result;
  };
  return { clock, sent, run, ...made };
}
export const ok = (result: unknown, result_info: object = {}): Partial<WireResponse> => ({ body: JSON.stringify({ success: true, errors: [], messages: [], result, result_info }) });
export const rows = (from: number, count: number) => Array.from({ length: count }, (_, i) => ({ id: `row-${from + i}`, name: `h${from + i}` }));
