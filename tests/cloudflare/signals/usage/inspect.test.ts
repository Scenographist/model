import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { ManualClock } from '../../../../src/core/clock.ts';
import { digestJson } from '../../../../src/core/digest.ts';
import { validate } from '../../../../src/core/json-schema.ts';
import { FixtureAudit, FixturePolicy } from '../../../../src/cloudflare/mcp/server/fixtures.ts';
import { Gateway } from '../../../../src/cloudflare/mcp/server/gateway.ts';
import { compileRegistry } from '../../../../src/cloudflare/mcp/server/registry.ts';
import type { Result, TrustedSession } from '../../../../src/cloudflare/mcp/server/contract.ts';
import { CHARGES, DAY, FACTS, hour, HOURLY, METERS, PERIOD, REFS, rule, usageWorld } from '../../../../src/cloudflare/signals/usage/fixtures.ts';
import { SOURCES, USAGE_DATA, USAGE_OPERATION, type Facts, type Kind, type UsageData } from '../../../../src/cloudflare/signals/usage/inspect.ts';
import { RATES } from '../../../../src/cloudflare/signals/usage/rates.ts';
import type { Charge } from '../../../../src/cloudflare/signals/usage/usage.ts';
import { contractFiles } from '../../../../src/cloudflare/signals/usage/publish.ts';

const NEVER = new AbortController().signal;
function setup(facts: Partial<Facts> = {}, now = PERIOD.to + DAY) {
  const clock = new ManualClock(now), w = usageWorld(clock, facts);
  const inspect = async (kind: Kind, project = 'stage', period = PERIOD): Promise<{ data: UsageData; warnings: readonly string[] }> => {
    const r = await w.inspector.inspect(project, kind, period, NEVER);
    assert.ok('data' in r, JSON.stringify(r));
    assert.deepEqual(validate(USAGE_DATA, r.data as never).errors, []);
    return r;
  };
  return { ...w, clock, inspect };
}

test('an estimate gives a project its share, says what it rests on, and is no bill', async () => {
  const s = setup(), { data, warnings } = await s.inspect('estimate');
  // Requests: 9 of 15 million of $1.50 = $0.90. CPU: 63 of 105 million of $1.50 = $0.90.
  assert.deepEqual(data.lines.map((l) => [l.metric, l.amount]), [['workers.cpu-ms', '0.9000'], ['workers.requests', '0.9000']]);
  assert.deepEqual([data.amount, data.currency, data.basis, data.bound, data.attribution, data.coverage, data.hasUnallocated, data.lagMs], ['1.8000', 'USD', 'estimated', 'exact', 'rule', 'complete', false, DAY]);
  assert.deepEqual(warnings, ['estimate-is-not-a-bill', 'plan-fee-not-included']);
  assert.deepEqual(data.alerts, [{ signal: 'budget', state: 'reached', percent: 80, delivery: 'new' }]);
  assert.equal((await s.inspect('estimate')).data.alerts[0]!.delivery, 'repeat', 'reading twice does not alert twice');
  assert.equal((await s.inspect('estimate', 'gallery')).data.amount, '1.2000');
});

test('billed charges without a rule stay unallocated, and the project does not see how much', async () => {
  const { data, warnings } = await setup().inspect('history');
  // The $5.00 plan fee has no metric, so no rule fits it.
  assert.deepEqual([data.amount, data.basis, data.bound, data.hasUnallocated], ['1.8000', 'billed', 'at-least', true]);
  assert.ok(warnings.includes('unallocated-costs'));
  assert.ok(!JSON.stringify(data).includes('5.00'));
  const none = (await setup({ rules: [] }).inspect('history')).data;
  assert.deepEqual([none.amount, none.lines, none.bound, none.attribution, none.hasUnallocated], [undefined, [], 'unknown', 'none', true]);
});

