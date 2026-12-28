import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EXPECTED, skippedIn, unexpected, unread } from '../../scripts/product-tests.ts';

const OUTPUT = `✔ a normal one (1.2ms)
  ﹣ ${EXPECTED[0]!.test} (0.14ms) # this host has the sandbox
﹣ ${EXPECTED[1]!.test} (0.2ms) # SCENO_PLAYWRIGHT is not set
﹣ something new (dated) (0.3ms)
ℹ skipped 3
`;

test('reads each skipped test with its reason', () => {
  assert.deepEqual(skippedIn(OUTPUT).map((s) => [s.test, s.reason]), [[EXPECTED[0]!.test, 'this host has the sandbox'], [EXPECTED[1]!.test, 'SCENO_PLAYWRIGHT is not set'], ['something new (dated)', '']]);
});

test('a skip that is not listed, or that has what it needs, is a problem', () => {
  assert.deepEqual(unexpected(skippedIn(OUTPUT), {}), ['something new (dated)']);
  assert.deepEqual(unexpected(skippedIn(OUTPUT), { SCENO_PLAYWRIGHT: '/x' }), [EXPECTED[1]!.test, 'something new (dated)']);
});

test('an excuse holds for its own reason, and once', () => {
  const skip = { test: 'mesh.unionVolume', reason: 'the product has no such operation' };
  assert.deepEqual(unexpected([skip], {}), []);
  assert.deepEqual(unexpected([{ ...skip, reason: 'too slow' }], {}), [skip.test]);
  assert.deepEqual(unexpected([skip, skip], {}), [skip.test], 'the reference has a test of the same name');
});

test('a skip that cannot be read by name still counts', () => {
  assert.equal(unread(OUTPUT), 0);
  assert.equal(unread(OUTPUT.replace('﹣ something', '\u001b[90m﹣ something')), 1);
  assert.equal(unread(OUTPUT.replace('﹣ something', '\ufffd something')), 1);
  assert.equal(unread(''), null);
});

test('no listed skip still waits for a file of this repository that is there', () => {
  for (const e of EXPECTED) if (e.unless?.includes('/')) {
    const skip = [{ test: e.test, reason: e.reason ?? '' }];
    // A program that is built here is no file of the repository. Its excuse holds without it, and ends with it.
    if (e.unless.startsWith('native/target/')) assert.deepEqual([unexpected(skip, {}, () => false), unexpected(skip, {}, (p) => p === e.unless)], [[], [e.test]], e.test);
    else assert.deepEqual(unexpected(skip, {}), [], e.test);
  }
  assert.equal(new Set(EXPECTED.map((e) => e.test)).size, EXPECTED.length);
});
