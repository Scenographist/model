/**
 * The reading tools (#85, #86, #87, #88, #90, #91) on the bounded transport (#82), behind the suite's Broker, on the simulator.
 *
 * Their code lives on other branches, so it is loaded by name when it is there. What this file adds is
 * what a host adds: who is assigned what, credentials, and a memory for audit events.
 */
import { existsSync } from 'node:fs';
import type { JsonObject } from '../../../../src/core/json-schema.ts';
import { Refusal } from '../../../../src/core/refusal.ts';
import type { Resource, Simulator } from '../../../../src/cloudflare/verification/simulator/index.ts';
import { operationOf, type Broker, type BrokerFactory, type Envelope, type Spec, type Who } from '../../../../src/cloudflare/verification/conformance/index.ts';

const root = new URL('../../../../src/cloudflare/', import.meta.url), AT = { catalog: 'architecture/catalog/index.ts', graph: 'inventory/graph/index.ts', map: 'inventory/worker-map/index.ts', transport: 'architecture/transport/index.ts' }, MORE = { state: 'inventory/state-map/index.ts', capabilities: 'inventory/optional-services/index.ts', metrics: 'signals/analytics/index.ts', controls: 'posture/controls/index.ts' };
/** What an operator approved for headers and key names. The third object and the third key lie outside. */
const PREFIXES: Readonly<Record<string, readonly string[]>> = { r2: ['public/'], kv: ['entry-'] };
/** What the product would say about its migrations: one, where the database shows two. */
const HISTORY = JSON.stringify({ version: 1, d1: [{ name: '0001_takes.sql', sha256: 'a'.repeat(64) }], durableObjects: [] });
/** Provider names of kinds, and the simulator's. */
const KIND: Readonly<Record<string, string>> = { project: 'project', account: 'account', zone: 'zone', worker: 'worker', 'pages-project': 'pages', d1: 'd1', r2: 'r2', kv: 'kv', queue: 'queue', 'durable-object': 'do-namespace', 'worker-version': 'version', 'worker-deployment': 'deployment', 'worker-build': 'build', route: 'route', domain: 'domain', 'pages-deployment': 'pages-deployment', 'queue-consumer': 'consumer', 'dns-record': 'dns', ruleset: 'ruleset', 'access-app': 'access-app', 'api-operation': 'api-operation', 'gateway-rule': 'gateway-rule' };
/** What a zone's rows belong to. Of the DNS records only two are assigned. */
const ZONED = ['dns-record', 'ruleset', 'api-operation'], CONTROLLED = [...ZONED, 'access-app', 'gateway-rule'];
const TOP = ['worker', 'pages-project', 'd1', 'r2', 'kv', 'queue', 'durable-object'], INSIDE = ['worker-version', 'worker-deployment', 'worker-build', 'route', 'domain', 'pages-deployment', 'queue-consumer'], HELD: Readonly<Record<string, Resource['kind']>> = { r2: 'r2-object', kv: 'kv-key' };

export interface Siblings { readonly specs: readonly Spec[]; readonly make: BrokerFactory }
/** Null on a branch that does not have them. */
export async function loadSiblings(): Promise<Siblings | null> {
  if (!Object.values(AT).every((p) => existsSync(new URL(p, root)))) return null;
  const [cat, graph, map, transport] = await Promise.all(Object.values(AT).map((p) => import(new URL(p, root).href) as Promise<any>));
  const [state, capabilities, metrics, controls] = await Promise.all(Object.values(MORE).map((p) => (existsSync(new URL(p, root)) ? import(new URL(p, root).href) as Promise<any> : null)));
  if (!graph.overTransport) return null;
  const catalog = cat.compileCatalog(await cat.loadFragments(), { reviewed: cat.loadReviewed() });
  return { specs: structuredClone(catalog.operations), make: ({ sim }) => new Composed(sim, catalog, graph, map, { transport, state, capabilities, metrics, controls }) };
}

