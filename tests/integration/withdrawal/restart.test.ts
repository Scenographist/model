/** One of two files is withdrawn, and every program starts again (#293). The cases are in cases.ts. */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { Lineage } from '../../../src/research/lineage.ts';
import { every } from './cases.ts';
import { Chain, ledgerOptions, MARK, needsAll, programs, Rights, source } from './support.ts';

const scratch = mkdtempSync(join(tmpdir(), 'sceno-again-'));
after(() => rmSync(scratch, { recursive: true, force: true }));

test('one file is withdrawn at every step, way: restart', needsAll, (t) => every(t, 'restart'));

test('the same bytes, allowed again, start a new life and end no old refusal', needsAll, async () => {
  const p = await programs(), sources = source(), ONE = sources[0]!, rights = new Rights('project-1', sources);
  try {
    let chain!: Chain;
    const lineage = Lineage.open(join(scratch, 'again'), ledgerOptions([rights], (f) => chain.forget(f)));
    chain = new Chain(p, rights, sources, lineage);
    const first = await chain.run(), before = [...chain.made];
    assert.ok(first.refused === null && JSON.stringify(first).includes(MARK));
    rights.withdraw(ONE.digest);
    // Nobody looks and nobody is told before the new decision.
    rights.regrant(ONE.digest);
    const decided = before.filter((o) => ['proposal', 'receipt', 'memory'].includes(o.stage));
    assert.deepEqual([decided.length, decided.some((o) => chain.live(o))], [3, false]);
    // In the same instant the same words make the same bundle, which the worker was told to forget. It refuses it for ever.
    assert.equal((await chain.run()).refused, 'ACCESS_WITHDRAWN');
    rights.now += 1_000;
    const second = await chain.run();
    assert.deepEqual([second.refused, second.step, JSON.stringify(second).includes(MARK)], [null, 'note', true]);
    assert.equal(decided.some((o) => chain.live(o)), false);
    // News of the first withdrawal comes at last. It ends what was made since, and a new run is possible.
    lineage.withdraw({ kind: 'asset', project: 'project-1', digest: ONE.digest, withdrawn: true });
    rights.now += 1_000;
    assert.equal((await chain.run()).refused, null);
    lineage.close();
  } finally { p.close(); }
});
