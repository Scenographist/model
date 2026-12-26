// Calls, time and writes, counted at every step and not only at the end.
import assert from 'node:assert/strict';
import test from 'node:test';
import { json, sound, type Wire, type World } from './support.ts';

/** The budget that the catalogue gives an operation. */
const budgetOf = (w: World, tool: string, variant: string) => w.session.options.catalog.operations.find((o) => o.tool === tool && (o.variant === variant || tool === 'posture.assess'))!.budget;
const READS = /^(query|\s*$)/;
/** Every request reads: a GET, or a POST that only asks a question. */
function noWrites(w: World): void {
  assert.ok(w.seen.length);
  for (const q of w.seen) {
    if (q.method === 'GET') continue;
    assert.equal(q.method, 'POST', q.operationId);
    const body = q.body as unknown as { query?: string; sql?: string };
    assert.ok(READS.test(body.query ?? '') && /^\s*SELECT\b/i.test(body.sql ?? 'SELECT'), `${q.operationId} ${JSON.stringify(body).slice(0, 80)}`);
  }
}
function within(w: World): void {
  for (const s of w.spent) {
    const budget = budgetOf(w, s.tool, s.variant);
    assert.ok(s.calls <= budget.calls, `${s.tool}/${s.variant}: ${s.calls} calls of ${budget.calls}`);
    assert.ok(s.ms <= budget.deadlineMs, `${s.tool}/${s.variant}: ${s.ms} ms of ${budget.deadlineMs}`);
  }
}

const never = (): never => new Promise(() => {}) as never;
const PROVIDERS: readonly (readonly [string, ((q: Wire) => ReturnType<typeof json> | null) | undefined, string | null])[] = [
  ['answers', undefined, null],
  ['refuses everything as too much', () => json('{}', 429, { 'retry-after': '2' }), 'throttled'],
  ['fails at everything', () => json('{}', 503), 'provider-unavailable'],
  ['gives no permission for anything', () => json({ success: false, errors: [{ code: 10_000, message: 'x' }], result: null }, 403), 'provider-denied'],
  ['never answers about public addresses', (q) => (/\/(subdomain|domains\/managed)$/.test(q.path) ? never() : null), 'timeout'],
];
for (const [name, answer, reason] of PROVIDERS) {
  test(`every step stays within its calls and its time, and nothing writes, when the provider ${name}`, async () => {
    const { w, run } = await sound(answer), started = w.clock.now(), r = await run();
    within(w);
    noWrites(w);
    assert.ok(w.clock.now() - started <= 5 * 60_000 + 30_000);
    assert.equal(r.outcome, reason ? 'not-enough-evidence' : 'no-deviation-seen');
    if (reason) assert.ok(r.readings.some((x) => x.reasons.includes(reason)), JSON.stringify([...new Set(r.readings.flatMap((x) => x.reasons))]));
    assert.ok(w.approved.every((o) => budgetOf(w, o.split('/')[0]!, o.split('/')[1]!) && w.session.options.catalog.operations.find((x) => `${x.tool}/${x.variant}` === o)!.effect === 'read'), w.approved.join());
  });
}

test('a run that is out of time asks no more, and what it left out is no pass', async () => {
  const { w, run } = await sound(() => json('{}', 429, { 'retry-after': '2' }), { limits: { ms: 20_000 } }), started = w.clock.now(), r = await run();
  const left = r.readings.filter((x) => x.reasons.includes('time-limit')), first = r.readings.indexOf(left[0]!);
  assert.ok(left.length > 10 && left.every((x) => x.status === 'not-asked') && r.readings.slice(first).every((x) => left.includes(x)));
  assert.equal(w.spent.filter((s) => s.tool !== 'posture.assess').length, first);
  const slowest = Math.max(...w.session.options.catalog.operations.map((o) => o.budget.deadlineMs));
  assert.ok(w.clock.now() - started <= 20_000 + slowest);
  assert.equal(r.outcome, 'not-enough-evidence');
  assert.ok(r.open.includes('readings-not-whole'));
});

test('a list that goes on stops when the time is over', async () => {
  // One slow page each: the clock moves with every answer.
  const { w, run } = await sound(undefined, { limits: { ms: 5_000 }, answer: (tool, i, a) => { if (tool !== 'inventory.list' || i['kind'] !== 'account') return a; w.clock.advance(1_000); return { ...a, next: 'c' }; } });
  const r = await run(), list = r.readings.find((x) => x.variant === 'account')!;
  assert.equal(w.spent.filter((s) => s.variant === 'account').length, 5);
  assert.deepEqual([list.status, list.reasons, r.outcome], ['partial', ['more-not-read'], 'not-enough-evidence']);
});
