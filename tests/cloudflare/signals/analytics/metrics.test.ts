import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { sha256 } from '../../../../src/core/digest.ts';
import { compileCatalog, loadFragments, loadReviewed, operationId, type Result } from '../../../../src/cloudflare/architecture/catalog/index.ts';
import { type AssignedScope, createInventory, INVENTORY_FRAGMENT, READERS } from '../../../../src/cloudflare/inventory/graph/index.ts';
import { allDocuments, createMetrics, FAMILIES, MAX_POINTS, METRICS_FRAGMENT, METRICS_OPS, ROW_LIMIT, SERIES_NAMES, type SeriesName } from '../../../../src/cloudflare/signals/analytics/index.ts';
import { counter, failure, hex, page, REF_KEY, REQUEST_ID, scopeOf, type Script, world, ZONE } from '../../inventory/graph/support/fakes.ts';

const CANARY = 'canary-7f3a-do-not-show';
const HOUR = 3_600_000;
const DAY = Date.parse('2026-01-01T00:00:00Z');
const NOW = DAY + 30 * HOUR;
const time = (h: number): string => new Date(DAY + h * HOUR).toISOString();
const span = (a: number, b: number) => ({ from: time(a), to: time(b) });
const QUEUE = hex(0x61);
const SCOPE: AssignedScope = scopeOf({
  allowedOps: [...METRICS_OPS], accounts: [{ alias: 'main', accountId: hex(0xa1), grants: ['Account Analytics Read', 'Queues Metadata Read'] }], zones: [{ alias: 'site', zoneId: ZONE, account: 'main', grants: ['Analytics Read'] }],
  resources: [{ alias: 'api', kind: 'worker', account: 'main', providerId: 'app' }, { alias: 'jobs', kind: 'queue', account: 'main', providerId: QUEUE }],
});
const LIMITS = { enabled: true, maxDuration: 86_400, maxNumberOfFields: 30, maxPageSize: 10_000, notOlderThan: 2_678_400 };
const DATASET: Readonly<Record<string, readonly [string, string]>> = { worker: ['accounts', 'workersInvocationsAdaptive'], http: ['zones', 'httpRequestsAdaptiveGroups'], security: ['zones', 'firewallEventsAdaptiveGroups'] };
const wrap = (operation: string, inner: (dataset: string) => unknown): unknown => { const [side, dataset] = DATASET[/read-([a-z]+)/.exec(operation)![1]!]!; return { viewer: { [side]: [inner(dataset)] } }; };

const catalog = compileCatalog([INVENTORY_FRAGMENT, METRICS_FRAGMENT], { ungated: true });

/** Rows as the provider documents them, for hour h. */
const invocations = (h: number, requests: number, errors: number, more: object = {}) => ({ sum: { requests, errors }, dimensions: { datetimeHour: time(h).replace('.000Z', 'Z'), scriptName: 'app' }, ...more });
const cpu = (h: number, requests: number, cpuTimeP50: number, cpuTimeP99: number) => ({ sum: { requests }, quantiles: { cpuTimeP50, cpuTimeP99 }, dimensions: { datetimeHour: time(h), scriptName: 'app' } });
const outcome = (h: number, status: string, requests: number) => ({ sum: { requests }, dimensions: { datetimeHour: time(h), scriptName: 'app', status } });
const http = (h: number, edgeResponseStatus: number, count: number, sampleInterval: unknown = 1) => ({ count, avg: { sampleInterval }, dimensions: { datetimeHour: time(h), edgeResponseStatus } });
const event = (h: number, action: string, count: number, sampleInterval = 1) => ({ count, avg: { sampleInterval }, dimensions: { datetimeHour: time(h), action, clientIP: CANARY }, clientIP: CANARY });

