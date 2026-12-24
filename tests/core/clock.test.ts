import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FIXTURE_EPOCH, isoTime, ManualClock, systemClock } from '../../src/core/clock.ts';

test('a manual clock moves only when told to and fires timers in order', () => {
  const clock = new ManualClock();
  assert.equal(isoTime(clock), '2026-01-01T00:00:00.000Z');
  const seen: [string, number][] = [];
  const at = (name: string) => () => seen.push([name, clock.now() - FIXTURE_EPOCH]);
  clock.after(20, at('b'));
  clock.after(10, () => { at('a')(); clock.after(5, at('nested')); });
  clock.after(20, at('c'));
  const cancel = clock.after(15, at('cancelled'));
  cancel();
  clock.advance(19);
  assert.deepEqual(seen, [['a', 10], ['nested', 15]]);
  clock.advance(1);
  assert.deepEqual(seen.slice(2), [['b', 20], ['c', 20]]);
  assert.equal(clock.pending, 0);
  assert.throws(() => clock.advance(-1), RangeError);
  clock.after(1, () => clock.advance(1));
  assert.throws(() => clock.advance(5), /cannot advance its own clock/);
  assert.throws(() => systemClock.after(2 ** 31, () => {}), RangeError);
});
