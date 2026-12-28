// What releases and recoveries remember has to outlive the process that wrote it.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { digestJson } from '../../../../src/core/digest.ts';
import { canonicalJson } from '../../../../src/core/json-schema.ts';
import { ReleaseDocuments } from '../../../../src/cloudflare/changes/hosted/index.ts';
import { refFor } from '../../../../src/cloudflare/changes/planner/index.ts';
import type { Release } from '../../../../src/cloudflare/changes/dev-release/index.ts';
import type { KnownGood, RecoveryCase } from '../../../../src/cloudflare/changes/recovery/index.ts';
import { commitOf } from '../../../../src/cloudflare/changes/recovery/testing.ts';
import { FileJournal, type JournalStore, MemoryJournal } from '../../../../src/cloudflare/identity/audit/index.ts';
import { MINUTE, openRecoveries } from './recoveries.ts';
import { openReleases } from './releases.ts';

const DAY = 86_400_000, where = { project: 'alpha-stage', environment: 'production' } as const;
type Recoveries = Awaited<ReturnType<typeof openRecoveries>>;
const writes = (x: Recoveries): number => x.w.lab.log.filter((l) => l.method !== 'GET').length;
const code = (c: string) => (e: unknown): boolean => (e as { code?: string }).code === c;

/** Breaks one append: the line is lost, or it is there and nobody was told. */
class Breaking extends MemoryJournal {
  at = Infinity; when: 'before' | 'after' = 'before'; count = 0;
  override async append(line: string, previous: string): Promise<void> {
    const now = this.count++ === this.at;
    if (now && this.when === 'before') throw new Error('synthetic: lost');
    await super.append(line, previous);
    if (now) throw new Error('synthetic: no answer');
  }
}
/** A release that turned out bad, and the case that goes back to the one before. */
async function incident(documents?: JournalStore) {
  const x = await openRecoveries(documents ? { documents } : {}), { w, h, start, baseline } = x, s = h.session(), good = await baseline(h, s), { version, pkg } = w.upload({ n: 2 });
  w.lab.setTraffic([{ version_id: version, percentage: 100 }]);
  w.deploySite(pkg);
  return { ...x, s, good, open: () => start(h, s, { purpose: 'rollback', workerTarget: w.targets.worker, knownGoodRef: good, scope: 'paired', incident: w.incident() }) };
}

test('a recovery goes on in a new process before every step, and each step is sent once', async () => {
  const x = await incident(), { h, good, open, again, run, restart, docsOf, w } = x, before = writes(x);
  let c = await open(), host = h;
  assert.ok(c.packet.steps.length >= 2);
  while (c.status === 'open') {
    host = await restart(host);
    const s = host.session();
    // The new process knows the case and the release that it goes back to only from the journal.
    assert.deepEqual(await docsOf(host).cases.open(w.targets.worker), c);
    assert.equal((await docsOf(host).knownGood.get(good))!.ref, good);
    if (c.packet.steps[c.done] && c.done === c.passed) assert.ok(['ok', 'pending'].includes((await run(host, s, c)).result.status));
    host = await restart(host);
    c = await again(host, host.session(), c, 6);
  }
  assert.equal(c.status, 'verified', c.code);
  assert.equal(writes(x) - before, c.packet.steps.length);
  // Healthy by what was observed, with the release that was observed on record.
  const last = await restart(host);
  assert.deepEqual(await docsOf(last).knownGood.get(c.receipt!.knownGood.ref), c.receipt!.knownGood);
  assert.deepEqual(docsOf(last).unfinished(), []);
});

