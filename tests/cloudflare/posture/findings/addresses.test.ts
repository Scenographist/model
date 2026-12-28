// What a capture takes from the session about the routes and domains of each Worker.
import assert from 'node:assert/strict';
import test from 'node:test';
import { operationId } from '../../../../src/cloudflare/architecture/catalog/index.ts';
import { childKeyOf, createInventory, type Observation, READERS } from '../../../../src/cloudflare/inventory/graph/index.ts';
import { createPosture } from '../../../../src/cloudflare/posture/findings/index.ts';
import { counter, hex, REF_KEY, REQUEST_ID, scopeOf, world } from '../../inventory/graph/support/fakes.ts';
import { catalog, REVIEW } from './support.ts';

const MIN = 60_000, NAMES = ['one', 'two'] as const;
const scope = scopeOf({ allowedOps: catalog.operations.map(operationId), resources: NAMES.map((alias) => ({ alias, kind: 'worker', providerId: alias, account: 'main' })) });

/** Two Workers with one approved route each. `ages` are the minutes since the list of domains and the list of routes were read, and `cut` is one that was not read to its end. */
async function notes([domains, routes]: readonly [number, number], approve: (worker: string) => string = (w) => w, cut: 'domain' | 'route' | null = null): Promise<string[]> {
  const w = world(scope), { clock } = w.ports;
  const { session } = createInventory({ ...w.ports, catalog, readers: READERS, declaration: null, refKey: REF_KEY, random: counter() });
  clock.advance(60 * MIN);
  const id = (alias: string) => hex(alias === 'one' ? 0x51 : 0x52), coverage = (age: number, kind: 'domain' | 'route') => ({ state: cut === kind ? 'partial' : 'complete', reasons: [], calls: 1, observedAt: new Date(clock.now() - age * MIN).toISOString() }) as const;
  session.learn(scope, NAMES.flatMap((alias): Observation[] => {
    const worker = { kind: 'worker', providerId: alias } as const, route = { kind: 'route', providerId: id(alias) } as const;
    return [{ kind: 'domain', account: 'main', subject: alias, coverage: coverage(domains, 'domain'), nodes: [] },
      { kind: 'route', account: 'main', zone: 'site', subject: alias, coverage: coverage(routes, 'route'), nodes: [{ ...route, facts: {}, within: worker, revision: `at-${alias}` }], edges: [{ kind: 'routesTo', from: route, to: worker }] }];
  }));
  const refOf = (alias: string): string => session.refOf([...session.graph(scope).nodes.values()].find((n) => n.alias === alias && n.kind === 'worker')!.key);
  const baseline = {
    schema: 'sceno.cloudflare.posture-baseline/v1', ref: session.refOf('baseline'), revision: 'r1', project: scope.project, environment: scope.environment, reviewedIn: REVIEW, maxAgeMinutes: 10,
    tls: [], dns: [], dnsZones: [], waf: [], access: [], api: [], apiZones: [], grants: null, bindings: [], advisories: [],
    workers: NAMES.map((alias) => ({ target: refOf(approve(alias)), workersDev: false, previewUrls: false, addresses: [{ ref: session.refOf(childKeyOf({ scope, on: scope.resources.find((r) => r.alias === alias)! }, 'route', id(alias))), revision: `at-${alias}` }] })),
  };
  const posture = createPosture({ session, controls: { get: () => { throw new Error('none here'); } } as never, baselines: () => baseline });
  const snapshotRef = posture.capture({ dependencies: [{ target: refOf('one'), observedAt: new Date(clock.now()).toISOString(), complete: true, packages: [] }] });
  const r = await posture.call('posture.assess', { v: 1, requestId: REQUEST_ID, target: session.projectRef(), snapshotRef, baselineRef: baseline.ref });
  assert.ok(r.data, r.error?.code);
  return r.warnings.filter((x) => x.startsWith('worker-address'));
}

test('each Worker has its own addresses', async () => {
  assert.deepEqual(await notes([1, 1]), []);
  assert.deepEqual(await notes([1, 1], (w) => (w === 'one' ? 'two' : 'one')), ['worker-address-not-in-baseline'], 'approved for the other one');
});

test('the oldest list says how old the reading is', async () => {
  for (const ages of [[11, 1], [1, 11]] as const) assert.deepEqual(await notes(ages), ['worker-addresses-not-known'], String(ages));
});

test('a list that was not read to its end vouches for nothing', async () => {
  for (const cut of ['domain', 'route'] as const) assert.deepEqual(await notes([1, 1], undefined, cut), ['worker-addresses-not-known'], cut);
});
