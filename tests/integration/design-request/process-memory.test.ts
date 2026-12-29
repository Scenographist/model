import assert from 'node:assert/strict';
import { test } from 'node:test';
import { solverPeak } from './process-memory.ts';

test('solver RSS uses only positive integer observations', () => {
  assert.equal(solverPeak('1024\n4096\n2048\n'), 4096);
  for (const invalid of ['', '0\n', '-512\n', '1024\nmissing\n', '2048.5\n', '9007199254740992\n']) {
    assert.equal(solverPeak(invalid), null, JSON.stringify(invalid));
  }
});
