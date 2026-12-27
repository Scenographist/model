import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { main } from '../../../src/cli/main.ts';
import { FileJournal, type FileOps, fileOps, firstLink, JOURNAL_SCHEMA } from '../../../src/cloudflare/identity/audit/journal.ts';
import { ManualClock } from '../../../src/core/clock.ts';
import { digestJson } from '../../../src/core/digest.ts';
import { canonicalJson } from '../../../src/core/json-schema.ts';
import { readRequest } from '../../../src/service/contract.ts';
import { ModelService, PATHS, SKEW_MS } from '../../../src/service/service.ts';
import { inspectReplay, Replay, REPLAY_NAME, scoped } from '../../../src/service/replay/replay.ts';
import { ANSWER, code, fresh, KEY, request, setup } from '../support.ts';

const answered = `{"answer":${ANSWER}}`;
const at = (t: TestContext): string => { const d = mkdtempSync(join(tmpdir(), 'replay-')); t.after(() => rmSync(d, { recursive: true, force: true })); return join(d, 'log'); };
const stored = (path: string, o: { ops?: FileOps; takeOver?: boolean; limit?: number; create?: boolean } = {}) => (clock: ManualClock): Promise<Replay> =>
  Replay.open({ store: new FileJournal(path, { ...(o.ops ? { ops: o.ops } : {}), takeOver: o.takeOver ?? true }), clock, create: o.create ?? true, ...(o.limit ? { limit: o.limit } : {}) });
const inspect = async (path: string) => { const j = new FileJournal(`${path}`, { takeOver: true }); try { return inspectReplay((await j.load())!); } finally { await j.close(); } };
const cancellation = (body: string): string => JSON.stringify({ contract: 'scenographist.model-service/v1', kind: 'cancellation', cancellationId: readRequest(body).cancellationId, accountId: 'user-1' });
const health = async (s: { service: ModelService }): Promise<number> => (await s.service.handle({ method: 'GET', path: PATHS.health, headers: {}, body: '' })).status;