interface Data { items: { at: string; state: string; [k: string]: unknown }[]; completeness: string; states: Record<string, number>; total?: unknown; sampling: unknown; [k: string]: unknown }
function setup(rows: readonly unknown[] = [], more: { limits?: object | null; script?: Script; partial?: number; scope?: AssignedScope; maxCalls?: number; queue?: () => unknown } = {}) {
  const w = world(more.scope ?? SCOPE);
  w.ports.clock.advance(NOW - w.ports.clock.now());
  w.decision = () => 'approved';
  const state = { rows, limits: more.limits === undefined ? LIMITS as object | null : more.limits, partial: more.partial ?? 0 };
  w.answer = more.script ?? (({ operation }) => {
    if (operation.includes('read-queue')) return page(more.queue?.() ?? null);
    if (operation.includes('-limits/')) return page(wrap(operation, (d) => ({ settings: { [d]: state.limits } })));
    return { ...page(wrap(operation, (d) => ({ [d]: state.rows }))), ...(state.partial ? { partialErrors: state.partial } : {}) } as ReturnType<typeof page>;
  });
  const inventory = createInventory({ ...w.ports, catalog, declaration: null, readers: READERS, refKey: REF_KEY, random: counter() });
  const map = createMetrics({ session: inventory.session, ...(more.maxCalls === undefined ? {} : { maxCalls: more.maxCalls }) });
  const ref = (alias: string): string => inventory.session.refOf([...inventory.graph().nodes.values()].find((n) => n.alias === alias)!.key);
  const targetOf = (series: SeriesName): string => ref(series === 'queue-backlog' ? 'jobs' : series === 'http-status' || series === 'security-events' ? 'site' : 'api');
  const ask = async (series: SeriesName, window = span(0, 3), extra: object = {}): Promise<Result> => {
    const r = await map.call('metrics.query', { v: 1, requestId: REQUEST_ID, target: targetOf(series), series, ...(series === 'queue-backlog' ? {} : { window, resolution: 'hour' }), ...extra });
    for (const hidden of [CANARY, QUEUE, ZONE, 'clientIP']) assert.ok(!JSON.stringify([r, w.audit]).includes(hidden), hidden);
    return r;
  };
  const look = async (...args: Parameters<typeof ask>): Promise<Data> => { const r = await ask(...args); assert.ok(r.data, `${r.status} ${r.error?.code} ${r.warnings}`); return r.data as unknown as Data; };
  return { w, state, ref, map, inventory, ask, look, clock: w.ports.clock, calls: () => w.attempts.map((a) => a.operation) };
}
const states = (d: Data): string[] => d.items.map((i) => i.state);

test('zero, no row and lost rows are three different answers', async () => {
  const d = await setup([invocations(0, 5, 1), invocations(1, 0, 0)]).look('requests');
  assert.deepEqual(d.items, [{ at: time(0), state: 'measured', value: 5 }, { at: time(1), state: 'measured', value: 0 }, { at: time(2), state: 'no-rows' }]);
  assert.deepEqual([d.completeness, d.total, d['unit'], d['resolution'], d['source'], d['lagSeconds']], ['complete', { value: 5 }, 'requests', 'hour', { dataset: 'workersInvocationsAdaptive', queryId: 'worker-requests-by-hour' }, 28 * 3600]);
  const partial = await setup([invocations(0, 5, 1), invocations(1, 0, 0)], { partial: 1 }).ask('requests');
  const p = partial.data as unknown as Data;
  assert.deepEqual([partial.status, partial.warnings, states(p), p.completeness, p.total], ['partial', ['partial-answer'], ['measured', 'measured', 'unknown'], 'partial', undefined], 'after an error a missing row proves nothing');
  assert.equal(d['totalOf'], 'some-steps', 'the step without a row is not in the total');
  assert.equal((await setup([invocations(0, 5, 1), invocations(1, 0, 0), invocations(2, 1, 0)]).look('requests'))['totalOf'], 'every-step');
  const empty = await setup([]).look('requests');
  assert.deepEqual([states(empty), empty.total, empty['lagSeconds']], [['no-rows', 'no-rows', 'no-rows'], undefined, undefined], 'nothing at all is not a total of zero');
});

test('error rates come from the counts, and nothing divided by nothing is unknown', async () => {
  const rows = [invocations(0, 10, 9), invocations(1, 1000, 10), invocations(2, 0, 0)];
  const d = await setup(rows).look('error-rate');
  assert.deepEqual(d.items, [{ at: time(0), state: 'measured', numerator: 9, denominator: 10, value: 0.9 }, { at: time(1), state: 'measured', numerator: 10, denominator: 1000, value: 0.01 }, { at: time(2), state: 'unknown', numerator: 0, denominator: 0 }]);
  // By hand: 19 of 1010. The mean of the two rates would be 0.455.
  assert.deepEqual([d.total, d.completeness], [{ numerator: 19, denominator: 1010, value: 19 / 1010 }, 'complete']);
  assert.deepEqual((await setup([invocations(0, 0, 0)]).look('error-rate')).total, { numerator: 0, denominator: 0 });
});

test('a day of the shared synthetic traffic gives the totals of its reference', async () => {
  // The formula and the totals are those of the simulator (#74), copied here by hand: 100 + h requests in hour h, a quarter of them failed in hour 14.
  const rows = Array.from({ length: 24 }, (_, h) => invocations(h, 100 + h, h === 14 ? 28 : 0));
  assert.deepEqual((await setup(rows).look('error-rate', span(0, 24))).total, { numerator: 28, denominator: 2676, value: 28 / 2676 });
});