test('a crash at any write of a recovery sends nothing twice, and a new process brings it to its end', async () => {
  const clean = new Breaking(), y = await incident(clean), first = clean.count;
  let z = await y.open();
  while (z.status === 'open') { if (z.packet.steps[z.done]) await y.run(y.h, y.s, z); z = await y.again(y.h, y.s, z, 6); }
  const total = clean.count - first, steps = z.packet.steps.length;
  assert.ok(total >= 6, `${total} lines`);
  await Promise.all(Array.from({ length: total }, (_, k) => (['before', 'after'] as const).map((when) => ({ k, when }))).flat().map(async ({ k, when }) => {
    const store = new Breaking(), x = await incident(store), before = writes(x), label = `${when} line ${k}`;
    store.at = store.count + k; store.when = when;
    let host = x.h, broken = 0, ref = '', c: RecoveryCase | null = null;
    for (let i = 0; i < 30 && c?.status !== 'verified'; i++) {
      const s = host.session();
      try {
        c = await x.docsOf(host).cases.open(x.w.targets.worker) ?? await x.docsOf(host).cases.get(ref) ?? await x.open();
        ref = c.ref;
        // A step whose write may have arrived is looked at first, never sent again.
        const entry = c.running === null ? null : await host.hosted.for(s).ledger.find(c.running);
        if (c.status === 'open' && !entry && c.done === c.passed && c.packet.steps[c.done]) await x.run(host, s, c);
        c = await x.again(host, s, c, 6);
        assert.notEqual(c.status, 'failed', `${label}: ${c.code}`);
        // The tool answers with a word where its store failed.
        await x.docsOf(host).cases.get(c.ref);
      } catch (e) {
        if ((e as Error).name === 'AssertionError') throw e;
        broken++; c = null;
        host = await x.restart(host);
        // The first process is gone, and `open` belongs to it.
        const s2 = host.session(), at = host;
        x.open = () => x.start(at, s2, { purpose: 'rollback', workerTarget: x.w.targets.worker, knownGoodRef: x.good, scope: 'paired', incident: x.w.incident() });
        const all = store.count;
        assert.ok(all >= store.at, label);
      }
    }
    assert.equal(c?.status, 'verified', `${label}: ${c?.code}`);
    assert.ok(broken >= 1, `${label} did break`);
    assert.equal(writes(x) - before, steps, label);
  }));
});

test('after a failed write the store answers nothing until it was opened again', async () => {
  const store = new Breaking(), x = await incident(store), docs = x.docsOf(x.h);
  store.at = store.count; store.when = 'after';
  await assert.rejects(x.open());
  for (const ask of [() => docs.cases.open(x.w.targets.worker), () => docs.cases.get('ref_x'), () => docs.knownGood.get(x.good), () => docs.releases.get('ref_x'), async () => docs.unfinished()]) await assert.rejects(ask, code('JOURNAL_UNAVAILABLE'));
  // The line had arrived. The next process knows the case.
  assert.equal((await ReleaseDocuments.open({ store, ...where })).unfinished().length, 1);
});

