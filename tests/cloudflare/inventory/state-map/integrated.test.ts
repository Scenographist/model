import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import type { JsonObject } from '../../../../src/core/json-schema.ts';
import { INVENTORY_FRAGMENT, READERS } from '../../../../src/cloudflare/inventory/graph/index.ts';
import { WORKER_FRAGMENT } from '../../../../src/cloudflare/inventory/worker-map/index.ts';
import { createStateMap, STATE_FRAGMENT, STATE_READERS, TEMPLATE_TEXTS } from '../../../../src/cloudflare/inventory/state-map/index.ts';
import { integrated, missing, missingIdentity } from '../graph/support/integrated.ts';

const FRAGMENTS = [INVENTORY_FRAGMENT, WORKER_FRAGMENT, STATE_FRAGMENT];
const REFERENCE = 'contracts/cloudflare/verification/simulator/reference.json';

const SIGNED = { entitlements: ['sensitive-read'], signs: true };
for (const [environment, identity] of [['production'], ['preview'], ['production', SIGNED]] as const) {
  test(`on the real transport and the simulator, every view answers: ${environment}${identity ? ', with the real profile, policy and ledger' : ''}`, { skip: identity ? missingIdentity : missing }, async (t) => {
    // The simulator does not run SQL and has no R2 objects. SQLite and a page stand in for those.
    const db = new DatabaseSync(':memory:');
    t.after(() => db.close());
    db.exec("CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT); INSERT INTO users (email) VALUES ('row-canary'); CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY, name TEXT); INSERT INTO d1_migrations (name) VALUES ('0001_first.sql')");
    const sent: unknown[] = [];
    const json = (result: unknown) => ({ status: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ success: true, errors: [], result, result_info: { is_truncated: false } }) });
    const w = await integrated({
      fragments: FRAGMENTS, readers: { ...READERS, ...STATE_READERS }, templates: TEMPLATE_TEXTS, environment, ...(identity ? { identity } : {}),
      intercept: ({ operationId, query, body }) => {
        if (operationId.startsWith('state.query-')) { sent.push(body); return json([{ success: true, results: db.prepare(body.sql).all(), meta: {} }]); }
        if (operationId.startsWith('state.read-objects')) { sent.push(query); return json([{ key: 'media-canary.png', size: 3, etag: 'e', last_modified: '2026-01-01T00:00:00.000Z', http_metadata: { contentType: 'image/png' }, custom_metadata: { note: 'canary' }, storage_class: 'Standard' }]); }
        return null;
      },
    });
    const map = createStateMap({ session: w.session, worker: null, history: null, schema: null });
    for (const kind of ['worker', 'd1', 'r2', 'kv', 'queue', 'durable-object']) assert.equal((await w.ask(w.inventory, 'inventory.list', { target: w.inventory.projectRef(), kind })).status, 'ok', kind);

    const said: Record<string, JsonObject> = {};
    for (const [view, on, warnings] of [
      ['metadata', 'db'], ['metadata', 'assets'], ['metadata', 'cache'], ['metadata', 'jobs'], ['schema', 'db'], ['namespace', 'api'], ['objectHeaders', 'assets'], ['consumers', 'jobs'], ['keyMetadata', 'cache'],
      // The reviewed migrations are not given here.
      ['migrations', 'db', ['no-reference']],
    ] as const) {
      const r = await w.ask(map, 'state.inspect', { target: w.ref(on), view });
      assert.deepEqual([r.status, r.warnings], [warnings ? 'partial' : 'ok', warnings ?? []], `${view} ${on}`);
      assert.doesNotMatch(JSON.stringify(r), /CANARY|canary|borealis|stage-|entry-|email/, view);
      said[`${view} ${on}`] = r.data as JsonObject;
    }
    assert.deepEqual(w.failed, []);
    // Whatever could show content needs a signature. Metadata does not.
    if (identity) assert.deepEqual(w.approved, ['schema', 'objectHeaders', 'keyMetadata', 'migrations'].map((v) => `state.inspect/${v}`));
    assert.deepEqual([(said['schema db'] as JsonObject)['undeclared'], (said['objectHeaders assets']!['items'] as unknown[]).length, (said['keyMetadata cache']!['items'] as unknown[]).length], [1, 1, 2]);
    // Three constant statements and one approved prefix. Nothing else left the broker.
    assert.deepEqual(sent.map((s) => JSON.stringify(s)), [TEMPLATE_TEXTS['d1-schema'], '{"prefix":"media-","per_page":100}', TEMPLATE_TEXTS['d1-migration-table'], TEMPLATE_TEXTS['d1-migrations']]);

    const reference = (JSON.parse(readFileSync(REFERENCE, 'utf8')) as { environments: { tenant: string; environment: string; edges: [string, string, string][] }[] }).environments.find((e) => e.tenant === 'aurora' && e.environment === environment)!;
    const linked = (kind: string, from: string, to: string): boolean => reference.edges.some((e) => e[0] === from && e[1] === kind && e[2] === to);
    assert.ok(linked('dead-letter', w.id('queue'), w.id('queue', 2)) && linked('consumed-by', w.id('queue'), w.id('worker')) && linked('queue', w.id('worker'), w.id('queue')));
    const jobs = said['consumers jobs'] as unknown as { items: { deadLetterRef: string; workerRef: string }[]; producers: { ref: string }[]; producersKnown: boolean };
    assert.deepEqual([jobs.items.map((c) => [c.deadLetterRef, c.workerRef]), jobs.producers.map((x) => x.ref), jobs.producersKnown], [[[w.ref('jobs-dlq'), w.ref('api')]], [w.ref('api')], true]);
  });
}
