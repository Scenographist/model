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

test('a skip that cannot be read by name still counts', () => {
  assert.equal(unread(OUTPUT), 0);
  assert.equal(unread(OUTPUT.replace('﹣ something', '\u001b[90m﹣ something')), 1);
  assert.equal(unread(OUTPUT.replace('﹣ something', '\ufffd something')), 1);
  assert.equal(unread(''), null);
});

test('a skip that waits for a file is a problem once the file is there', () => {
  const waits = EXPECTED.find((e) => e.unless?.includes('/'))!, skipped = [{ test: waits.test }];
  assert.deepEqual(unexpected(skipped, {}, () => false), []);
  assert.deepEqual(unexpected(skipped, {}, () => true), [waits.test]);
});
