import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type { JsonObject } from '../../../../src/core/json-schema.ts';
import { INVENTORY_FRAGMENT, READERS } from '../../../../src/cloudflare/inventory/graph/index.ts';
import { createWorkerMap, readPagesProjects, WORKER_FRAGMENT } from '../../../../src/cloudflare/inventory/worker-map/index.ts';
import { integrated, missing, missingIdentity } from '../graph/support/integrated.ts';

const REFERENCE = 'contracts/cloudflare/verification/simulator/reference.json';
/** The simulator's words for an edge, and ours. Queues are read by the state map. */
const EDGES: Readonly<Record<string, string>> = { 'service-binding': 'dependsOn', d1: 'binds', r2: 'binds', kv: 'binds', 'durable-object': 'binds', queue: 'produces' };

const SIGNED = { entitlements: ['sensitive-read'], signs: true };
for (const [environment, identity] of [['production'], ['preview'], ['production', SIGNED]] as const) {
  test(`on the real transport and the simulator, every view answers and the edges are the reference's: ${environment}${identity ? ', with the real profile, policy and ledger' : ''}`, { skip: identity ? missingIdentity : missing }, async () => {
    const w = await integrated({ fragments: [INVENTORY_FRAGMENT, WORKER_FRAGMENT], readers: { ...READERS, 'pages-project': readPagesProjects }, environment, ...(identity ? { identity } : {}) });
    const map = createWorkerMap({ session: w.session, worker: null, pages: null });
    assert.equal((await w.ask(w.inventory, 'inventory.list', { target: w.inventory.projectRef(), kind: 'pages-project' })).status, 'ok');
    const said: Record<string, JsonObject> = {};
    for (const view of ['settings', 'versions', 'deployments', 'builds', 'routes', 'pages', 'release', 'sourceDigest']) {
      const r = await w.ask(map, 'worker.inspect', { target: w.ref(view === 'pages' ? 'web' : 'api'), view });
      assert.deepEqual([r.status, r.warnings], ['ok', []], view);
      // The simulator marks everything that must not get out.
      assert.doesNotMatch(JSON.stringify(r), /CANARY|canary|borealis|stage-app|aurora\.example/, view);
      said[view] = r.data as JsonObject;
    }
    assert.deepEqual(w.failed, []);
    // Source has an approval of its own.
    if (identity) assert.deepEqual(w.approved, ['worker.inspect/sourceDigest']);

    const reference = (JSON.parse(readFileSync(REFERENCE, 'utf8')) as { environments: { tenant: string; environment: string; activeVersion: string; edges: [string, string, string][] }[] }).environments
      .find((e) => e.tenant === 'aurora' && e.environment === environment)!;
    const alias = new Map(Object.entries({ worker: 'api', pages: 'web', d1: 'db', r2: 'assets', kv: 'cache', queue: 'jobs', 'do-namespace': 'room' }).map(([kind, name]) => [w.id(kind), name]));
    const graph = w.inventory.graph();
    const name = (key: string): string => graph.nodes.get(key)!.alias;
    const got = graph.edges.filter((e) => ['binds', 'produces', 'dependsOn'].includes(e.kind)).map((e) => `${name(e.from)} ${e.kind} ${name(e.to)}`);
    assert.deepEqual(got.sort(), reference.edges.filter(([, kind]) => EDGES[kind]).map(([from, kind, to]) => `${alias.get(from)} ${EDGES[kind]} ${alias.get(to)}`).sort());

    // The version with all the traffic is the active one of the reference, whose number is its last digit.
    const [live] = said['deployments']!['items'] as unknown as { active: string; traffic: { version: string; percentage: number }[] }[];
    const version = (said['versions']!['items'] as unknown as { ref: string; number: number }[]).find((v) => v.ref === live!.traffic[0]!.version);
    assert.deepEqual([live!.active, live!.traffic.length, version?.number], ['yes', 1, Number(reference.activeVersion.slice(-1))]);
    // It has no live Pages deployment to compare with, and that must not look compatible.
    assert.equal(said['release']!['state'], 'unknown');
  });
}