test('a cost is for one whole billing period', async () => {
  const s = setup(), part = { from: PERIOD.from, to: PERIOD.from + 10 * DAY };
  // The included quantity would be taken off every part, and the parts would look nearly free.
  for (const k of ['estimate', 'history'] as const) assert.deepEqual(await s.inspector.inspect('stage', k, part, NEVER), { unavailable: 'not-a-billing-period' });
  assert.equal(s.source.reads, 0);
  assert.deepEqual((await s.inspect('usage', 'stage', part)).data.billingPeriod, { from: '2027-01-10T00:00:00.000Z', to: '2027-02-09T00:00:00.000Z' }, 'and this is how to find it');
});

test('a bill that may still grow or shrink is not complete', async () => {
  const open = setup();
  open.source.closed = false;
  open.source.chargeList = [CHARGES[1]!];
  const o = await open.inspect('history');
  assert.deepEqual([o.data.amount, o.data.coverage, o.data.bound, o.data.alerts[0]!.state, o.warnings.includes('period-not-closed')], ['0.9000', 'partial', 'at-least', 'unknown', true]);

  const credit = setup();
  credit.source.chargeList = [...CHARGES.slice(0, 2), { ...CHARGES[2]!, amount: '-2.00' }];
  const c = await credit.inspect('history');
  assert.deepEqual([c.data.amount, c.data.bound, c.data.hasUnallocated, c.data.alerts[0]!.state, c.warnings.includes('unallocated-credits')], ['1.8000', 'unknown', true, 'unknown', true]);
  credit.source.chargeList = [...CHARGES.slice(0, 2), { ...CHARGES[0]!, id: 'credit', amount: '-0.50' }];
  assert.equal((await credit.inspect('history')).data.amount, '1.5000');

  const many = setup();
  many.source.chargeList = Array.from({ length: 150 }, (_, i) => ({ ...CHARGES[0]!, id: `m${i}`, resourceRef: REFS.stageApi, amount: '0.01' }));
  assert.deepEqual((await many.inspect('history')).data.lines.map((l) => l.amount), ['1.5000'], 'one line for each metric');
});

test('late usage inside the included quantity still keeps the total open', async () => {
  const s = setup();
  s.source.meterList = METERS.map((m) => (m.metric === 'workers.requests' ? { ...m, quantity: '4900000', final: false } : m));
  const r = await s.inspect('estimate');
  assert.deepEqual([r.data.amount, r.data.bound, r.data.alerts[0]!.state, r.warnings.includes('provisional')], ['0.9000', 'at-least', 'unknown', true]);
});

test('a charge or a meter that cannot be read keeps a budget from being safe', async () => {
  const budgets: Facts['budgets'] = new Map([['stage', { currency: 'USD', amount: '10.00', alertAt: [50, 100] }]]), own: Charge = { ...CHARGES[0]!, resourceRef: REFS.stageApi, amount: '1.00' };
  const s = setup({ budgets });
  s.source.chargeList = [own];
  const clean = await s.inspect('history');
  assert.deepEqual([clean.data.amount, clean.data.bound, clean.data.alerts[0]!.state], ['1.0000', 'exact', 'within']);
  const { revision: _none, ...lost } = own;
  for (const odd of [{ ...own, id: 'b', revision: undefined, amount: '50.00' }, { ...lost, id: 'c', amount: '70.00' }, { ...own, id: 'd', period: { from: NaN, to: NaN }, amount: '50.00' }] as never[]) {
    s.source.chargeList = [own, odd];
    const h = await s.inspect('history');
    assert.deepEqual([h.data.amount, h.data.bound, h.data.coverage, h.data.alerts[0]!.state, h.warnings], ['1.0000', 'unknown', 'partial', 'unknown', ['unreadable-charges']]);
  }
  s.source.chargeList = [own, { ...own, id: 'b', revision: NaN, resourceRef: REFS.galleryApi }];
  assert.equal((await s.inspect('history')).data.bound, 'at-least', 'it is about the other project');

  s.source.meterList = [...METERS, { ...METERS[0]!, id: 'z', revision: undefined as never, quantity: '90000000' }];
  const e = await s.inspect('estimate'), u = await s.inspect('usage'), theirs = await s.inspect('usage', 'gallery'), a = await s.inspect('anomaly', 'stage', hour(9));
  assert.deepEqual([e.data.bound, e.data.coverage, e.data.alerts[0]!.state, e.warnings.includes('unreadable-meters')], ['unknown', 'partial', 'unknown', true]);
  assert.deepEqual([u.data.coverage, u.data.lines.find((l) => l.metric === 'workers.requests')!.bound, u.data.lines.find((l) => l.metric === 'workers.cpu-ms')!.bound, u.warnings], ['partial', 'unknown', 'exact', ['unreadable-meters']]);
  assert.deepEqual([theirs.data.coverage, theirs.warnings, a.warnings.includes('unreadable-meters')], ['complete', [], true]);
});