/** Fails at one call, in one of the ways a machine can. After that the process does nothing more. */
class Failing implements FileOps {
  n = 0; at = 0; synced = 0; dead = false;
  mode: 'before' | 'after' | 'partial' | 'power' = 'before';
  readonly path: string;
  constructor(path: string) { this.path = path; }
  #step(run: () => void, partial: () => void): void {
    if (this.dead) throw new Error('the process has ended');
    if (++this.n !== this.at) return run();
    this.dead = true;
    if (this.mode === 'after' || this.mode === 'power') run();
    if (this.mode === 'partial') partial();
    // What was not synced is lost.
    if (this.mode === 'power' && existsSync(this.path) && statSync(this.path).size > this.synced) truncateSync(this.path, this.synced);
    throw new Error('synthetic crash');
  }
  write(fd: number, data: Buffer): void { this.#step(() => fileOps.write(fd, data), () => fileOps.write(fd, data.subarray(0, data.length >> 1))); }
  sync(fd: number): void { this.#step(() => { fileOps.sync(fd); if (existsSync(this.path)) this.synced = statSync(this.path).size; }, () => undefined); }
  rename(from: string, to: string): void { this.#step(() => { fileOps.rename(from, to); this.synced = statSync(to).size; }, () => undefined); }
}

describe('what the service remembers', () => {
  it('a failure at any system call never lets a request run twice', async (t) => {
    const path = at(t), dry = new Failing(`${path}-dry`), whole = await setup(() => answered, { replay: stored(dry.path, { ops: dry }) });
    await whole.ask(request());
    // A new file takes four calls. Three lines take two each: opened, claimed, settled.
    assert.equal(dry.n, 10);
    const seen: Record<string, number> = {};
    for (const mode of ['before', 'after', 'partial', 'power'] as const) for (let n = 1; n <= dry.n; n++) {
      const name = `${mode} ${n}`, ops = Object.assign(new Failing(`${path}-${mode}-${n}`), { mode, at: n });
      const first = await setup(() => answered, { replay: stored(ops.path, { ops }) }).catch((e: { code?: string }) => { assert.equal(e.code, 'STORE_DOWN', name); return null; });
      const out = await first?.send(request());
      if (first) assert.equal(await health(first), 503, name);
      const second = await setup(() => answered, { replay: stored(ops.path) }), again = await second.send(request());
      const asked = (first?.prompts.length ?? 0) + second.prompts.length;
      assert.ok(asked <= 1, `${name}: ${asked}`);
      const said = again.status === 200 ? 'completed' : code(again);
      // It answers only when nothing ran before. It never says that something ran which did not, or the other way round.
      assert.equal(said === 'completed', second.prompts.length === 1, name);
      if (said === 'ALREADY_COMPLETED') assert.equal(first!.prompts.length, 1, name);
      if (out?.status === 200) assert.equal(first!.prompts.length, 1, name); else if (out) assert.deepEqual([code(out), first!.prompts.length], ['STORE_DOWN', 0], name);
      seen[said] = (seen[said] ?? 0) + 1;
    }
    assert.deepEqual(Object.keys(seen).sort(), ['ALREADY_COMPLETED', 'OUTCOME_UNKNOWN', 'completed'], 'every end was reached');
  });

  it('a full disk stops new work, and the answer that was made is still given', async (t) => {
    let full = false;
    const path = at(t), ops: FileOps = { ...fileOps, write(fd, data) { if (full) throw Object.assign(new Error('no space'), { code: 'ENOSPC' }); fileOps.write(fd, data); } };
    const s = await setup(() => { full = true; return answered; }, { replay: stored(path, { ops }) });
    const body = request();
    assert.equal((await s.ask(body)).status, 'completed');
    assert.deepEqual([(await s.send(fresh())).status, code(await s.send(fresh())), await health(s)], [503, 'STORE_DOWN', 503]);
    full = false;
    assert.equal(code(await s.send(fresh())), 'STORE_DOWN', 'room alone is not enough: the file has to be read again');
    assert.equal(s.prompts.length, 1);
    const next = await setup(() => answered, { replay: stored(path) });
    assert.equal(code(await next.send(body)), 'OUTCOME_UNKNOWN');
    assert.equal((await next.ask(fresh())).status, 'completed');
  });

  it('a cancellation that cannot be written is not accepted, and stops the run all the same', async (t) => {
    let full = false;
    const ops: FileOps = { ...fileOps, write(fd, data) { if (full) throw new Error('no space'); fileOps.write(fd, data); } };
    const s = await setup(() => [{ hang: 'polite' }], { replay: stored(at(t), { ops }) }), body = request(), running = s.ask(body);
    while (s.gateway.state !== 'generating') await new Promise((r) => { setImmediate(r); });
    full = true;
    assert.equal(code(await s.send(cancellation(body), PATHS.cancel)), 'STORE_DOWN');
    assert.equal((await running).status, 'cancelled');
  });

  it('does not start on a file that was changed, cut in front, or is not there', async (t) => {
    const path = at(t), s = await setup(() => answered, { replay: stored(path) });
    await s.ask(request());
    await s.send(cancellation(fresh()), PATHS.cancel);
    const good = readFileSync(path, 'utf8'), lines = good.trimEnd().split('\n');
    assert.equal(lines.length, 5);
    const write = (l: readonly string[]): void => writeFileSync(path, l.map((x) => `${x}\n`).join(''));
    const refused = (want: string, o = {}): Promise<void> => assert.rejects(stored(path, o)(s.clock), { code: want });
    for (let i = 1; i < lines.length; i++) {
      write(lines.toSpliced(i, 1, lines[i]!.replace(/\d(?=[,}])/, (d) => String((Number(d) + 1) % 10))));
      await refused('STORE_DAMAGED');
      write(lines.toSpliced(i, 1, 'x')); await refused('STORE_DAMAGED');
      write(lines.toSpliced(i, 0, lines[i]!)); await refused('STORE_DAMAGED');
      if (i < lines.length - 1) { write(lines.toSpliced(i, 1)); await refused('STORE_DAMAGED'); }
    }
    write(['{}', ...lines.slice(1)]); await refused('STORE_DAMAGED');
    write([lines[0]!.replace('replay-v1', 'other'), ...lines.slice(1)]); await refused('STORE_FOREIGN');
    writeFileSync(path, ''); await refused('STORE_DAMAGED');
    rmSync(path); await refused('STORE_MISSING', { create: false });
    // The chain can be made anew by somebody who can write the file. Then the events still have to make sense.
    const [head, opened, claimed] = lines as [string, string, string];
    const link = JSON.parse(claimed) as Record<string, unknown>, twice = { ...link, seq: 2, previous: link['digest'] };
    delete (twice as Record<string, unknown>)['digest'];
    write([head, opened, claimed, canonicalJson({ ...twice, digest: digestJson(twice) })]); await refused('STORE_DAMAGED');
    writeFileSync(path, good);
    await (await stored(path, { create: false })(s.clock)).close();
  });

  it('has one owner: a second one waits, and one that was replaced runs nothing more', async (t) => {
    const path = at(t), first = await setup(() => answered, { replay: stored(path, { takeOver: false }) });
    await assert.rejects(async () => stored(path, { takeOver: false })(first.clock), { code: 'JOURNAL_LOCKED' });
    const second = await setup(() => answered, { replay: stored(path) }), body = request();
    assert.equal(code(await first.send(body)), 'STORE_DOWN');
    assert.equal((await second.ask(body)).status, 'completed');
    assert.deepEqual([first.prompts.length, second.prompts.length, await health(first), await health(second)], [0, 1, 503, 200]);
  });

  it('a caller that left may ask again, also after a restart, because the run is known to have stopped', async (t) => {
    const path = at(t), s = await setup(() => [{ hang: 'polite' }], { replay: stored(path) }), gone = new AbortController(), body = request(), first = s.ask(body, gone.signal);
    while (s.gateway.state !== 'generating') await new Promise((r) => { setImmediate(r); });
    gone.abort();
    assert.equal((await first).status, 'cancelled');
    const next = await setup(() => answered, { replay: stored(path) });
    assert.equal((await next.ask(body)).status, 'completed');
  });

  it('an answer that was ready when the caller left is not made again', async (t) => {
    const gone = new AbortController(), ops: FileOps = { ...fileOps, write(fd, data) { if (data.includes('"settled"')) gone.abort(); fileOps.write(fd, data); } };
    const s = await setup(() => answered, { replay: stored(at(t), { ops }) }), body = request();
    assert.equal((await s.ask(body, gone.signal)).status, 'completed');
    assert.equal((await s.ask(body)).status, 'completed');
    assert.equal(s.prompts.length, 1);
  });

  it('two requests at once: the second is refused while the claim of the first is written', async (t) => {
    const s = await setup(() => answered, { replay: stored(at(t)) }), [a, b] = await Promise.all([s.send(request()), s.send(fresh())]);
    assert.equal(a.status, 200);
    assert.deepEqual([b.status, code(b)], [503, 'BUSY']);
    assert.equal(s.prompts.length, 1);
  });

  it('a cancellation that comes while the claim is written still stops it', async (t) => {
    const s = await setup(() => answered, { replay: stored(at(t)) }), body = request(), first = s.ask(body), cancelled = s.send(cancellation(body), PATHS.cancel);
    assert.deepEqual([(await first).status, (await cancelled).status, s.prompts.length], ['cancelled', 200, 0]);
  });

  it('events that cannot follow each other are damage, also in a whole chain', async (t) => {
    const path = at(t), clock = new ManualClock(), a = scoped('a', '1'), b = scoped('a', '2'), T = clock.now(), nonce = { key: a, until: T + 9 }, claimed = { event: 'claimed', at: T, nonce: null, key: a, cancelKey: b, requestSha256: a, until: T + 9 }, settled = { event: 'settled', at: T, key: a, state: 'completed' }, opened = { event: 'opened', at: T };
    const forge = (events: readonly object[], change: (line: Record<string, unknown>, i: number) => object = (l) => l, text = canonicalJson): void => {
      const { project, environment } = REPLAY_NAME;
      let previous = firstLink(project, environment);
      const lines = events.map((e, i) => { const { digest: _, ...line } = change({ ...e, seq: i, previous }, i) as Record<string, unknown>, digest = digestJson(line); previous = digest; return text({ ...line, digest }); });
      writeFileSync(path, `${[canonicalJson({ schema: JOURNAL_SCHEMA, project, environment, retired: 0, start: { seq: 0, previous: firstLink(project, environment) } }), ...lines].join('\n')}\n`);
    };
    const open = async (): Promise<string> => { try { await (await stored(path)(clock)).close(); return 'opened'; } catch (e) { return (e as { code: string }).code; } };
    for (const events of [[opened, claimed, settled], [{ event: 'nonce', at: T, nonce }], [claimed, { ...claimed, at: T + 9 }]]) { forge(events); assert.equal(await open(), 'opened'); }
    for (const events of [
      [claimed, claimed], [claimed, settled, settled], [claimed, { ...settled, key: b }], [settled], [claimed, opened, settled], [{ ...claimed, cancelKey: a }], [claimed, { ...claimed, key: b, cancelKey: scoped('a', '3') }],
      [{ event: 'nonce', at: T, nonce }, { event: 'cancelled', at: T, nonce, key: b, until: T }], [opened, { ...opened, at: T - 1 }], [{ event: 'other', at: T }], [{ ...opened, more: 1 }],
    ]) { forge(events); assert.equal(await open(), 'STORE_DAMAGED', JSON.stringify(events)); }
    forge([opened, opened], (l, i) => (i ? { ...l, seq: 7 } : l)); assert.equal(await open(), 'STORE_DAMAGED', 'another number');
    forge([opened, opened], (l, i) => (i ? { ...l, previous: a } : l)); assert.equal(await open(), 'STORE_DAMAGED', 'another line before it');
    forge([opened], undefined, (l) => JSON.stringify(l, null, 1).replaceAll('\n', '')); assert.equal(await open(), 'STORE_DAMAGED', 'written differently');
  });

  it('many writes at once give a file that can be read again', async (t) => {
    const path = at(t), clock = new ManualClock(), replay = await stored(path, { limit: 100 })(clock);
    for (let round = 0; round < 40; round++) {
      await Promise.all(Array.from({ length: 100 }, (_, i) => replay.spend(replay.take('k', `${round} ${i}`) as { key: string; until: number })));
      clock.advance(3 * SKEW_MS);
    }
    await replay.close();
    const next = await stored(path)(clock);
    assert.equal(next.problem, null);
  });

  it('a request that still runs is not forgotten when its time is over', async (t) => {
    const clock = new ManualClock(), replay = await stored(at(t))(clock), nonce = replay.take('k', 'a') as { key: string; until: number }, key = scoped('a', '1');
    const { claim, written } = replay.claim(nonce, { key, cancelKey: scoped('a', '2'), requestSha256: key, until: clock.now() + 1 });
    await written;
    clock.advance(1000);
    await replay.spend(replay.take('k', 'b') as { key: string; until: number });
    assert.equal(replay.find(key), claim);
    await replay.settle(claim, 'failed');
    replay.take('k', 'c');
    assert.equal(replay.find(key), undefined);
  });

  it('a refused message uses its nonce up for the next process as well', async (t) => {
    const path = at(t), s = await setup(() => answered, { replay: stored(path) }), body = fresh([{ path: '/model/id', value: 'another' }]), h = s.headers(body);
    assert.equal((await s.send(body, PATHS.request, h)).status, 200);
    const bad = s.headers('{');
    assert.equal(code(await s.send('{', PATHS.request, bad)), 'MALFORMED_JSON');
    const next = await setup(() => answered, { replay: stored(path) });
    assert.equal(code(await next.send(body, PATHS.request, h)), 'REPLAYED');
    assert.equal(code(await next.send('{', PATHS.request, bad)), 'REPLAYED');
  });

  it('a stranger writes nothing', async (t) => {
    const path = at(t), s = await setup(() => answered, { replay: stored(path) }), before = statSync(path).size;
    for (let i = 0; i < 20; i++) assert.equal((await s.send(request(), PATHS.request, s.headers(request(), PATHS.request, {}, Buffer.alloc(32, 9)))).status, 401);
    assert.equal(statSync(path).size, before);
  });

  it('stays small, and forgets only what has expired', async (t) => {
    const path = at(t), clock = new ManualClock(readRequest(request()).issuedAtMs), replay = await stored(path)(clock), keep = scoped('a', 'kept'), day = clock.now() + 86_400_000;
    for (const state of ['completed', null] as const) {
      const { claim, written } = replay.claim(replay.take('k', `${state}`) as { key: string; until: number }, { key: scoped('long', `${state}`), cancelKey: scoped('long', `${state} c`), requestSha256: keep, until: day });
      await written;
      if (state) await replay.settle(claim, state);
    }
    await replay.cancel(replay.take('k', 'first') as { key: string; until: number }, keep, 3_600_000);
    let largest = 0;
    for (let i = 0; i < 6000; i++) {
      const nonce = replay.take('k', `n${i}`);
      assert.ok(typeof nonce === 'object');
      if (i % 3) await replay.spend(nonce);
      else { const { claim, written } = replay.claim(nonce, { key: scoped('a', `r${i}`), cancelKey: scoped('a', `c${i}`), requestSha256: digestJson(i), until: clock.now() + 20_000 }); await written; await replay.settle(claim, 'completed'); }
      clock.advance(1000);
      largest = Math.max(largest, statSync(path).size);
    }
    assert.ok(largest < 2 ** 20, `${largest} bytes`);
    assert.equal(replay.take('k', 'n5999'), 'REPLAYED');
    await replay.close();
    const next = await stored(path)(clock);
    assert.deepEqual([next.take('k', 'n5999'), next.isCancelled(keep), next.find(scoped('a', 'r5997'))?.state, next.find(scoped('a', 'r0'))], ['REPLAYED', false, 'completed', undefined]);
    assert.deepEqual([next.find(scoped('long', 'completed'))?.state, next.find(scoped('long', 'null'))?.state], ['completed', 'unknown'], 'also through many shorter files');
    // An older copy of the file does not go on from here.
    copyFileSync(path, `${path}.old`);
    await next.spend(next.take('k', 'later') as { key: string; until: number });
    copyFileSync(`${path}.old`, path);
    await assert.rejects(next.spend(next.take('k', 'latest') as { key: string; until: number }), { code: 'STORE_DOWN' });
  });

  it('a store of its own limit is full at its limit, and says so', async (t) => {
    const s = await setup(() => answered, { replay: stored(at(t), { limit: 3 }) });
    await s.ask(request());
    assert.equal(code(await s.send(fresh())), 'BUSY');
    assert.equal(s.prompts.length, 1);
  });

  it('a clock that went back is reported, and small steps are not', async (t) => {
    const path = at(t), s = await setup(() => answered, { replay: stored(path) });
    s.clock.advance(3_600_000);
    await s.send(cancellation(fresh()), PATHS.cancel);
    const start = readRequest(request()).issuedAtMs;
    assert.equal(await health(await setup(() => answered, { now: start, replay: stored(path) })), 503);
    assert.equal(await health(await setup(() => answered, { now: start + 3_600_000 - SKEW_MS, replay: stored(path) })), 200);
  });

  it('only a fixture may run without a store', async () => {
    const s = await setup(() => answered), gateway = Object.create(s.gateway, { profile: { value: { ...s.gateway.profile, format: 'gguf' } } }) as typeof s.gateway, keys = new Map([['k1', KEY]]);
    assert.throws(() => new ModelService({ gateway, clock: s.clock, keys }), { code: 'STORE_REQUIRED' });
    assert.throws(() => new ModelService({ gateway, clock: s.clock, keys, replay: Replay.memory(s.clock) }), { code: 'STORE_REQUIRED' });
  });

  it('tells a person which requests to ask the product about', async (t) => {
    const path = at(t), s = await setup(() => answered, { replay: stored(path) }), body = request(), r = readRequest(body);
    await s.ask(body);
    const other = fresh([{ path: '/requestId', value: randomUUID() }]), o = readRequest(other), clock = s.clock, replay = await stored(path)(clock);
    await replay.claim(replay.take('k1', randomUUID()) as { key: string; until: number }, { key: scoped('user-1', o.requestId), cancelKey: scoped('user-1', o.cancellationId), requestSha256: s.sha256(other), until: o.expiresAtMs }).written;
    const report = await inspect(path);
    assert.deepEqual([report.states, report.unresolved], [{ pending: 1, completed: 1, failed: 0, cancelled: 0, unknown: 0 }, [{ key: scoped('user-1', o.requestId), requestSha256: s.sha256(other), until: o.expiresAtMs }]]);
    assert.ok(!JSON.stringify(report).includes(r.requestId));
    const printed: string[] = [], bytes = readFileSync(path);
    assert.equal(await main(['service-replay', '--offline', '--file', path], { print: (x) => { printed.push(x); } }), 0);
    assert.deepEqual((JSON.parse(printed[0]!) as { data: unknown }).data, report);
    for (const args of [['--file', path], ['--offline'], ['--offline', '--file', `${path}.none`], ['--offline', '--file', join(path, '..')], ['--offline', '--file', fileURLToPath(import.meta.url)]]) assert.equal(await main(['service-replay', ...args], { print: () => undefined }), 2, args.join(' '));
    assert.deepEqual(readFileSync(path), bytes, 'looking changes nothing');
    await stored(path)(clock);
    assert.deepEqual((await inspect(path)).states, { pending: 0, completed: 1, failed: 0, cancelled: 0, unknown: 1 });
  });
});
