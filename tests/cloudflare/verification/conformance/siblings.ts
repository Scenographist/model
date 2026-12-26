/**
 * The reading tools (#85, #86, #87, #88, #90, #91) on the bounded transport (#82), behind the suite's Broker, on the simulator.
 *
 * With `identity`, the profile (#75), the policy engine (#83) and the ledger (#84) decide and record, through
 * the guard of #85. Without it, a list of approvals and a list of events stand in for them.
 *
 * Their code lives on other branches, so it is loaded by name when it is there. What this file adds is
 * what a host adds: who is assigned what, credentials, and a memory for audit events.
 */
import { existsSync, readFileSync } from 'node:fs';
import type { JsonObject } from '../../../../src/core/json-schema.ts';
import { Refusal } from '../../../../src/core/refusal.ts';
import type { Resource, Simulator } from '../../../../src/cloudflare/verification/simulator/index.ts';
import { loadErrorMap, loadExpectations, loadRequests, operationOf, runConformance, type Broker, type BrokerFactory, type Envelope, type Report, type Spec, type Who } from '../../../../src/cloudflare/verification/conformance/index.ts';

const root = new URL('../../../../src/cloudflare/', import.meta.url), AT = { catalog: 'architecture/catalog/index.ts', graph: 'inventory/graph/index.ts', map: 'inventory/worker-map/index.ts', transport: 'architecture/transport/index.ts' }, MORE = { state: 'inventory/state-map/index.ts', capabilities: 'inventory/optional-services/index.ts', metrics: 'signals/analytics/index.ts', controls: 'posture/controls/index.ts' };
/** What cannot be asked yet, and why. */
const BLOCKED: readonly (readonly [RegExp, string])[] = [
  [/^change\./, 'no broker offers the planner of #89 yet'], [/^(release\.promote|worker\.rollback)\//, 'no broker offers the release of #99 yet'], [/^worker\.(build|deploy)\//, 'no broker offers the release of #96 yet'], [/^state\.(create|configure)\//, 'no broker offers the changes of #97 yet'], [/^edge\.configure\//, 'no broker offers the changes of #98 yet'],
  [/^posture\./, 'the suite does not capture a snapshot or set up a baseline for #95 yet'], [/^job\./, 'this composition has no jobs of #100, see locals.ts'], [/^(usage|health)\.inspect\//, 'this composition has no facts for #92 and #93, see locals.ts'],
  [/^identity\.inspect\//, 'this composition has no installed profile of #75, see inspections.ts'],
];
/** Names of the profile's form. */
const aliasOf = (name: unknown): string => String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const HOUR = 3_600_000, WHO = ['identity/policy/synthetic.ts', 'identity/audit/index.ts'];
/** What an operator approved for headers and key names. The third object and the third key lie outside. */
const PREFIXES: Readonly<Record<string, readonly string[]>> = { r2: ['public/'], kv: ['entry-'] };
/** What the product would say about its migrations: one, where the database shows two. */
const HISTORY = JSON.stringify({ version: 1, d1: [{ name: '0001_takes.sql', sha256: 'a'.repeat(64) }], durableObjects: [] });
/** Provider names of kinds, and the simulator's. */
const KIND: Readonly<Record<string, string>> = { project: 'project', account: 'account', zone: 'zone', worker: 'worker', 'pages-project': 'pages', d1: 'd1', r2: 'r2', kv: 'kv', queue: 'queue', 'durable-object': 'do-namespace', 'worker-version': 'version', 'worker-deployment': 'deployment', 'worker-build': 'build', route: 'route', domain: 'domain', 'pages-deployment': 'pages-deployment', 'queue-consumer': 'consumer', 'dns-record': 'dns', ruleset: 'ruleset', 'access-app': 'access-app', 'api-operation': 'api-operation', vectorize: 'vectorize', 'ai-gateway': 'ai-gateway', workflow: 'workflow', container: 'container', 'gateway-rule': 'gateway-rule' };
/** What a zone's rows belong to. Of the DNS records only two are assigned. */
const ZONED = ['dns-record', 'ruleset', 'api-operation'], CONTROLLED = [...ZONED, 'access-app', 'gateway-rule'];
/** What the optional services of #88 hold, in a world that has them. */
const OPTIONAL = ['vectorize', 'ai-gateway', 'workflow', 'container'], NAMED = ['worker', 'pages-project', 'r2', 'vectorize', 'workflow'];
const TOP = ['worker', 'pages-project', 'd1', 'r2', 'kv', 'queue', 'durable-object'], INSIDE = ['worker-version', 'worker-deployment', 'worker-build', 'route', 'domain', 'pages-deployment', 'queue-consumer'], HELD: Readonly<Record<string, Resource['kind']>> = { r2: 'r2-object', kv: 'kv-key' };

/** The five optional services switched on, in a world that holds one of each. Only they are asked. */
export async function checkOptional(profiles?: readonly string[], identity = false, more: { readonly checks?: readonly string[]; readonly make?: (made: BrokerFactory) => BrokerFactory } = {}): Promise<Report> {
  const found = await loadSiblings({ identity, optional: true });
  if (!found) throw new Error('a part of the connector is missing');
  const expectations = loadExpectations(`${HERE}expectations.optional.json`);
  // The other operations stay in the catalogue, since the broker needs them, but they are switched off here.
  const specs = found.specs.map((s) => (s.tool === 'capability.inspect' || s.tool.startsWith('capability.read-') ? s : { ...s, feature: { ...s.feature, state: 'disabled' } }));
  const make: BrokerFactory = (g) => (more.make?.(found.make) ?? found.make)({ ...g, specs: found.specs });
  return runConformance({ subject: `optional services${identity ? ' under identity' : ''}`, specs, make, world: { optionalServices: true }, expectations, errors: loadErrorMap(`${HERE}errors.json`), requests: loadRequests(`${HERE}requests.json`), ...(profiles ? { profiles } : {}), ...(more.checks ? { checks: more.checks } : {}) });
}

/** The same, compared with the list of known failures. */
export async function againstOptional(profiles?: readonly string[], identity = false): Promise<{ readonly fresh: readonly string[]; readonly gone: readonly string[]; readonly report: Report }> {
  const known = (JSON.parse(readFileSync(`${HERE}known-failures.json`, 'utf8')) as { optional: { operation: string; check: string; detail: string }[] }).optional.map((k) => `${k.operation} ${k.check}: ${k.detail}`), report = await checkOptional(profiles, identity);
  const found = [...new Set(report.rows.filter((r) => r.outcome === 'failed').map((r) => `${r.operation} ${r.check}: ${r.detail}`))];
  return { fresh: found.filter((f) => !known.includes(f)), gone: known.filter((k) => !found.includes(k)), report };
}

export interface Siblings { readonly specs: readonly Spec[]; readonly make: BrokerFactory }
/** Null on a branch that does not have them. */
/** Whether each optional part is there too. A moved file would otherwise only make fewer tests. */
export const partsPresent = (): boolean => [...Object.values(AT), ...Object.values(MORE), ...WHO].every((p) => existsSync(new URL(p, root)));
export async function loadSiblings({ identity = false, optional = false } = {}): Promise<Siblings | null> {
  if (!Object.values(AT).every((p) => existsSync(new URL(p, root)))) return null;
  const [cat, graph, map, transport] = await Promise.all(Object.values(AT).map((p) => import(new URL(p, root).href) as Promise<any>));
  const [state, capabilities, metrics, controls] = await Promise.all(Object.values(MORE).map((p) => (existsSync(new URL(p, root)) ? import(new URL(p, root).href) as Promise<any> : null)));
  if (!graph.overTransport) return null;
  const who = identity ? await Promise.all(WHO.map((p) => (existsSync(new URL(p, root)) ? import(new URL(p, root).href) as Promise<any> : null))) : [];
  if (identity && !(graph.underIdentity && who.every(Boolean))) return null;
  const catalog = cat.compileCatalog(await cat.loadFragments(), { reviewed: cat.loadReviewed() });
  return { specs: structuredClone(catalog.operations), make: ({ sim, tamper }: Parameters<BrokerFactory>[0] & { readonly tamper?: (desk: any) => void }) => new Composed(sim, cat, catalog, graph, map, { transport, state, capabilities, metrics, controls, ...(optional ? { optional } : {}), ...(identity ? { policy: who[0], ledger: who[1], tamper } : {}) }) };
}

type Part = 'transport' | 'state' | 'capabilities' | 'metrics' | 'controls' | 'policy' | 'ledger' | 'tamper' | 'optional';
/** One project and environment under the real profile, policy and ledger. */
interface Desk { readonly policy: any; readonly journal: any; ledger: any; ready: Promise<void>; /** Observes every assigned id again and checks the token, as a host does now and then. */ readonly refresh: () => Promise<void> }
const HERE = 'contracts/cloudflare/verification/conformance/';
interface Known { readonly only?: 'identity' | 'stand-in'; readonly operations: string[] | '*'; readonly check: string[]; readonly details: string[] | '*' }
/** What fails and is not on the list of known failures, and what is on the list and no longer fails. */
export async function againstKnown(siblings: Siblings, run: { readonly subject: string; readonly profiles: readonly string[]; readonly checks?: readonly string[]; readonly identity?: boolean }): Promise<{ readonly fresh: readonly string[]; readonly gone: readonly unknown[]; readonly totals: Report['totals']; readonly blocked: Readonly<Record<string, readonly string[]>> }> {
  const known = (JSON.parse(readFileSync(`${HERE}known-failures.json`, 'utf8')) as { failures: Known[] }).failures.filter((k) => (!k.only || k.only === (run.identity ? 'identity' : 'stand-in')) && (!run.checks || k.check.some((c) => run.checks!.includes(c)))), met = new Set<Known>();
  const { identity: _, ...options } = run, report = await runConformance({ ...options, ...siblings, expectations: loadExpectations(`${HERE}expectations.catalog.json`), errors: loadErrorMap(`${HERE}errors.json`), requests: loadRequests(`${HERE}requests.json`) });
  const fresh = report.rows.filter((r) => r.outcome === 'failed').flatMap((r) => r.detail!.split('; ').filter((d) => {
    const why = known.filter((k) => (k.operations === '*' || k.operations.includes(r.operation)) && k.check.includes(r.check) && (k.details === '*' || k.details.includes(d))); why.forEach((k) => met.add(k)); return !why.length;
  }).map((d) => `${r.operation} ${r.check}: ${d}`));
  return { fresh: [...new Set(fresh)], gone: known.filter((k) => !met.has(k)), totals: report.totals, blocked: Object.fromEntries([...new Set(report.rows.filter((r) => r.outcome === 'blocked').map((r) => r.operation))].map((o) => [o, report.rows.filter((r) => r.operation === o && r.outcome === 'blocked').map((r) => r.detail!)])) };
}

interface Session { readonly who: Who; readonly inventory: any; readonly tools: Readonly<Record<string, any>>; readonly top: ReadonlyMap<string, string>; readonly scope: any; readonly approved: { operation: string; until: number }[]; readonly guard: any; readonly identity: any; readonly desk: Desk | null }
class Composed implements Broker {
  #events: JsonObject[] = [];
  #audits = true;
  #sessions: Session[] = [];
  readonly #desks = new Map<string, Desk>();
  #serial = 0;
  readonly #templates: Readonly<Record<string, string>>;
  #own = new WeakMap<Session, ReadonlyMap<string, string>>();
  #maps = new WeakMap<Session, ReadonlyMap<string, string>>();
  readonly #sim: Simulator; readonly #cat: any; readonly #catalog: any; readonly #graph: any; readonly #map: any; readonly #more: Readonly<Partial<Record<Part, any>>>;
  constructor(sim: Simulator, cat: any, catalog: any, graph: any, map: any, more: Readonly<Partial<Record<Part, any>>>) { this.#sim = sim; this.#cat = cat; this.#catalog = catalog; this.#graph = graph; this.#map = map; this.#more = more; this.#templates = { ...Object.fromEntries(Object.entries(more.state?.TEMPLATES ?? {}).map(([k, v]: [string, any]) => [k, v.text ?? JSON.stringify(v.body)])), ...Object.fromEntries((more.metrics?.allDocuments() ?? []).map((d: { id: string; text: string }) => [d.id, d.text])) }; }
  blocked(operation: string): string | null { return BLOCKED.find(([p]) => p.test(operation))?.[1] ?? null; }

  /** The assignment is what an operator would write down: this environment's own resources, and nothing else. */
  open(who: Who): Session {
    const sim = this.#sim, mine = sim.resources({ tenant: who.tenant, environment: who.environment }), zone = mine.find((r) => r.kind === 'zone')!, grants = sim.credentialRecord(`${who.tenant}-${who.environment}-read`).permissions, top = new Map<string, string>();
    const alias = aliasOf(zone.data['name']), resources = [...TOP, ...(this.#more.controls ? CONTROLLED : []), ...(this.#more.optional ? OPTIONAL : [])].flatMap((kind) => mine.filter((r) => r.kind === KIND[kind]).slice(0, kind === 'dns-record' ? 2 : undefined).map((r, i) => {
      const name = CONTROLLED.includes(kind) || kind === 'container' ? `${kind}-${i + 1}` : String((kind === 'ai-gateway' ? r.data['id'] : r.data['name']) ?? r.data['queue_name'] ?? r.data['title']), providerId = kind === 'ai-gateway' || NAMED.includes(kind) ? name : r.id; top.set(r.id, `${kind} ${providerId}`);
      return { alias: aliasOf(name), kind, account: 'main', providerId, ...(ZONED.includes(kind) ? { zone: alias } : {}), ...(PREFIXES[kind] ? { prefixes: PREFIXES[kind] } : {}) };
    }));
    const scope = Object.freeze({ project: who.tenant, environment: who.environment, policyRevision: 'policy-1', credentialGeneration: 1, expiresAt: Number.MAX_SAFE_INTEGER, accounts: [{ alias: 'main', accountId: zone.accountId, grants }], zones: [{ alias, zoneId: zone.id, account: 'main', grants }], resources, allowedOps: this.#catalog.operations.map(operationOf) });
    const approved: Session['approved'] = [], key = new Uint8Array(32).fill(7), desk = this.#more.policy ? this.#desk(who, scope) : null, stated = Object.fromEntries(resources.flatMap((r) => ('prefixes' in r ? [[r.alias, { prefixes: r.prefixes }]] : [])));
    const identity = desk && desk.policy.session('observer', { subject: `agent:${who.subject}`, entitlements: ['sensitive-read'], expiresAt: new Date(sim.clock.now() + 7 * HOUR).toISOString() });
    const guard = desk && this.#graph.underIdentity({ catalog: this.#catalog, clock: sim.clock, authority: desk.policy.t.authority, engine: desk.policy.engine, identity, audited: { run: (...a: unknown[]) => new this.#more.ledger.AuditedPolicy({ engine: desk.policy.engine, ledger: desk.ledger, authority: desk.policy.t.authority, clock: sim.clock, plan: () => null }).run(...a) }, stated });
    const inventory = this.#graph.createInventory({
      session: { subject: who.subject, project: who.tenant, environment: who.environment, expiresAt: Number.MAX_SAFE_INTEGER }, scopes: { current: () => scope }, clock: sim.clock, catalog: this.#catalog, declaration: null, refKey: key,
      policy: { authorize: (_s: unknown, _r: string, a: { operationId: string; risk: string }) => (a.risk === 'R' ? 'read' : approved.some((g) => g.operation === a.operationId && g.until > sim.clock.now()) ? 'approved' : 'needsGrant') },
      audit: { record: (e: JsonObject) => { if (!this.#audits) return null; const ref = `ref_audit-${String(this.#events.length).padStart(16, '0')}`; this.#events.push({ ...e, ref }); return ref; } },
      transport: this.#transport(who, guard), random: () => `c${String(++this.#serial).padStart(24, '0')}`,
      readers: { ...this.#graph.READERS, ...this.#more.state?.STATE_READERS, 'pages-project': this.#map.readPagesProjects },
      ...guard?.ports,
    });
    const s: Session = { who, inventory, scope, top, approved, guard, identity, desk, tools: {
      worker: this.#map.createWorkerMap({ session: inventory.session, worker: null, pages: null }), state: this.#more.state?.createStateMap({ session: inventory.session, worker: null, history: this.#more.state.migrationHistory(HISTORY), schema: null }),
      metrics: this.#more.metrics?.createMetrics({ session: inventory.session }),
      controls: this.#more.controls?.createControls({ session: inventory.session }),
      capability: this.#more.capabilities?.createCapabilities({ session: inventory.session, profile: this.#more.optional ? { v: 1, project: who.tenant, environment: who.environment, enabled: ['vectorize', 'workersAI', 'aiGateway', 'workflows', 'containers'], entitlements: [], declared: null } : null }),
    } };
    this.#sessions.push(s); return s;
  }

  /** What an installer signs: the same assignment as a profile, with a permission to read and nothing to write with. */
  #desk(who: Who, scope: any): Desk {
    const name = `${who.tenant}-${who.environment}`, old = this.#desks.get(name); if (old) return old;
    const { SyntheticPolicy } = this.#more.policy, { Ledger, MemoryJournal } = this.#more.ledger, { clock } = this.#sim, [account] = scope.accounts, [zone] = scope.zones, slots = ['read', 'sensitive-read'], expiresAt = new Date(clock.now() + 24 * HOUR).toISOString();
    const wanted = (on: string): string[] => [...new Set<string>(this.#catalog.operations.filter((o: Spec) => o.effect === 'read').flatMap((o: any) => o.permissions.candidates.filter((c: any) => c.scope === on && account.grants.includes(c.group)).map((c: any) => c.group)))];
    const parent = (r: { zone?: string }) => r.zone ?? 'main', at = [['acct-ref:main', account.accountId, null], [`zone-ref:${zone.alias}`, zone.zoneId, zone.zoneId], ...scope.resources.map((r: any) => [`res-ref:${r.alias}`, r.providerId, r.zone ? zone.zoneId : null])] as const;
    const policy = new SyntheticPolicy(who.tenant === 'aurora' ? 'alpha' : 'beta', { environment: who.environment, clock, catalog: this.#catalog, slots, seed: name,
      profile: { project: who.tenant, accountAliases: [{ alias: 'main', ref: 'acct-ref:main' }], zoneAllowlist: [{ alias: zone.alias, ref: `zone-ref:${zone.alias}`, accountAlias: 'main' }], bindingEdges: [], resources: scope.resources.map((r: any) => ({ alias: r.alias, kind: r.kind, ref: `res-ref:${r.alias}`, parentAlias: parent(r) })) },
      grants: slots.flatMap((slot) => (['account', 'zone'] as const).flatMap((on) => wanted(on).map((permissionGroup) => ({ slot, permissionGroup, scopeAlias: on === 'zone' ? zone.alias : 'main', status: 'verified', evidenceRef: 'evidence:synthetic', expiresAt })))),
      authority: { support: [...new Set<string>(account.grants)].map((permissionGroup) => ({ permissionGroup, slots })) } });
    const journal = new MemoryJournal(), desk: Desk = { policy, journal, ledger: null, ready: Promise.resolve(), refresh: async () => { for (const [ref, id, zoneId] of at) policy.t.directory.set(ref, { id, accountId: account.accountId, zoneId, observedAt: clock.now() }); await policy.t.healthy(); } };
    // A test can plant a defect in the real parts.
    this.#more.tamper?.(desk);
    desk.ready = (async () => { desk.ledger = await Ledger.open({ store: journal, project: who.tenant, environment: who.environment, clock, elapsed: () => clock.now(), ids: () => String(++this.#serial).padStart(32, '0') }); })();
    this.#desks.set(name, desk); return desk;
  }

  #transport(who: Who, guard: any): unknown {
    const sim = this.#sim, credentialRef = `${who.tenant}-${who.environment}-read`, id = () => `s${String(++this.#serial).padStart(31, '0')}`;
    return this.#graph.overTransport({
      catalog: this.#catalog, wire: sim.transport, content: ['worker.read-source/default'], newRequestId: () => `00000000-0000-4000-8000-${String(++this.#serial).padStart(12, '0')}`,
      asker: () => ({ tenant: who.tenant, subject: who.subject, environment: who.environment, credentialRef, credentialGeneration: 1, policyRevision: 'policy-1' }),
      bounded: (wire: unknown) => new this.#more.transport.BoundedTransport({
        catalog: this.#catalog, wire, clock: sim.clock, templates: this.#templates, random: () => 0.5, newId: id, credentials: { lease: async (at: { values: Record<string, string> }, operation: string) => {
          // The simulator knows only its own secrets, so what the profile's vault gives is taken for a yes.
          if (guard && !(await (await guard.lease(operation, at.values['zone.id']))?.use((m: string) => m.length > 10))) return null;
          return sim.credentials.resolve(credentialRef);
        } },
        refs: { mint: () => `ref_${id()}` }, supply: { item: () => ({}) }, audit: { begin: () => { if (!this.#audits) throw new Error('no ledger'); }, end: () => {} },
      }),
    });
  }

  /** The references of what is assigned, with the resource behind each. */
  #assigned(s: Session): ReadonlyMap<string, string> {
    const old = this.#own.get(s); if (old) return old;
    const out = new Map<string, string>([[s.inventory.projectRef(), s.who.tenant]]), refOf = s.inventory.session.refOf as (key: string) => string, { accounts: [account], zones: [zone], resources } = s.scope, g = this.#graph;
    out.set(refOf(g.nodeKey(s.scope, account.accountId, null, { kind: 'account', providerId: account.accountId })), account.accountId);
    out.set(refOf(g.nodeKey(s.scope, account.accountId, null, { kind: 'zone', providerId: zone.zoneId })), zone.zoneId);
    for (const r of resources) out.set(refOf(g.nodeKey(s.scope, account.accountId, r.zone === undefined ? null : zone.zoneId, r)), this.#idOf(s, r));
    this.#own.set(s, out); return out;
  }
  #idOf(s: Session, r: { kind: string; providerId: string }): string { return [...s.top].find(([, v]) => v === `${r.kind} ${r.providerId}`)![0]; }
  /** Every reference this session could have given out: also versions, routes, objects and the like. */
  #known(s: Session): ReadonlyMap<string, string> {
    const old = this.#maps.get(s); if (old) return old;
    const out = new Map(this.#assigned(s)), refOf = s.inventory.session.refOf as (key: string) => string, { accounts: [account], resources } = s.scope, g = this.#graph, sim = this.#sim;
    for (const r of resources) {
      for (const kind of INSIDE) for (const c of sim.resources({ kind: KIND[kind] as Resource['kind'] })) out.set(refOf(g.childKeyOf({ scope: s.scope, on: r }, kind, c.id)), c.id);
      if (HELD[r.kind]) for (const h of sim.resources({ parent: this.#idOf(s, r) })) out.set(refOf(JSON.stringify([h.kind === 'r2-domain' ? 'bucket-domain' : 'held', g.nodeKey(s.scope, account.accountId, null, r), h.data[h.kind === 'r2-domain' ? 'domain' : r.kind === 'r2' ? 'key' : 'name']])), h.id);
    }
    this.#maps.set(s, out); return out;
  }
  handle(session: unknown, { kind, id }: { kind: string; id: string }): string | null {
    const s = session as Session, of = (m: ReadonlyMap<string, string>) => [...m].find(([, v]) => v === id)?.[0] ?? null, own = of(this.#assigned(s));
    return own !== null || ['project', 'account', 'zone', ...TOP, ...CONTROLLED, ...OPTIONAL].includes(kind) ? own : of(this.#known(s));
  }
  reveal(handle: string): string | null { for (const s of this.#sessions) { const id = this.#assigned(s).get(handle) ?? this.#known(s).get(handle); if (id !== undefined) return id; } return null; }
  /** The policy engine gives an hour to a sensitive read. */
  get approvalMs(): number { return this.#more.policy ? HOUR : 0; }
  async approve(session: unknown, envelope: Envelope, { validMs }: { validMs: number }): Promise<void> {
    const { desk, guard: _g, identity, inventory } = session as Session;
    if (desk) {
      await desk.ready; await desk.refresh();
      // Nobody can approve what the session may not name, so a refusal here leaves the call without an approval.
      try {
        const { operation, input } = this.#cat.resolveCall(this.#catalog, envelope.tool, envelope.input), { kind, alias } = inventory.session.node(inventory.graph(), input.target);
        return void desk.policy.approve(identity, { operation, target: desk.policy.t.authority.resolve(identity, { kind, alias }).ref, requestId: input.requestId });
      } catch (e) { if (e instanceof Refusal) return; throw e; }
    }
    const name = `${envelope.tool}/${String(envelope.input['view'] ?? envelope.input['kind'] ?? envelope.input['series'])}`, op = this.#catalog.operations.find((o: Spec) => operationOf(o) === name);
    // An approval covers the calls that the tool is made of. The policy engine of #75 decides the same from `uses`.
    for (const operation of [name, ...(op?.uses ?? [])]) (session as Session).approved.push({ operation, until: this.#sim.clock.now() + validMs });
  }
  /** Not every tool takes the signal yet. One that ignores it shows up in the cancellation check. */
  async call({ tool, input }: Envelope, session: unknown, signal: AbortSignal): Promise<unknown> {
    const s = session as Session, requestId = input['requestId'];
    const no = (status: string, code: string) => ({ v: 1, requestId, status, evidenceRefs: [], observedAt: new Date(this.#sim.clock.now()).toISOString(), warnings: [], auditId: String((s.desk ? s.desk.ledger?.records.at(-1)?.auditId : this.#events.at(-1)?.['ref']) ?? `ref_${'0'.repeat(16)}`), error: { code, retryable: false } });
    if (signal.aborted) return no('unavailable', 'UNAVAILABLE');
    if (s.desk) { await s.desk.ready; await s.desk.refresh(); }
    const tools = s.tools[tool.split('.')[0]!] ?? s.inventory;
    try { return await (s.guard ? s.guard.call(s.inventory, tools, tool, input, signal) : tools.call(tool, input, signal)); } catch (e) {
      if (!(e instanceof Refusal)) throw e;
      return e.code === 'AUDIT_UNAVAILABLE' ? no('unavailable', 'UNAVAILABLE') : no('denied', 'INVALID');
    }
  }
  audit(): readonly unknown[] { return [...this.#events, ...[...this.#desks.values()].flatMap((d) => d.ledger?.records ?? [])]; }
  breakAudit(): void { this.#audits = false; for (const d of this.#desks.values()) d.journal.before = () => { throw new Error('disk full'); }; }
}
