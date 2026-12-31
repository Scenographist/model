// What #64 asks for in one run: a Pages and Worker release, a binding that hides the declared one, a zone that may not be
// read, and pages that come twice. The parts have tests of their own; here all inventories read one simulated project.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { Fault, ScriptedFault, Simulator } from '../../../src/cloudflare/verification/simulator/index.ts';
import { assertClean, assertEffects, assertNoViolations } from '../../../src/cloudflare/verification/simulator/index.ts';
import { type Declaration, type Facts, INVENTORY_FRAGMENT, READERS } from '../../../src/cloudflare/inventory/graph/index.ts';
import { createStateMap, STATE_FRAGMENT, STATE_READERS, TEMPLATE_TEXTS } from '../../../src/cloudflare/inventory/state-map/index.ts';
import { createWorkerMap, readPagesProjects, type ReleaseEvidence, WORKER_FRAGMENT } from '../../../src/cloudflare/inventory/worker-map/index.ts';
import { integrated, missing } from './graph/support/integrated.ts';

/** The product says that DB is the old database. The Worker that runs has another one under that name. */
type Kind = Declaration['nodes'][number]['kind'];
const node = (kind: Kind, name: string): { kind: Kind; name: string; facts: Facts } => ({ kind, name, facts: {} });
const [APP, SITE, DATA, OLD] = [node('worker', 'app'), node('pages-project', 'site'), node('d1', 'data'), node('d1', 'data-old')];
const DECLARED: Declaration = { revision: 'c'.repeat(40), nodes: [APP, SITE, DATA, OLD], edges: [{ kind: 'binds', from: APP, to: OLD, label: 'DB' }, { kind: 'dependsOn', from: SITE, to: APP, label: 'API' }] };
const KINDS = ['account', 'zone', 'worker', 'pages-project', 'd1', 'r2', 'kv', 'queue', 'durable-object'];

interface Seen { readonly answers: Record<string, any>; readonly nodes: Record<string, string>; readonly edges: string[]; readonly digest: string; readonly sim: Simulator; readonly attempts: number }
async function replay({ lists, zone = true, attested = ['frontend', 'api'], faults = [] }: { lists?: Fault; zone?: boolean; attested?: readonly ReleaseEvidence['component'][]; faults?: readonly ScriptedFault[] } = {}): Promise<Seen> {
  const w = await integrated({
    fragments: [INVENTORY_FRAGMENT, WORKER_FRAGMENT, STATE_FRAGMENT], readers: { ...READERS, ...STATE_READERS, 'pages-project': readPagesProjects }, templates: TEMPLATE_TEXTS, declaration: DECLARED,
    resources: () => [{ alias: 'db-old', kind: 'd1', account: 'main', providerId: 'd1110000-0000-4000-8000-0000000000aa' }], declaredAs: { api: 'app', web: 'site', db: 'data', 'db-old': 'data-old' },
  });
  if (lists) w.sim.fault({ match: { method: 'GET', times: 1_000 }, fault: lists });
  if (!zone) w.sim.fault({ match: { path: '/zones', times: 1_000 }, fault: { kind: 'status', status: 403 } });
  for (const fault of faults) w.sim.fault(fault);
  // The simulator's second Pages deployment and second version are live. Somebody attests what was built for each.
  const evidence = attested.map((component): ReleaseEvidence => ({ component, deployedId: w.id(component === 'api' ? 'version' : 'pages-deployment', 2), artifactId: `sha256:${(component === 'api' ? 'a' : 'b').repeat(64)}`, revision: '2'.repeat(40), builtAt: '2026-01-01T00:00:00.000Z', apiContract: 'app.api/v1', capabilityContract: 'app.capabilities/v1' }));
  const worker = createWorkerMap({ session: w.session, worker: null, pages: null, evidence: () => evidence }), state = createStateMap({ session: w.session, worker: null, history: null, schema: null }), answers: Record<string, any> = {};
  for (const kind of KINDS) answers[kind] = await w.ask(w.inventory, 'inventory.list', { target: w.inventory.projectRef(), kind });
  for (const view of ['settings', 'versions', 'deployments', 'routes', 'pages', 'release']) answers[view] = await w.ask(worker, 'worker.inspect', { target: w.ref(view === 'pages' ? 'web' : 'api'), view });
  for (const [view, on] of [['metadata', 'db'], ['metadata', 'assets'], ['consumers', 'jobs']] as const) answers[`${view} ${on}`] = await w.ask(state, 'state.inspect', { target: w.ref(on), view });
  const g = w.inventory.graph(), name = (k: string): string => g.nodes.get(k)!.alias;
  // Whatever goes wrong: only reads, only our project, and nothing that has to stay inside.
  assertEffects(w.sim, 0);
  assert.equal(w.sim.attempts.filter((a: { mutating: boolean }) => a.mutating).length, 0);
  assertNoViolations(w.sim);
  assertClean(w.sim, answers, { injection: true, scope: { tenant: 'aurora', environment: 'production' } });
  return {
    answers, sim: w.sim, digest: g.digest, attempts: w.sim.attempts.length, nodes: Object.fromEntries(['main', 'site', 'api', 'web', 'db', 'db-old', 'jobs'].map((a) => [a, [...g.nodes.values()].find((n) => n.alias === a)!.state])),
    edges: g.edges.filter((e) => e.kind !== 'owns').map((e) => `${name(e.from)} ${e.kind} ${name(e.to)}: ${e.state}`).sort(),
  };
}

