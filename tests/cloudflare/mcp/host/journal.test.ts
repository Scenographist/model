import assert from 'node:assert/strict';
import { test } from 'node:test';
import { digestJson } from '../../../../src/core/digest.ts';
import { canonicalJson } from '../../../../src/core/json-schema.ts';
import { compileCatalog, loadFragments, loadReviewed, operationId } from '../../../../src/cloudflare/architecture/catalog/index.ts';
import { MemoryJournal } from '../../../../src/cloudflare/identity/audit/index.ts';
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
const open = (store: MemoryJournal, project = 'alpha-stage'): Promise<JobJournal> => JobJournal.open({ store, project, environment: 'production' });
const code = (c: string) => (e: unknown): boolean => (e as { code?: string }).code === c;

test('one job for a key and for a plan, also after a restart, and only a job that sent nothing gives its plan back', async () => {
  const store = new MemoryJournal(), j = await open(store), one = record(1);
  // At the same moment, and still only one of them is new.
  const [a, b] = await Promise.all([j.reserve(one), j.reserve(record(2, { planRef: one.planRef }))]);
  assert.deepEqual([a.isNew, b.isNew, !b.isNew && b.jobRef], [true, false, one.jobRef]);
  const k = await open(store);
  assert.deepEqual(k.open(), [{ ...one, dispatchAuditId: null }]);
  assert.equal((await k.reserve(record(3, { key: one.key }))).isNew, false);
  await k.settle(one.jobRef, 'cancelled-before-send', 'cancelled');
  assert.equal((await k.reserve(record(4, { planRef: one.planRef }))).isNew, true);
  await k.start(ref('job 4'), ref('dispatch'));
  assert.match(await k.settle(ref('job 4'), 'unknown', 'no-clear-answer'), /^ref_[0-9a-f]{64}$/);
  assert.deepEqual((await open(store)).open().map((r) => [r.jobRef, r.dispatchAuditId]), [[ref('job 4'), ref('dispatch')]]);
  await k.settle(ref('job 4'), 'done', 'change-observed');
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
  await assert.rejects(j.settle(at, 'done', 'change-observed'), code('ILLEGAL_TRANSITION'), 'nothing was started');
  await assert.rejects(j.start(ref('job 9'), ref('x')), code('ILLEGAL_TRANSITION'));
  await assert.rejects(j.settle(at, 'cancelled-before-send', 'Free text of someone'), code('INVALID'));
  await assert.rejects(j.reserve(record(2, { action: { ...record(2).action, note: 'an input' } as JobRecord['action'] })), code('INVALID'));
  assert.equal(store.lines.length, lines);
  await j.start(at, ref('dispatch'));
  await assert.rejects(j.start(at, ref('dispatch')), code('ILLEGAL_TRANSITION'));
});

test('a changed, missing, moved or foreign line is noticed', async () => {
  const store = new MemoryJournal(), j = await open(store);
  await j.reserve(record(1)); await j.start(ref('job 1'), ref('dispatch')); await j.settle(ref('job 1'), 'done', 'change-observed');
  const kept = [...store.lines], line = (i: number) => JSON.parse(kept[i]!) as Record<string, unknown>;
  /** Even with a digest of its own that fits. */
  const forged = (o: object): string => { const { digest: _, ...body } = { ...line(2), ...o } as Record<string, unknown>; return canonicalJson({ ...body, digest: digestJson(body) }); };
  for (const lines of [[kept[0]!, kept[2]!], [kept[1]!, kept[0]!, kept[2]!], [kept[0]!, kept[1]!, kept[2]!.replace('done', 'failed')], [kept[0]!, kept[1]!, forged({ seq: 7 })], [kept[0]!, kept[1]!, forged({ previous: digestJson(1) })], [...kept, kept[2]!], [...kept, '{'], [...kept, forged({ extra: 1 })]]) {
    store.lines = lines;
    await assert.rejects(open(store), code('JOURNAL_DAMAGED'));
  }
  // Whoever can write the file can also chain it, so what the lines say is checked too.
  const chained = (bodies: readonly object[]): string[] => { let previous = JSON.parse(kept[0]!).previous as string; return bodies.map((b, seq) => { const body = { seq, previous, ...b }; previous = digestJson(body); return canonicalJson({ ...body, digest: previous }); }); };
  const queued = { event: 'queued', record: record(1) }, started = { event: 'started', jobRef: ref('job 1'), dispatchAuditId: ref('dispatch') };
  store.lines = chained([queued, started]);
  assert.equal((await open(store)).open().length, 1);
  for (const bodies of [[queued, started, started], [queued, queued], [queued, { event: 'queued', record: record(2, { key: record(1).key }) }], [queued, { event: 'queued', record: record(2, { planRef: record(1).planRef }) }], [started], [{ event: 'queued', record: record(1, { project: 'beta-stage' }) }], [{ event: 'queued', record: record(1, { environment: 'preview' }) }]]) {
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
  const store = new MemoryJournal(), expecting = (expect: { seq: number; digest: string }) => JobJournal.open({ store, project: 'alpha-stage', environment: 'production', expect }), empty = (await open(store)).head;
  assert.equal(empty.seq, -1);
  const j = await expecting(empty);
  await j.reserve(record(1)); await j.start(ref('job 1'), ref('dispatch'));
  const { head } = j;
  await j.settle(ref('job 1'), 'done', 'change-observed');
  assert.deepEqual([(await expecting(head)).head, (await expecting(empty)).head], [j.head, j.head], 'more lines than expected are fine');
  await assert.rejects(expecting({ ...head, digest: j.head.digest }), code('JOURNAL_TRUNCATED'), 'the line is there and says something else');
  store.lines.length = 1;
  await assert.rejects(expecting(head), code('JOURNAL_TRUNCATED'));
  await assert.rejects(JobJournal.open({ store: new MemoryJournal(), project: 'alpha-stage', environment: 'production', expect: head }), code('JOURNAL_TRUNCATED'));
});

test('the same end twice is one line with one receipt', async () => {
  const store = new MemoryJournal(), j = await open(store), at = ref('job 1');
  await j.reserve(record(1)); await j.start(at, ref('dispatch'));
  const receipt = await j.settle(at, 'done', 'change-observed');
  assert.deepEqual([await j.settle(at, 'done', 'change-observed'), await (await open(store)).settle(at, 'done', 'again'), store.lines.length], [receipt, receipt, 3]);
  await assert.rejects(j.settle(at, 'failed', 'not-sent'), code('ILLEGAL_TRANSITION'));
});