test('a cost without any bound is a partial answer', async () => {
  const s = setup({ rules: [] }), window = { from: new Date(PERIOD.from).toISOString(), to: new Date(PERIOD.to).toISOString() };
  const r = await s.broker.call({ tool: 'usage.inspect', input: { v: 1, requestId: 'r1', target: REFS.stage, kind: 'history', window } }, { project: 'stage' } as TrustedSession, NEVER);
  assert.ok(r.status === 'partial');
  assert.deepEqual([(r.data as unknown as UsageData).coverage, (r.data as unknown as UsageData).bound, r.error?.code], ['complete', 'unknown', 'PARTIAL']);
  // Measured units have no bound of their own, and that is no gap.
  assert.equal((await s.broker.call({ tool: 'usage.inspect', input: { v: 1, requestId: 'r2', target: REFS.stage, kind: 'usage', window } }, { project: 'stage' } as TrustedSession, NEVER)).status, 'ok');
});

test('a corrected meter counts once, for its last owner and period', async () => {
  const s = setup(), m = METERS[0]!;
  s.source.meterList = [...METERS, { ...m, revision: 2, resourceRef: REFS.galleryApi, id: m.id }];
  const lines = (await s.inspect('usage')).data.lines.find((l) => l.metric === 'workers.requests')!;
  assert.deepEqual([lines.quantity, lines.coverage], [undefined, 'missing'], 'it belongs to the other project now');
  s.source.meterList = [...METERS, { ...m, resourceRef: REFS.galleryApi }];
  for (const p of ['stage', 'gallery']) { const u = (await s.inspect('usage', p)).data; assert.ok(u.lines.find((l) => l.metric === 'workers.requests')!.notes.includes('conflicting-meters'), p); assert.notEqual(u.coverage, 'complete'); }
});

test('usage shows units of the own resources only', async () => {
  const { data } = await setup().inspect('usage');
  assert.deepEqual(data.lines.map((l) => [l.metric, l.quantity, l.unit]), [['d1.rows-written', '1000000.000000', 'row'], ['workers.cpu-ms', '63000000.000000', 'cpu-ms'], ['workers.requests', '9000000.000000', 'request']]);
  assert.deepEqual([data.amount, data.hasUnallocated, data.coverage], [undefined, true, 'complete']);
  assert.ok(!JSON.stringify(data).includes('6000000'), 'no usage of the other project');
});

