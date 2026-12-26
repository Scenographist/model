import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_V2_TICK, replay, v1ToV2, V1_PER_V2, V1_TICKS_PER_SECOND, validateTrace, type Trace, type TraceCue } from '../../../src/production/rehearsal/index.ts';
import { codes, refusedWith } from '../../evaluation/contracts/helpers.ts';
import { begin, cmd, S, trace } from './helpers.ts';

const cue = (id: string, at: number, target: string, order = 0): TraceCue => ({ id, order, trigger: { type: 'time', at }, branch: null, target, effect: `${id}-on` });
const show = (cues: TraceCue[], more: Parameters<typeof trace>[0] = [], over: Partial<Trace> = {}) => replay(trace([...begin(), ...more], { cues, ...over }), { through: 11 * S });
const effects = (r: ReturnType<typeof show>) => r.state.log.flatMap((e) => (e.layer === 'effect' ? [`${e.cue}@${e.wallTick}`] : []));
const orders = <T>(x: T[]): T[][] => (x.length < 2 ? [x] : x.flatMap((v, i) => orders([...x.slice(0, i), ...x.slice(i + 1)]).map((r) => [v, ...r])));

test('cues on one tick run by order and then by id, however the score lists them', () => {
  const list = [cue('b', S, 'lamp'), cue('a', S, 'sound'), cue('z', S, 'screen', -0), cue('first', S, 'lamp', 1)];
  // Order 0: a, b, z. Order 1: first. Effects come 100 ticks after the decision.
  for (const cues of orders(list)) assert.deepEqual(effects(show(cues)), [`a@${S + 100}`, `b@${S + 100}`, `z@${S + 100}`, `first@${S + 100}`], cues.map((c) => c.id).join());
});

test('cues that overlap on one target both happen, in time order, and the later one stays', () => {
  const list = [cue('late', S + 50, 'lamp'), cue('early', S, 'lamp')], r = show(list);
  // "late" is decided at S + 50, while "early" is still on its way until S + 100.
  assert.deepEqual([effects(r), r.state.values['lamp']], [[`early@${S + 100}`, `late@${S + 150}`], 'late-on']);
  const stopped = show(list, [cmd(S + 60, { kind: 'cancel', cue: 'late' })]);
  assert.deepEqual([effects(stopped), stopped.state.values['lamp']], [[`early@${S + 100}`], 'early-on'], 'cancelling one leaves the other');
  const both = show(list, [cmd(S + 60, { kind: 'target', target: 'lamp', available: false })]);
  assert.deepEqual([effects(both), both.state.values['lamp']], [[], 'off']);
  // Stored in the middle of the overlap and continued: the same log.
  const whole = trace(begin(), { cues: list }), half = replay(whole, { through: S + 75 });
  assert.equal(replay(whole, { through: 11 * S, from: half.checkpoint }).logDigest, replay(whole, { through: 11 * S }).logDigest);
});

test('a duration that is not a whole number of ticks on this clock is refused', () => {
  const at = (durationTicks: unknown, cues: TraceCue[] = []) => codes(validateTrace(trace(begin(), { cues, durationTicks: durationTicks as number })));
  for (const bad of [-1, 0.5, NaN, Infinity, MAX_V2_TICK + 1, '480000', null, undefined]) assert.ok(at(bad).includes('duration'), String(bad));
  assert.throws(() => replay(trace(begin(), { cues: [], durationTicks: NaN }), { through: S }), refusedWith('duration'));
  // An empty show is valid, ends at once and fires nothing. A cue at or after the end can never fire, so it is refused.
  assert.deepEqual([at(0), at(0, [cue('a', 0, 'lamp')]), at(S, [cue('a', S, 'lamp')]), at(S, [cue('a', S - 1, 'lamp')])], [[], ['trigger'], ['trigger'], []]);
  const empty = show([], [], { durationTicks: 0 });
  assert.deepEqual([effects(empty), empty.state.playing, empty.state.project], [[], false, 0]);
});

test('a score from the first clock gives the same show after an exact conversion, and is refused without one', () => {
  const second = V1_TICKS_PER_SECOND, old = [['a', second, 'lamp'], ['b', second + 50 * V1_PER_V2, 'lamp'], ['c', 3 * second, 'screen']] as const;
  const converted = show(old.map(([id, at, target]) => cue(id, v1ToV2(at), target)), [], { durationTicks: v1ToV2(10 * second) }), native = show([cue('a', S, 'lamp'), cue('b', S + 50, 'lamp'), cue('c', 3 * S, 'screen')]);
  assert.equal(converted.logDigest, native.logDigest);
  assert.ok(codes(validateTrace(trace(begin(), { ticksPerSecond: V1_TICKS_PER_SECOND as 48_000 }))).includes('clock'));
  // One old tick more does not exist on the new clock.
  assert.throws(() => v1ToV2(10 * second + 1), refusedWith('inexact'));
  assert.equal(v1ToV2(10 * second + 1, 'nearest'), 10 * S);
});
