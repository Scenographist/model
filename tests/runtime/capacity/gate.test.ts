import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ManualClock } from '../../../src/core/clock.ts';
import { Refusal } from '../../../src/core/refusal.ts';
import { CapacityGate, type Demand, type Hold, type Models, type Policy, type Work } from '../../../src/runtime/capacity/gate.ts';
import { MemoryLedger } from '../../../src/runtime/capacity/ledger.ts';
import { refusal } from '../supervisor/helpers.ts';

const POLICY: Policy = { units: { cores: 4, accelerator: 1 }, all: { running: 8, waiting: 8 }, project: { running: 8, waiting: 8, share: 1 }, agingMs: 60_000 };
interface More { readonly policy?: Partial<Policy>; readonly bytes?: number; readonly models?: Models }
function setup({ policy = {}, bytes = 100, models }: More = {}) {
  // Node fires a longer timer at once, so a longer one is a mistake.
  const clock = new class extends ManualClock { override after(ms: number, fn: () => void): () => void { assert.ok(ms < 2 ** 31); return super.after(ms, fn); } }(0), ledger = new MemoryLedger({ stores: { shared: bytes }, storeOf: { cpu: 'shared', gpu: 'shared' } }), gate = new CapacityGate({ clock, ledger, policy: { ...POLICY, ...policy }, ...(models ? { models } : {}) });
  const log: string[] = [], holds = new Map<string, Hold>(), taken = new Map<string, () => void>();
  const put = (id: string, { cores = 4, mem = 0, project = 'a', model = null, ...work }: Partial<Omit<Work, 'demand' | 'scope'>> & { cores?: number; mem?: number; project?: string; model?: Demand['model'] } = {}): void => {
    taken.set(id, gate.enter({ id, scope: { tenant: 't', project }, level: 'interactive', deadline: 1e9, expectedMs: null, ...work, demand: { units: { cores }, memory: [{ device: 'cpu', bytes: mem }], model } }, {
      start: (h) => { log.push(id); holds.set(id, h); }, refuse: (why) => { log.push(`${id}:${why.code}`); },
    }));
  };
  const end = (id: string, how?: 'ended' | 'lost'): void => holds.get(id)!.release(how);
  return { clock, ledger, gate, log, put, end, take: (id: string) => taken.get(id)!(), holds };
}
const small = { policy: { all: { running: 8, waiting: 2 }, project: { running: 8, waiting: 1, share: 1 } } };

test('levels go in order, and equals in the order they came', () => {
  const t = setup();
  t.put('first'); t.put('batch', { level: 'batch' }); t.put('question', { level: 'engineering' }); t.put('scene-1'); t.put('scene-2');
  for (const id of ['first', 'scene-1', 'scene-2', 'question', 'batch']) t.end(id);
  assert.deepEqual(t.log, ['first', 'scene-1', 'scene-2', 'question', 'batch']);
  assert.deepEqual(t.gate.status(), { running: 0, waiting: 0, refused: {}, units: { cores: 0, accelerator: 0 } });
  assert.equal(t.clock.pending, 0);
});

test('both queues are bounded, and what could start at once is never called too much', () => {
  const t = setup(small);
  t.put('runs'); t.put('waits'); t.put('own-queue'); t.put('other', { project: 'b' }); t.put('third', { project: 'c' });
  t.put('no-cores', { cores: 0, project: 'c' });
  assert.deepEqual(t.log, ['runs', 'own-queue:PROJECT_QUEUE_FULL', 'third:QUEUE_FULL', 'no-cores']);
  assert.deepEqual(t.gate.status().refused, { PROJECT_QUEUE_FULL: 1, QUEUE_FULL: 1 });
});

test('a project stays within its share, and does not hold up the others', () => {
  const t = setup({ policy: { project: { running: 2, waiting: 8, share: 0.5 } } });
  t.put('a1', { cores: 2 }); t.put('a2', { cores: 1 }); t.put('b1', { cores: 2, project: 'b' });
  assert.deepEqual(t.log, ['a1', 'b1']);
  t.end('b1'); t.put('b2', { cores: 0, mem: 50, project: 'b' }); t.put('b3', { cores: 0, mem: 1, project: 'b' }); t.put('c1', { cores: 0, mem: 50, project: 'c' });
  assert.deepEqual(t.log.slice(2), ['b2', 'c1'], 'a2 and b3 wait although there is room for them');
  t.put('a3', { cores: 0 }); t.put('a4', { cores: 0 });
  assert.deepEqual(t.log.slice(4), ['a3'], 'two at once');
  // The same name of a project in another tenancy is another project, and half of one place is still one.
  t.gate.enter({ id: 'x', scope: { tenant: 'u', project: 'a' }, level: 'interactive', deadline: 1e9, expectedMs: null, demand: { units: { accelerator: 1, cores: 1 }, memory: [], model: null } }, { start: () => t.log.push('x'), refuse: (r) => t.log.push(r.code) });
  assert.equal(t.log.at(-1), 'x');
});