test('on disk the documents of one project outlive the process, and changed, foreign or shorter files are refused', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'sceno-documents-')), path = join(dir, 'releases.jsonl');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let store = new FileJournal(path);
  const x = await incident(store), c = await x.open(), { head } = x.docsOf(x.h);
  assert.equal(x.docsOf(x.h).durable, true);
  await store.close();
  const reopen = async (more: object = {}): Promise<ReleaseDocuments> => { store = new FileJournal(path); try { return await ReleaseDocuments.open({ store, ...where, ...more }); } finally { await store.close(); } };
  assert.deepEqual(await (await reopen({ expect: head })).cases.get(c.ref), c);
  await assert.rejects(reopen({ project: 'beta-stage' }), code('JOURNAL_FOREIGN'));
  await assert.rejects(reopen({ environment: 'development' }), code('JOURNAL_FOREIGN'));
  const text = readFileSync(path, 'utf8'), lines = text.trimEnd().split('\n');
  const put = (l: readonly string[]): void => writeFileSync(path, `${l.join('\n')}\n`);
  put(lines.slice(0, -1));
  await reopen();
  await assert.rejects(reopen({ expect: head }), code('JOURNAL_TRUNCATED'));
  // Any other words in a document, a missing line in the middle, or a line that somebody made with a good digest.
  put([...lines.slice(0, -1), lines.at(-1)!.replace('"status":"open"', '"status":"verified"')]);
  await assert.rejects(reopen(), code('JOURNAL_DAMAGED'));
  put([...lines.slice(0, 1), ...lines.slice(2)]);
  await assert.rejects(reopen(), code('JOURNAL_DAMAGED'));
  const forge = (change: (line: { doc: Record<string, unknown> }) => void): string => { const { digest: _, ...body } = JSON.parse(lines.at(-1)!) as { digest: string; doc: Record<string, unknown> }; change(body); return canonicalJson({ ...body, digest: digestJson(body) }); };
  for (const change of [(l: { doc: Record<string, unknown> }) => { l.doc['revision'] = 7; }, (l: { doc: Record<string, unknown> }) => { (l.doc['packet'] as { scope: string }).scope = 'worker-only'; }, (l: { doc: Record<string, unknown> }) => { l.doc['note'] = 'more'; }, (l: object) => { Object.assign(l, { kind: 'other' }); }]) {
    put([...lines.slice(0, -1), forge(change)]);
    await assert.rejects(reopen(), code('JOURNAL_DAMAGED'));
  }
  put(lines);
  await reopen({ expect: head });
});

test('two processes on one journal cannot both write', async () => {
  const x = await incident(), older = x.docsOf(x.h), c = await x.open(), newer = x.docsOf(await x.restart()), next = (d: RecoveryCase): RecoveryCase => ({ ...d, revision: d.revision + 1, code: 'UNREADABLE' });
  await newer.cases.save(next(c));
  await assert.rejects(older.cases.save(next(c)), code('JOURNAL_UNAVAILABLE'));
  await assert.rejects(older.cases.get(c.ref), code('JOURNAL_UNAVAILABLE'));
  assert.equal((await newer.cases.get(c.ref))!.code, 'UNREADABLE');
});

test('a document keeps what was approved, and what has ended stays as it is', async () => {
  const x = await incident(), docs = x.docsOf(x.h), c = await x.open(), no = (d: unknown): Promise<void> => assert.rejects(docs.cases.save(d as RecoveryCase), code('DOCUMENT_REFUSED'));
  const next = { ...c, revision: c.revision + 1 };
  await no({ ...next, revision: 1 });
  await no({ ...next, revision: 9 });
  await no({ ...next, packet: { ...c.packet, scope: 'worker-only' } });
  await no({ ...next, packet: { ...c.packet, scope: 'worker-only' }, packetDigest: digestJson({ ...c.packet, scope: 'worker-only' }) });
  await no({ ...next, credential: 'x' });
  await no({ ...next, code: 'free text of a provider' });
  await no({ ...c, ref: `${c.ref.slice(0, -1)}x`, revision: 1 });
  await no(null);
  await no({ ...next, code: () => 'a function' });
  // A release counts as known only in the sealed form that a verified case gives it.
  const good = (await docs.knownGood.get(x.good))!, bad = (d: object): Promise<void> => assert.rejects(docs.knownGood.put({ ...good, ...d } as KnownGood), code('DOCUMENT_REFUSED'));
  await bad({ expiresAt: '2030-01-01T00:00:00.000Z' });
  await bad({ evidence: 'live' });
  // Well formed and sealed, and still no case has seen it.
  const { ref: _ref, digest: _digest, ...body } = { ...good, verifiedAt: '2026-01-01T00:00:00.000Z' };
  await assert.rejects(docs.knownGood.put({ ...body, ref: refFor('good', body), digest: digestJson(body) }), code('DOCUMENT_REFUSED'));
  // Nobody can call a case verified without the receipt of what was seen.
  await no({ ...next, status: 'verified', code: 'HEALTHY' });
  await no({ ...next, status: 'verified', code: 'HEALTHY', receipt: (await docs.cases.get(good.caseRef))!.receipt });
  const { head } = docs;
  await docs.knownGood.put(good);
  assert.deepEqual(docs.head, head, 'the same one again is no line');
  await docs.cases.save({ ...next, status: 'failed', code: 'SUPERSEDED' });
  await no({ ...next, revision: 3 });
  // What a caller does with its copy changes nothing here.
  const copy = (await docs.cases.get(c.ref))!; (copy as { code: string }).code = 'CHANGED';
  assert.equal((await docs.cases.get(c.ref))!.code, 'SUPERSEDED');
});

