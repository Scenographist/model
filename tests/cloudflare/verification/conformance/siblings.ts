/**
 * The inventory (#85), Worker map (#86), state map (#87) and optional services (#88) behind the suite's Broker, on the simulator.
 *
 * Their code lives on other branches, so it is loaded by name when it is there. What this file adds
 * is a bridge that sends each request, because the transport of #82 does not yet return what the
 * readers of #85 need. Results about retries and waiting are therefore about this bridge.
 */
import { existsSync } from 'node:fs';
import type { Json, JsonObject } from '../../../../src/core/json-schema.ts';
import { Refusal } from '../../../../src/core/refusal.ts';
import { TransportFault, type Resource, type Simulator } from '../../../../src/cloudflare/verification/simulator/index.ts';
import { operationOf, type Broker, type BrokerFactory, type Envelope, type Spec, type Who } from '../../../../src/cloudflare/verification/conformance/index.ts';

const root = new URL('../../../../src/cloudflare/', import.meta.url), AT = { catalog: 'architecture/catalog/index.ts', graph: 'inventory/graph/index.ts', map: 'inventory/worker-map/index.ts' }, MORE = { state: 'inventory/state-map/index.ts', capabilities: 'inventory/optional-services/index.ts', metrics: 'signals/analytics/index.ts' };
/** What an operator approved for headers and key names. The third object and the third key lie outside. */
const PREFIXES: Readonly<Record<string, readonly string[]>> = { r2: ['public/'], kv: ['entry-'] };
/** What the product would say about its migrations: one, where the database shows two. */
const HISTORY = JSON.stringify({ version: 1, d1: [{ name: '0001_takes.sql', sha256: 'a'.repeat(64) }], durableObjects: [] });
/** Provider names of kinds, and the simulator's. */
const KIND: Readonly<Record<string, string>> = { project: 'project', account: 'account', zone: 'zone', worker: 'worker', 'pages-project': 'pages', d1: 'd1', r2: 'r2', kv: 'kv', queue: 'queue', 'durable-object': 'do-namespace', 'worker-version': 'version', 'worker-deployment': 'deployment', 'worker-build': 'build', route: 'route', domain: 'domain', 'pages-deployment': 'pages-deployment', 'queue-consumer': 'consumer' };
const TOP = ['worker', 'pages-project', 'd1', 'r2', 'kv', 'queue', 'durable-object'], INSIDE = ['worker-version', 'worker-deployment', 'worker-build', 'route', 'domain', 'pages-deployment', 'queue-consumer'], HELD: Readonly<Record<string, Resource['kind']>> = { r2: 'r2-object', kv: 'kv-key' };
const CODE: Readonly<Record<number, string>> = { 401: 'DENIED', 403: 'DENIED', 404: 'NOT_FOUND', 429: 'THROTTLED' };

export interface Siblings { readonly specs: readonly Spec[]; readonly make: BrokerFactory }
/** Null on a branch that does not have them. */
export async function loadSiblings(): Promise<Siblings | null> {
  if (!Object.values(AT).every((p) => existsSync(new URL(p, root)))) return null;
  const [cat, graph, map] = await Promise.all(Object.values(AT).map((p) => import(new URL(p, root).href) as Promise<any>));
  const [state, capabilities, metrics] = await Promise.all(Object.values(MORE).map((p) => (existsSync(new URL(p, root)) ? import(new URL(p, root).href) as Promise<any> : null)));
  const catalog = cat.compileCatalog(await cat.loadFragments(), { reviewed: cat.loadReviewed() });
  return { specs: structuredClone(catalog.operations), make: ({ sim }) => new Composed(sim, catalog, graph, map, { state, capabilities, metrics }) };
}