test('projects take turns by what they used, not by how much they send', () => {
  const t = setup();
  t.put('a0', { expectedMs: 100 });
  for (let i = 1; i <= 4; i++) t.put(`a${i}`, { expectedMs: 100 });
  t.put('b1', { project: 'b', expectedMs: 300 }); t.put('b2', { project: 'b', expectedMs: 100 });
  for (let i = 0; i < 6; i++) t.end(t.log.at(-1)!);
  assert.deepEqual(t.log, ['a0', 'a1', 'b1', 'a2', 'a3', 'a4', 'b2']);
});

test('nothing starves: old work goes before every level, and small work stops slipping past it', () => {
  for (const project of ['a', 'b']) {
    const t = setup({ policy: { agingMs: 1000 } });
    t.put('s0', { cores: 1 }); t.put('big', { level: 'batch' });
    for (let i = 1; i < 30; i++) { t.clock.advance(100); t.put(`s${i}`, { cores: 1, project }); if (t.log.includes(`s${i - 1}`)) t.end(`s${i - 1}`); }
    const at = t.log.indexOf('big');
    assert.ok(at > 5 && at < 14, `big was number ${at}`);
    t.end('big');
  }
  // An old one that only its own project holds up is nobody else's problem.
  const u = setup({ policy: { agingMs: 10, project: { running: 1, waiting: 8, share: 1 } } });
  u.put('a1', { cores: 1 }); u.put('a2', { cores: 1 }); u.clock.advance(100); u.put('b1', { cores: 1, project: 'b' });
  assert.deepEqual(u.log, ['a1', 'b1']);
});

test('work that would end too late is refused at once, or as soon as that is known', () => {
  const t = setup();
  t.put('over', { deadline: 0 }); t.put('long', { deadline: 100, expectedMs: 101 }); t.put('runs');
  t.put('known', { deadline: 100, expectedMs: 40 }); t.put('unknown', { deadline: 100 }); t.put('far', { deadline: 2 ** 40 });
  t.clock.advance(60); assert.deepEqual(t.log, ['over:DEADLINE_PASSED', 'long:DEADLINE_UNREACHABLE', 'runs', 'known:DEADLINE_UNREACHABLE']);
  t.clock.advance(40); assert.equal(t.log.at(-1), 'unknown:DEADLINE_PASSED');
  t.clock.advance(2 ** 31); assert.equal(t.gate.status().waiting, 1, 'a long wait does not end with the longest timer');
  t.end('runs'); assert.equal(t.log.at(-1), 'far');
  assert.equal(t.clock.pending, 0);
});

test('what can never run here is refused with the reason, and does not wait', () => {
  const t = setup({ policy: { project: { running: 8, waiting: 8, share: 0.5 } } });
  t.put('cores', { cores: 5 }); t.put('share', { cores: 3 }); t.put('memory', { cores: 0, mem: 101 }); t.put('half', { cores: 0, mem: 51 });
  t.put('with-model', { cores: 0, mem: 20, model: { key: 'm', device: 'gpu', bytes: 40, lanes: 1 } });
  t.put('device', { cores: 0, model: { key: 'm', device: 'tpu', bytes: 1, lanes: 1 } }); t.put('nan', { cores: Number.NaN }); t.put('minus', { cores: 0, mem: -1 }); t.put('laneless', { cores: 0, model: { key: 'm', device: 'gpu', bytes: 1, lanes: 0 } });
  assert.deepEqual(t.log, ['cores:CAPACITY_IMPOSSIBLE', 'share:PROJECT_CAPACITY_IMPOSSIBLE', 'memory:CAPACITY_IMPOSSIBLE', 'half:PROJECT_CAPACITY_IMPOSSIBLE', 'with-model:PROJECT_CAPACITY_IMPOSSIBLE', 'device:MEMORY_UNKNOWN', 'nan:CAPACITY_IMPOSSIBLE', 'minus:CAPACITY_IMPOSSIBLE', 'laneless:CAPACITY_IMPOSSIBLE']);
  assert.equal(t.ledger.used('shared'), 0);
});

