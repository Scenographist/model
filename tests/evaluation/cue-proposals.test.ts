// The product's own playback against the exact fractions of scripts/check-cue-proposals.py (#342).
import assert from 'node:assert/strict';
import test from 'node:test';
import { expected, witness } from '../../scripts/cue-product-witness.ts';
import { lock, needsProduct, product } from '../product/support.ts';

test('the pinned product fires proposed cues when the fractions say, and has no operation that moves one', needsProduct, async () => {
  const said = await witness(product(), lock.commit);
  assert.deepEqual(said.wrong, []);
  assert.ok(said.replays >= 10 && said.frames >= 10);
  assert.equal(said.cueOperation, null, 'the product can move a cue now: look at it, and then the handoff to a person may go');
});

test('one tick too late, or a frame on another tick, is noticed', needsProduct, async () => {
  assert.equal((await witness(product(), lock.commit, expected, 1)).wrong.length, expected.replays.length);
  const other = { ...expected, frames: expected.frames.map(([clock, frame, num, den, tick]) => [clock, frame, num, den, tick === null ? 0 : null] as const) };
  assert.equal((await witness(product(), lock.commit, other as unknown as typeof expected)).wrong.length, expected.frames.length);
});