interface Session { readonly who: Who; readonly inventory: any; readonly tools: Readonly<Record<string, any>>; readonly top: ReadonlyMap<string, string>; readonly scope: any; readonly approved: { operation: string; until: number }[] }
class Composed implements Broker {
  #events: JsonObject[] = [];
  #audits = true;
  #sessions: Session[] = [];
  #serial = 0;
  readonly #templates: Readonly<Record<string, string>>;
  #maps = new WeakMap<Session, ReadonlyMap<string, string>>();
  readonly #sim: Simulator; readonly #catalog: any; readonly #graph: any; readonly #map: any; readonly #more: Readonly<Record<'transport' | 'state' | 'capabilities' | 'metrics' | 'controls', any>>;
  constructor(sim: Simulator, catalog: any, graph: any, map: any, more: Readonly<Record<'transport' | 'state' | 'capabilities' | 'metrics' | 'controls', any>>) { this.#sim = sim; this.#catalog = catalog; this.#graph = graph; this.#map = map; this.#more = more; this.#templates = { ...Object.fromEntries(Object.entries(more.state?.TEMPLATES ?? {}).map(([k, v]: [string, any]) => [k, v.text ?? JSON.stringify(v.body)])), ...Object.fromEntries((more.metrics?.allDocuments() ?? []).map((d: { id: string; text: string }) => [d.id, d.text])) }; }
  blocked(operation: string): string | null { return operation.startsWith('change.') ? 'no broker offers the planner of #89 yet' : /^worker\.(build|deploy)\//.test(operation) ? 'no broker offers the release of #96 yet' : null; }

  /** The assignment is what an operator would write down: this environment's own resources, and nothing else. */
  open(who: Who): Session {
    const sim = this.#sim, mine = sim.resources({ tenant: who.tenant, environment: who.environment }), zone = mine.find((r) => r.kind === 'zone')!, grants = sim.credentialRecord(`${who.tenant}-${who.environment}-read`).permissions, top = new Map<string, string>();
    const alias = String(zone.data['name']), resources = [...TOP, ...(this.#more.controls ? CONTROLLED : [])].flatMap((kind) => mine.filter((r) => r.kind === KIND[kind]).slice(0, kind === 'dns-record' ? 2 : undefined).map((r, i) => {
      const name = CONTROLLED.includes(kind) ? `${kind}-${i + 1}` : String(r.data['name'] ?? r.data['queue_name'] ?? r.data['title']), providerId = ['worker', 'pages-project', 'r2'].includes(kind) ? name : r.id; top.set(r.id, `${kind} ${providerId}`);
      return { alias: name, kind, account: 'main', providerId, ...(ZONED.includes(kind) ? { zone: alias } : {}), ...(PREFIXES[kind] ? { prefixes: PREFIXES[kind] } : {}) };
    }));
    const scope = Object.freeze({ project: who.tenant, environment: who.environment, policyRevision: 'policy-1', credentialGeneration: 1, expiresAt: Number.MAX_SAFE_INTEGER, accounts: [{ alias: 'main', accountId: zone.accountId, grants }], zones: [{ alias, zoneId: zone.id, account: 'main', grants }], resources, allowedOps: this.#catalog.operations.map(operationOf) });
    const approved: Session['approved'] = [], key = new Uint8Array(32).fill(7);
    const inventory = this.#graph.createInventory({
      session: { subject: who.subject, project: who.tenant, environment: who.environment, expiresAt: Number.MAX_SAFE_INTEGER }, scopes: { current: () => scope }, clock: sim.clock, catalog: this.#catalog, declaration: null, refKey: key,
      policy: { authorize: (_s: unknown, _r: string, a: { operationId: string; risk: string }) => (a.risk === 'R' ? 'read' : approved.some((g) => g.operation === a.operationId && g.until > sim.clock.now()) ? 'approved' : 'needsGrant') },
      audit: { record: (e: JsonObject) => { if (!this.#audits) return null; const ref = `ref_audit-${String(this.#events.length).padStart(16, '0')}`; this.#events.push({ ...e, ref }); return ref; } },
      transport: this.#transport(who), random: () => `c${String(++this.#serial).padStart(24, '0')}`,
      readers: { ...this.#graph.READERS, ...this.#more.state?.STATE_READERS, 'pages-project': this.#map.readPagesProjects },
    });
    const s: Session = { who, inventory, scope, top, approved, tools: {
      worker: this.#map.createWorkerMap({ session: inventory.session, worker: null, pages: null }), state: this.#more.state?.createStateMap({ session: inventory.session, worker: null, history: this.#more.state.migrationHistory(HISTORY), schema: null }),
      metrics: this.#more.metrics?.createMetrics({ session: inventory.session }),
      controls: this.#more.controls?.createControls({ session: inventory.session }),
      capability: this.#more.capabilities?.createCapabilities({ session: inventory.session, profile: null }),
    } };
    this.#sessions.push(s); return s;
  }

  #transport(who: Who): unknown {
    const sim = this.#sim, credentialRef = `${who.tenant}-${who.environment}-read`, id = () => `s${String(++this.#serial).padStart(31, '0')}`;
    return this.#graph.overTransport({
      catalog: this.#catalog, wire: sim.transport, content: ['worker.read-source/default'], newRequestId: () => `00000000-0000-4000-8000-${String(++this.#serial).padStart(12, '0')}`,
      asker: () => ({ tenant: who.tenant, subject: who.subject, environment: who.environment, credentialRef, credentialGeneration: 1, policyRevision: 'policy-1' }),
      bounded: (wire: unknown) => new this.#more.transport.BoundedTransport({
        catalog: this.#catalog, wire, clock: sim.clock, templates: this.#templates, random: () => 0.5, newId: id, credentials: { lease: async () => sim.credentials.resolve(credentialRef) },
        refs: { mint: () => `ref_${id()}` }, supply: { item: () => ({}) }, audit: { begin: () => { if (!this.#audits) throw new Error('no ledger'); }, end: () => {} },
      }),
    });
  }

  /** Every reference this session could have given out, with the resource behind it. */
  #known(s: Session): ReadonlyMap<string, string> {
    const old = this.#maps.get(s); if (old) return old;
    const out = new Map<string, string>([[s.inventory.projectRef(), s.who.tenant]]), refOf = s.inventory.session.refOf as (key: string) => string, { accounts: [account], zones: [zone], resources } = s.scope, g = this.#graph, sim = this.#sim;
    out.set(refOf(g.nodeKey(s.scope, account.accountId, null, { kind: 'account', providerId: account.accountId })), account.accountId);
    out.set(refOf(g.nodeKey(s.scope, account.accountId, null, { kind: 'zone', providerId: zone.zoneId })), zone.zoneId);
    for (const r of resources) {
      const id = [...s.top].find(([, v]) => v === `${r.kind} ${r.providerId}`)![0]; out.set(refOf(g.nodeKey(s.scope, account.accountId, r.zone === undefined ? null : zone.zoneId, r)), id);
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
  /** Not every tool takes the signal yet. One that ignores it shows up in the cancellation check. */
  async call({ tool, input }: Envelope, session: unknown, signal: AbortSignal): Promise<unknown> {
    const s = session as Session, requestId = input['requestId'];
    const no = (status: string, code: string) => ({ v: 1, requestId, status, evidenceRefs: [], observedAt: new Date(this.#sim.clock.now()).toISOString(), warnings: [], auditId: String(this.#events.at(-1)?.['ref'] ?? `ref_${'0'.repeat(16)}`), error: { code, retryable: false } });
    if (signal.aborted) return no('unavailable', 'UNAVAILABLE');
    try { return await (s.tools[tool.split('.')[0]!] ?? s.inventory).call(tool, input, signal); } catch (e) {
      if (!(e instanceof Refusal)) throw e;
      return e.code === 'AUDIT_UNAVAILABLE' ? no('unavailable', 'UNAVAILABLE') : no('denied', 'INVALID');
    }
  }
  audit(): readonly unknown[] { return this.#events; }
  breakAudit(): void { this.#audits = false; }
}
