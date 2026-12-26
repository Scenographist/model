// A process that starts again with whole, cut or older journals (#100).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MemoryJournal } from '../../../../src/cloudflare/identity/audit/index.ts';
import { JobJournal } from '../../../../src/cloudflare/mcp/jobs/journal.ts';
import { MINUTE, ready, refOf, serve, steps } from './serving.ts';

const copy = (store: MemoryJournal, lines = store.lines.length): MemoryJournal => { const c = new MemoryJournal(); c.header = store.header; c.lines = store.lines.slice(0, lines); return c; };

test('a restart with any part of either journal never sends a second time, and calls nothing undone that landed', async () => {
  for (const fault of [null, 'late'] as const) {
    const w = await ready(), ref = refOf(await w.ask());
    if (fault) w.lab.faults.push({ fault, delayMs: 5 * MINUTE });
    assert.equal(await w.x.runOne(), fault ? 'unknown' : 'done');
    const records = w.h.setup.records as MemoryJournal, known = w.x.queue.head, whole = steps(w.x.queue, w.h, ref);
    const cuts = [...Array.from({ length: w.store.lines.length + 1 }, (_, n) => [n, records.lines.length] as const), ...Array.from({ length: fault ? records.lines.length : 0 }, (_, n) => [w.store.lines.length, n] as const)];
    for (const [jobs, audit] of cuts) {
      const label = `${fault} queue ${jobs} ledger ${audit}`, h = await w.h.restart({ records: copy(records, audit) }), store = copy(w.store, jobs), x = await serve(w.q, h, store), t = h.session();
      if (jobs < w.store.lines.length) await assert.rejects(JobJournal.open({ store: copy(w.store, jobs), clock: w.clock, project: h.ledger.project, environment: h.ledger.environment, expect: known }), { code: 'JOURNAL_TRUNCATED' });
      const state = await x.runOne();
      // Whoever asks again, with a new approval as well, gets no second write out of it.
      const target = h.p.t.authority.resolve(t, { kind: 'queue', alias: 'generation' }).ref, grantRef = await h.approve(t, w.p).catch(() => 'ref_no-approval-at-all-00');
      await x.connect(t)('state.configure', { resource: 'queue', target, planRef: w.p.ref, grantRef }, 7);
      await x.runOne();
      assert.equal(w.lab.writes, 1, label);
      assert.ok(state !== 'failed', `${label} ${state}`);
      if (jobs === w.store.lines.length && audit === records.lines.length) assert.deepEqual(steps(x.queue, h, ref).slice(0, whole.length), whole, 'the same steps and records after a restart');
      x.manager.close();
    }
  }
});
