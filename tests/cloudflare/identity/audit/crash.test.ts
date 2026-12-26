import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ManualClock } from '../../../../src/core/clock.ts';
import { sha256 } from '../../../../src/core/digest.ts';
import { Refusal } from '../../../../src/core/refusal.ts';
import { FileJournal, fileOps, type FileOps, Ledger, MIN_RETENTION_MS } from '../../../../src/cloudflare/identity/audit/index.ts';
import { SyntheticAudit, syntheticReservation } from '../../../../src/cloudflare/identity/audit/synthetic.ts';
import { seededIds } from '../../../../src/cloudflare/identity/profile/synthetic.ts';

const folder = (t: TestContext): string => { const d = mkdtempSync(join(tmpdir(), 'audit-')); t.after(() => rmSync(d, { recursive: true, force: true })); return d; };
const code = (expected: string) => (e: unknown): boolean => { assert.ok(e instanceof Refusal, String(e)); assert.equal(e.code, expected); return true; };
const openAt = (path: string, seed = 'x', options: ConstructorParameters<typeof FileJournal>[1] = {}, clock = new ManualClock()): Promise<Ledger> =>
  Ledger.open({ store: new FileJournal(path, options), project: 'alpha-stage', environment: 'production', clock, elapsed: () => clock.now(), ids: seededIds(seed) });