interface Session { readonly who: Who; readonly inventory: any; readonly tools: Readonly<Record<string, any>>; readonly top: ReadonlyMap<string, string>; readonly scope: any; readonly approved: { operation: string; until: number }[] }
class Composed implements Broker {
  #events: JsonObject[] = [];
  #audits = true;
  #sessions: Session[] = [];
  #serial = 0;
  /** Until when the provider wants quiet, for each credential. */
  #quiet = new Map<string, number>();
  readonly #templates: Readonly<Record<string, { readonly body: Json }>>;
  #maps = new WeakMap<Session, ReadonlyMap<string, string>>();
  readonly #sim: Simulator; readonly #catalog: any; readonly #graph: any; readonly #map: any; readonly #more: Readonly<Record<'state' | 'capabilities' | 'metrics', any>>;
  constructor(sim: Simulator, catalog: any, graph: any, map: any, more: Readonly<Record<'state' | 'capabilities' | 'metrics', any>>) { this.#sim = sim; this.#catalog = catalog; this.#graph = graph; this.#map = map; this.#more = more; this.#templates = more.state?.TEMPLATES ?? {}; }
  blocked(operation: string): string | null { return operation.startsWith('change.') ? 'no broker offers the planner of #89 yet' : null; }

  /** The assignment is what an operator would write down: this environment's own resources, and nothing else. */
  open(who: Who): Session {
    const sim = this.#sim, mine = sim.resources({ tenant: who.tenant, environment: who.environment }), zone = mine.find((r) => r.kind === 'zone')!, grants = sim.credentialRecord(`${who.tenant}-${who.environment}-read`).permissions, top = new Map<string, string>();
    const resources = TOP.flatMap((kind) => mine.filter((r) => r.kind === KIND[kind]).map((r) => {
      const name = String(r.data['name'] ?? r.data['queue_name'] ?? r.data['title']), providerId = ['worker', 'pages-project', 'r2'].includes(kind) ? name : r.id; top.set(r.id, `${kind} ${providerId}`);
      return { alias: name, kind, account: 'main', providerId, ...(PREFIXES[kind] ? { prefixes: PREFIXES[kind] } : {}) };
    }));
    const scope = Object.freeze({ project: who.tenant, environment: who.environment, policyRevision: 'policy-1', credentialGeneration: 1, expiresAt: Number.MAX_SAFE_INTEGER, accounts: [{ alias: 'main', accountId: zone.accountId, grants }], zones: [{ alias: String(zone.data['name']), zoneId: zone.id, account: 'main', grants }], resources, allowedOps: this.#catalog.operations.map(operationOf) });
    const approved: Session['approved'] = [], key = new Uint8Array(32).fill(7);
    const inventory = this.#graph.createInventory({
      session: { subject: who.subject, project: who.tenant, environment: who.environment, expiresAt: Number.MAX_SAFE_INTEGER }, scopes: { current: () => scope }, clock: sim.clock, catalog: this.#catalog, declaration: null, refKey: key,
      policy: { authorize: (_s: unknown, _r: string, a: { operationId: string; risk: string }) => (a.risk === 'R' ? 'read' : approved.some((g) => g.operation === a.operationId && g.until > sim.clock.now()) ? 'approved' : 'needsGrant') },
      audit: { record: (e: JsonObject) => { if (!this.#audits) return null; const ref = `ref_audit-${String(this.#events.length).padStart(16, '0')}`; this.#events.push({ ...e, ref }); return ref; } },
      transport: { request: (...a: [string, any, JsonObject, AbortSignal, string?]) => this.#send(who, ...a) }, random: () => `c${String(++this.#serial).padStart(24, '0')}`,
      readers: { ...this.#graph.READERS, ...this.#more.state?.STATE_READERS, 'pages-project': this.#map.readPagesProjects },
    });
    const s: Session = { who, inventory, scope, top, approved, tools: {
      worker: this.#map.createWorkerMap({ session: inventory.session, worker: null, pages: null }), state: this.#more.state?.createStateMap({ session: inventory.session, worker: null, history: this.#more.state.migrationHistory(HISTORY), schema: null }),
      metrics: this.#more.metrics?.createMetrics({ session: inventory.session }),
      capability: this.#more.capabilities?.createCapabilities({ session: inventory.session, profile: null }),
    } };
    this.#sessions.push(s); return s;
  }

  async #send(who: Who, operationId: string, scope: any, params: JsonObject, signal: AbortSignal, next?: string): Promise<unknown> {
    const sim = this.#sim, op = this.#catalog.operations.find((o: Spec) => operationOf(o) === operationId), size = op.paging?.codec === 'single' ? undefined : op.paging?.pageSize;
    const document = op.provider.kind === 'graphql' ? this.#more.metrics.allDocuments().find((d: { id: string }) => d.id === op.provider.documentId) : null;
    const path = document ? '/graphql' : op.provider.path.replace(/\{(\w+)\}/g, (_: string, n: string) => encodeURIComponent(n === 'account_id' ? scope.accountId : n === 'zone_id' ? scope.zoneId : scope.path[n]));
    const query: Record<string, string | number> = { ...Object.fromEntries(Object.keys(op.provider.query ?? {}).map((k) => [k, k === 'account.id' ? scope.accountId : params[k]])), ...(size ? { [op.paging.sizeParam]: size, ...(op.paging.codec === 'cursor' ? (next === undefined ? {} : { cursor: next }) : { page: Number(next ?? 1) }) } : {}) };
    const body = document ? { query: document.text, variables: Object.fromEntries(Object.keys(op.provider.variables).map((k) => [k, k === 'accountTag' ? scope.accountId : k === 'zoneTag' ? scope.zoneId : params[k] ?? scope.path[k]])) } : op.provider.body ? this.#templates[op.provider.body.templateId]?.body : undefined;
    for (let attempt = 1; ; attempt++) {
      const id = `s6-${++this.#serial}`, fail = (code: string) => ({ ok: false, code, requestId: null });
      let reply;
      const slot = `${who.tenant}-${who.environment}-read`; if ((this.#quiet.get(slot) ?? 0) > sim.clock.now()) return fail('THROTTLED');
      try { reply = await sim.transport.send({ operationId, method: document ? 'POST' : op.provider.method, path, query, ...(body ? { body } : {}) }, { credential: sim.credentials.resolve(slot)!, requestId: id, signal, timeoutMs: 5000 }); }
      catch (e) { if (!(e instanceof TransportFault)) throw e; if (e.code !== 'CONNECTION_RESET' || attempt === 3) return fail(e.code === 'CONNECTION_RESET' ? 'UNAVAILABLE' : 'TIMEOUT'); continue; }
      const wait = Number(reply.headers['retry-after'] ?? 0) * 1000;
      if ((reply.status === 503 || reply.status === 429) && attempt < 3 && wait <= 5000) { await new Promise<void>((done) => { const stop = sim.clock.after(wait || 200, done); signal.addEventListener('abort', () => { stop(); done(); }, { once: true }); }); if (!signal.aborted) continue; }
      if (reply.status === 429) this.#quiet.set(slot, sim.clock.now() + wait);
      if (reply.status !== 200) return fail(CODE[reply.status] ?? 'PROVIDER');
      if (operationId === 'worker.inspect/sourceDigest' && !reply.headers['content-type']!.includes('json')) return { ok: true, result: { contentType: reply.headers['content-type'], body: new TextEncoder().encode(reply.body) }, next: null, requestId: null };
      let answer: any; try { answer = JSON.parse(reply.body); } catch { return fail('PROVIDER'); }
      if (document) return answer?.data ? { ok: true, result: answer.data, next: null, requestId: null, partialErrors: answer.errors?.length ?? 0 } : fail(answer?.errors?.some((e: any) => e.extensions?.code === 'authz') ? 'DENIED' : 'PROVIDER');
      if (answer?.success !== true) return fail('PROVIDER');
      const info = answer.result_info ?? {}, more = op.paging?.codec === 'cursor' ? info.cursor || null : size && info.page < info.total_pages ? String(info.page + 1) : null;
      return { ok: true, result: answer.result, next: more, requestId: null };
    }
  }

  /** Every reference this session could have given out, with the resource behind it. */
  #known(s: Session): ReadonlyMap<string, string> {
    const old = this.#maps.get(s); if (old) return old;
    const out = new Map<string, string>([[s.inventory.projectRef(), s.who.tenant]]), refOf = s.inventory.session.refOf as (key: string) => string, { accounts: [account], zones: [zone], resources } = s.scope, g = this.#graph, sim = this.#sim;
    out.set(refOf(g.nodeKey(s.scope, account.accountId, null, { kind: 'account', providerId: account.accountId })), account.accountId);
    out.set(refOf(g.nodeKey(s.scope, account.accountId, null, { kind: 'zone', providerId: zone.zoneId })), zone.zoneId);
    for (const r of resources) {
      const id = [...s.top].find(([, v]) => v === `${r.kind} ${r.providerId}`)![0]; out.set(refOf(g.nodeKey(s.scope, account.accountId, null, r)), id);
      for (const kind of INSIDE) for (const c of sim.resources({ kind: KIND[kind] as Resource['kind'] })) out.set(refOf(g.childKeyOf({ scope: s.scope, on: r }, kind, c.id)), c.id);
      if (HELD[r.kind]) for (const h of sim.resources({ parent: id })) out.set(refOf(JSON.stringify(['held', g.nodeKey(s.scope, account.accountId, null, r), h.data[r.kind === 'r2' ? 'key' : 'name']])), h.id);
    }
    this.#maps.set(s, out); return out;
  }
  handle(session: unknown, { id }: { kind: string; id: string }): string | null { return [...this.#known(session as Session)].find(([, v]) => v === id)?.[0] ?? null; }
  reveal(handle: string): string | null { for (const s of this.#sessions) { const id = this.#known(s).get(handle); if (id !== undefined) return id; } return null; }
  approve(session: unknown, envelope: Envelope, { validMs }: { validMs: number }): void {
    const name = `${envelope.tool}/${String(envelope.input['view'] ?? envelope.input['kind'] ?? envelope.input['series'])}`, op = this.#catalog.operations.find((o: Spec) => operationOf(o) === name);
    // An approval covers the calls that the tool is made of. The policy engine of #75 decides the same from `uses`.
    for (const operation of [name, ...(op?.uses ?? [])]) (session as Session).approved.push({ operation, until: this.#sim.clock.now() + validMs });
  }
  /** These tools take no signal, so a cancellation can only be seen before the start. */
  async call({ tool, input }: Envelope, session: unknown, signal: AbortSignal): Promise<unknown> {
    const s = session as Session, requestId = input['requestId'];
    const no = (status: string, code: string) => ({ v: 1, requestId, status, evidenceRefs: [], observedAt: new Date(this.#sim.clock.now()).toISOString(), warnings: [], auditId: String(this.#events.at(-1)?.['ref'] ?? `ref_${'0'.repeat(16)}`), error: { code, retryable: false } });
    if (signal.aborted) return no('unavailable', 'UNAVAILABLE');
    try { return await (s.tools[tool.split('.')[0]!] ?? s.inventory).call(tool, input); } catch (e) {
      if (!(e instanceof Refusal)) throw e;
      return e.code === 'AUDIT_UNAVAILABLE' ? no('unavailable', 'UNAVAILABLE') : no('denied', 'INVALID');
    }
  }
  audit(): readonly unknown[] { return this.#events; }
  breakAudit(): void { this.#audits = false; }
}