test('missing data is never zero and never keeps a budget safe', async () => {
  const late = setup();
  late.source.chargeList = [];
  const l = await late.inspect('history');
  assert.deepEqual([l.data.amount, l.data.coverage, l.data.alerts[0]!.state], [undefined, 'missing', 'unknown']);
  assert.ok(l.warnings.includes('not-billed-yet'));

  const gap = setup();
  gap.source.meterList = METERS.map((m) => (m.metric === 'workers.cpu-ms' ? { ...m, to: PERIOD.to - DAY } : m));
  const g = (await gap.inspect('estimate')).data;
  assert.deepEqual([g.amount, g.bound, g.coverage, g.hasUnallocated], ['0.9000', 'at-least', 'partial', true], 'a partial metric is not divided');
  assert.deepEqual(g.alerts, [{ signal: 'budget', state: 'unknown', reason: 'data-incomplete' }]);

  const unlisted = await setup({ reports: null }).inspect('estimate');
  assert.deepEqual([unlisted.data.amount, unlisted.data.bound], [undefined, 'unknown']);

  const { 'd1.storage': _left, ...some } = FACTS.reports!, short = await setup({ reports: some }).inspect('estimate');
  assert.deepEqual([short.data.coverage, short.data.bound, short.warnings.includes('metrics-not-listed')], ['partial', 'at-least', true], 'nobody said whether storage is used');

  // A worker that should report and does not is a gap. Its silence is not zero usage.
  const silent = setup();
  silent.source.meterList = METERS.filter((m) => m.resourceRef !== REFS.galleryApi);
  const q = await silent.inspect('estimate');
  assert.deepEqual([q.data.coverage, q.data.bound, q.data.amount, q.data.alerts[0]!.state], ['partial', 'unknown', undefined, 'unknown']);
  const mute = setup();
  mute.source.meterList = METERS.filter((m) => m.metric !== 'workers.cpu-ms');
  const u = (await mute.inspect('usage')).data, n = (await mute.inspect('estimate')).data;
  assert.deepEqual([u.lines.find((l) => l.metric === 'workers.cpu-ms'), u.coverage, u.unknownLines], [{ metric: 'workers.cpu-ms', unit: 'cpu-ms', bound: 'unknown', coverage: 'missing', notes: [] }, 'partial', 1]);
  assert.deepEqual([n.amount, n.bound, n.unknownLines], ['0.9000', 'at-least', 1]);

  // The shared database is complete too, but its rows belong to no project, so the share of `stage` is unknown.
  const shared = setup({ rules: [rule('d1.rows-written')] });
  shared.source.meterList = METERS.filter((m) => m.metric === 'd1.rows-written').map((m) => ({ ...m, quantity: '100000000' }));
  const d = (await shared.inspect('estimate')).data;
  assert.deepEqual([d.amount, d.hasUnallocated], [undefined, true]);

  const ai = setup();
  ai.source.meterList = [...METERS, { ...METERS[0]!, id: 'ai', metric: 'ai.neurons', quantity: '5' }];
  const a = await ai.inspect('estimate');
  assert.deepEqual([a.data.bound, a.data.unknownLines, a.data.lines.find((x) => x.metric === 'ai.neurons')!.amount], ['at-least', 1, undefined]);
  const theirs = await ai.inspect('estimate', 'gallery');
  assert.deepEqual([theirs.data.unknownLines, theirs.warnings.includes('some-prices-unknown'), JSON.stringify(theirs.data).includes('neurons')], [0, true, false], 'which product another project uses is not told');

  const euro = setup();
  euro.source.chargeList = CHARGES.map((c, i) => (i ? c : { ...c, currency: 'EUR' }));
  const e = await euro.inspect('history');
  assert.deepEqual([e.data.amount, e.warnings.includes('currency-mismatch'), e.data.alerts[0]!.reason], [undefined, true, 'currency-mismatch']);
});

test('sources that cannot be read answer unavailable', async () => {
  const s = setup();
  s.source.chargeList = null;
  assert.deepEqual(await s.inspector.inspect('stage', 'history', PERIOD, NEVER), { unavailable: 'billing-not-readable' });
  s.source.meterList = null;
  for (const k of ['usage', 'estimate', 'anomaly'] as const) assert.deepEqual(await s.inspector.inspect('stage', k, PERIOD, NEVER), { unavailable: 'usage-not-readable' });
  assert.deepEqual(await setup().inspector.inspect('gallery', 'anomaly', PERIOD, NEVER), { unavailable: 'no-thresholds' });
  assert.ok(Object.values(SOURCES).every((x) => x.state !== ('enabled' as string)));
});

