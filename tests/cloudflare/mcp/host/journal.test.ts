import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ManualClock } from '../../../../src/core/clock.ts';
import { digestJson } from '../../../../src/core/digest.ts';
import { canonicalJson } from '../../../../src/core/json-schema.ts';
import { compileCatalog, loadFragments, loadReviewed, operationId } from '../../../../src/cloudflare/architecture/catalog/index.ts';
import { FileJournal, MemoryJournal } from '../../../../src/cloudflare/identity/audit/index.ts';
import type { JobRecord } from '../../../../src/cloudflare/mcp/jobs/contract.ts';
import { JOB_OPERATIONS } from '../../../../src/cloudflare/mcp/jobs/fixtures.ts';
import { JobJournal } from '../../../../src/cloudflare/mcp/jobs/journal.ts';
import type { Operation } from '../../../../src/cloudflare/mcp/server/contract.ts';
import { compileRegistry, fromCatalog } from '../../../../src/cloudflare/mcp/server/registry.ts';
import { HEALTH_OPERATION, LOGS_OPERATION } from '../../../../src/cloudflare/signals/incident-evidence/tools.ts';
import { USAGE_OPERATION } from '../../../../src/cloudflare/signals/usage/inspect.ts';

const ref = (n: string): string => `ref_${digestJson(n).slice(0, 32)}`;
const record = (n: number, o: Partial<JobRecord> = {}): JobRecord => ({
  jobRef: ref(`job ${n}`), owner: digestJson('owner'), project: 'alpha-stage', environment: 'production', key: digestJson(`key ${n}`), requestDigest: digestJson(n), resource: 'worker/api', planRef: ref(`plan ${n}`), submitAuditId: ref('audit'), createdAt: 1,
  action: { tool: 'preview.release', variant: 'traffic', risk: 'H', target: ref('target'), refs: [ref(`plan ${n}`)], inputDigest: digestJson('input') }, ...o,
});
const clock = new ManualClock(0);
const open = (store: MemoryJournal, project = 'alpha-stage'): Promise<JobJournal> => JobJournal.open({ store, clock, project, environment: 'production' });
const code = (c: string) => (e: unknown): boolean => (e as { code?: string }).code === c;

test('one job for a key and for a plan, also after a restart, and only a job that sent nothing gives its plan back', async () => {
  const store = new MemoryJournal(), j = await open(store), one = record(1);
  // At the same moment, and still only one of them is new.
  const [a, b] = await Promise.all([j.reserve(one), j.reserve(record(2, { planRef: one.planRef }))]);
  assert.deepEqual([a.isNew, b.isNew, !b.isNew && b.jobRef], [true, false, one.jobRef]);
  const k = await open(store);
  assert.deepEqual(k.open(), [{ ...one, dispatchAuditId: null }]);
  assert.equal((await k.reserve(record(3, { key: one.key }))).isNew, false);
  await k.settle(one.jobRef, 'cancelled-before-send', 'cancelled', ref('audit'));
  assert.equal((await k.reserve(record(4, { planRef: one.planRef }))).isNew, true);
  await k.start(ref('job 4'), ref('dispatch'));
  assert.match(await k.settle(ref('job 4'), 'unknown', 'no-clear-answer', ref('audit')), /^ref_[0-9a-f]{64}$/);
  assert.deepEqual((await open(store)).open().map((r) => [r.jobRef, r.dispatchAuditId]), [[ref('job 4'), ref('dispatch')]]);
  await k.settle(ref('job 4'), 'done', 'change-observed', ref('audit'));
  assert.deepEqual((await open(store)).open(), []);
  assert.equal((await k.reserve(record(5, { planRef: one.planRef }))).isNew, false);
});

test('two queues cannot both go on from the same line', async () => {
  const store = new MemoryJournal(), j = await open(store), other = await open(store);
  await j.reserve(record(1));
  await assert.rejects(other.reserve(record(2)), code('JOURNAL_UNAVAILABLE'));
  await j.reserve(record(3));
  assert.deepEqual((await open(store)).open().map((r) => r.jobRef), [ref('job 1'), ref('job 3')]);
});