test('everything is given back once, and lost work keeps its memory', () => {
  const t = setup();
  t.put('a', { mem: 60 }); t.put('b', { cores: 0, mem: 60 }); t.put('a');
  assert.deepEqual(t.log, ['a', 'a:DUPLICATE_WORK']);
  t.end('a'); t.end('a'); t.end('a');
  assert.deepEqual([t.log.at(-1), t.gate.status().running, t.gate.status().units['cores'], t.ledger.used('shared')], ['b', 1, 0, 60]);
  t.end('b', 'lost'); t.end('b');
  assert.deepEqual([t.gate.status().running, t.ledger.used('shared')], [0, 60]);
  t.put('c', { mem: 50 }); assert.equal(t.gate.status().waiting, 1, 'nobody knows that the memory is free');
  t.take('c'); t.take('c'); t.put('a');
  assert.deepEqual(t.log.slice(-2), ['c:CANCELLED', 'a'], 'an ended name may come again');
  t.take('a'); assert.equal(t.gate.status().running, 1, 'what started is no longer taken back');
});

test('memory that comes back from elsewhere starts what waits for it', () => {
  const t = setup(), model = t.ledger.take('model', 'gpu', 60)!;
  t.put('a', { mem: 50 }); assert.deepEqual(t.log, []);
  model.free(); assert.deepEqual(t.log, ['a']);
});

test('a permission is asked for when it comes, when it starts, and when somebody says so', () => {
  const t = setup(), gone = new Set<string>(), may = (id: string) => ({ allowed: () => (gone.has(id) ? new Refusal('GRANT_REVOKED', 'gone') : null) });
  gone.add('x'); t.put('x', may('x')); t.put('runs', may('runs')); t.put('y', may('y')); t.put('z', may('z')); t.put('w', may('w'));
  gone.add('y'); t.gate.recheck(); gone.add('z'); t.end('runs');
  assert.deepEqual(t.log, ['x:GRANT_REVOKED', 'runs', 'y:GRANT_REVOKED', 'z:GRANT_REVOKED', 'w']);
  t.put('v'); t.gate.close(); t.put('u');
  assert.deepEqual(t.log.slice(-2), ['v:UNLOADED', 'u:UNLOADED']);
  t.end('w'); assert.deepEqual([t.gate.status().running, t.clock.pending], [0, 0]);
});

test('a new model loads alone, its lanes are counted, and unused ones make room', () => {
  const warm = new Map<string, () => void>(), idle = new Set<string>(), later: (() => void)[] = [];
  const models: Models = { isWarm: (k) => warm.has(k), idleBytes: () => 40 * idle.size, makeRoom: (_s, _n, done) => { later.push(() => { for (const k of idle) { warm.get(k)!(); warm.delete(k); } idle.clear(); done(); }); } };
  const t = setup({ models }), model = (key: string): Demand['model'] => ({ key, device: 'gpu', bytes: 40, lanes: 2 }), none = { cores: 0 };
  t.put('m1', { ...none, model: model('m'), mem: 10 }); t.put('m2', { ...none, model: model('m'), mem: 10 }); t.put('n1', { ...none, model: model('n') }); t.put('geometry', { ...none, mem: 10 }); t.put('free', none);
  assert.deepEqual(t.log, ['m1', 'free'], 'nothing takes memory while a model loads');
  warm.set('m', t.ledger.take('m', 'gpu', 40)!.free); t.holds.get('m1')!.loaded();
  assert.deepEqual(t.log.slice(2), ['m2', 'n1'], 'then the next one loads');
  warm.set('n', t.ledger.take('n', 'gpu', 40)!.free); t.end('n1'); t.put('m3', { ...none, model: model('m') });
  assert.deepEqual([t.log.slice(4), t.ledger.used('shared')], [[], 100], 'no third lane, and no room for geometry');
  idle.add('n'); t.end('m2'); assert.equal(t.log.at(-1), 'm3');
  assert.equal(t.log.includes('geometry'), true, 'the end of m2 made room');
  t.put('render', { ...none, mem: 40 }); assert.equal(later.length, 1);
  assert.equal(t.log.includes('render'), false);
  later[0]!(); assert.equal(t.log.at(-1), 'render');
  assert.equal(t.ledger.peak('shared'), 100);
});