test('old documents go only when nothing needs them any more', async () => {
  const x = await incident(), { h, w, again, run, docsOf, good } = x, docs = docsOf(h), clock = w.clock, ports = { clock, ledger: h.ledger };
  let c = await x.open();
  const verify = (await docs.knownGood.get(good))!.caseRef;
  await assert.rejects(docs.retire(clock.now() - 29 * DAY, ports), code('RETENTION'));
  await h.wait(0); clock.advance(40 * DAY);
  // The case is open and rests on the release that was verified before it.
  const held = await docs.retire(clock.now() - 31 * DAY, ports);
  assert.deepEqual([held.dropped, held.heldBy], [1, good]);
  assert.equal(await docs.cases.get(verify), null);
  assert.equal((await docs.cases.open(w.targets.worker))!.ref, c.ref);
  // The shorter journal opens again, with everything that was kept.
  const next = await ReleaseDocuments.open({ store: x.documents, ...where, expect: docs.head });
  assert.equal((await next.cases.get(c.ref))!.ref, c.ref);
  assert.ok(await next.knownGood.get(good));
  assert.equal(await next.cases.incidentStart(w.targets.worker, c.packet.incident!.ref), c.packet.incident!.startedAt);
  assert.deepEqual([typeof again, typeof run], ['function', 'function']);
  // Once it has ended and is old enough, both go.
  c = { ...c, revision: c.revision + 1, status: 'failed', code: 'SUPERSEDED', history: [...c.history, { code: 'SUPERSEDED', status: 'failed', at: new Date(clock.now()).toISOString() }] };
  await next.cases.save(c);
  assert.equal((await next.retire(clock.now() - 31 * DAY, ports)).dropped, 0);
  clock.advance(32 * DAY);
  // The newest known release stays, also after it has expired: during an incident it is the way back.
  assert.deepEqual(await next.retire(clock.now() - 31 * DAY, ports), { dropped: 0, heldBy: good });
  assert.ok(Date.parse((await next.knownGood.get(good))!.expiresAt) < clock.now());
});

test('a case whose change is unknown stays, however old it is', async () => {
  const x = await openRecoveries(), { w, h, start, run, baseline, docsOf } = x, s = h.session(), good = await baseline(h, s);
  w.upload({ n: 2 });
  const c = await start(h, s, { purpose: 'promote', workerTarget: w.targets.worker, candidate: { api: commitOf(2), web: commitOf(2) }, knownGoodRef: good });
  w.lab.faults.push({ on: 'traffic', fault: 'late', delayMs: 2 * MINUTE });
  const { plan, result } = await run(h, s, c), docs = docsOf(h);
  assert.equal(result.status, 'unknown');
  const now = (await docs.cases.get(c.ref))!;
  // Another case took its place, so only the ledger still knows about the write.
  await docs.cases.save({ ...now, revision: now.revision + 1, status: 'failed', code: 'SUPERSEDED' });
  w.clock.advance(80 * DAY);
  await docs.retire(w.clock.now() - 31 * DAY, { clock: w.clock, ledger: h.ledger });
  assert.equal((await docs.cases.byPlan(w.targets.worker, plan.ref))!.ref, c.ref);
});

