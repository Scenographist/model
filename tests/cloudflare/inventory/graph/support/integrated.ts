// The real transport (#82) on the simulator (#74), under the ports of this
// module. Both are on other branches, so this loads them only if they are here.
import { existsSync } from 'node:fs';
import { type AssignedResource, type AssignedScope, type CollectorPorts, createInventory, type Declaration, type GraphSession, type Inventory, type InventoryOptions, overTransport, underIdentity } from '../../../../../src/cloudflare/inventory/graph/index.ts';
import { compileCatalog, type Fragment, operationId, type Result } from '../../../../../src/cloudflare/architecture/catalog/index.ts';
import type { ManualClock } from '../../../../../src/core/clock.ts';
import { counter, REF_KEY } from './fakes.ts';

const SRC = new URL('../../../../../src/cloudflare/', import.meta.url);
const [TRANSPORT, SIMULATOR] = ['architecture/transport/index.ts', 'verification/simulator/index.ts'].map((p) => new URL(p, SRC)) as [URL, URL];
/** Why the tests cannot run here, or false. */
export const missing: string | false = existsSync(TRANSPORT) && existsSync(SIMULATOR) ? false : 'needs the transport (#82) and the simulator (#74)';
/** The profile (#75), policy (#83) and ledger (#84). */
const [POLICY, LEDGER] = ['identity/policy/synthetic.ts', 'identity/audit/index.ts'].map((p) => new URL(p, SRC)) as [URL, URL];
export const missingIdentity: string | false = missing || (existsSync(POLICY) && existsSync(LEDGER) ? false : 'needs the profile (#75), the policy (#83) and the ledger (#84)');
// Their types are not here either.
const load = async (u: URL): Promise<any> => import(u.href);
/** A catalogue is frozen, so all worlds with the same fragments share one. Building it anew took over half the time of these tests. */
const built = new Map<string, any>();
const once = (kind: string, fragments: readonly Fragment[], build: () => any): any => {
  const key = `${kind} ${JSON.stringify(fragments)}`;
  if (!built.has(key)) built.set(key, build());
  return built.get(key);
};

export interface Integrated {
  readonly sim: any;
  readonly clock: ManualClock;
  readonly inventory: Inventory;
  readonly session: GraphSession;
  readonly scope: AssignedScope;
  /** Operation and code of every read that failed. */
  readonly failed: readonly string[];
  readonly id: (kind: string, n?: number) => string;
  readonly ref: (alias: string) => string;
  /** Every call that the simulator got, in order. */
  readonly calls: () => readonly string[];
  /** The policy engine's tenant and the ledger, under `identity`. */
  readonly policy: any;
  readonly ledger: any;
  /** What a person had to sign before it ran, in order. */
  readonly approved: readonly string[];
  /** Lets the simulated time pass until the tool has answered. */
  readonly ask: (map: { call(tool: string, input: unknown): Promise<Result> }, tool: string, input: object) => Promise<Result>;
}
export interface World { /** The names that the product's configuration uses, by alias. */ readonly declaredAs?: Readonly<Record<string, string>>; /** How far the clock is when the session opens. */ readonly startsAfterMs?: number; /** Asks the real profile, policy and ledger, as an observer, instead of saying yes to everything. */ readonly identity?: { readonly entitlements?: readonly string[]; /** The owner signs whatever needs it. */ readonly signs?: boolean }; readonly fragments: readonly Fragment[]; readonly readers: InventoryOptions['readers']; readonly templates?: Readonly<Record<string, string>>; readonly environment?: 'production' | 'preview' | 'development'; readonly declaration?: Declaration | null; /** Beside what the simulator asks for. */ readonly grants?: readonly string[]; /** Answers in place of the simulator, for what it does not have. */ readonly intercept?: (request: any) => { status: number; headers: Record<string, string>; body: string } | null; readonly resources?: (id: (kind: string, n?: number) => string) => readonly AssignedResource[] }