test('windows that touch share no point, and lose none', async () => {
  const all = Array.from({ length: 6 }, (_, h) => invocations(h, h + 1, 0));
  const answer: Script = ({ operation, params }) => {
    if (operation.includes('-limits/')) return page(wrap(operation, (d) => ({ settings: { [d]: LIMITS } })));
    // As the documents ask: from is in the window, and to is not.
    return page(wrap(operation, (d) => ({ [d]: all.filter((r) => Date.parse(r.dimensions.datetimeHour) >= Date.parse(params['from'] as string) && Date.parse(r.dimensions.datetimeHour) < Date.parse(params['to'] as string)) })));
  };
  const s = setup([], { script: answer });
  const two = [...(await s.look('requests', span(0, 3))).items, ...(await s.look('requests', span(3, 6))).items];
  assert.deepEqual([two, new Set(two.map((p) => p.at)).size], [(await s.look('requests', span(0, 6))).items, 6]);
  const greedy = await setup(all.slice(0, 4)).ask('requests');
  assert.deepEqual([greedy.warnings, states(greedy.data as unknown as Data)], [['row-outside-window'], ['measured', 'measured', 'measured']], 'a row for the next window is dropped and reported');
});

test('percentiles are shown as given, and never for a step without requests', async () => {
  const d = await setup([cpu(0, 4, 212.5, 261.19), cpu(1, 0, 0, 0), cpu(2, 3, 9, 8)]).look('cpu');
  assert.deepEqual(d.items, [{ at: time(0), state: 'measured', p50: 212.5, p99: 261.19, requests: 4 }, { at: time(1), state: 'unknown', requests: 0 }, { at: time(2), state: 'unknown' }]);
  assert.deepEqual([d['unit'], d.total], ['cpu-time-unconfirmed', undefined]);
  const twice = await setup([cpu(0, 4, 1, 2), cpu(0, 4, 3, 4)]).look('cpu');
  assert.deepEqual(states(twice), ['unknown', 'no-rows', 'no-rows'], 'two sets of percentiles for one step cannot be put together');
});

test('outcomes, status classes and actions are added up by name', async () => {
  const o = await setup([outcome(0, 'success', 7), outcome(0, 'scriptThrewException', 2), outcome(0, 'somethingNew', 1), outcome(0, 'anotherNew', 1)]).look('outcomes', span(0, 1));
  assert.deepEqual(o.items[0], { at: time(0), state: 'measured', value: 11, groups: [{ name: 'success', value: 7 }, { name: 'other', value: 2 }, { name: 'script-threw-exception', value: 2 }] });
  const s = await setup([http(0, 200, 50), http(0, 204, 5), http(0, 404, 3), http(0, 503, 2), http(1, 200, 9), http(1, 0, 1)]).look('http-status', span(0, 2));
  assert.deepEqual(s.items.map((i) => i['groups']), [[{ name: '2xx', value: 55 }, { name: '4xx', value: 3 }, { name: '5xx', value: 2 }], [{ name: '2xx', value: 9 }, { name: 'no-response', value: 1 }]]);
  assert.deepEqual([s.total, s.sampling], [{ value: 70, groups: [{ name: '2xx', value: 64 }, { name: '4xx', value: 3 }, { name: '5xx', value: 2 }, { name: 'no-response', value: 1 }] }, { method: 'adaptive', state: 'exact', interval: 1 }]);
  const e = await setup([event(0, 'block', 4), event(0, 'managed_challenge', 2), event(0, 'jschallenge', 1), event(0, 'link_maze_injected', 1)]).look('security-events', span(0, 1));
  assert.deepEqual(e.items[0]!['groups'], [{ name: 'block', value: 4 }, { name: 'managed-challenge', value: 2 }, { name: 'js-challenge', value: 1 }, { name: 'other', value: 1 }]);
});

test('sampled, unsampled and unstated are kept apart', async () => {
  const d = await setup([http(0, 200, 5000, 10), http(1, 200, 3, 1)]).look('http-status', span(0, 2));
  assert.deepEqual([d.sampling, d.items.map((i) => i['sampleInterval'])], [{ method: 'adaptive', state: 'estimated', interval: 10 }, [10, 1]]);
  assert.deepEqual((await setup([invocations(0, 1, 0)]).look('requests')).sampling, { method: 'adaptive', state: 'unknown' }, 'this dataset does not say');
  for (const bad of [0.5, null, 'ten']) assert.deepEqual(states(await setup([http(0, 200, 5, bad)]).look('http-status', span(0, 1))), ['unknown']);
});

test('only sampling from the requested window counts, and incomplete coverage is not exact', async () => {
  const outside = await setup([http(0, 200, 6), http(3, 200, 30, 25)]).look('http-status');
  assert.deepEqual([outside.completeness, outside.sampling, outside.total], ['partial', { method: 'adaptive', state: 'unknown' }, undefined]);

  const sampled = await setup([http(0, 200, 6, 3), http(3, 200, 30, 25)]).look('http-status');
  assert.deepEqual(sampled.sampling, { method: 'adaptive', state: 'estimated', interval: 3 });

  const crowded = Array.from({ length: ROW_LIMIT - 1 }, (_, i) => event(1, `action_${i.toString(2).replaceAll('0', 'a').replaceAll('1', 'b')}`, 1));
  const limited = await setup([event(0, 'block', 6), ...crowded]).look('security-events');
  assert.deepEqual([states(limited), limited.sampling, limited.total], [['measured', 'unknown', 'unknown'], { method: 'adaptive', state: 'unknown' }, undefined]);
});