test('a release of development code is kept the same way', async () => {
  const x = await openReleases(), { h, begin, restart, docsOf } = x, s = h.session(), { ref } = await begin(s), old = (await docsOf(h).releases.get(ref)) as Release, next = docsOf(await restart());
  assert.deepEqual(await next.releases.get(ref), old);
  assert.deepEqual(next.unfinished().map((u) => [u.kind, u.ref]), [['release', ref]]);
  const no = (d: object): Promise<void> => assert.rejects(next.releases.save({ ...old, revision: 2, ...d } as Release), code('DOCUMENT_REFUSED'));
  await no({ packet: { ...old.packet, worker: 'other' } });
  await no({ revision: 1 });
  await no({ token: 'x' });
  await no({ status: 'banana' });
  await no({ phase: 'finished' });
  await no({ code: 'free text of a provider' });
  await no({ status: 'done', phase: 'healthy' });
  await no({ fields: ['two\nlines'] });
  await no({ history: [...old.history, { ...old.history[0]!, note: 'x' }] });
  // Its last word and its history say the same.
  await no({ code: 'OTHER' });
  await next.releases.save({ ...old, revision: 2 });
});

test('a recorded step of a release cannot be erased or rewritten, and it is done only with its own receipt', async () => {
  const x = await openReleases(), { h, begin, step, finish, docsOf } = x, s = h.session(), first = await begin(s), docs = docsOf(h);
  const at = async (ref: string): Promise<Release> => (await docs.releases.get(ref))!, no = async (ref: string, d: (r: Release) => object): Promise<void> => { const r = await at(ref); await assert.rejects(docs.releases.save({ ...r, revision: r.revision + 1, ...d(r) } as Release), code('DOCUMENT_REFUSED')); };
  for (let i = 0; i < 20 && !(await at(first.ref)).steps.some((q) => q.entryRef !== null); i++) { await step(h, s, first.ref); await h.wait(MINUTE / 2); }
  const [one] = (await at(first.ref)).steps;
  await no(first.ref, () => ({ steps: [] }));
  await no(first.ref, () => ({ steps: [{ ...one, token: 'x' }] }));
  await no(first.ref, () => ({ steps: [{ ...one, grantRef: 'ref_another-approval-0001' }] }));
  await no(first.ref, () => ({ steps: [{ ...one, outcome: 'open', code: 'REOPENED' }] }));
  await no(first.ref, () => ({ phase: 'prepared' }));
  const done = await finish(h, s, first.ref);
  assert.deepEqual([done.status, done.receipt!.entries.length], ['done', done.steps.length]);
  // The same release in another journal, with the right receipt, and nobody saw its steps.
  const y = await openReleases(), r = await y.begin(y.h.session()), end = { phase: 'healthy', status: 'done', code: 'VERIFIED' } as const;
  assert.equal(r.ref, first.ref);
  await assert.rejects(y.docsOf(y.h).releases.save({ ...r, ...end, revision: 2, versionRef: done.versionRef, steps: done.steps, receipt: done.receipt, history: [...r.history, { ...end, at: r.since }] }), code('DOCUMENT_REFUSED'));
});

test('an expired release that is the newest of its service still lets an incident go on after old documents went', async () => {
  const x = await openRecoveries(), { w, h, start, baseline, docsOf } = x, s = h.session(), good = await baseline(h, s), docs = docsOf(h);
  await h.wait(0); w.clock.advance(70 * DAY);
  assert.equal((await docs.retire(w.clock.now() - 31 * DAY, { clock: w.clock, ledger: h.ledger })).dropped, 1, 'the case went, and the release stayed');
  const host = await x.restart(), { version, pkg } = w.upload({ n: 2 });
  w.lab.setTraffic([{ version_id: version, percentage: 100 }]); w.deploySite(pkg);
  w.upload({ n: 3 });
  const c = await start(host, host.session(), { purpose: 'promote', workerTarget: w.targets.worker, candidate: { api: commitOf(3), web: commitOf(3) }, knownGoodRef: good, incident: w.incident() });
  assert.deepEqual([c.status, c.code, c.packet.knownGoodRef], ['open', 'READY', good]);
});