/** The project aurora of the simulator. Its account also holds another environment. */
export async function integrated({ fragments, readers, templates = {}, environment = 'production', declaration = null, grants: more = [], intercept = () => null, resources, startsAfterMs = 0, identity, declaredAs = {} }: World): Promise<Integrated> {
  const [{ BoundedTransport }, { EVERY_READ, idFor, scopeOf, Simulator, SimulatorClock }] = [await load(TRANSPORT), await load(SIMULATOR)];
  const catalog: ReturnType<typeof compileCatalog> = once('ungated', fragments, () => compileCatalog(fragments, { ungated: true }));
  const clock = new SimulatorClock();
  clock.advance(startsAfterMs);
  const sim = new Simulator({ clock });
  const { accountId, zoneId } = scopeOf('aurora', environment) as { accountId: string; zoneId: string };
  const id = (kind: string, n = 1): string => idFor(kind, 'aurora', environment, n) as string;
  const suffix = { production: '', preview: '-preview', development: '-dev' }[environment];
  const on = (alias: string, kind: AssignedResource['kind'], providerId: string, more: Partial<AssignedResource> = {}): AssignedResource => ({ alias, kind, account: 'main', providerId, ...more });
  const grants = [...EVERY_READ, ...more] as string[];
  const scope: AssignedScope = {
    project: 'aurora', environment, policyRevision: 'policy-1', credentialGeneration: 1, expiresAt: Number.MAX_SAFE_INTEGER, accounts: [{ alias: 'main', accountId, grants }], zones: [{ alias: 'site', zoneId, account: 'main', grants }],
    resources: [
      on('api', 'worker', `stage-app${suffix}`), on('web', 'pages-project', `stage-site${suffix}`), on('db', 'd1', id('d1')), on('assets', 'r2', `stage-assets${suffix}`, { prefixes: ['media-'] }), on('cache', 'kv', id('kv'), { prefixes: ['entry-'] }),
      on('jobs', 'queue', id('queue')), on('jobs-dlq', 'queue', id('queue', 2)), on('room', 'durable-object', id('do-namespace')), ...(resources?.(id) ?? []),
    ].map((r) => (Object.hasOwn(declaredAs, r.alias) ? { ...r, declaredAs: declaredAs[r.alias]! } : r)),
    allowedOps: catalog.operations.map(operationId),
  };
  const real = identity ? await identified() : null;
  const fresh = counter('h');
  const handle = (): string => fresh().padEnd(32, '0');
  let n = 0;
  const transport = overTransport<unknown, { readonly requestId: string }>({
    catalog, content: ['worker.read-source/default'], wire: { send: async (q, c) => intercept(q) ?? sim.transport.send(q, c) }, newRequestId: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
    asker: () => ({ tenant: 'aurora', subject: 'agent-1', environment, credentialRef: `aurora-${environment}-read`, credentialGeneration: 1, policyRevision: 'policy-1' }),
    bounded: (wire) => new BoundedTransport({
      catalog, wire, clock, templates, random: () => 0.5, newId: handle, credentials: {
        lease: async (s: { credentialRef: string; values: Record<string, string> }, operation: string) => {
          if (!real) return sim.credentials.resolve(s.credentialRef);
          // The simulator knows its own secrets only, so the material is checked and then replaced.
          return (await real.guard.lease(operation, s.values['zone.id']))?.use((m) => (m.length > 10 ? sim.credentials.resolve(s.credentialRef) : null)) ?? null;
        },
      },
      refs: { mint: () => `ref_${handle()}` }, supply: { item: () => ({}) }, audit: { begin: () => {}, end: () => {} },
    }),
  });
  const failed: string[] = [];
  const audit = counter('ref_audit');
  const ports: CollectorPorts = {
    clock, transport: { request: async (...a) => { const r = await transport.request(...a); if (!r.ok) failed.push(`${a[0]} ${r.code}`); return r; } }, session: { subject: 'agent-1', project: 'aurora', environment, expiresAt: Number.MAX_SAFE_INTEGER }, scopes: { current: () => scope }, policy: { authorize: () => 'approved' }, audit: { record: () => audit() },
  };
  const inventory = createInventory({ ...ports, ...real?.guard.ports, catalog, declaration, readers, refKey: REF_KEY, random: counter() });
  return {
    sim, clock, inventory, policy: real?.policy, ledger: real?.ledger, approved: real?.approved ?? [], session: inventory.session, scope, failed, id, ref: (alias) => inventory.session.refOf([...inventory.graph().nodes.values()].find((x) => x.alias === alias)!.key),
    calls: () => sim.attempts.map((a: { operationId: string }) => a.operationId),
    ask: (map, tool, input) => {
      const call = { v: 1, requestId: '00000000-0000-4000-8000-0000000000aa', ...input };
      return sim.settle(real ? real.guard.call(inventory, map, tool, call) : map.call(tool, call));
    },
  };

  /** The same scope as a signed profile, with a live session in it. */
  async function identified() {
    const [{ SyntheticPolicy, reviewedCatalog }, { AuditedPolicy, Ledger, MemoryJournal }] = [await load(POLICY), await load(LEDGER)];
    const slots = ['read', 'sensitive-read'];
    const later = new Date(clock.now() + 3_600_000).toISOString();
    const policy = new SyntheticPolicy('alpha', {
      environment, clock, catalog: once('reviewed', fragments, () => reviewedCatalog(fragments)), slots,
      profile: {
        project: 'aurora', accountAliases: [{ alias: 'main', ref: 'acct-ref:main' }], zoneAllowlist: [{ alias: 'site', ref: 'zone-ref:site', accountAlias: 'main' }], bindingEdges: [],
        resources: scope.resources.map((r) => ({ alias: r.alias, kind: r.kind, ref: `res-ref:${r.alias}`, parentAlias: r.zone ?? r.account })),
      },
      grants: slots.flatMap((slot) => ['main', 'site'].flatMap((scopeAlias) => [...new Set(grants)].map((permissionGroup) => ({ slot, permissionGroup, scopeAlias, status: 'verified', evidenceRef: 'evidence:synthetic', expiresAt: later })))),
      authority: { support: [...new Set(grants)].map((permissionGroup) => ({ permissionGroup, slots })) },
    });
    const { directory, authority } = policy.t;
    const at = (ref: string, own: string, zoneOf: string | null) => directory.set(ref, { id: own, accountId, zoneId: zoneOf, observedAt: clock.now() });
    at('acct-ref:main', accountId, null);
    at('zone-ref:site', zoneId, zoneId);
    for (const r of scope.resources) at(`res-ref:${r.alias}`, r.providerId, r.zone === undefined ? null : zoneId);
    await policy.t.healthy();
    const ledger = await Ledger.open({ store: new MemoryJournal(), project: 'aurora', environment, clock, ids: idSource() });
    const audited = new AuditedPolicy({ engine: policy.engine, ledger, authority, clock, plan: () => null });
    const approved: string[] = [];
    const guard = underIdentity<any>({
      catalog, clock, authority, engine: policy.engine, identity: policy.session('observer', { entitlements: identity!.entitlements ?? [] }),
      audited: {
        async run(session, action, effect) {
          const first = await audited.run(session, action, effect);
          if (first.code !== 'APPROVAL_REQUIRED' || !identity!.signs) return first;
          approved.push(action.operation);
          policy.approve(session, action);
          return audited.run(session, action, effect);
        },
      },
      stated: Object.fromEntries(scope.resources.flatMap(({ alias, prefixes, declaredAs: name }) => (prefixes || name ? [[alias, { ...(prefixes ? { prefixes } : {}), ...(name ? { declaredAs: name } : {}) }]] : []))),
    });
    return { policy, ledger, guard, approved };
  }
}

/** Ids of 32 hex digits. */
function idSource(): () => string { let n = 0; return () => (++n).toString(16).padStart(32, 'e'); }
