/** How long a withdrawal takes and what it needs, for 10 and for 1,000 records (#293). The numbers are printed, only the outcome is asserted. */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { Lineage } from '../../../src/research/lineage.ts';
import { Chain, ledgerOptions, needsAll, peak, programs, Rights, source } from './support.ts';

for (const [files, each] of [[2, 5], [20, 50]] as const) test(`a withdrawal among ${files * each} records`, needsAll, async (t) => {
  const p = await programs(), scratch = mkdtempSync(join(tmpdir(), 'sceno-size-')), path = join(mkdtempSync(join(scratch, 'journal-')), 'lineage');
  try {
    const sources = source(files, each), rights = new Rights('project-1', sources);
    let chain!: Chain;
    const options = { ...ledgerOptions([rights], (f) => chain.forget(f)), checkpoint: join(scratch, 'checkpoint') }, lineage = Lineage.open(path, options);
    chain = new Chain(p, rights, sources, lineage);
    const began = performance.now(), first = await chain.run(), ran = performance.now() - began;
    assert.equal(first.refused, null);
    const last = chain.made.findLast((o) => o.stage === 'memory')!, checks: number[] = [];
    for (let i = 0; i < 200; i++) { const a = performance.now(); assert.equal(chain.live(last), true); checks.push(performance.now() - a); }
    rights.withdraw(sources[0]!.digest);
    const from = performance.now(), { fallen, evicted } = lineage.withdraw({ kind: 'asset', project: 'project-1', digest: sources[0]!.digest, withdrawn: true });
    assert.equal(chain.live(last), false);
    const refused = performance.now() - from;
    await evicted;
    const forgotten = performance.now() - from, size = statSync(path).size;
    lineage.close();
    const open = performance.now(), again = Lineage.open(path, options), reopened = performance.now() - open;
    assert.equal(again.live('project-1', last), false);
    again.close();
    checks.sort((a, b) => a - b);
    const ms = (n: number) => Math.round(n * 100) / 100;
    t.diagnostic(`measured ${JSON.stringify({ records: files * each, wholeRunMs: ms(ran), fallen, refusedAfterMs: ms(refused), workersForgotAfterMs: ms(forgotten), checkP50Ms: ms(checks[100]!), checkP95Ms: ms(checks[190]!), journalKB: ms(size / 1024), reopenMs: ms(reopened), peakMB: { control: peak('self'), python: peak(p.worker.pid) } })}`);
  } finally { await p.close(); rmSync(scratch, { recursive: true, force: true }); }
});