test('a step that does not follow is refused and leaves no line', async () => {
  const store = new MemoryJournal(), j = await open(store);
  await j.reserve(record(1));
  const lines = store.lines.length, at = ref('job 1');
  await assert.rejects(j.settle(at, 'done', 'change-observed', ref('audit')), code('ILLEGAL_TRANSITION'), 'nothing was started');
  await assert.rejects(j.start(ref('job 9'), ref('x')), code('ILLEGAL_TRANSITION'));
  await assert.rejects(j.settle(at, 'cancelled-before-send', 'Free text of someone', ref('audit')), code('INVALID'));
  await assert.rejects(j.reserve(record(2, { action: { ...record(2).action, note: 'an input' } as JobRecord['action'] })), code('INVALID'));
  assert.equal(store.lines.length, lines);
  await j.start(at, ref('dispatch'));
  await assert.rejects(j.start(at, ref('dispatch')), code('ILLEGAL_TRANSITION'));
});

test('a changed, missing, moved or foreign line is noticed', async () => {
  const store = new MemoryJournal(), j = await open(store);
  await j.reserve(record(1)); await j.start(ref('job 1'), ref('dispatch')); await j.settle(ref('job 1'), 'done', 'change-observed', ref('audit'));
  const kept = [...store.lines], line = (i: number) => JSON.parse(kept[i]!) as Record<string, unknown>;
  /** Even with a digest of its own that fits. */
  const forged = (o: object): string => { const { digest: _, ...body } = { ...line(2), ...o } as Record<string, unknown>; return canonicalJson({ ...body, digest: digestJson(body) }); };
  for (const lines of [[kept[0]!, kept[2]!], [kept[1]!, kept[0]!, kept[2]!], [kept[0]!, kept[1]!, kept[2]!.replace('done', 'failed')], [kept[0]!, kept[1]!, forged({ seq: 7 })], [kept[0]!, kept[1]!, forged({ previous: digestJson(1) })], [...kept, kept[2]!], [...kept, '{'], [...kept, forged({ extra: 1 })]]) {
    store.lines = lines;
    await assert.rejects(open(store), code('JOURNAL_DAMAGED'));
  }
  // Whoever can write the file can also chain it, so what the lines say is checked too.
  const chained = (bodies: readonly object[]): string[] => { let previous = JSON.parse(kept[0]!).previous as string; return bodies.map((b, seq) => { const body = { seq, previous, ...b }; previous = digestJson(body); return canonicalJson({ ...body, digest: previous }); }); };
  const queued = { event: 'queued', record: record(1) }, started = { event: 'started', jobRef: ref('job 1'), dispatchAuditId: ref('dispatch'), witness: 'sending' }, sending = { event: 'sending', jobRef: ref('job 1') }, { witness: _w, ...unpromised } = started;
  store.lines = chained([queued, started]);
  assert.equal((await open(store)).open().length, 1);
  for (const bodies of [[queued, started, started], [queued, unpromised], [queued, sending], [queued, started, sending, sending], [queued, { event: 'retired', front: 'x' }], [queued, queued], [queued, { event: 'queued', record: record(2, { key: record(1).key }) }], [queued, { event: 'queued', record: record(2, { planRef: record(1).planRef }) }], [started], [{ event: 'queued', record: record(1, { project: 'beta-stage' }) }], [{ event: 'queued', record: record(1, { environment: 'preview' }) }]]) {
    store.lines = chained(bodies);
    await assert.rejects(open(store), code('JOURNAL_DAMAGED'));
  }
  // Valid for a careless reader, but not what was written.
  for (const line of [kept[0]!.replace('{', '{"event":"text of a provider",'), ` ${kept[0]!}`]) {
    store.lines = [line, ...kept.slice(1)];
    await assert.rejects(open(store), code('JOURNAL_DAMAGED'));
  }
  store.lines = kept;
  const { header } = store;
  store.header = { ...header!, retired: 99 };
  await assert.rejects(open(store), code('JOURNAL_DAMAGED'));
  store.header = header;
  await assert.rejects(open(store, 'beta-stage'), code('JOURNAL_FOREIGN'));
});

