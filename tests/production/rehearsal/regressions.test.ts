import assert from 'node:assert/strict';
import { test } from 'node:test';
import { digest } from '../../../src/evaluation/contracts/check.ts';
import { frameToTick, replay, tickToFrame, validateTrace, type Checkpoint, type SensorEvent, type Trace } from '../../../src/production/rehearsal/index.ts';
import { codes, refusedWith } from '../../evaluation/contracts/helpers.ts';
import { begin, cmd, S, see, trace } from './helpers.ts';

// Each case here once gave a wrong answer or crashed. All were found by a separate review.
const fired = (t: Trace, through = 9 * S): string[] => replay(t, { through }).effects.map((e) => e.cue);
const step = (at: number, over: Partial<SensorEvent> = {}) => see(at, { source: 'floor', kind: 'pressure', value: true, sourceTime: at, ...over });
const base = trace([]);

test('a flag that is not true or false is refused', () => {
  for (const c of [{ kind: 'authority', authority: 'desk-a', online: 'false' }, { kind: 'target', target: 'lamp', available: 'false' }]) assert.ok(codes(validateTrace(trace([cmd(0, c as never)]))).includes('command'));
});

test('a meaning or source named like a built-in property is still missing until observed', () => {
  const rename = (x: string): string => (x === 'visitor-present' ? 'constructor' : x);
  const t = trace([...begin(), step(S / 2)], {
    rules: base.rules.map((r) => ({ ...r, emits: rename(r.emits), requires: r.requires.map((q) => ({ ...q, name: rename(q.name) })) })),
    cues: base.cues.map((c) => (c.trigger.type === 'meaning' ? { ...c, trigger: { type: 'meaning', name: rename(c.trigger.name) } } : c)),
  });
  assert.ok(!fired(t).includes('reveal'));
  const s = trace([...begin(), see(S / 2, { source: 'constructor' })], { sources: base.sources.map((x) => (x.id === 'door' ? { ...x, id: 'constructor' } : x)), rules: base.rules.map((r) => (r.source === 'door' ? { ...r, source: 'constructor' } : r)) });
  assert.ok(fired(s).includes('greet'));
});

test('two rules may give one meaning, in any order', () => {
  const [arrival, plinth] = base.rules as [typeof base.rules[0], typeof base.rules[0]];
  const a = { ...arrival, id: 'a', when: { op: 'equals' as const, value: 'a' } }, b = { ...arrival, id: 'b', when: { op: 'equals' as const, value: 'b' } };
  for (const rules of [[a, b, plinth], [b, a, plinth]]) {
    assert.ok(fired(trace([...begin(), see(S / 2, { value: 'a' }), step(S / 2 + 10)], { rules })).includes('reveal'));
    assert.ok(!fired(trace([...begin(), see(S / 2, { value: 'a' }), see(S / 2 + 480, { value: 'neither' }), step(S / 2 + 500)], { rules })).includes('reveal'));
  }
});

test('a quarantined observation withdraws what rests on it through a prerequisite', () => {
  const first = see(S / 2, { id: 'door-1' }), clash = see(S / 2 + 50, { id: 'door-1', value: 2 });
  const list = [...begin(), first, step(S / 2 + 20)];
  assert.ok(fired(trace(list)).includes('reveal'));
  assert.ok(!fired(trace([...list, clash])).includes('reveal'));
});

test('of two observations at one moment, the older sequence cannot act after the newer', () => {
  const t = trace([...begin(), see(S / 2, { sequence: 5, value: 0, ms: 500 }), see(S / 2 + 5, { sequence: 4, value: 1, ms: 500 })]);
  assert.ok(!fired(t).includes('greet'));
  assert.ok(replay(t, { through: S }).state.log.some((e) => e.layer === 'observation' && e.status === 'superseded'));
});

test('values that are not JSON and unreadable checkpoints are refused, not thrown', () => {
  for (const value of [Number.NaN, undefined]) {
    const x = see(10), broken = { ...x, event: { ...(x as { event: SensorEvent }).event, value } };
    assert.ok(codes(validateTrace(trace([broken as never]))).includes('input'));
  }
  const t = trace(begin()), good = replay(t, { through: S }).checkpoint, from = (c: unknown) => () => replay(t, { through: 2 * S, from: c as Checkpoint });
  const redigest = (state: object) => ({ ...good, state, stateDigest: digest(state) });
  const { pending: _, ...partial } = good.state;
  for (const c of [{ ...good, state: undefined }, {}, redigest(partial), redigest({ ...good.state, pending: 'none' }), redigest({})]) assert.throws(from(c), refusedWith('checkpoint'));
});

test('the frame conversions invert each other when both round to nearest', () => {
  const r = { num: 30_000, den: 1001 };
  assert.equal(tickToFrame(frameToTick(2, r), r), 1, 'the default asks which frame is playing');
  for (let f = 0; f < 20_000; f++) assert.equal(tickToFrame(frameToTick(f, r), r, 'nearest'), f);
});
