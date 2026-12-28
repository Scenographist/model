// Pages, foreign resources and measurements.
import assert from 'node:assert/strict';
import test from 'node:test';
import { markdown } from '../../../../src/cloudflare/posture/pipeline/index.ts';
import { json, lines, ok, sound, value, type Wire, type World } from './support.ts';

const ID32 = 'f'.repeat(32);
test('pages: every page counts, the same item twice is one, and two versions of one item are neither', async () => {
  const record = (n: number, more: object = {}) => ({ id: n.toString(16).padStart(32, '7'), type: 'A', proxied: false, name: `CANARY-${n}`, content: '192.0.2.1', ...more });
  const pages = (list: (apex: string) => readonly (readonly object[])[]) => (q: Wire, w: World) => {
    if (!q.path.endsWith('/dns_records')) return null;
    const all = list(w.id('dns')), n = Number((q as unknown as { query: Record<string, string> }).query['page'] ?? 1);
    return json({ success: true, errors: [], messages: [], result: all[n - 1] ?? [], result_info: { page: n, per_page: 100, total_pages: all.length, count: all[n - 1]?.length ?? 0, total_count: new Set(all.flat().map((x) => (x as { id: string }).id)).size } });
  };
  const first = Array.from({ length: 100 }, (_, i) => record(i + 1)), apex = (id: string, more: object = {}) => ({ id, type: 'CNAME', proxied: true, name: 'CANARY', content: 'x', ...more });
  const late = await sound(pages((id) => [first, [apex(id, { proxied: false })]]));
  const r = await late.run();
  assert.deepEqual(lines(r), ['dns-exposure deviation - not-proxied'], 'the weak record is on the second page');
  late.w.clean(r);
  assert.equal((await (await sound(pages((id) => [[...first.slice(0, 99), apex(id)], [apex(id)]]))).run()).outcome, 'no-deviation-seen');
  const both = await (await sound(pages((id) => [[...first.slice(0, 99), apex(id)], [apex(id, { proxied: false })]]))).run();
  assert.deepEqual([both.outcome, both.assessment.findings.map((f) => f.classification)], ['not-enough-evidence', ['missing-evidence']]);
});

test('account boundary: what belongs to somebody else is neither shown nor counted, and cannot vouch for ours', async () => {
  const stranger = await sound((q) => (q.path.endsWith('/dns_records') ? json({ success: true, errors: [], messages: [], result: [{ id: ID32, type: 'A', proxied: false, name: 'CANARY.example', content: '192.0.2.9', zone_id: ID32 }], result_info: { page: 1, per_page: 100, total_pages: 1, count: 1, total_count: 1 } }) : null));
  const r = await stranger.run();
  assert.deepEqual(lines(r), ['dns-exposure deviation - record-absent'], 'the answer is whole and has only a stranger');
  assert.ok(!JSON.stringify(r).includes(ID32));
  stranger.w.clean([r, markdown(r)]);
  // The zone now says that another account holds it. Nothing read from it may count.
  const moved = await sound((q, w) => (q.path === '/zones' ? json({ success: true, errors: [], messages: [], result: [{ id: w.scope.zones[0]!.zoneId, name: 'CANARY', status: 'active', account: { id: ID32, name: 'CANARY' } }], result_info: { page: 1, per_page: 50, total_pages: 1, count: 1, total_count: 1 } }) : null));
  const gone = await moved.run();
  assert.notEqual(gone.outcome, 'no-deviation-seen');
  assert.ok(gone.resources.some((x) => x.kind === 'zone' && x.state !== 'matched' && x.reasons.length), JSON.stringify(gone.resources.filter((x) => x.kind === 'zone')));
  moved.w.clean(gone);
});

test('measurements: zero, no rows, a refusal and a half answer stay four different things', async () => {
  const rows = (answer: (q: Wire) => ReturnType<typeof ok> | null) => (q: Wire) => (q.operationId.startsWith('metrics.read-worker-requests') && !q.operationId.includes('-limits/') ? answer(q) : null);
  const data = (list: readonly object[], errors: unknown = null) => json({ data: { viewer: { accounts: [{ workersInvocationsAdaptive: list }] } }, errors });
  const hour = (h: number, requests: number) => ({ dimensions: { scriptName: 'stage-app', datetimeHour: `2026-01-01T${String(h).padStart(2, '0')}:00:00Z` }, sum: { requests, errors: 0 } });
  const all = Array.from({ length: 24 }, (_, h) => hour(h, 0));
  const of = async (answer: (q: Wire) => ReturnType<typeof ok> | null) => { const r = await (await sound(rows(answer))).run(); return { r, requests: value(r, 'requests'), rate: value(r, 'error-rate') }; };
  const zero = await of(() => data(all));
  assert.deepEqual([zero.requests, zero.rate], [['measured', 0, true], ['unknown', undefined, true]], 'a share of nothing is not zero, also when the answer was whole');
  assert.deepEqual((await of(() => data([]))).requests, ['no-rows', undefined, true]);
  const refused = await of(() => json('{}', 403));
  assert.deepEqual(refused.requests, ['not-read', undefined, false]);
  assert.equal(refused.r.outcome, 'no-deviation-seen', 'a measurement is no evidence for a setting');
  const half = await of(() => data(all.slice(0, 3), [{ message: 'CANARY' }]));
  assert.equal(half.requests[2], false);
  assert.notEqual(half.requests[0], 'no-rows');
  // Either of the two says that something is missing: the status of the answer, and the word of the series.
  for (const less of [{ status: 'partial' }, { data: { completeness: 'partial' } }] as { status?: 'partial'; data?: object }[]) {
    const r = await (await sound(() => null, { answer: (tool, i, x) => (tool === 'metrics.query' && i['series'] === 'requests' && x.data ? { ...x, ...less, data: { ...x.data, ...less.data } } as typeof x : x) })).run();
    assert.equal(value(r, 'requests')[2], false, JSON.stringify(less));
  }
  const r = await (await sound()).w.run({ window: null });
  assert.deepEqual([r.measurements, r.capabilities.find((c) => c.tool === 'metrics.query')!.state], [[], 'not-asked']);
});