test('after one failed line nothing more is written until it is read again', async () => {
  const store = new MemoryJournal(), j = await open(store);
  // The line is there, but nobody was told.
  store.after = () => { throw new Error('power cut'); };
  await assert.rejects(j.reserve(record(1)), code('JOURNAL_UNAVAILABLE'));
  store.after = null;
  await assert.rejects(j.reserve(record(2)), code('JOURNAL_UNAVAILABLE'));
  assert.deepEqual([store.lines.length, (await open(store)).open().length], [1, 1]);
});

test('the catalogue says the same as the modules, next to the operations of the others', async () => {
  const catalog = compileCatalog(await loadFragments(), { reviewed: loadReviewed() }), byId = new Map(catalog.operations.map((o) => [operationId(o), o]));
  /** The order in a list of allowed values means nothing. */
  const sorted = (x: unknown): unknown => JSON.parse(JSON.stringify(x), (k, y) => (k === 'enum' ? [...y].sort() : y));
  const all = [...JOB_OPERATIONS, USAGE_OPERATION, HEALTH_OPERATION, LOGS_OPERATION] as Operation[];
  for (const op of all) for (const v of op.variants) {
    const o = byId.get(`${op.name}/${v.name}`)!;
    assert.deepEqual(sorted([o.discriminator, o.description, o.inputSchema, o.outputSchema, o.budget.deadlineMs, o.windowHours]), sorted([op.discriminator, v.description, v.input, v.output, v.deadlineMs, v.windowHours]), `${op.name}/${v.name}`);
    assert.ok(Object.values(o.risk).every((r) => r === v.risk), op.name);
  }
  assert.deepEqual(catalog.unavailable.map((u) => u.operation), ['logs.query/default']);
  const names = compileRegistry(fromCatalog(catalog, 'production')).tools.map((t) => t.op.name);
  assert.ok(['health.inspect', 'job.get', 'job.cancel', 'usage.inspect'].every((n) => names.includes(n)) && !names.includes('logs.query'));
});

test('a head that is kept elsewhere shows that the end was cut', async () => {
  const store = new MemoryJournal(), expecting = (expect: { seq: number; digest: string }) => JobJournal.open({ store, clock, project: 'alpha-stage', environment: 'production', expect }), empty = (await open(store)).head;
  assert.equal(empty.seq, -1);
  const j = await expecting(empty);
  await j.reserve(record(1)); await j.start(ref('job 1'), ref('dispatch'));
  const { head } = j;
  await j.settle(ref('job 1'), 'done', 'change-observed', ref('audit'));
  assert.deepEqual([(await expecting(head)).head, (await expecting(empty)).head], [j.head, j.head], 'more lines than expected are fine');
  await assert.rejects(expecting({ ...head, digest: j.head.digest }), code('JOURNAL_TRUNCATED'), 'the line is there and says something else');
  store.lines.length = 1;
  await assert.rejects(expecting(head), code('JOURNAL_TRUNCATED'));
  await assert.rejects(JobJournal.open({ store: new MemoryJournal(), clock, project: 'alpha-stage', environment: 'production', expect: head }), code('JOURNAL_TRUNCATED'));
});

test('the same end twice is one line with one receipt', async () => {
  const store = new MemoryJournal(), j = await open(store), at = ref('job 1');
  await j.reserve(record(1)); await j.start(at, ref('dispatch'));
  const receipt = await j.settle(at, 'done', 'change-observed', ref('audit'));
  assert.deepEqual([await j.settle(at, 'done', 'change-observed', ref('audit')), await (await open(store)).settle(at, 'done', 'again', ref('audit')), store.lines.length], [receipt, receipt, 3]);
  await assert.rejects(j.settle(at, 'failed', 'not-sent', ref('audit')), code('ILLEGAL_TRANSITION'));
});