test('a rise is reported once, then the cooldown holds', async () => {
  const s = setup();
  s.source.meterList = HOURLY;
  const at = async (i: number): Promise<unknown> => { const x = (await s.inspect('anomaly', 'stage', hour(i))).data.alerts.find((a) => a.metric === 'workers.requests')!; return [x.state, x.reason, x.delivery]; };
  assert.deepEqual([await at(2), await at(9)], [['unknown', 'too-few-samples', undefined], ['usual', undefined, undefined]]);
  assert.deepEqual([await at(10), await at(10), await at(11)], [['raised', undefined, 'new'], ['raised', undefined, 'repeat'], ['raised', undefined, 'cooldown']]);
  s.clock.advance(6 * 3_600_000);
  assert.deepEqual(await at(17), ['raised', undefined, 'new']);
});

test('an unfinished window cannot alert even when the source marks its meters final', async () => {
  const window = hour(10), s = setup({}, window.to - 1);
  s.source.meterList = HOURLY;
  const alert = async () => (await s.inspect('anomaly', 'stage', window)).data.alerts.find((a) => a.metric === 'workers.requests');
  assert.deepEqual(await alert(), { signal: 'usage', metric: 'workers.requests', state: 'unknown', reason: 'window-not-final' });
  s.clock.advance(1);
  assert.deepEqual(await alert(), { signal: 'usage', metric: 'workers.requests', state: 'raised', delivery: 'new' });
});

test('anomaly delivery distinguishes windows that start together but have different lengths', async () => {
  const s = setup();
  s.source.meterList = HOURLY;
  const short = hour(10), long = { from: short.from, to: hour(11).to };
  const look = async (period: typeof short) => (await s.inspect('anomaly', 'stage', period)).data.alerts.find((a) => a.metric === 'workers.requests')?.delivery;
  assert.equal(await look(short), 'new');
  assert.equal(await look(long), 'cooldown');
  s.clock.advance(6 * 3_600_000);
  assert.deepEqual([await look(short), await look(long), await look(long)], ['repeat', 'new', 'repeat']);
});

test('through the server: a grant is needed, and another project is refused', async () => {
  const s = setup(), session: TrustedSession = { subject: 'agent-stage', project: 'stage', environment: 'development', policyRevision: 'r1', credentialGeneration: 0, expiresAt: s.clock.now() + DAY };
  const policy = new FixturePolicy(['usage.inspect']), audit = new FixtureAudit();
  let n = 0;
  const gateway = new Gateway({ registry: compileRegistry([USAGE_OPERATION]), session: { current: () => session }, policy, broker: s.broker, audit, clock: s.clock, newId: () => digestJson(n++).slice(0, 32) });
  const call = async (o: object = {}): Promise<Result> => (await gateway.invoke('usage_inspect', { v: 1, requestId: `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`, target: REFS.stage, kind: 'estimate', window: { from: new Date(PERIOD.from).toISOString(), to: new Date(PERIOD.to).toISOString() }, ...o })).result;
  assert.equal((await call()).error?.code, 'DENIED', 'policy knows no such target');
  assert.equal(s.source.reads, 0);
  policy.override = () => ({ effect: 'allow', reason: 'test' });
  const ok = await call();
  assert.deepEqual([ok.status, (ok.data as { amount: string }).amount], ['ok', '1.8000']);
  assert.deepEqual([(await call({ kind: 'history' })).status], ['ok']);
  assert.equal((await call({ target: REFS.gallery })).error?.code, 'DENIED');
  assert.equal((await call({ kind: 'anomaly' })).error?.code, 'INVALID', 'an anomaly window is at most a day');
  assert.equal((await call({ window: { from: '2026-01-01T00:00:00.000Z', to: '2027-01-01T00:00:00.000Z' } })).error?.code, 'INVALID');
  s.source.chargeList = null;
  const off = await call({ kind: 'history' });
  assert.deepEqual([off.status, off.data, off.warnings], ['unavailable', undefined, ['billing-not-readable']]);
});

