import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readCi24 } from '../../src/ci/index.ts';
import type { ProductCi } from '../../src/ci/index.ts';
import { sha256 } from '../../src/policy/index.ts';
import { SKIP } from '../admission/helpers.ts';
import { kit } from './helpers.ts';

const expected = { baseSha: 'b'.repeat(40), testedSha: 'a'.repeat(40), patchDigest: 'c'.repeat(64) };
const make = (ci: ProductCi) => ({
  schema: ci.ci24.schema, mode: 'offline-fixtures', ...expected, outcome: 'passed',
  cases: ci.ci24.cases.map((c) => ({ id: c.id, title: 't', outcome: 'passed', tests: c.groups.map((g) => ({ ...g, outcome: 'passed', exitCode: 0 })), controls: c.controls.map((g) => ({ source: g.source, guardSha256: sha256(g.guard), file: g.file, name: g.name, outcome: 'detected' })) })),
  scenarios: ci.ci24.scenarios.map((c) => ({ id: c.id, outcome: 'passed', tests: c.groups.map((g) => ({ ...g, outcome: 'passed', exitCode: 0 })) })),
  supporting: ci.ci24.supporting.map((g) => ({ ...g, outcome: 'passed', exitCode: 0 })),
});

describe('CI24', { skip: SKIP }, () => {
  it('reports two separate sets of twelve, each case with its negative controls', async () => {
    const { ci } = await kit();
    const r = readCi24(ci, make(ci), expected);
    assert.deepEqual([r.problems, r.complete], [[], true]);
    for (const set of [r.securityCases, r.scenarios]) {
      assert.deepEqual([set.required, set.satisfied, set.rows.length], [12, 12, 12]);
      assert.ok(set.rows.every((x) => x.state === 'synthetic'), 'a fixture pass is not a verified run');
    }
    assert.ok(r.securityCases.rows.every((x) => x.controlsRequired >= 1 && x.controlsDetected === x.controlsRequired));
  });

  it('does not let one set, a total or a flag stand in for a case', async () => {
    const { ci } = await kit();
    const full = make(ci);
    const report = (doc: unknown) => readCi24(ci, doc, expected);
    const short = report({ ...full, cases: full.cases.slice(0, 11) });
    assert.deepEqual([short.securityCases.satisfied, short.scenarios.satisfied, short.securityCases.rows[11]?.state], [11, 12, 'missing']);
    assert.equal(report({ ...full, cases: [...full.cases.slice(0, 11), full.cases[0]!] }).securityCases.satisfied, 10, 'a repeated case is blocked');

    const edit = (i: number, change: (c: ReturnType<typeof make>['cases'][number]) => object) => report({ ...full, cases: full.cases.map((c, n) => (n === i ? { ...c, ...change(c) } : c)) }).securityCases.rows[i]?.state;
    assert.equal(edit(0, (c) => ({ controls: c.controls.slice(1) })), 'blocked');
    assert.equal(edit(0, () => ({ controls: [] })), 'blocked');
    assert.equal(edit(0, (c) => ({ controls: c.controls.map((g) => ({ ...g, outcome: 'not-detected' })) })), 'failed');
    assert.equal(edit(0, (c) => ({ controls: c.controls.map((g) => ({ ...g, outcome: 'incomplete' })) })), 'blocked');
    assert.equal(edit(0, (c) => ({ controls: c.controls.map((g) => ({ ...g, guardSha256: 'd'.repeat(64) })) })), 'blocked');
    assert.equal(edit(3, (c) => ({ tests: c.tests.map((t) => ({ ...t, outcome: 'failed' })) })), 'failed');
    assert.equal(edit(3, (c) => ({ tests: c.tests.map((t) => ({ ...t, names: t.names.slice(1) })) })), 'blocked');
    assert.equal(edit(3, () => ({ tests: [] })), 'blocked');
    assert.equal(edit(3, (c) => ({ tests: c.tests.map((t) => ({ ...t, exitCode: 1 })) })), 'blocked');
    // What the receipt says against itself counts too.
    for (const [doc, want] of [[{ ...full, outcome: 'not-passed' }, 'receipt-not-passed'], [{ ...full, supporting: [] }, 'supporting-not-passed'], [{ ...full, supporting: full.supporting.map((g, i) => (i ? g : { ...g, outcome: 'failed', exitCode: 1 })) }, 'supporting-not-passed']] as const) {
      const r = report(doc);
      assert.deepEqual([r.problems, r.complete, r.securityCases.satisfied], [[want], false, 12]);
    }
  });

  it('blocks everything for another commit, patch, mode or shape', async () => {
    const { ci } = await kit();
    const full = make(ci);
    for (const [doc, want] of [
      [{ ...full, testedSha: 'd'.repeat(40) }, 'wrong-revision'], [{ ...full, baseSha: 'd'.repeat(40) }, 'wrong-revision'], [{ ...full, patchDigest: 'd'.repeat(64) }, 'wrong-patch'],
      [{ ...full, mode: 'live' }, 'unknown-schema'], [{ ...full, approved: true }, 'malformed-receipt'], [null, 'no-receipt'], ['x', 'malformed-receipt'],
    ] as const) {
      const r = readCi24(ci, doc, expected);
      assert.deepEqual([r.problems, r.securityCases.satisfied, r.scenarios.satisfied], [[want], 0, 0]);
    }
  });
});