test('a malformed point makes its own step unknown, not zero', async () => {
  for (const [name, sum] of Object.entries({ negative: { requests: -1, errors: 0 }, text: { requests: '5', errors: 0 }, missing: { requests: 5 }, fraction: { requests: 1.5, errors: 0 }, impossible: { requests: 5, errors: 6 } })) {
    const r = await setup([invocations(0, 1, 0), invocations(1, 0, 0, { sum }), invocations(2, 2, 0)]).ask('requests');
    const d = r.data as unknown as Data;
    assert.deepEqual([states(d), r.warnings, d.total], [['measured', 'unknown', 'measured'], ['malformed-item'], undefined], name);
  }
  // Without a usable time nobody can tell which step it was.
  for (const dimensions of [{ datetimeHour: 'noon', scriptName: 'app' }, { datetimeHour: '2026-01-01T01:30:00Z', scriptName: 'app' }, { datetimeHour: '2026-01-01T01:00Z', scriptName: 'app' }, { datetimeHour: '2026-01-01', scriptName: 'app' }, { scriptName: 'app' }, { datetimeHour: time(1), scriptName: CANARY }]) {
    assert.deepEqual(states(await setup([invocations(0, 1, 0), { sum: { requests: 1, errors: 0 }, dimensions }]).look('requests')), ['measured', 'unknown', 'unknown'], JSON.stringify(dimensions));
  }
  const status = await setup([http(0, 200, 5), http(0, 999, 5), http(1, 200, 1)]).ask('http-status', span(0, 2));
  assert.deepEqual([status.status, (status.data as unknown as Data).completeness], ['partial', 'partial']);
  // A row outside the window means that the answer is not the one asked for, so an empty step proves nothing.
  const strayed = await setup([invocations(0, 1, 0), invocations(7, 1, 0)]).ask('requests');
  assert.deepEqual([states(strayed.data as unknown as Data), strayed.warnings], [['measured', 'unknown', 'unknown'], ['row-outside-window']]);
  const doubled = await setup([invocations(0, 5, 0), invocations(0, 5, 0)]).ask('requests');
  assert.deepEqual([states(doubled.data as unknown as Data)[0], doubled.warnings], ['unknown', ['malformed-item']], 'a repeated group is neither added nor dropped');
});

test('an answer that is no answer fails', async () => {
  const limits = (operation: string) => page(wrap(operation, (d) => ({ settings: { [d]: LIMITS } })));
  const only = (last: Script): Script => (a, s) => (a.operation.includes('-limits/') ? limits(a.operation) : last(a, s));
  const cases: readonly [string, Script, readonly unknown[]][] = [
    ['errors on HTTP 200 without data', () => ({ ...page(null), partialErrors: 1 }) as ReturnType<typeof page>, ['failed', 'PROVIDER', ['malformed-page', 'partial-answer']]],
    ['two accounts', ({ operation }) => page({ viewer: { accounts: [wrap(operation, () => ({})), {}] } }), ['failed', 'PROVIDER', ['malformed-page']]],
    ['throttled', () => failure('THROTTLED'), ['unavailable', 'THROTTLED', ['throttled']]],
    ['refused', () => failure('DENIED'), ['unavailable', 'UNAVAILABLE', ['provider-denied']]],
  ];
  for (const [name, script, want] of cases) { const r = await setup([], { script: only(script) }).ask('requests'); assert.deepEqual([r.status, r.error?.code, r.warnings, r.data], [...want, undefined], name); }
});

test('the answer that reaches the row limit does not end early in silence', async () => {
  const many = Array.from({ length: ROW_LIMIT }, (_, i) => http(i < ROW_LIMIT - 1 ? 0 : 1, 200, 1));
  // One step holds nearly all rows, so give each its own status by repeating: the first step is untrusted too.
  const r = await setup(many).ask('http-status');
  const d = r.data as unknown as Data;
  assert.deepEqual([r.warnings.includes('row-limit-reached'), states(d), d.total], [true, ['unknown', 'unknown', 'unknown'], undefined]);
  const good = [http(0, 200, 4), ...Array.from({ length: ROW_LIMIT - 1 }, () => http(1, 200, 1))];
  assert.deepEqual(states(await setup(good).look('http-status')), ['measured', 'unknown', 'unknown']);
});

