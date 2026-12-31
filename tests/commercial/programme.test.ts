import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

interface Child {
  issue: number;
  group: string;
  url: string;
  issueState: string;
  qualification: string;
  blocker: string;
  diffs: { url: string; head: string; merge: string | null; state: string; onObservedMain: boolean }[];
}

const receipt = JSON.parse(readFileSync(new URL('../../contracts/program/launch-reconciliation.v1.json', import.meta.url), 'utf8')) as {
  source: { modelMain: string; productMain: string; supportedProductPin: string };
  programmes: { issue: number; children: Child[] }[];
};

test('programme receipts retain scope, provenance and an explicit open decision for each child', () => {
  const { modelMain, productMain, supportedProductPin } = receipt.source;
  for (const sha of [modelMain, productMain, supportedProductPin]) assert.match(sha, /^[0-9a-f]{40}$/);
  assert.deepEqual(receipt.programmes.map(x => x.issue), [1, 211, 438]);
  for (const programme of receipt.programmes) {
    assert.ok(programme.children.length > 30);
    assert.equal(new Set(programme.children.map(row => row.issue)).size, programme.children.length);
    for (const row of programme.children) {
      assert.equal(row.url, `https://github.com/Scenographist/model/issues/${row.issue}`);
      assert.ok(row.blocker && row.group);
      assert.equal(row.qualification, 'unverified');
      for (const diff of row.diffs) {
        assert.match(diff.url, /^https:\/\/github\.com\/Scenographist\/model\/pull\/\d+$/);
        assert.match(diff.head, /^[0-9a-f]{40}$/);
        if (diff.onObservedMain) {
          assert.equal(diff.state, 'merged');
          assert.match(diff.merge ?? '', /^[0-9a-f]{40}$/);
        }
      }
    }
  }
});