test('a send leaves a line first, and only one', async () => {
  const store = new MemoryJournal(), j = await open(store), at = ref('job 1');
  await j.reserve(record(1));
  await assert.rejects(j.sending(at), code('ILLEGAL_TRANSITION'), 'it was not started');
  await j.start(at, ref('dispatch'));
  assert.equal(j.sent(at), false);
  await j.sending(at);
  assert.deepEqual([j.sent(at), (await open(store)).sent(at), j.sent(ref('job 9'))], [true, true, true], 'about a job that it does not know it promises nothing');
  await assert.rejects(j.sending(at), code('ILLEGAL_TRANSITION'));
  await j.settle(at, 'failed', 'not-sent', ref('audit'));
  await assert.rejects(j.sending(at), code('ILLEGAL_TRANSITION'));
});

test('a new process shuts out the old one with one line, and only one', async () => {
  const store = new MemoryJournal(), old = await open(store), at = ref('job 1');
  await old.reserve(record(1)); await old.start(at, ref('dispatch'));
  const j = await open(store);
  await j.fence(); await j.fence();
  assert.equal(store.lines.length, 3);
  await assert.rejects(old.sending(at), code('JOURNAL_UNAVAILABLE'), 'so it sends nothing');
  assert.equal(j.sent(at), false);
});

const DAY = 86_400_000;
async function aged(): Promise<{ store: MemoryJournal; j: JobJournal }> {
  const store = new MemoryJournal(), j = await open(store);
  for (const n of [1, 2, 3, 4]) await j.reserve(record(n, { createdAt: n * DAY }));
  for (const n of [2, 1, 4]) { await j.start(ref(`job ${n}`), ref('dispatch')); await j.settle(ref(`job ${n}`), n === 4 ? 'unknown' : 'done', 'change-observed', ref('audit')); }
  return { store, j };
}

test('old jobs can go, but never one that is open, unknown or young, nor a part of one', async () => {
  const { store, j } = await aged(), all = [...store.lines];
  await assert.rejects(j.retire(40 * DAY, 69 * DAY), code('RETENTION'));
  // 3 is open. The lines of 1 and 2 go on after its line, so nothing can go yet.
  assert.deepEqual([await j.retire(40 * DAY, 100 * DAY), store.lines], [{ dropped: 0, heldBy: ref('job 3') }, all]);
  await j.settle(ref('job 3'), 'cancelled-before-send', 'cancelled', ref('audit'));
  assert.deepEqual([await j.retire(40 * DAY, 100 * DAY), store.lines.length], [{ dropped: 0, heldBy: ref('job 4') }, all.length + 1], 'nobody knows how 4 ended');
  await j.settle(ref('job 4'), 'failed', 'change-did-not-happen', ref('audit'));
  await j.reserve(record(5, { createdAt: 60 * DAY })); await j.start(ref('job 5'), ref('dispatch'));
  assert.deepEqual(await j.retire(40 * DAY, 100 * DAY), { dropped: 4, heldBy: ref('job 5') });
  assert.deepEqual(store.lines.map((l) => (JSON.parse(l) as { event: string }).event), ['queued', 'started', 'retired']);
  const again = await open(store);
  assert.deepEqual([again.open().map((r) => r.jobRef), again.head], [[ref('job 5')], j.head]);
  await again.sending(ref('job 5')); await again.settle(ref('job 5'), 'done', 'change-observed', ref('audit'));
  assert.equal((await open(store)).open().length, 0);
  assert.deepEqual(await again.retire(70 * DAY, 100 * DAY), { dropped: 1, heldBy: null });
  assert.equal((await open(store)).head.digest, again.head.digest);
});

