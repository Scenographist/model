// The real transport (#82) on the simulator (#74), under the ports of this
// module. Both are on other branches, so this loads them only if they are here.
import { existsSync } from 'node:fs';
import { type AssignedResource, type AssignedScope, type CollectorPorts, createInventory, type Declaration, type GraphSession, type Inventory, type InventoryOptions, overTransport } from '../../../../../src/cloudflare/inventory/graph/index.ts';
import { compileCatalog, type Fragment, operationId, type Result } from '../../../../../src/cloudflare/architecture/catalog/index.ts';
import type { ManualClock } from '../../../../../src/core/clock.ts';
import { counter, REF_KEY } from './fakes.ts';

const SRC = new URL('../../../../../src/cloudflare/', import.meta.url);
const [TRANSPORT, SIMULATOR] = ['architecture/transport/index.ts', 'verification/simulator/index.ts'].map((p) => new URL(p, SRC)) as [URL, URL];
/** Why the tests cannot run here, or false. */
export const missing: string | false = existsSync(TRANSPORT) && existsSync(SIMULATOR) ? false : 'needs the transport (#82) and the simulator (#74)';
// Their types are not here either.
const load = async (u: URL): Promise<any> => import(u.href);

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
  /** Lets the simulated time pass until the tool has answered. */
  readonly ask: (map: { call(tool: string, input: unknown): Promise<Result> }, tool: string, input: object) => Promise<Result>;
}
export interface World { readonly fragments: readonly Fragment[]; readonly readers: InventoryOptions['readers']; readonly templates?: Readonly<Record<string, string>>; readonly environment?: 'production' | 'preview' | 'development'; readonly declaration?: Declaration | null; /** Beside what the simulator asks for. */ readonly grants?: readonly string[]; /** Answers in place of the simulator, for what it does not have. */ readonly intercept?: (request: any) => { status: number; headers: Record<string, string>; body: string } | null; readonly resources?: (id: (kind: string, n?: number) => string) => readonly AssignedResource[] }

/** The project aurora of the simulator. Its account also holds another environment. */
export async function integrated({ fragments, readers, templates = {}, environment = 'production', declaration = null, grants: more = [], intercept = () => null, resources }: World): Promise<Integrated> {
  const [{ BoundedTransport }, { EVERY_READ, idFor, scopeOf, Simulator, SimulatorClock }] = [await load(TRANSPORT), await load(SIMULATOR)];
  const catalog = compileCatalog(fragments, { ungated: true });
  const clock = new SimulatorClock();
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
    ],
    allowedOps: catalog.operations.map(operationId),
  };
  const fresh = counter('h');
  const handle = (): string => fresh().padEnd(32, '0');
  let n = 0;
  const transport = overTransport<unknown, { readonly requestId: string }>({
    catalog, content: ['worker.read-source/default'], wire: { send: async (q, c) => intercept(q) ?? sim.transport.send(q, c) }, newRequestId: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
    asker: () => ({ tenant: 'aurora', subject: 'agent-1', environment, credentialRef: `aurora-${environment}-read`, credentialGeneration: 1, policyRevision: 'policy-1' }),
    bounded: (wire) => new BoundedTransport({
      catalog, wire, clock, templates, random: () => 0.5, newId: handle, credentials: { lease: async (s: { credentialRef: string }) => sim.credentials.resolve(s.credentialRef) },
      refs: { mint: () => `ref_${handle()}` }, supply: { item: () => ({}) }, audit: { begin: () => {}, end: () => {} },
    }),
  });
  const failed: string[] = [];
  const audit = counter('ref_audit');
  const ports: CollectorPorts = {
    clock, transport: { request: async (...a) => { const r = await transport.request(...a); if (!r.ok) failed.push(`${a[0]} ${r.code}`); return r; } }, session: { subject: 'agent-1', project: 'aurora', environment, expiresAt: Number.MAX_SAFE_INTEGER }, scopes: { current: () => scope }, policy: { authorize: () => 'approved' }, audit: { record: () => audit() },
  };
  const inventory = createInventory({ ...ports, catalog, declaration, readers, refKey: REF_KEY, random: counter() });
  return {
    sim, clock, inventory, session: inventory.session, scope, failed, id, ref: (alias) => inventory.session.refOf([...inventory.graph().nodes.values()].find((x) => x.alias === alias)!.key),
    calls: () => sim.attempts.map((a: { operationId: string }) => a.operationId),
    ask: (map, tool, input) => sim.settle(map.call(tool, { v: 1, requestId: '00000000-0000-4000-8000-0000000000aa', ...input })),
  };
}
