// Rules of the ledger that could be broken without any other test noticing. Each test fails when its rule is damaged.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Refusal } from '../../../../src/core/refusal.ts';
import { FileJournal, firstLink, JOURNAL_SCHEMA } from '../../../../src/cloudflare/identity/audit/index.ts';
import { SyntheticAudit } from '../../../../src/cloudflare/identity/audit/synthetic.ts';

const refused = (code: string, run: () => Promise<unknown>, what = code): Promise<void> => assert.rejects(run, (e) => e instanceof Refusal && e.code === code, what);

test('the record of a write that the provider refused keeps the name of its request', async () => {
  const a = await SyntheticAudit.open();
  a.answer = 'refused';
  const r = await a.write().run(), last = a.ledger.records.at(-1)!;
  assert.deepEqual([r.status, last.event, last.providerRequestId], ['failed', 'failed', '0123456789abcdef-AMS']);
});

test('a person who settles a write has to say when, in a time that exists', async () => {
  const a = await SyntheticAudit.open();
  a.answer = 'lost-before';
  const lost = await a.write().run();
  assert.equal(lost.status, 'unknown');
  for (const decidedAt of ['yesterday', '', '2026-13-45T00:00:00.000Z', 7, null]) await refused('RESOLUTION_INVALID', () => a.audited.resolve(a.resolution(lost.auditId!, { decidedAt } as never)), String(decidedAt));
  assert.equal(a.ledger.entry(lost.auditId!)!.status, 'unknown');
  await a.audited.resolve(a.resolution(lost.auditId!));
  assert.equal(a.ledger.entry(lost.auditId!)!.status, 'reconciled');
});

test('a journal with a first line that is not whole is damaged, whatever is missing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'journal-')), path = join(dir, 'journal');
  const start = { seq: 0, previous: firstLink('alpha-stage', 'production') }, good = { schema: JOURNAL_SCHEMA, project: 'alpha-stage', environment: 'production', start, retired: 0 };
  const load = async (header: unknown) => { writeFileSync(path, `${JSON.stringify(header)}\n`); const j = new FileJournal(path); try { return await j.load(); } finally { await j.close(); } };
  try {
    assert.deepEqual((await load(good))!.header, good);
    const { retired: _, ...short } = good;
    const wrong = [null, [], 7, short, { ...good, more: 1 }, { ...good, schema: 'x' }, { ...good, project: 1 }, { ...good, environment: null }, { ...good, retired: 0.5 }, { ...good, retired: '0' }, { ...good, start: null }, { ...good, start: [] },
      { ...good, start: { seq: 0 } }, { ...good, start: { ...start, more: 1 } }, { ...good, start: { ...start, seq: '0' } }, { ...good, start: { ...start, previous: 7 } }];
    for (const header of wrong) await refused('JOURNAL_DAMAGED', () => load(header), JSON.stringify(header));
    // A file without a whole first line is no new journal.
    for (const text of ['', JSON.stringify(good)]) {
      writeFileSync(path, text);
      const j = new FileJournal(path);
      try { await refused('JOURNAL_DAMAGED', () => j.load(), text); } finally { await j.close(); }
      assert.equal(readFileSync(path, 'utf8'), text);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('two records never share an id, even when the source of ids repeats itself', async () => {
  let n = 0, stuck = false;
  const a = await SyntheticAudit.open({ ledger: { ids: () => String(stuck ? n : ++n).padStart(32, '0') } });
  a.answer = 'refused';
  assert.equal((await a.write().run()).status, 'failed');
  stuck = true;
  const held = a.ledger.records.length;
  await assert.rejects(a.write('www').run());
  assert.equal(a.ledger.records.length, held, 'nothing was written over or added');
  assert.deepEqual(a.p.provider.filter((p) => p === 'effect'), []);
});