test('retention that shrinks: old steps are marked, and not asked for', async () => {
  const s = setup([invocations(1, 1, 0), invocations(2, 2, 0)]);
  assert.deepEqual(states(await s.look('requests')), ['no-rows', 'measured', 'measured']);
  s.state.limits = { ...LIMITS, notOlderThan: 29.5 * 3600 };
  const r = await s.ask('requests');
  const d = r.data as unknown as Data;
  assert.deepEqual([states(d), r.warnings, d['retainedFrom'], d.total, s.w.attempts.at(-1)!.params], [['not-retained', 'measured', 'measured'], ['older-than-retention'], time(1), undefined, { from: time(1), to: time(3) }]);
  s.state.limits = { ...LIMITS, notOlderThan: 3600 };
  const calls = s.calls().length;
  const gone = await s.ask('requests');
  assert.deepEqual([gone.status, gone.warnings, s.calls().length - calls], ['unavailable', ['older-than-retention'], 1]);
});

test('an error next to readable limits makes the whole answer partial, and is named', async () => {
  const s = setup([invocations(0, 1, 0), invocations(1, 1, 0), invocations(2, 1, 0)]), answer = s.w.answer;
  s.w.answer = async (a, signal) => { const r = await answer(a, signal); return (a.operation.includes('-limits/') ? { ...r, partialErrors: 1 } : r) as ReturnType<typeof page>; };
  const r = await s.ask('requests'), d = r.data as unknown as Data;
  assert.deepEqual([r.status, r.warnings, d.completeness, d.total, states(d)], ['partial', ['partial-answer'], 'partial', undefined, ['measured', 'measured', 'measured']]);
});

test('what the plan does not allow is not asked for', async () => {
  for (const [limits, want] of [
    [{ enabled: false }, ['unavailable', 'dataset-not-enabled']], [{ ...LIMITS, maxDuration: 3600 }, ['denied', 'window-too-long-for-dataset']], [{ ...LIMITS, maxPageSize: 100 }, ['unavailable', 'dataset-limits-too-low']],
    [{ ...LIMITS, maxNumberOfFields: 1 }, ['unavailable', 'dataset-limits-too-low']], [{ enabled: true }, ['failed', 'dataset-limits-unknown']], [null, ['failed', 'malformed-page']],
  ] as const) {
    const s = setup([invocations(0, 1, 0)], { limits });
    const r = await s.ask('requests');
    assert.deepEqual([[r.status, r.warnings[0]], s.calls()], [want, ['metrics.read-worker-requests-limits/default']], JSON.stringify(limits));
  }
});

test('a step that has not ended is open, and not part of the total', async () => {
  const r = await setup([invocations(28, 10, 0), invocations(29, 20, 0), invocations(30, 1, 0)]).ask('requests', span(28, 32)), d = r.data as unknown as Data;
  assert.deepEqual([r.status, r.warnings, d.completeness, d['totalOf']], ['partial', ['steps-still-open'], 'partial', 'some-steps']);
  assert.deepEqual([states(d), d.items[2]!['value'], d.total, d['lagSeconds']], [['measured', 'open', 'open', 'open'], 1, { value: 10 }, 0]);
});

test('windows, points and calls are limited before anything is sent', async () => {
  const s = setup();
  const minute = (from: string, to: string) => s.ask('requests', { from, to }, { resolution: 'minute' });
  for (const [r, want] of [
    [await s.ask('requests', { from: '2026-01-01T00:30:00.000Z', to: time(2) }), 'window-not-aligned'], [await minute(time(0), time(6)), 'too-many-points'], [await s.ask('requests', span(30, 31)), 'window-in-the-future'],
  ] as const) assert.deepEqual([r.status, r.error?.code, r.warnings], ['denied', 'INVALID', [want]]);
  await assert.rejects(s.ask('requests', span(0, 25)), { code: 'INVALID' });
  await assert.rejects(s.ask('requests', span(2, 1)), { code: 'INVALID' });
  assert.equal(s.calls().length, 0);
  const five = await minute(time(0), time(5));
  assert.deepEqual([five.status, (five.data as unknown as Data).states['no-rows'], five.next !== undefined], ['ok', MAX_POINTS, true]);

  const few = setup([], { maxCalls: 4 });
  for (const want of ['ok', 'ok', 'unavailable']) assert.equal((await few.ask('requests')).status, want);
  assert.equal(few.calls().length, 4);
  few.clock.advance(5 * 60_000);
  assert.equal((await few.ask('requests')).status, 'ok');
});

test('security events need an approval, and without one nothing is sent', async () => {
  for (const decision of ['read', 'needsGrant', 'deny'] as const) {
    const s = setup([event(0, 'block', 1)]);
    s.w.decision = () => decision;
    const r = await s.ask('security-events');
    assert.deepEqual([r.status, s.calls()], ['denied', []], decision);
    s.state.rows = [http(0, 200, 1)];
    assert.equal((await s.ask('http-status')).status, decision === 'read' ? 'ok' : 'denied');
  }
  for (const o of METRICS_FRAGMENT.operations) assert.equal(o.risk.production, /security/.test(operationId(o)) ? 'S' : 'R', operationId(o));
});

