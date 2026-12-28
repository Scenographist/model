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
    // In the same instant the same words make the same bundle, which has ended for ever. It isn't even sent.
    assert.equal((await chain.run()).refused, 'access-withdrawn');
    rights.now += 1_000;
    const second = await chain.run();
    assert.deepEqual([second.refused, second.step, JSON.stringify(second).includes(MARK)], [null, 'note', true]);
    assert.equal(decided.some((o) => chain.live(o)), false);
    // News of the first withdrawal comes at last. It ends what was made since, and a new run is possible.
    // The worker may hold new vectors by then. It ends all the same, so the next run waits until it has.
    await lineage.withdraw({ kind: 'asset', project: 'project-1', digest: ONE.digest, withdrawn: true }).evicted;
    rights.now += 1_000;
    assert.equal((await chain.run()).refused, null);
    lineage.close();
  } finally { await p.close(); }
});