test('the age of a job counts from its end, however long it was open', async () => {
  const time = new ManualClock(0), store = new MemoryJournal(), j = await JobJournal.open({ store, clock: time, project: 'alpha-stage', environment: 'production' });
  await j.reserve(record(1, { createdAt: 0 })); await j.start(ref('job 1'), ref('dispatch')); await j.settle(ref('job 1'), 'unknown', 'no-clear-answer', ref('audit'));
  time.advance(100 * DAY);
  await j.settle(ref('job 1'), 'done', 'change-observed', ref('audit'));
  assert.deepEqual(await j.retire(70 * DAY, 100 * DAY), { dropped: 0, heldBy: ref('job 1') });
  assert.deepEqual(await j.retire(101 * DAY, 131 * DAY), { dropped: 1, heldBy: null });
});

test('a clock that was put back does not make a job that has just ended look old', async () => {
  const time = new ManualClock(100 * DAY), store = new MemoryJournal(), j = await JobJournal.open({ store, clock: time, project: 'alpha-stage', environment: 'production' });
  await j.reserve(record(1, { createdAt: 10 * DAY })); await j.start(ref('job 1'), ref('dispatch'));
  await j.reserve(record(2, { createdAt: 100 * DAY })); await j.settle(ref('job 2'), 'cancelled-before-send', 'cancelled', ref('audit'));
  // The process starts again with a wrong clock.
  const k = await JobJournal.open({ store, clock: new ManualClock(40 * DAY), project: 'alpha-stage', environment: 'production' });
  await k.settle(ref('job 1'), 'done', 'change-observed', ref('audit'));
  assert.deepEqual(await k.retire(70 * DAY, 101 * DAY), { dropped: 0, heldBy: ref('job 1') });
});

test('a front that is missing without a word about it is noticed', async () => {
  const { store, j } = await aged(), cut = 5, line = JSON.parse(store.lines[cut - 1]!) as { digest: string };
  void j;
  // A new header that fits, but no line that says who dropped the front.
  store.header = { ...store.header!, start: { seq: cut, previous: line.digest }, retired: cut };
  store.lines = store.lines.slice(cut);
  await assert.rejects(open(store), code('JOURNAL_DAMAGED'));
});

test('a swap that fails leaves the old journal, and nothing more is written until it is read again', async () => {
  const store = new MemoryJournal(), j = await open(store);
  await j.reserve(record(1, { createdAt: 1 })); await j.settle(ref('job 1'), 'cancelled-before-send', 'cancelled', ref('audit'));
  const lines = [...store.lines], replace = store.replace.bind(store);
  store.replace = async () => { throw new Error('disk full'); };
  await assert.rejects(j.retire(40 * DAY, 100 * DAY), code('JOURNAL_UNAVAILABLE'));
  await assert.rejects(j.reserve(record(2)), code('JOURNAL_UNAVAILABLE'));
  store.replace = replace;
  assert.deepEqual([store.lines, (await open(store)).open()], [lines, []]);
});

test('on disk: a process that takes over shuts out the old one, and old jobs go', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jobs-')), path = join(dir, 'queue.jsonl'), at = (takeOver = false) => JobJournal.open({ store: new FileJournal(path, { takeOver }), clock, project: 'alpha-stage', environment: 'production' });
  try {
    const old = await at();
    await old.reserve(record(1, { createdAt: 1 })); await old.start(ref('job 1'), ref('dispatch'));
    const j = await at(true);
    await j.fence();
    await assert.rejects(old.sending(ref('job 1')), code('JOURNAL_UNAVAILABLE'));
    await j.settle(ref('job 1'), 'failed', 'change-did-not-happen', ref('audit'));
    assert.deepEqual(await j.retire(40 * DAY, 100 * DAY), { dropped: 1, heldBy: null });
    const { head } = await at(true);
    assert.deepEqual([head, readFileSync(path, 'utf8').includes(ref('job 1'))], [j.head, false]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
