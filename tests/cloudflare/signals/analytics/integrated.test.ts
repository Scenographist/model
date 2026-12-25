import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { INVENTORY_FRAGMENT, READERS } from '../../../../src/cloudflare/inventory/graph/index.ts';
import { allDocuments, createMetrics, METRICS_FRAGMENT } from '../../../../src/cloudflare/signals/analytics/index.ts';
import { integrated, missing, missingIdentity } from '../../inventory/graph/support/integrated.ts';

const REFERENCE = 'contracts/cloudflare/verification/simulator/reference.json';
const DAY = { from: '2026-01-01T00:00:00.000Z', to: '2026-01-02T00:00:00.000Z' };
const LIMITS = { enabled: true, maxDuration: 86_400, maxNumberOfFields: 30, maxPageSize: 10_000, notOlderThan: 2_678_400 };

const SIGNED = { entitlements: ['sensitive-read'], signs: true };
for (const [environment, identity] of [['production'], ['preview'], ['production', SIGNED]] as const) {
  test(`on the real transport and the simulator, the totals of a day are the reference's: ${environment}${identity ? ', with the real profile, policy and ledger' : ''}`, { skip: identity ? missingIdentity : missing }, async () => {
    const w = await integrated({
      fragments: [INVENTORY_FRAGMENT, METRICS_FRAGMENT], readers: READERS, templates: Object.fromEntries(allDocuments().map((d) => [d.id, d.text])), environment, startsAfterMs: 30 * 3_600_000, ...(identity ? { identity } : {}),
      // The simulator has no limits of a dataset, and no figures of a queue. The rows are its own.
      intercept: ({ operationId, body }) => {
        const answer = (value: object) => ({ status: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) });
        if (operationId.startsWith('metrics.read-queue/')) return answer({ success: true, result: { backlog_count: 7, backlog_bytes: 700, oldest_message_timestamp_ms: Date.parse('2026-01-02T05:59:00Z') } });
        if (!operationId.includes('-limits/')) return null;
        const [, side, dataset] = /\b(accounts|zones)\(.*?settings \{ (\w+)/s.exec(body.query)!;
        return answer({ data: { viewer: { [side!]: [{ settings: { [dataset!]: LIMITS } }] } }, errors: null });
      },
    });
    const metrics = createMetrics({ session: w.session });
    const total = async (series: string): Promise<Record<string, unknown>> => {
      const r = await w.ask(metrics, 'metrics.query', { target: w.ref('api'), series, resolution: 'hour', window: DAY });
      assert.deepEqual([r.status, r.warnings], ['ok', []], series);
      assert.doesNotMatch(JSON.stringify(r), /CANARY|canary|borealis|stage-app/);
      return (r.data as unknown as { total: Record<string, unknown> }).total;
    };
    const reference = (JSON.parse(readFileSync(REFERENCE, 'utf8')) as { environments: { tenant: string; environment: string; requestsInDay: number; errorsInDay: number }[] }).environments.find((e) => e.tenant === 'aurora' && e.environment === environment)!;
    assert.equal((await total('requests'))['value'], reference.requestsInDay);
    assert.equal((await total('errors'))['value'], reference.errorsInDay);
    const queue = await w.ask(metrics, 'metrics.query', { target: w.ref('jobs'), series: 'queue-backlog' });
    assert.deepEqual([queue.status, (queue.data as unknown as { items: object[] }).items], ['ok', [{ at: '2026-01-02T06:00:00.000Z', state: 'measured', value: 7, bytes: 700, oldestAgeSeconds: 60 }]]);
    assert.deepEqual(w.failed, []);
    if (identity) assert.deepEqual(w.approved, []);
  });
}

test('on the real transport, one refusal by an overloaded provider does not end a query', { skip: missing }, async () => {
  let refusals = 0;
  const w = await integrated({
    fragments: [INVENTORY_FRAGMENT, METRICS_FRAGMENT], readers: READERS, templates: Object.fromEntries(allDocuments().map((d) => [d.id, d.text])), startsAfterMs: 30 * 3_600_000,
    intercept: ({ operationId, body }) => {
      if (refusals < 1 && operationId.startsWith('metrics.')) { refusals++; return { status: 503, headers: { 'content-type': 'application/json' }, body: '{}' }; }
      const [, side, dataset] = operationId.includes('-limits/') ? /\b(accounts|zones)\(.*?settings \{ (\w+)/s.exec(body.query)! : [];
      return dataset ? { status: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ data: { viewer: { [side!]: [{ settings: { [dataset]: LIMITS } }] } }, errors: null }) } : null;
    },
  });
  const r = await w.ask(createMetrics({ session: w.session }), 'metrics.query', { target: w.ref('api'), series: 'requests', resolution: 'hour', window: DAY });
  assert.deepEqual([r.status, r.warnings, refusals], ['ok', [], 1]);
});
