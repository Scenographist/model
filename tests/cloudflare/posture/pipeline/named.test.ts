// What the baseline does not name was judged by nobody, and what a second report says.
import assert from 'node:assert/strict';
import test from 'node:test';
import { json, ok, sound, value, type World } from './support.ts';

test('what was read and is not in the baseline keeps the report open, and only what is missing is said', async () => {
  // Two halves, so that a word that belongs to the other half would show.
  const halves: readonly (readonly [object, readonly string[]])[] = [
    [{ access: [], tls: [], dns: [], dnsZones: [] }, ['access-app-not-in-baseline', 'dns-record-not-in-baseline', 'tls-zone-not-in-baseline']],
    [{ waf: [], api: [], apiZones: [], bindings: [] }, ['api-operation-not-in-baseline', 'waf-zone-not-in-baseline', 'worker-bindings-not-in-baseline']],
  ];
  for (const [part, words] of halves) {
    const s = await sound(), { baselineRef, documents } = s.w;
    documents.set(baselineRef, { ...documents.get(baselineRef) as object, ...part });
    const r = await s.run();
    assert.deepEqual([r.outcome, r.open.filter((x) => x.endsWith('-not-in-baseline')), r.assessment.findings.filter((f) => f.classification === 'deviation')], ['not-enough-evidence', words, []]);
  }
});

test('an Access app that is open to everyone and that nobody named is not a clean report', async () => {
  const everyone = [{ id: 'f'.repeat(32), decision: 'bypass', precedence: 1, reusable: false, include: [{ everyone: {} }] }];
  const s = await sound((q) => (/\/access\/apps\/[^/]+\/policies$/.test(q.path) ? ok(everyone) : null)), { baselineRef, documents } = s.w;
  const named = await s.run();
  assert.deepEqual([named.outcome, named.assessment.findings.map((f) => f.ruleId)], ['deviations-found', ['access-coverage']], 'the app is open');
  documents.set(baselineRef, { ...documents.get(baselineRef) as object, access: [] });
  const r = await s.run();
  assert.deepEqual([r.outcome, r.assessment.findings, r.open.includes('access-app-not-in-baseline')], ['not-enough-evidence', [], true]);
  // One named app does not speak for another.
  documents.set(baselineRef, { ...documents.get(baselineRef) as object, access: [{ target: s.w.ref('apex'), public: true }] });
  assert.ok((await s.run()).open.includes('access-app-not-in-baseline'));
});

test('a route or a custom domain that nobody approved is not a clean report', async () => {
  // Another route leads to the approved Worker.
  const extra = await sound((q, w) => (q.path.endsWith('/workers/routes') ? ok([{ id: w.id('route'), pattern: 'api.aurora.example/*', script: 'stage-app' }, { id: 'e'.repeat(32), pattern: 'secret-admin.aurora.example/*', script: 'stage-app' }]) : null));
  const r = await extra.run();
  assert.deepEqual([r.outcome, r.open, r.assessment.findings], ['not-enough-evidence', ['worker-address-not-in-baseline'], []]);
  extra.w.clean(r);
  // The approved route keeps its id and gets another address.
  const moved = await (await sound((q, w) => (q.path.endsWith('/workers/routes') ? ok([{ id: w.id('route'), pattern: 'secret-admin.aurora.example/*', script: 'stage-app' }]) : null))).run();
  assert.deepEqual([moved.outcome, moved.open], ['not-enough-evidence', ['worker-address-not-in-baseline']]);
  // A baseline that names none approves none.
  const s = await sound(), { baselineRef, documents } = s.w, whole = documents.get(baselineRef) as { workers: { addresses?: unknown }[] };
  documents.set(baselineRef, { ...whole, workers: whole.workers.map(({ addresses: _, ...x }) => x) });
  assert.deepEqual((await s.run()).open, ['worker-address-not-in-baseline']);
});

test('a custom domain in a zone of somebody else, and routes that nobody could read, are not a clean report', async () => {
  const domain = (w: World, more: object) => ({ id: w.id('domain'), hostname: 'live.aurora.example', service: 'stage-app', zone_id: w.scope.zones[0]!.zoneId, enabled: true, ...more });
  const out = await (await sound((q, w) => (q.path.endsWith('/workers/domains') ? ok([domain(w, {}), domain(w, { id: 'e'.repeat(32), hostname: 'live.elsewhere.example', zone_id: 'd'.repeat(32) })]) : null))).run();
  assert.deepEqual([out.outcome, out.open], ['not-enough-evidence', ['readings-not-whole', 'worker-domain-outside-scope']]);
  assert.ok(!JSON.stringify(out).includes('elsewhere'));
  const dark = await (await sound((q) => (q.path.endsWith('/workers/routes') ? json({ success: false, errors: [{ code: 1 }] }, 403) : null))).run();
  assert.deepEqual([dark.outcome, dark.open.includes('worker-addresses-not-known')], ['not-enough-evidence', true]);
});

test('the second report of a session has the queue as it is now, and not as it was', async () => {
  let backlog = 9_000;
  const s = await sound((q, w) => (q.operationId.startsWith('metrics.read-queue/') ? ok({ backlog_count: backlog, backlog_bytes: backlog, oldest_message_timestamp_ms: w.clock.now() - 60_000 }) : null));
  assert.equal(value(await s.run(), 'queue-backlog')[1], 9_000);
  backlog = 3;
  s.w.clock.advance(60_000);
  assert.equal(value(await s.run(), 'queue-backlog')[1], 3);
});
