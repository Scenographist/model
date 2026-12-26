// What keeps a report open, although no rule found a deviation.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { Result } from '../../../../src/cloudflare/architecture/catalog/index.ts';
import { markdown } from '../../../../src/cloudflare/posture/pipeline/index.ts';
import { json, ok, reading, sound } from './support.ts';

test('something public that nobody judged keeps the report open', async () => {
  const s = await sound((q) => (q.path.endsWith('/domains/managed') ? ok({ enabled: true }) : null));
  const { baselineRef, documents } = s.w;
  documents.set(baselineRef, { ...documents.get(baselineRef) as object, buckets: [] });
  const r = await s.run();
  assert.deepEqual([r.outcome, r.assessment.findings, r.open.includes('public-bucket-not-in-baseline')], ['not-enough-evidence', [], true]);
});

test('a second public bucket that the baseline does not name is named in the report', async () => {
  const on = (p: string) => p.includes('/buckets/press-kit');
  const s = await sound((q) => (on(q.path) ? ok(q.path.endsWith('/domains/managed') ? { enabled: true } : q.path.endsWith('/domains/custom') ? { domains: [] } : { name: 'press-kit', creation_date: '2025-12-01T00:00:00.000Z' }) : null), { buckets: ['press-kit'] });
  const r = await s.run();
  assert.equal(r.outcome, 'not-enough-evidence');
  assert.ok(r.open.includes('public-bucket-not-in-baseline'), r.open.join());
  assert.deepEqual(reading(r, 'state.inspect', 'publicAccess', 'press-kit').reported, ['public-address']);
  assert.match(markdown(r), /\| state\.inspect \| publicAccess \| press-kit \| public-address \|/);
});

test('what a reading finds by itself keeps the report open, and a plain description does not', async () => {
  const gone = await (await sound((q) => (q.path.endsWith('/consumers') ? ok([]) : null))).run();
  assert.deepEqual([gone.outcome, gone.open, reading(gone, 'state.inspect', 'consumers', 'jobs').reported], ['not-enough-evidence', ['reported-by-a-reading'], ['declared-consumer-absent', 'no-consumer']]);
  const fine = await (await sound()).run();
  assert.deepEqual([fine.outcome, reading(fine, 'state.inspect', 'consumers', 'jobs-dlq').reported], ['no-deviation-seen', ['no-consumer', 'no-producer']]);
  // A word that this version does not know counts as well, wherever in a list it stands.
  const data = (r: Result, more: object): Result => ({ ...r, data: { ...r.data as object, ...more } }) as Result;
  const later = await (await sound(undefined, { answer: (tool, i, r) => (tool === 'state.inspect' && i['view'] === 'migrations' ? (i['page'] ? data(r, { findings: [{ code: 'new-word' }] }) : { ...r, next: 'c' }) : r) })).run();
  assert.deepEqual([later.outcome, later.open, reading(later, 'state.inspect', 'migrations').reported], ['not-enough-evidence', ['reported-by-a-reading'], ['new-word']]);
});

test('a relation that is not settled keeps the report open', async () => {
  // Both lists of the queue agree that nobody reads it, although the product says so.
  const s = await sound((q, w) => {
    if (!/\/queues(\/[0-9a-f]+(\/consumers)?)?$/.test(q.path)) return null;
    if (q.path.endsWith('/consumers')) return ok([]);
    const one = (n: number, name: string) => ({ queue_id: w.id('queue', n), queue_name: name, consumers: [], consumers_total_count: 0, producers: [], producers_total_count: 0, settings: {} });
    const both = [one(1, 'stage-jobs'), one(2, 'stage-jobs-dlq')];
    return q.path.endsWith('/queues') ? json({ success: true, errors: [], messages: [], result: both, result_info: { page: 1, per_page: 100, total_pages: 1, count: 2, total_count: 2 } }) : ok(both.find((x) => q.path.endsWith(x.queue_id)));
  });
  const r = await s.run();
  assert.equal(r.outcome, 'not-enough-evidence');
  assert.ok(r.relationships.unresolved.some((e) => e.kind === 'consumes' && e.state === 'absent') && r.open.includes('relations-unresolved'), JSON.stringify([r.open, r.relationships]));
});

test('a run that reaches a limit says so, and what was left out is no pass', async () => {
  const short = await (await sound(undefined, { limits: { steps: 12 } })).run();
  assert.equal(short.outcome, 'not-enough-evidence');
  assert.equal(short.readings.filter((x) => x.status !== 'not-asked').length, 12);
  assert.ok(short.readings.slice(12).every((x) => x.status === 'not-asked' && x.reasons.join() === 'step-limit'));
  // The list of accounts never ends.
  const asked = { n: 0 };
  const endless = await (await sound(undefined, { answer: (tool, i, r) => (tool === 'inventory.list' && i['kind'] === 'account' ? { ...r, next: `c${++asked.n}` } : r) })).run();
  const list = reading(endless, 'inventory.list', 'account');
  assert.deepEqual([endless.outcome, list.status, asked.n], ['not-enough-evidence', 'partial', 20]);
  assert.ok(list.reasons.includes('more-not-read'));
});

test('a later page that fails leaves its reason, and the list is not whole', async () => {
  const failed = { status: 'failed', error: { code: 'THROTTLED', message: 'x', retryable: true }, warnings: ['listing-incomplete'], data: undefined, next: undefined };
  const r = await (await sound(undefined, { answer: (tool, i, a) => (tool === 'inventory.list' && i['kind'] === 'account' ? (i['page'] ? { ...a, ...failed } as unknown as Result : { ...a, next: 'c' }) : a) })).run();
  const list = reading(r, 'inventory.list', 'account');
  assert.deepEqual([r.outcome, list.status, list.reasons], ['not-enough-evidence', 'partial', ['listing-incomplete', 'more-not-read', 'throttled']]);
  assert.ok(r.open.includes('readings-not-whole'));
});

test('what was read and is not in the baseline keeps the report open, one kind at a time', async () => {
  const parts: readonly (readonly [object, string])[] = [
    [{ access: [] }, 'access-app-not-in-baseline'], [{ tls: [] }, 'tls-zone-not-in-baseline'], [{ waf: [] }, 'waf-zone-not-in-baseline'], [{ dns: [], dnsZones: [] }, 'dns-record-not-in-baseline'],
    [{ api: [], apiZones: [] }, 'api-operation-not-in-baseline'], [{ bindings: [] }, 'worker-bindings-not-in-baseline'],
  ];
  for (const [part, word] of parts) {
    const s = await sound(), { baselineRef, documents } = s.w;
    documents.set(baselineRef, { ...documents.get(baselineRef) as object, ...part });
    const r = await s.run();
    assert.ok(r.outcome === 'not-enough-evidence' && r.open.includes(word) && !r.assessment.findings.some((f) => f.classification === 'deviation'), `${word}: ${r.outcome} ${r.open.join()}`);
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