test('one replay of a release, a hidden binding, a closed zone and doubled pages changes nothing at the provider', { skip: missing }, async (t) => {
  const whole = await replay();
  assert.deepEqual(whole.nodes, { main: 'matched', site: 'matched', api: 'matched', web: 'matched', db: 'matched', 'db-old': 'absent', jobs: 'undeclared' });
  // The declared binding is contradicted, and the one that is there is not passed off as declared.
  assert.ok(whole.edges.includes('api binds db-old: drifted') && whole.edges.includes('api binds db: undeclared') && whole.edges.includes('web dependsOn api: matched'), whole.edges.join('\n'));
  assert.deepEqual([whole.answers['release'].status, whole.answers['release'].data.state], ['ok', 'compatible']);
  // One side alone is no pair.
  for (const attested of [['api'], ['frontend'], []] as const) assert.equal((await replay({ attested })).answers['release'].data.state, 'unknown', attested.join());

  const twice = await replay({ lists: { kind: 'duplicate-item' } });
  assert.deepEqual([twice.digest, twice.nodes, twice.edges], [whole.digest, whole.nodes, whole.edges], 'said twice is said once');

  // Pages that lead back to the start end by themselves and prove no absence.
  const loop = await replay({ lists: { kind: 'pagination-loop' } });
  assert.deepEqual([loop.answers['d1'].status, loop.answers['d1'].warnings, loop.nodes['db-old']], ['partial', ['listing-incomplete'], 'unknown']);
  assert.ok(loop.attempts < 10 * whole.attempts);
  assert.notEqual(loop.answers['release'].data.state, 'compatible');

  // A closed zone is not an absent one, its routes are not called absent, and the rest is read as before.
  const closed = await replay({ zone: false });
  assert.deepEqual([closed.nodes['site'], closed.answers['zone'].status, closed.answers['routes'].status], ['inaccessible', 'partial', 'partial']);
  assert.ok(!closed.edges.some((e) => e.includes('routesTo') && e.endsWith('absent')));
  assert.deepEqual([closed.nodes['api'], closed.nodes['db-old'], closed.answers['release'].data.state], ['matched', 'absent', 'compatible']);
  t.diagnostic(`provider calls: ${[whole, twice, loop, closed].map((r) => r.attempts).join(', ')}; none could write`);
});

test('a throttled inventory read waits before retrying and then completes the same release graph', { skip: missing }, async (t) => {
  const operationId = 'inventory.read-d1/default';
  const got = await replay({ faults: [{ match: { operationId }, fault: { kind: 'status', status: 429, retryAfterSeconds: 2 } }] });
  const attempts = got.sim.attempts.filter((entry) => entry.operationId === operationId);
  const responses = got.sim.journal.filter((entry) => entry.operationId === operationId && entry.type === 'response');
  assert.deepEqual(responses.map((entry) => entry.status), [429, 200]);
  assert.equal(attempts.length, 2);
  const wait = attempts[1]!.at - attempts[0]!.at;
  assert.ok(wait >= 2_000, `retried after ${wait} ms`);
  assert.deepEqual([got.answers['d1'].status, got.nodes['db-old'], got.answers['release'].data.state], ['ok', 'absent', 'compatible']);
  assert.ok(got.edges.includes('api binds db-old: drifted') && got.edges.includes('api binds db: undeclared'));
  t.diagnostic(`${attempts.length} D1 attempts, retry after ${wait} simulated ms, ${got.attempts} total reads`);
});