test('a case is not verified by the receipt of another one, or before all its steps were seen', async () => {
  const x = await openRecoveries(), { w, h, start, baseline, docsOf } = x, s = h.session(), good = await baseline(h, s), docs = docsOf(h);
  w.upload({ n: 2 });
  const c = await start(h, s, { purpose: 'promote', workerTarget: w.targets.worker, candidate: { api: commitOf(2), web: commitOf(2) }, knownGoodRef: good }), old = (await docs.cases.get((await docs.knownGood.get(good))!.caseRef))!.receipt!;
  assert.ok(c.packet.steps.length > 0 && c.done === 0);
  /** Another receipt, with every name and digest made to fit this case. */
  const forged = (more: object, moreGood: object) => {
    const { ref: _r, digest: _d, ...k } = { ...old.knownGood, caseRef: c.ref, ...moreGood }, knownGood = { ...k, ref: refFor('good', k), digest: digestJson(k) }, { digest: _x, ...body } = { ...old, caseRef: c.ref, packetDigest: c.packetDigest, knownGood, ...more };
    return { ...body, digest: digestJson(body) };
  };
  const p = c.packet, fits = [{ purpose: p.purpose, scope: p.scope, identity: p.identities, rollback: p.rollback, entries: [] }, { commits: p.to, versionRef: p.versionRef }] as const, all = p.steps.length;
  for (const [done, receipt] of [[0, forged({}, {})], [0, forged(...fits)], [all, forged(...fits)]] as const) {
    await assert.rejects(docs.cases.save({ ...c, revision: 2, done, passed: done, status: 'verified', code: 'HEALTHY', receipt } as RecoveryCase), code('DOCUMENT_REFUSED'));
  }
  // Nor in two saves: a step that nobody sent is not done.
  await assert.rejects(docs.cases.save({ ...c, revision: 2, done: all, passed: all }), code('DOCUMENT_REFUSED'));
  await assert.rejects(docs.cases.save({ ...c, revision: 2, done: 1, passed: 1 }), code('DOCUMENT_REFUSED'));
  assert.equal((await docs.cases.get(c.ref))!.status, 'open');
});

test('a known release without its case is taken only from the part of a journal that was thinned out', async () => {
  const x = await openRecoveries(), good = await x.baseline(x.h, x.h.session()), docs = x.docsOf(x.h), known = (await docs.knownGood.get(good))!, line = async (store: JournalStore): Promise<void> => {
    const found = (await store.load())!, last = JSON.parse(found.lines.at(-1) ?? 'null') as { seq: number; digest: string } | null, body = { seq: last ? last.seq + 1 : 0, previous: last?.digest ?? found.header.start.previous, kind: 'known-good', doc: known };
    await store.append(canonicalJson({ ...body, digest: digestJson(body) }), body.previous);
  };
  const forged = new MemoryJournal();
  await ReleaseDocuments.open({ store: forged, ...where });
  await line(forged);
  await assert.rejects(ReleaseDocuments.open({ store: forged, ...where }), code('JOURNAL_DAMAGED'));
  // Here the case went because it was old, and the journal says so.
  x.w.clock.advance(70 * DAY);
  await docs.retire(x.w.clock.now() - 31 * DAY, { clock: x.w.clock, ledger: x.h.ledger });
  const next = await ReleaseDocuments.open({ store: x.documents, ...where });
  assert.deepEqual([await next.cases.get(known.caseRef), (await next.knownGood.get(good))!.ref], [null, good]);
  const { head } = next;
  await next.knownGood.put(known);
  assert.deepEqual(next.head, head, 'it is there already');
  // After that line nothing was thinned out, so the same words are refused again.
  await line(x.documents);
  await assert.rejects(ReleaseDocuments.open({ store: x.documents, ...where }), code('JOURNAL_DAMAGED'));
});