test('run gives everything back, however the work ends', async () => {
  const t = setup(), work = (id: string): Work => ({ id, scope: { tenant: 't', project: 'a' }, level: 'interactive', deadline: 1e9, expectedMs: null, demand: { units: { cores: 4 }, memory: [{ device: 'cpu', bytes: 5 }], model: null } });
  await assert.rejects(t.gate.run(work('throws'), () => { throw new Error('boom'); }), /boom/);
  assert.equal(await t.gate.run(work('fine'), async () => 7), 7);
  const stop = new AbortController(); let finish = (): void => undefined;
  const long = t.gate.run(work('long'), () => new Promise<void>((r) => { finish = r; })), waits = t.gate.run(work('waits'), async () => { throw new Error('never'); }, stop.signal);
  stop.abort();
  assert.deepEqual([await refusal(waits), await refusal(t.gate.run(work('late'), async () => 1, stop.signal))], ['CANCELLED', 'CANCELLED']);
  finish(); await long;
  assert.deepEqual([t.gate.status().running, t.ledger.used('shared'), t.clock.pending], [0, 0, 0]);
});

test('random work never gets more than there is, and nothing runs twice or is forgotten', () => {
  for (let seed = 1; seed <= 40; seed++) {
    let s = seed; const next = (n: number): number => { s = (s * 48271) % 2147483647; return s % n; };
    const t = setup({ policy: { all: { running: 5, waiting: 6 }, project: { running: 3, waiting: 4, share: 0.75 }, agingMs: 50 } }), ids: string[] = [];
    const mine = new Map<string, { cores: number; mem: number; project: string }>();
    for (let i = 0; i < 300; i++) {
      const id = `w${i}`, w = { cores: next(4), mem: next(76), project: 'abc'[next(3)]! };
      ids.push(id); mine.set(id, w);
      t.put(id, { ...w, level: (['interactive', 'engineering', 'batch'] as const)[next(3)]!, deadline: t.clock.now() + 1 + next(400), expectedMs: next(2) ? next(200) : null });
      if (next(3) === 0) t.take(ids[next(ids.length)]!);
      if (next(2) === 0) { const started = [...t.holds.keys()]; if (started.length) t.end(started[next(started.length)]!); }
      t.clock.advance(next(20));
      const { running, waiting, units } = t.gate.status();
      assert.ok(running <= 5 && waiting <= 6 && units['cores']! <= 4 && t.ledger.used('shared') <= 100);
      for (const p of 'abc') assert.ok(t.ledger.heldBy('shared', JSON.stringify(['t', p])) <= 75);
    }
    t.clock.advance(1000);
    // One that starts when another ends is added to the end of this list while it is read.
    for (const id of t.holds.keys()) t.end(id);
    assert.deepEqual([t.log.map((l) => l.split(':')[0]).sort(), t.gate.status().running, t.ledger.used('shared'), t.clock.pending], [[...ids].sort(), 0, 0, 0], `seed ${seed}`);
  }
});

test('the account never goes over, and takes a thing back once', () => {
  const l = new MemoryLedger({ stores: { shared: 10 }, storeOf: { cpu: 'shared', gpu: 'shared' } }), a = l.take('a', 'cpu', 6)!, b = l.take('b', 'gpu', 4)!;
  assert.deepEqual([l.take('c', 'gpu', 1), l.take('c', 'tpu', 0)], [null, null]);
  a.free(); a.free(); const again = l.take('b', 'cpu', 6)!; b.free(); b.free(); assert.equal(l.used('shared'), 6, 'the other part of the same owner stays');
  again.free(); assert.deepEqual([l.used('shared'), l.peak('shared')], [0, 10]);
  assert.throws(() => l.take('c', 'cpu', -1), RangeError);
});

test('limits that make no sense are not accepted', () => {
  for (const policy of [{ all: { running: 0, waiting: 1 } }, { all: { running: 1, waiting: 0.5 } }, { units: { cores: -1 } }, { agingMs: Number.NaN }, { project: { running: 1, waiting: 1, share: 0 } }]) assert.throws(() => setup({ policy }), RangeError);
  assert.throws(() => new MemoryLedger({ stores: { a: 1.5 }, storeOf: {} }), RangeError);
  assert.throws(() => new MemoryLedger({ stores: {}, storeOf: { cpu: 'a' } }), RangeError);
});