/** Counts system calls and fails at one of them, in one of the ways a machine can. */
class Failing implements FileOps {
  n = 0;
  at = 0;
  /** `before`: the call does nothing. `after`: it works and reports an error. `partial`: half the bytes arrive. `power`: what was not synced is lost. */
  mode: 'before' | 'after' | 'partial' | 'power' = 'before';
  readonly path: string;
  synced = 0;
  dead = false;
  constructor(path: string) { this.path = path; }
  #step(run: () => void, partial: () => void): void {
    // A dead process does nothing more.
    if (this.dead) throw new Error('the process has ended');
    if (++this.n !== this.at) { run(); return; }
    this.dead = true;
    if (this.mode === 'after' || this.mode === 'power') run();
    if (this.mode === 'partial') partial();
    if (this.mode === 'power' && existsSync(this.path) && statSync(this.path).size > this.synced) truncateSync(this.path, this.synced);
    throw new Error('synthetic crash');
  }
  write(fd: number, data: Buffer): void { this.#step(() => fileOps.write(fd, data), () => fileOps.write(fd, data.subarray(0, data.length >> 1))); }
  sync(fd: number): void { this.#step(() => { fileOps.sync(fd); if (existsSync(this.path)) this.synced = statSync(this.path).size; }, () => undefined); }
  rename(from: string, to: string): void { this.#step(() => { fileOps.rename(from, to); this.synced = statSync(to).size; }, () => undefined); }
}

test('a crash at any system call sends nothing without a durable intent, and never twice', async (t) => {
  const dir = folder(t);
  // First without a crash, to learn how many calls there are.
  const dry = new Failing(join(dir, 'dry'));
  const a0 = await SyntheticAudit.open({ store: new FileJournal(dry.path, { ops: dry }) });
  await a0.write().run();
  const total = dry.n;
  // Creating the file takes four calls, and each of the four lines takes two.
  assert.equal(total, 12);
  let sent = 0;
  let unknown = 0;
  for (const mode of ['before', 'after', 'partial', 'power'] as const) for (let at = 1; at <= total; at++) {
    const name = `${mode} ${at}`;
    const ops = new Failing(join(dir, name.replace(' ', '-')));
    Object.assign(ops, { mode, at });
    const store = new FileJournal(ops.path, { ops });
    let a: SyntheticAudit | null = null;
    try { a = await SyntheticAudit.open({ store }); } catch (e) { code('AUDIT_UNAVAILABLE')(e); }
    const before = a && (await a.write('api', { requestId: 'r' }).run());
    if (a) assert.equal(before!.status, a.p.effects ? 'unknown' : 'unavailable', name);

    const next = new FileJournal(ops.path, { takeOver: true });
    const b = await SyntheticAudit.open({ store: next, ...(a ? { after: a } : {}) });
    const effects = a?.p.effects ?? 0;
    sent += effects;
    const left = b.ledger.unresolved();
    // Whatever was sent is known: finished, or waiting for a readback.
    const finished = b.ledger.records.some((r) => r.event === 'succeeded');
    assert.ok(effects === 0 || finished || left.length === 1, name);
    unknown += left.length;
    b.p.t.clock.advance(60_000);
    const s = b.p.session();
    for (const e of left) assert.equal(await b.audited.reconcile(s, e.auditId), effects ? 'applied' : 'not-applied', name);
    // The same request again: it runs only if it had certainly not run.
    b.p.state.set('api', sha256('alpha api before'));
    // Nobody can know that an unanswered write is not still on its way.
    if (left.length && !effects) {
      assert.equal((await b.write('api', { requestId: 'r', session: s }).run()).code, 'TARGET_QUIET', name);
      b.p.t.clock.advance(14 * 60_000);
    }
    const again = await b.write('api', { requestId: 'r', session: b.p.session() }).run();
    assert.equal(b.p.effects, 1, name);
    assert.ok(effects ? again.status === 'ok' && again.duplicateOf !== null : again.status === 'ok', `${name} ${again.code}`);
    await b.ledger.close();
    const c = await openAt(ops.path);
    assert.equal(c.halted, false);
    await c.close();
  }
  assert.ok(sent > 4 && unknown > 4, `${sent} sent, ${unknown} unknown`);
});

test('a crash while a lost write is being settled leaves it open or settled, and never settles it twice', async (t) => {
  const dir = folder(t);
  const seen = new Set<string>();
  // Settled by looking again, or by a person because the state is neither the old nor the new one.
  for (const by of ['look', 'person'] as const) for (const mode of ['before', 'after', 'partial', 'power'] as const) for (const at of [1, 2]) {
    const name = `${by} ${mode} ${at}`;
    const ops = new Failing(join(dir, name.replaceAll(' ', '-')));
    ops.mode = mode;
    const a = await SyntheticAudit.open({ store: new FileJournal(ops.path, { ops }) });
    const { s, run } = a.write('api', { requestId: 'r' });
    a.answer = 'lost-before';
    const { auditId, status } = await run();
    assert.equal(status, 'unknown', name);
    if (by === 'person') a.p.state.set('api', sha256('someone else was here'));
    a.p.t.clock.advance(60_000);
    const settle = (x: SyntheticAudit, session = s) => (by === 'look' ? x.audited.reconcile(session, auditId!) : x.audited.resolve(x.resolution(auditId!)));
    const lines = a.ledger.records.length;
    ops.at = ops.n + at;
    // A look that cannot write its line says that the outcome is still unknown. A person is told that it was not kept.
    if (by === 'look') assert.equal(await settle(a), null, name);
    else await assert.rejects(settle(a) as Promise<void>, code('AUDIT_UNAVAILABLE'), name);
    // It does not act on something that may not be on disk.
    assert.ok(a.ledger.halted, name);

    const b = await SyntheticAudit.open({ store: new FileJournal(ops.path, { takeOver: true }), after: a });
    const open = b.ledger.unresolved().map((e) => e.auditId);
    const kept = b.ledger.records.filter((r) => r.event === 'reconciled').length;
    assert.deepEqual([open, kept], kept ? [[], 1] : [[auditId], 0], name);
    assert.ok(b.ledger.records.length >= lines, name);
    seen.add(kept ? 'settled' : 'open');
    if (!kept) {
      assert.equal((await b.write('www').run()).code, 'RECONCILE_FIRST', name);
      b.p.t.clock.advance(60_000);
      await settle(b, b.p.session());
    }
    assert.equal(b.ledger.records.filter((r) => r.event === 'reconciled').length, 1, name);
    assert.deepEqual(b.ledger.unresolved(), [], name);
    assert.equal(b.p.effects, 0, name);
    await b.ledger.close();
  }
  assert.deepEqual([...seen].sort(), ['open', 'settled']);
});

test('a crash while retention swaps the file leaves the old journal or the new one', async (t) => {
  const dir = folder(t);
  const seen = new Set<number>();
  for (const mode of ['before', 'after', 'partial'] as const) for (let step = 1; step <= 4; step++) {
    const path = join(dir, `${mode}-${step}`);
    const ops = new Failing(path);
    const clock = new ManualClock();
    const ledger = await openAt(path, 'a', { ops }, clock);
    for (let n = 0; n < 3; n++) { const id = (await ledger.reserve(syntheticReservation(n)))!; await ledger.abandon(id, 'NOT_SENT'); }
    const { head } = ledger;
    clock.advance(MIN_RETENTION_MS + 1);
    Object.assign(ops, { mode, at: ops.n + step });
    await assert.rejects(ledger.retire(clock.now() - MIN_RETENTION_MS), code('AUDIT_UNAVAILABLE'));
    assert.equal(ledger.halted, true);
    const again = await Ledger.open({ store: new FileJournal(path, { takeOver: true }), project: 'alpha-stage', environment: 'production', clock, elapsed: () => clock.now(), ids: seededIds('b'), expect: head });
    // A finished swap added the record of the retirement.
    assert.equal(again.head.seq, head.seq + (again.retired ? 1 : 0));
    seen.add(again.records.length);
    await again.close();
  }
  assert.deepEqual([...seen].sort(), [1, 6]);
});

test('a killed process leaves a journal that accounts for everything it sent', async (t) => {
  const dir = folder(t);
  const child = fileURLToPath(new URL('crash.child.ts', import.meta.url));
  await Promise.all([0, 4, 9, 17, 28, 41].map(async (delay, i) => {
    const [journal, provider] = [join(dir, `${i}.journal`), join(dir, `${i}.provider`)];
    writeFileSync(provider, '');
    const p = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', child, journal, provider], { stdio: ['ignore', 'pipe', 'inherit'] });
    await new Promise((r) => p.stdout.once('data', r));
    await new Promise((r) => setTimeout(r, delay));
    const ended = new Promise((r) => p.once('exit', r));
    p.kill('SIGKILL');
    await ended;
    const sent = readFileSync(provider, 'utf8').split('\n').filter(Boolean).map((n) => `worker-${n}`);
    assert.throws(() => new FileJournal(journal), code('JOURNAL_LOCKED'));
    const ledger = await openAt(journal, 'after', { takeOver: true });
    const status = new Map(ledger.records.map((r) => [r.targetAlias, r.event]));
    for (const alias of sent) assert.ok(['succeeded', 'unknown'].includes(status.get(alias) ?? 'missing'), `${alias} was sent and is ${status.get(alias)}`);
    for (const [alias, event] of status) if (event === 'succeeded') assert.ok(sent.includes(alias!), `${alias} counts as done and was not sent`);
    assert.ok(ledger.unresolved().length <= 1);
    await ledger.close();
  }));
});

test('an unfinished last line is dropped and said to be dropped', async (t) => {
  const path = join(folder(t), 'journal');
  const one = await openAt(path);
  const id = (await one.reserve(syntheticReservation(1)))!;
  await one.start(id);
  await one.close();
  const whole = readFileSync(path);
  appendFileSync(path, whole.subarray(whole.length - 300, whole.length - 1));
  const two = await openAt(path, 'y');
  assert.deepEqual(two.records.map((r) => `${r.event}:${r.reason}`), ['reserved:null', 'started:null', 'recovered:TORN_TAIL', 'unknown:RESTART']);
  await two.close();
});

test('one process holds the journal, the file is private, and a foreign writer is noticed', async (t) => {
  const dir = folder(t);
  const path = join(dir, 'private', 'journal');
  const ledger = await openAt(path);
  assert.throws(() => new FileJournal(path), code('JOURNAL_LOCKED'));
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.equal(statSync(join(dir, 'private')).mode & 0o777, 0o700);
  appendFileSync(path, 'x\n');
  await assert.rejects(ledger.reserve(syntheticReservation(1)), code('AUDIT_UNAVAILABLE'));
  assert.equal(ledger.halted, true);
  await assert.rejects(openAt(path, 'z', { takeOver: true }), code('JOURNAL_DAMAGED'));

  const real = join(dir, 'real');
  const link = join(dir, 'link');
  await (await openAt(real)).close();
  symlinkSync(real, link);
  await assert.rejects(openAt(link), code('AUDIT_UNAVAILABLE'));
  for (const [name, bytes] of [['empty', ''], ['no-header', '{}\n'], ['not-text', Buffer.from([0x7b, 0xff, 0x7d, 0x0a])], ['not-json', 'x\n']] as const) {
    const p = join(dir, name);
    writeFileSync(p, bytes);
    await assert.rejects(openAt(p), code('JOURNAL_DAMAGED'), name);
  }
  assert.equal(existsSync(`${join(dir, 'real')}.lock`), false);
});

test('the old holder of a journal does nothing after another process took over', async (t) => {
  const dir = folder(t);
  const cases: [string, (old: Ledger, clock: ManualClock) => Promise<unknown>][] = [
    ['reserve', (old) => old.reserve(syntheticReservation(7))],
    ['retire', (old, clock) => { clock.advance(MIN_RETENTION_MS + 1); return old.retire(clock.now() - MIN_RETENTION_MS); }],
  ];
  for (const [name, act] of cases) for (const swapped of [false, true]) {
    const path = join(dir, `${name}-${swapped}`);
    const clock = new ManualClock();
    const old = await openAt(path, 'a', {}, clock);
    const id = (await old.reserve(syntheticReservation(1)))!;
    await old.abandon(id, 'NOT_SENT');
    const now = await openAt(path, 'b', { takeOver: true }, clock);
    if (swapped) { clock.advance(MIN_RETENTION_MS + 1); await now.retire(clock.now() - MIN_RETENTION_MS); }
    assert.ok(await now.reserve(syntheticReservation(7)));
    const bytes = readFileSync(path);
    await assert.rejects(act(old, clock), code('AUDIT_UNAVAILABLE'), name);
    // A stopped ledger can be closed, and leaves the lock of the new holder alone.
    await old.close();
    assert.deepEqual(readFileSync(path), bytes);
    assert.throws(() => new FileJournal(path), code('JOURNAL_LOCKED'));
    assert.ok(await now.reserve(syntheticReservation(8)));
    await now.close();
    await (await openAt(path, 'c', {}, clock)).close();
  }
});

test('two ledgers on one file object, or another file in its place, are noticed', async (t) => {
  const path = join(folder(t), 'journal');
  const store = new FileJournal(path);
  const open = (seed: string): Promise<Ledger> => Ledger.open({ store, project: 'alpha-stage', environment: 'production', clock: new ManualClock(), elapsed: () => 0, ids: seededIds(seed) });
  const [one, two] = [await open('a'), await open('b')];
  assert.ok(await one.reserve(syntheticReservation(1)));
  await assert.rejects(two.reserve(syntheticReservation(1)), code('AUDIT_UNAVAILABLE'));
  assert.ok(await one.reserve(syntheticReservation(2)));
  // The same bytes in another file: what is written to the open one would be lost.
  writeFileSync(`${path}.copy`, readFileSync(path));
  renameSync(`${path}.copy`, path);
  await assert.rejects(one.reserve(syntheticReservation(3)), code('AUDIT_UNAVAILABLE'));
  await one.close();
});

test('a takeover in the middle of a write is noticed before the write counts', async (t) => {
  const path = join(folder(t), 'journal');
  let during: (() => void) | null = null;
  const ops: FileOps = { ...fileOps, write(fd, data) { fileOps.write(fd, data); during?.(); } };
  const old = await openAt(path, 'a', { ops });
  during = () => { during = null; new FileJournal(path, { takeOver: true }); };
  await assert.rejects(old.reserve(syntheticReservation(1)), code('AUDIT_UNAVAILABLE'));
  assert.equal(old.halted, true);
});

test('a refused open changes nothing, and private modes are restored', async (t) => {
  const path = join(folder(t), 'journal');
  const one = await openAt(path);
  await one.reserve(syntheticReservation(1));
  await one.close();
  appendFileSync(path, '{"half');
  const bytes = readFileSync(path);
  const store = new FileJournal(path);
  await assert.rejects(Ledger.open({ store, project: 'beta-stage', environment: 'production', clock: new ManualClock(), elapsed: () => 0, ids: seededIds('f') }), code('JOURNAL_FOREIGN'));
  await store.close();
  assert.deepEqual(readFileSync(path), bytes);
  chmodSync(path, 0o644);
  writeFileSync(`${path}.next`, 'left behind', { mode: 0o644 });
  const clock = new ManualClock();
  const two = await openAt(path, 'g', {}, clock);
  assert.equal(statSync(path).mode & 0o777, 0o600);
  clock.advance(MIN_RETENTION_MS + 1);
  assert.ok(await two.retire(clock.now() - MIN_RETENTION_MS) > 0);
  assert.equal(statSync(path).mode & 0o777, 0o600);
  await two.close();
});

test('a thousand durable decisions', async (t) => {
  const ledger = await openAt(join(folder(t), 'journal'));
  const from = performance.now();
  for (let i = 0; i < 1_000; i++) await ledger.recordDecision({ decision: 'deny', reason: 'ROLE', facts: { actor: 'agent:synthetic-builder', operation: 'test.read/settings', policyRevision: 'policy-1' } });
  const ms = performance.now() - from;
  console.log(`1000 durable records in ${Math.round(ms)} ms`);
  assert.ok(ms < 60_000);
  await ledger.close();
});
