/** One of two files is withdrawn while everything keeps running (#293). The cases are in cases.ts. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CASES, every } from './cases.ts';
import { BARRIERS, needsAll } from './support.ts';

test('the contract names the barriers that are tried', () => { assert.deepEqual([CASES.barriers, Object.keys(CASES.ways)], [[...BARRIERS], ['told', 'silent', 'epoch', 'restart']]); });
for (const way of ['told', 'silent', 'epoch']) test(`one file is withdrawn at every step, way: ${way}`, needsAll, (t) => every(t, way));