test('the published usage contracts are current', async () => {
  for (const [name, text] of Object.entries(await contractFiles())) assert.equal(readFileSync(new URL(`../../../../contracts/cloudflare/signals/usage/${name}`, import.meta.url), 'utf8'), text, name);
});

test('a credit whose amount is not known takes away the lower bound, for the project that it can concern', async () => {
  const two: Charge = { ...CHARGES[0]!, resourceRef: REFS.stageApi, amount: '2.00' }, credit = { ...two, id: 'credit' }, run = async (...more: Charge[]) => { const s = setup(); s.source.chargeList = [two, ...more]; const r = await s.inspect('history'); return [r.data.amount, r.data.bound, r.data.alerts[0]!.state, r.data.lines[0]!.bound, r.warnings.includes('uncertain-credits')]; };
  const lost = ['2.0000', 'unknown', 'unknown', 'unknown', true];
  assert.deepEqual(await run({ ...credit, amount: '-1.50' }, { ...credit, amount: '-1.40' }), lost, 'two versions that differ');
  assert.deepEqual((await run({ ...credit, amount: '-1.50', currency: '$' })).slice(1), lost.slice(1), 'a currency that cannot be read');
  assert.deepEqual(await run({ ...credit, amount: '-1.50', period: { from: PERIOD.from - DAY, to: PERIOD.to - DAY } }), lost, 'partly in another period');
  assert.deepEqual((await run({ ...credit, amount: '-0.50', state: 'open' })).slice(1), lost.slice(1), 'a credit that may still grow');
  assert.deepEqual(await run({ ...credit, amount: '1.50' }, { ...credit, amount: '1.40' }), ['2.0000', 'at-least', 'reached', 'exact', false], 'a disputed cost can only add');
  assert.deepEqual((await run({ ...credit, resourceRef: REFS.galleryApi, amount: '-1.50' }, { ...credit, resourceRef: REFS.galleryApi, amount: '-1.40' })).slice(2, 5), ['reached', 'exact', false], 'the credit of another project');
  assert.deepEqual(await run({ ...credit, amount: '-0.50' }), ['1.5000', 'exact', 'reached', 'exact', false], 'a clear credit is simply subtracted');
});

test('usage and anomaly also say when nobody listed a metric', async () => {
  const { 'd1.storage': _left, ...some } = FACTS.reports!, s = setup({ reports: some }), full = setup();
  s.source.meterList = full.source.meterList = HOURLY.map((m) => m);
  for (const kind of ['usage', 'anomaly'] as const) {
    const r = await s.inspect(kind, 'stage', hour(9)), whole = await full.inspect(kind, 'stage', hour(9));
    assert.deepEqual([r.warnings.includes('metrics-not-listed'), whole.warnings.includes('metrics-not-listed')], [true, false], kind);
    assert.notEqual(r.data.coverage, 'complete');
  }
  // Everything that is listed was measured, and still one metric is open.
  const listed = { ...Object.fromEntries(Object.keys(FACTS.reports!).map((m) => [m, []])), 'workers.requests': [REFS.stageApi] } as unknown as NonNullable<Facts['reports']>, { 'd1.storage': _gone, ...short } = listed;
  for (const [reports, coverage] of [[listed, 'complete'], [short, 'partial']] as const) for (const kind of ['usage', 'anomaly'] as const) { const x = setup({ reports }); x.source.meterList = HOURLY; assert.equal((await x.inspect(kind, 'stage', hour(9))).data.coverage, coverage, kind); }
});

test('what is shown is never above the true amount, and a cut amount is not called exact', async () => {
  const run = async (amount: string) => { const s = setup(); s.source.chargeList = [{ ...CHARGES[0]!, resourceRef: REFS.stageApi, amount }]; const r = await s.inspect('history'); return [r.data.amount, r.data.bound, r.data.lines[0]!.amount, r.data.lines[0]!.bound, r.warnings.includes('rounded-down'), r.data.alerts[0]!.percent]; };
  assert.deepEqual(await run('1.99996'), ['1.9999', 'at-least', '1.9999', 'at-least', true, 80], 'and the budget uses the whole number');
  assert.deepEqual(await run('0.00004'), ['0.0000', 'at-least', '0.0000', 'at-least', true, undefined]);
  assert.deepEqual(await run('1.9999'), ['1.9999', 'exact', '1.9999', 'exact', false, 80]);
});