test('grants for an account and a zone are separate', async () => {
  const none = setup([], { scope: { ...SCOPE, zones: [{ ...SCOPE.zones[0]!, grants: [] }] } });
  assert.deepEqual([(await none.ask('http-status')).status, none.calls(), (await none.ask('requests')).status], ['denied', [], 'ok']);
  const account = setup([], { scope: { ...SCOPE, accounts: [{ ...SCOPE.accounts[0]!, grants: [] }] } });
  assert.deepEqual([(await account.ask('requests')).status, (await account.ask('queue-backlog')).status, account.calls(), (await account.ask('http-status')).status], ['denied', 'denied', [], 'ok']);
});

test('a wrong kind of target and a stranger get the same refusal', async () => {
  const s = setup();
  for (const target of [s.ref('site'), s.ref('jobs'), 'ref_0000000000000000000000000000000000000000']) assert.deepEqual([(await s.ask('requests', span(0, 1), { target })).error?.code, s.calls().length], ['DENIED', 0]);
  for (const extra of [{ series: 'visitors' }, { resolution: 'second' }, { dimension: 'clientIP' }, { query: '{ viewer }' }]) await assert.rejects(s.ask('requests', span(0, 1), extra), { code: 'INVALID' });
});

test('a queue that grows, is emptied, and stops answering in full', async () => {
  let now: unknown;
  const s = setup([], { queue: () => now });
  const at = (count: unknown, bytes: unknown, oldest: unknown) => { now = { backlog_count: count, backlog_bytes: bytes, oldest_message_timestamp_ms: oldest, note: CANARY }; return s.ask('queue-backlog'); };
  const start = s.clock.now();
  const seen = [await at(10, 1000, start - 5_000)];
  s.clock.advance(60_000); seen.push(await at(250, 25_000, start - 5_000));
  s.clock.advance(60_000); seen.push(await at(0, 0, 0));
  const d = seen.at(-1)!.data as unknown as Data;
  assert.deepEqual(d.items.map(({ at: _a, ...i }) => i).reverse(), [
    { state: 'measured', value: 10, bytes: 1000, oldestAgeSeconds: 5 }, { state: 'measured', value: 250, bytes: 25_000, oldestAgeSeconds: 65 },
    // Empty: a depth of zero, and no age. Nothing is negative after the reset.
    { state: 'measured', value: 0, bytes: 0 },
  ]);
  assert.deepEqual([d.sampling, d['unit'], d.completeness], [{ method: 'none', state: 'approximate' }, 'messages', 'complete']);
  s.clock.advance(60_000);
  const missing = await at(3, null, s.clock.now() + 60_000);
  assert.deepEqual([missing.status, missing.warnings, (missing.data as unknown as Data).items[0]], ['partial', ['clock-disagrees', 'field-missing'], { at: new Date(s.clock.now()).toISOString(), state: 'measured', value: 3 }]);
  // Each in a session of its own, so that no earlier look decides.
  const old = s.clock.now() - 60_000, said = async (count: number, bytes: number, oldest: number) => { const r = await setup([], { queue: () => ({ backlog_count: count, backlog_bytes: bytes, oldest_message_timestamp_ms: oldest }) }).ask('queue-backlog'); return [r.status, r.warnings, (r.data as unknown as Data).completeness]; };
  assert.deepEqual([await said(5_000, 1, 0), await said(0, 0, old - HOUR)], [['partial', ['oldest-unknown'], 'partial'], ['partial', ['queue-contradictory'], 'partial']], 'messages without an age may be stuck, and an empty queue holds no old message');
  for (const odd of [[5_000, 1, 0], [0, 0, old - HOUR]] as const) {
    let look: readonly [number, number, number] = odd;
    const q = setup([], { queue: () => ({ backlog_count: look[0], backlog_bytes: look[1], oldest_message_timestamp_ms: look[2] }) });
    await q.ask('queue-backlog');
    look = [0, 0, 0];
    q.clock.advance(60_000);
    assert.ok((await q.ask('queue-backlog')).warnings.includes('earlier-look-incomplete'), 'and the next look does not forget it');
  }
  assert.deepEqual([(await at(null, null, null)).status, (await at('5', -1, 1.5)).status], ['failed', 'failed']);
  s.clock.advance(24 * HOUR);
  assert.equal(((await at(1, 1, 0)).data as unknown as Data).items.length, 1, 'looks are kept for a day');
  s.w.scope = { ...SCOPE, policyRevision: 'policy-2' };
  s.clock.advance(1000);
  assert.equal(((await at(2, 1, 0)).data as unknown as Data).items.length, 1, 'a new authority starts without the old looks');
});

test('pages come from one reading', async () => {
  const s = setup([invocations(0, 1, 0)]);
  const first = await s.ask('requests', span(0, 5), { page: { limit: 2 } });
  s.state.rows = [];
  const rest = await s.ask('requests', span(0, 5), { page: { limit: 2, cursor: first.next } });
  assert.deepEqual([...(first.data as unknown as Data).items, ...(rest.data as unknown as Data).items].map((i) => i.at), [0, 1, 2, 3].map(time));
  assert.equal(s.calls().length, 2);
});

test('every document is stored, half open, and asks for nothing about persons', () => {
  const kept = JSON.parse(readFileSync('contracts/cloudflare/signals/analytics/documents.v1.json', 'utf8')) as { id: string; sha256: string; dataset: string; text: string }[];
  assert.deepEqual(kept, allDocuments());
  const names = new Set(['query', 'Rows', 'Limits', 'viewer', 'accounts', 'zones', 'filter', 'accountTag', 'zoneTag', 'string', 'Time', 'scriptName', 'from', 'to', 'limit', 'orderBy', 'datetimeHour', 'datetimeMinute', 'datetimeHour_ASC', 'datetimeMinute_ASC', 'datetime_geq', 'datetime_lt',
    'sum', 'requests', 'errors', 'quantiles', 'cpuTimeP50', 'cpuTimeP99', 'dimensions', 'status', 'count', 'avg', 'sampleInterval', 'edgeResponseStatus', 'action', 'requestSource', 'eyeball', 'settings', 'enabled', 'maxDuration', 'maxNumberOfFields', 'maxPageSize', 'notOlderThan',
    'workersInvocationsAdaptive', 'httpRequestsAdaptiveGroups', 'firewallEventsAdaptiveGroups']);
  for (const d of kept) {
    assert.equal(sha256(d.text), d.sha256, d.id);
    assert.deepEqual((d.text.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? []).filter((n) => !names.has(n)), [], d.id);
    if (!d.id.endsWith('-limits')) assert.match(d.text, /datetime_geq: \$from, datetime_lt: \$to/, d.id);
  }
  const used = METRICS_FRAGMENT.operations.flatMap((o) => (o.provider.kind === 'graphql' ? [o.provider.documentSha256] : []));
  assert.deepEqual(used.sort(), kept.map((d) => d.sha256).sort());
  assert.equal(kept.length, FAMILIES.length * 3);
});

test('the operations are recorded, so the shared catalogue offers every series', async () => {
  const shared = compileCatalog(await loadFragments(), { reviewed: loadReviewed() });
  assert.deepEqual(shared.unavailable.filter((u) => METRICS_OPS.includes(u.operation)), []);
  assert.equal(METRICS_FRAGMENT.operations.filter((o) => o.tool === 'metrics.query').length, SERIES_NAMES.length);
});

test('the published examples are what the tool answers', async () => {
  const examples = JSON.parse(readFileSync('contracts/cloudflare/signals/analytics/examples.json', 'utf8')) as { name: string; request: object; result: object }[];
  assert.ok(examples.length >= 3);
  const { map } = setup([invocations(0, 100, 3), invocations(1, 0, 0)]);
  for (const { name, request, result } of examples) {
    const { auditId: _a, ...rest } = await map.call('metrics.query', request);
    assert.deepEqual(rest, result, name);
  }
});

test('a caller that gives up causes no further query', async () => {
  const s = setup([invocations(0, 1, 0)]);
  const stop = new AbortController();
  const answer = s.w.answer;
  s.w.answer = (a, signal) => { stop.abort(); return answer(a, signal); };
  const r = await s.map.call('metrics.query', { v: 1, requestId: REQUEST_ID, target: s.ref('api'), series: 'requests', window: span(0, 3), resolution: 'hour' }, stop.signal);
  assert.deepEqual([r.status, r.warnings, s.calls().length], ['unavailable', ['cancelled'], 1]);
});

test('a step that lost a row is not measured, because its sum is too low', async () => {
  const lost = await setup([outcome(0, 'success', 5), outcome(0, '', 95), outcome(1, 'success', 1)]).ask('outcomes', span(0, 2));
  assert.deepEqual([states(lost.data as unknown as Data), lost.warnings], [['unknown', 'measured'], ['malformed-item']], 'the step of the bad row is known');
  assert.deepEqual(states(await setup([http(0, 200, 5), http(0, 999, 5), http(1, 200, 1)]).look('http-status', span(0, 2))), ['unknown', 'measured']);
  const nowhere = { ...outcome(0, 'success', 9), dimensions: { scriptName: 'app', status: 'success' } };
  assert.deepEqual(states(await setup([outcome(0, 'success', 5), nowhere]).look('outcomes', span(0, 2))), ['unknown', 'unknown'], 'it could belong to any step');
  assert.deepEqual(states(await setup([outcome(0, 'success', 5)], { partial: 1 }).look('outcomes', span(0, 1))), ['unknown']);
  assert.deepEqual(states(await setup([invocations(0, 5, 0)], { partial: 1 }).look('requests', span(0, 1))), ['measured'], 'one row is all there is of this step');
});