test('a window over the end of a billing period names none', async () => {
  const next = { from: PERIOD.to, to: PERIOD.to + 28 * DAY }, s = setup({ periods: [PERIOD, next] }), over = await s.inspect('usage', 'stage', { from: PERIOD.to - DAY, to: PERIOD.to + DAY });
  assert.deepEqual([over.data.billingPeriod, over.warnings.includes('crosses-billing-periods')], [undefined, true]);
  const inside = await s.inspect('usage', 'stage', { from: PERIOD.to - DAY, to: PERIOD.to });
  assert.deepEqual([inside.data.billingPeriod?.to, inside.warnings.includes('crosses-billing-periods')], [new Date(PERIOD.to).toISOString(), false]);
});

test('a correction downwards raises no new budget alert, and a higher step does', async () => {
  const s = setup(), at = async (amount: string, revision: number) => { s.source.chargeList = [{ ...CHARGES[0]!, resourceRef: REFS.stageApi, amount, revision }]; const a = (await s.inspect('history')).data.alerts[0]!; return [a.percent, a.delivery]; };
  assert.deepEqual([await at('1.70', 1), await at('1.10', 2), await at('1.70', 3), await at('2.00', 4)], [[80, 'new'], [50, 'repeat'], [80, 'repeat'], [100, 'new']]);
});

test('a charge that cannot be read makes the whole metric unknown, in either order', async () => {
  const good: Charge = { ...CHARGES[0]!, resourceRef: REFS.stageApi, amount: '2.00' }, odd: Charge = { ...good, id: 'odd', currency: '$' };
  const run = async (...charges: Charge[]) => { const s = setup(); s.source.chargeList = charges; const { data, warnings } = await s.inspect('history'); return [data.amount, data.bound, data.unknownLines, warnings.includes('some-prices-unknown')]; };
  for (const order of [[good, odd], [odd, good]]) { const r = await run(...order); assert.notEqual(r[1], 'exact'); assert.equal(r[2], 1); }
  // It concerns whoever owns the resource that it names, also without any usage of theirs.
  const only = (resourceRef: string) => run({ ...odd, metric: null, resourceRef });
  assert.deepEqual([(await only(REFS.stageApi)).slice(2), (await only(REFS.galleryApi)).slice(2)], [[1, false], [0, true]]);
});

test('an estimate uses the prices that the host gives', async () => {
  const double = RATES.map((r) => ({ ...r, price: r.metric === 'workers.requests' ? '0.60' : r.price }));
  const of = async (facts: Partial<Facts>) => (await setup(facts).inspect('estimate')).data.lines.map((l) => [l.metric, l.amount]);
  // Requests: 9 of 15 million of 5 × $0.60 = $1.80.
  assert.deepEqual([await of({}), await of({ rates: double })], [[['workers.cpu-ms', '0.9000'], ['workers.requests', '0.9000']], [['workers.cpu-ms', '0.9000'], ['workers.requests', '1.8000']]]);
});

test('a disputed meter spoils only the windows that it touches', async () => {
  const state = async (i: number): Promise<unknown> => {
    const s = setup(), h = HOURLY[2]!;
    // Hour 2 has two contradicting readings.
    s.source.meterList = [...HOURLY, { ...h, quantity: '7' }];
    const a = (await s.inspect('anomaly', 'stage', hour(i))).data.alerts.find((x) => x.metric === 'workers.requests')!;
    return [a.state, a.reason];
  };
  assert.equal(((await state(2)) as unknown[])[0], 'unknown');
  assert.deepEqual(await state(10), ['raised', undefined]);
});