test('the row limit counts what the provider sent, and not what could be read', async () => {
  const bad = { ...http(0, 200, 1), dimensions: {} };
  const rows = (first: object) => [first, ...Array.from({ length: ROW_LIMIT - 1 }, (_, i) => invocations(i ? 1 : 0, 1, 0))];
  const r = await setup(rows(bad)).ask('requests');
  assert.deepEqual([r.warnings, states(r.data as unknown as Data)], [['malformed-item', 'row-limit-reached'], ['measured', 'unknown', 'unknown']]);
});

test('queries at the same time share one limit, and give back what they do not use', async () => {
  const s = setup([invocations(0, 1, 0)], { maxCalls: 4 });
  const all = await Promise.all(Array.from({ length: 20 }, () => s.ask('requests')));
  assert.deepEqual([all.filter((r) => r.status === 'ok').length, s.calls().length], [2, 4]);
  const off = setup([], { maxCalls: 3, limits: { enabled: false } });
  const said = [];
  for (let i = 0; i < 3; i++) said.push((await off.ask('requests')).warnings[0]);
  assert.deepEqual([said, off.calls().length], [['dataset-not-enabled', 'dataset-not-enabled', 'query-budget-spent'], 2], 'each sets two aside and uses one');
});

test('a step that ended a moment ago may still grow', async () => {
  const s = setup([invocations(29, 30, 0)]);
  s.clock.advance(1_000);
  const early = await s.look('requests', span(29, 30));
  assert.deepEqual([states(early), early.items[0]!['value'], early.total], [['open'], 30, undefined]);
  s.state.rows = [invocations(29, 910, 0)];
  s.clock.advance(HOUR);
  const late = await s.look('requests', span(29, 30));
  assert.deepEqual([states(late), late.total], [['measured'], { value: 910 }]);
});

test('sixty looks at a queue: the present is first, and an incomplete one is not forgotten', async () => {
  let n = 0;
  const s = setup([], { queue: () => ({ backlog_count: n, backlog_bytes: n === 30 ? null : 1, oldest_message_timestamp_ms: s.clock.now() - 1_000 }) });
  for (n = 1; n < 60; n++) { await s.ask('queue-backlog'); s.clock.advance(1_000); }
  const r = await s.ask('queue-backlog');
  const d = r.data as unknown as Data;
  assert.deepEqual([d.items[0]!['value'], d.items[0]!.at, d.completeness, r.warnings], [60, r.observedAt, 'partial', ['earlier-look-incomplete']]);
});

test('a sample interval that is not believed, and one on a step that is not trusted', async () => {
  const huge = await setup([http(0, 200, 5, 2_000_000), http(1, 200, 5)]).look('http-status', span(0, 2));
  assert.deepEqual([states(huge), huge.sampling], [['unknown', 'measured'], { method: 'adaptive', state: 'unknown' }]);
  const twice = await setup([http(0, 200, 5, 10), http(0, 200, 5, 10), http(1, 200, 5)]).look('http-status', span(0, 2));
  assert.deepEqual([states(twice), twice.sampling], [['unknown', 'measured'], { method: 'adaptive', state: 'estimated', interval: 10 }]);
});

test('a zone that another account holds now is not asked about, and neither is its history', async () => {
  let holder = hex(0xa1);
  const accounts = [{ ...SCOPE.accounts[0]!, grants: [...SCOPE.accounts[0]!.grants, 'Zone Read'] }], zones = [{ ...SCOPE.zones[0]!, grants: ['Analytics Read', 'Zone Read'] }];
  const s = setup([], { scope: { ...SCOPE, accounts, zones, allowedOps: [...METRICS_OPS, ...INVENTORY_FRAGMENT.operations.map(operationId)] }, script: ({ operation }) =>
    operation.includes('read-zone') ? page([{ id: ZONE, name: 'example.com', account: { id: holder } }]) : operation.includes('-limits/') ? page(wrap(operation, (d) => ({ settings: { [d]: LIMITS } }))) : page(wrap(operation, (d) => ({ [d]: [http(0, 200, 5)] }))) });
  const listed = async () => s.inventory.call('inventory.list', { v: 1, requestId: REQUEST_ID, target: s.inventory.session.projectRef(), kind: 'zone' });
  assert.equal((await listed()).status, 'ok');
  assert.equal((await s.ask('http-status')).status, 'ok');
  holder = hex(0xbad);
  s.clock.advance(HOUR);
  await listed();
  const before = s.calls().length, r = await s.ask('http-status');
  assert.deepEqual([r.error?.code, r.data, s.calls().length], ['DENIED', undefined, before]);
});
