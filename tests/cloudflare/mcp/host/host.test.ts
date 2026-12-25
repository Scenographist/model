import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ManualClock } from '../../../../src/core/clock.ts';
import { FileJournal, MemoryJournal } from '../../../../src/cloudflare/identity/audit/index.ts';
import { FixtureTelemetry, HANDLES, NOW, REFS, STORY, WINDOW } from '../../../../src/cloudflare/signals/incident-evidence/fixtures.ts';
import { LogQuery } from '../../../../src/cloudflare/signals/incident-evidence/logs.ts';
import { incidentBroker } from '../../../../src/cloudflare/signals/incident-evidence/tools.ts';
import { DAY, FACTS, FixtureUsage, hour, HOURLY, METERS, OWNER, PERIOD } from '../../../../src/cloudflare/signals/usage/fixtures.ts';
import { usageBroker, UsageInspector } from '../../../../src/cloudflare/signals/usage/inspect.ts';
import { leaks } from '../../../../src/cloudflare/verification/simulator/index.ts';
import { deploy, newSim } from '../../architecture/broker-release/support.ts';
import { fragment as transportFragment } from '../../architecture/transport/support.ts';
import { type Answer, flush, hostWorld, job, requestId, state } from './support.ts';

type World = Awaited<ReturnType<typeof hostWorld>>;

test('a session is offered what the engine allows its role, and nothing that is disabled', async () => {
  const w = await hostWorld(), names = (role: 'operator' | 'observer') => w.connect(w.p.session(role)).gateway.discover().map((t) => t.op.name);
  assert.deepEqual(names('observer'), ['health.inspect', 'job.get', 'test.read']);
  assert.deepEqual(names('operator'), ['health.inspect', 'job.cancel', 'job.get', 'preview.release', 'test.read', 'test.write']);
  const sensitive = w.connect(w.p.session('operator', { entitlements: ['sensitive-read'] })).gateway.discover().map((t) => t.op.name);
  assert.ok(sensitive.includes('usage.inspect') && !sensitive.includes('logs.query'));
  w.p.stop = true;
  assert.deepEqual(names('operator'), [], 'an emergency stop hides everything but local tools, and there are none');
});

test('a read is decided and recorded by the server and again by the broker', async () => {
  const w = await hostWorld(), c = w.connect(w.p.session()), r = await c.call('test.read', { view: 'settings', target: c.target('api') });
  assert.equal(r.status, 'ok', JSON.stringify(r));
  assert.deepEqual(w.ledger.records.map((x) => [x.event, x.decision, x.operation, x.actor]), [['decided', 'read'], ['decided', 'read'], ['succeeded', 'read'], ['succeeded', 'read']].map((x) => [...x, 'test.read/settings', 'agent:synthetic-builder']));
  const [server, broker] = w.ledger.records;
  assert.equal(r.auditId, server!.auditId);
  assert.deepEqual(r.evidenceRefs, [broker!.auditId, 'ref_adapter-record-0000'], 'the records behind it are evidence');
  assert.deepEqual(w.reads, ['test.read']);
});

test('what policy refuses reaches no adapter, and the ledger says why', async () => {
  const w = await hostWorld(), c = w.connect(w.p.session()), other = w.connect(w.p.session('operator', { subject: 'agent:someone-else' })), api = c.target('api');
  const plan = w.p.planned(c.real, 'preview.release/traffic', 'api').planRef;
  const cases: [string, object, string, string[]][] = [
    ['test.read', { view: 'settings', target: other.target('api') }, 'TARGET_NOT_AVAILABLE', []],
    ['preview.release', { action: 'traffic', target: api, planRef: plan }, 'APPROVAL_REQUIRED', ['approval-required']],
    ['test.read', { view: 'settings', target: c.target('scenes') }, 'TARGET_KIND', []],
    ['usage.inspect', { kind: 'usage', target: c.project(), window: { from: '2026-01-01T00:00:00.000Z', to: '2026-01-02T00:00:00.000Z' } }, 'UNKNOWN_OPERATION', []],
    ['health.inspect', { target: c.project(), releaseRef: 'ref_nobody-gave-this-00', window: { from: '2026-01-01T00:00:00.000Z', to: '2026-01-01T01:00:00.000Z' } }, 'TARGET_NOT_AVAILABLE', []],
  ];
  for (const [tool, input, reason, warnings] of cases) {
    const r = await c.call(tool, input), last = w.ledger.records.at(-1)!;
    assert.deepEqual([r.status, r.warnings, last.reason, last.auditId], ['denied', warnings, reason, r.auditId], `${tool} ${JSON.stringify(r)}`);
  }
  w.p.stop = 'yes';
  assert.equal((await c.call('test.read', { view: 'settings', target: api })).status, 'denied');
  w.p.stop = false;
  w.p.t.authority.revokeSubject('agent:synthetic-builder');
  assert.equal((await c.call('test.read', { view: 'settings', target: api })).status, 'denied', 'the session ended');
  assert.deepEqual([w.reads, w.p.provider], [[], []]);
});

test('an approved change becomes a job that runs once, through the ledger', async () => {
  const w = await hostWorld(), c = w.connect(w.p.session()), input = w.approved(c), r = await c.call('preview.release', input);
  assert.deepEqual([r.status, state(r)], ['pending', 'queued'], JSON.stringify(r));
  assert.equal(w.effects, 0);
  w.setReader(w.p.session('observer', { subject: 'agent:readback' }));
  assert.equal(await w.runOne(), 'done');
  assert.ok(w.ledger.records.some((x) => x.event === 'succeeded' && x.planRefDigest === null && x.operation === 'preview.release/traffic'), 'the permission to carry it out was used');
  assert.equal(w.effects, 1);
  assert.deepEqual(w.ledger.records.filter((x) => x.planRefDigest !== null).map((x) => x.event), ['reserved', 'started', 'succeeded']);
  // The same agent in a new connection, with handles of its own.
  const again = w.connect(w.p.session());
  for (const target of [job(r), again.target('api')]) assert.deepEqual([await again.call('job.get', { target, jobRef: job(r) })].map((x) => [x.status, state(x)]), [['ok', 'done']]);
  const stranger = w.connect(w.p.session('operator', { subject: 'agent:someone-else' }));
  assert.equal((await stranger.call('job.get', { target: job(r), jobRef: job(r) })).status, 'denied');
  assert.deepEqual((await c.call('preview.release', input)).warnings, [], 'the approval is used up');
  assert.equal(w.effects, 1);
});

test('two sessions cannot change one resource at the same time', async () => {
  const w = await hostWorld(), a = w.connect(w.p.session()), b = w.connect(w.p.session('operator', { subject: 'agent:someone-else' }));
  assert.notEqual(a.target('api'), b.target('api'));
  assert.equal((await a.call('preview.release', w.approved(a))).status, 'pending');
  assert.deepEqual((await b.call('preview.release', w.approved(b))).warnings, ['target-busy']);
});

test('what is no longer allowed when its turn comes is not sent', async () => {
  for (const change of [(w: World) => { w.p.stop = true; }, (w: World) => w.p.t.authority.revokeSubject('agent:synthetic-builder'), (w: World) => { w.clock.advance(3_600_000); }]) {
    const w = await hostWorld(), c = w.connect(w.p.session());
    assert.equal((await c.call('preview.release', w.approved(c))).status, 'pending');
    change(w);
    const left = await w.runOne();
    assert.ok(left === null || left === 'cancelled-before-send', String(left));
    assert.equal(w.effects, 0);
  }
});

/** Looks again at a job whose outcome nobody knew. */
const look = async (w: World, ref: string) => w.drive(w.manager.work(w.manager.reconcileUnknown(ref)!));

test('the ledger settles a lost answer, and nothing is sent twice', async () => {
  const run = async (answer: Answer) => {
    const w = await hostWorld(), c = w.connect(w.p.session()), r = await c.call('preview.release', w.approved(c));
    w.setReader(w.p.session('observer', { subject: 'agent:readback' })); w.setAnswer(answer);
    const end = await w.runOne(), seen = await c.call('job.get', { target: job(r), jobRef: job(r) });
    return { w, c, end, ref: job(r), warnings: seen.warnings };
  };
  const after = await run('lost-after'), refused = await run('refused'), before = await run('lost-before');
  assert.deepEqual([after.end, after.warnings, after.w.effects], ['done', ['job-done', 'change-observed'], 1]);
  assert.deepEqual([refused.end, refused.warnings, refused.w.effects], ['failed', ['job-failed', 'provider-refused'], 0]);
  // The old state proves nothing while the change may still land. Then it does.
  assert.deepEqual([before.end, before.w.effects], ['unknown', 0]);
  before.w.clock.advance(10 * 60_000);
  assert.equal(await look(before.w, before.ref), 'unknown');
  before.w.clock.advance(5 * 60_000);
  assert.equal(await look(before.w, before.ref), 'failed');
  assert.deepEqual((await before.c.call('job.get', { target: before.ref, jobRef: before.ref })).warnings, ['job-failed', 'change-did-not-happen']);
  assert.ok(before.w.events().includes('unknown:NO_ANSWER') && before.w.events().includes('reconciled'));
  // One that lands late is found, and was never called a failure.
  const late = await run('lost-before'), e = late.w.ledger.unresolved()[0]!;
  assert.equal(late.end, 'unknown');
  late.w.p.state.set('api', e.facts.afterDigest!);
  assert.equal(await look(late.w, late.ref), 'done');
  // Its target takes no other change for a while, although this one is settled.
  late.w.setAnswer('ok');
  const again = async () => { const r = await late.c.call('preview.release', late.w.approved(late.c)); return [await late.w.runOne(), (await late.c.call('job.get', { target: job(r), jobRef: job(r) })).warnings, late.w.effects]; };
  assert.deepEqual(await again(), ['failed', ['job-failed', 'not-sent'], 0]);
  assert.ok(late.w.events().some((e) => e.endsWith(':TARGET_QUIET')));
  late.w.clock.advance(15 * 60_000);
  assert.deepEqual((await again()).slice(0, 1), ['done']);
});

test('after a crash the journals on disk say what may have been sent, and it is only looked up', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jobs-'));
  try {
    const open = (takeOver = false) => ({ audit: new FileJournal(join(dir, 'audit.jsonl'), { takeOver }), queue: new FileJournal(join(dir, 'jobs.jsonl'), { takeOver }) });
    const w = await hostWorld(open()), c = w.connect(w.p.session()), sent = await c.call('preview.release', w.approved(c)), waiting = await c.call('preview.release', w.approved(c, 'web'));
    assert.deepEqual([sent.status, waiting.status], ['pending', 'pending']);
    w.setAnswer('crash-after');
    void w.manager.work((await w.manager.lease())!);
    for (let i = 0; i < 50; i++) await flush();
    assert.equal(w.effects, 1);
    w.manager.close();

    const x = await hostWorld({ after: w, ...open(true) }), back = x.connect(x.p.session());
    x.setReader(x.p.session('observer', { subject: 'agent:readback' }));
    assert.equal(await x.runOne(), 'done');
    assert.equal(await x.runOne(), null);
    const [a, b] = [await back.call('job.get', { target: job(sent), jobRef: job(sent) }), await back.call('job.get', { target: job(waiting), jobRef: job(waiting) })];
    assert.deepEqual([state(a), state(b), b.warnings], ['done', 'cancelled', ['job-cancelled-before-send', 'restarted']]);
    assert.equal(x.effects, 1, 'nothing was sent again');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a sensitive read needs a person each time the grant ends, and answers with the real usage adapter', async () => {
  const w = await hostWorld(), c = w.connect(w.p.session('operator', { entitlements: ['sensitive-read'] })), target = c.project(), hours = { from: new Date(hour(10).from).toISOString(), to: new Date(hour(10).to).toISOString() };
  const source = new FixtureUsage(); source.meterList = HOURLY;
  const inspector = new UsageInspector({ source, clock: new ManualClock(PERIOD.to), facts: { ...FACTS, owner: new Map([...OWNER].map(([ref, p]) => [ref, p === 'stage' ? 'alpha-stage' : p])) } });
  w.back.read = usageBroker(inspector, new Map([[target, 'alpha-stage']]), w.clock, () => 'ref_usage-record-00000');
  const iso = (p: { from: number; to: number }) => ({ from: new Date(p.from).toISOString(), to: new Date(p.to).toISOString() }), ask = (kind: string, window: object = hours) => c.call('usage.inspect', { kind, target, window });
  assert.deepEqual([(await ask('usage')).warnings, source.reads], [['approval-required'], 0]);
  w.p.approve(c.real, { operation: 'usage.inspect/usage', target });
  const r = await ask('usage'), data = r.data as { lines: { metric: string; quantity?: string }[]; amount?: string };
  assert.ok(r.status === 'ok' || r.status === 'partial', JSON.stringify(r));
  assert.equal(data.lines.find((l) => l.metric === 'workers.requests')?.quantity, '9000.000000');
  assert.equal(data.amount, undefined, 'units have no price');
  assert.equal((await ask('anomaly')).status, 'denied', 'the approval is for one operation');
  // A cost is for a whole billing period of 30 days, which the catalogue allows for a local operation.
  source.meterList = METERS;
  for (const kind of ['estimate', 'history']) {
    assert.deepEqual((await ask(kind, iso(PERIOD))).warnings, ['approval-required']);
    w.p.approve(c.real, { operation: `usage.inspect/${kind}`, target });
    assert.equal(((await ask(kind, iso(PERIOD))).data as { amount?: string }).amount, '1.8000', kind);
  }
  assert.equal((await ask('estimate')).status, 'unavailable', 'a day has no cost');
  assert.equal((await ask('estimate', iso({ from: PERIOD.from, to: PERIOD.from + 32 * DAY }))).error?.code, 'INVALID');
  const n = source.reads;
  w.clock.advance(3_600_000);
  assert.notEqual((await ask('usage')).status, 'ok');
  assert.equal(source.reads, n);
});

test('the health of a release is shown for a release this session was given, without logs', async () => {
  const w = await hostWorld({ knows: (ref) => ref === REFS.release }), c = w.connect(w.p.session('observer')), target = c.project(), window = { from: new Date(WINDOW.from).toISOString(), to: new Date(WINDOW.to).toISOString() };
  const logs = new LogQuery({ port: new FixtureTelemetry(), grant: null, clock: w.clock, handles: HANDLES, newId: () => '0'.repeat(32) });
  w.back.read = incidentBroker({ facts: { facts: async (s, ref) => (s.project === 'alpha-stage' && ref === REFS.release ? STORY : null) }, logs, targets: new Map([[target, 'alpha-stage']]), clock: new ManualClock(NOW), auditRef: () => 'ref_health-record-0000' });
  const r = await c.call('health.inspect', { target, releaseRef: REFS.release, window });
  assert.ok(['ok', 'partial'].includes(r.status), JSON.stringify(r));
  const { possibleCauses, missingEvidence } = r.data as { possibleCauses: { level: string }[]; missingEvidence: string[] };
  assert.ok(possibleCauses.length > 0 && possibleCauses.every((x) => x.level !== 'verified'));
  assert.ok(missingEvidence.includes('logs-not-permitted'));
  assert.equal((await c.call('logs.query', { target, resourceRef: REFS.worker, templateId: 'worker-errors', window })).status, 'denied', 'it is not offered at all');
});

test('the whole way: server, policy, ledger, composed broker, transport and simulator', async () => {
  const w = await hostWorld({ extra: [transportFragment] }), c = w.connect(w.p.session()), sim = newSim(), d = deploy(sim, 'aurora'), target = c.project();
  // Only this host knows which reference its broker uses for the project.
  w.back.read = { call: (e, _s, signal) => d.call(e.tool, { ...e.input, target: 'ref_target-of-aurora-0000' }, d.mine, d.deployment, signal) as ReturnType<typeof w.back.read.call> };
  const r = await c.call('worker.names', { target });
  assert.equal(r.status, 'ok', JSON.stringify(r));
  assert.ok((r.data as { items: unknown[] }).items.length > 0);
  assert.equal(sim.attempts.length, 1);
  assert.deepEqual(r.evidenceRefs.slice(0, 2), [w.ledger.records[1]!.auditId, d.audits[0]!.intent.auditId], 'each layer has a record, and they name each other');
  assert.deepEqual(leaks(sim, [r, w.ledger.records, d.audits]), []);
  sim.fault({ match: { times: 1 }, fault: { kind: 'status', status: 403 } });
  const failed = await c.call('worker.names', { target });
  assert.notEqual(failed.status, 'ok');
  assert.deepEqual(w.events().slice(-2), ['failed:READ_FAILED', 'failed:READ_FAILED']);
  w.p.stop = true;
  assert.equal((await c.call('worker.names', { target })).status, 'denied');
  assert.equal(sim.attempts.length, 2);
});

test('a journal that cannot be written stops everything', async () => {
  const audit = new MemoryJournal(), w = await hostWorld({ audit }), c = w.connect(w.p.session()), input = w.approved(c);
  audit.before = () => { throw new Error('disk full'); };
  for (const r of [await c.call('test.read', { view: 'settings', target: c.target('api') }), await c.call('preview.release', input)]) assert.deepEqual([r.status, r.warnings], ['unavailable', ['audit-unavailable']]);
  assert.deepEqual([w.reads, w.effects, w.manager.held], [[], 0, 0]);
});

/** Sends a change whose answer never comes, as a process that dies would leave it. */
async function crashed(answer: 'crash-after' | 'crash-before', id: string) {
  const w = await hostWorld(), c = w.connect(w.p.session()), sent = await c.call('preview.release', { ...w.approved(c), requestId: id });
  const older = new MemoryJournal(); older.header = (w.auditStore as MemoryJournal).header; older.lines = [...(w.auditStore as MemoryJournal).lines];
  w.setAnswer(answer);
  void w.manager.work((await w.manager.lease())!);
  for (let i = 0; i < 50; i++) await flush();
  w.manager.close();
  return { w, sent, older };
}

test('a ledger that is lost or older than the queue leaves the outcome unknown', async () => {
  for (const kind of ['new', 'older'] as const) {
    const { w, older } = await crashed('crash-after', requestId(1)), x = await hostWorld({ after: w, audit: kind === 'new' ? new MemoryJournal() : older });
    x.setReader(x.p.session('observer', { subject: 'agent:readback' }));
    assert.deepEqual([await x.runOne(), x.effects], ['unknown', 1], kind);
  }
});

test('a ledger that lost any of its last lines never makes a change that landed look as if it had not', async () => {
  const seen: string[] = [];
  for (const last of ['decided', 'reserved', 'started']) {
    const { w } = await crashed('crash-after', requestId(1)), whole = w.auditStore as MemoryJournal, audit = new MemoryJournal();
    const cut = whole.lines.findLastIndex((l) => (JSON.parse(l) as { event: string }).event === last) + 1;
    audit.header = whole.header; audit.lines = whole.lines.slice(0, cut);
    const x = await hostWorld({ after: w, audit });
    x.setReader(x.p.session('observer', { subject: 'agent:readback' }));
    seen.push(`${last} ${await x.runOne()} ${x.effects}`);
  }
  // Opening the ledger ends a reservation without a start as not sent. The queue has the send, so nobody may believe it.
  assert.deepEqual(seen, ['decided unknown 1', 'reserved unknown 1', 'started done 1']);
});

/** The lines that a job leaves, and how it ends when the process dies after each of them. */
test('a crash at any line ends without a second send, and blocks the target only if something may have been sent', async () => {
  // One whole run, to count the lines of both journals in the order they were written.
  const at = async (stop: number) => {
    const w = await hostWorld(), c = w.connect(w.p.session()), lines: string[] = [];
    let n = 0, dead = false;
    for (const [name, store] of [['ledger', w.auditStore], ['queue', w.queueStore]] as const) {
      const append = store.append.bind(store);
      store.append = async (line, previous) => {
        if (dead) return new Promise(() => {});
        await append(line, previous);
        lines.push(`${name}:${(JSON.parse(line) as { event: string }).event}`);
        // The line is there, and the process is gone before it hears so.
        if (++n === stop) { dead = true; return new Promise(() => {}); }
      };
    }
    w.setReader(w.p.session('observer', { subject: 'agent:readback' })); w.setAnswer('crash-before');
    void c.call('preview.release', w.approved(c)).then(async () => { const l = await w.manager.lease(); if (l) await w.manager.work(l); }, () => {});
    for (let i = 0; i < 80; i++) await flush();
    w.manager.close();
    return { w, lines };
  };
  const all = (await at(Infinity)).lines;
  assert.deepEqual(all.slice(-4), ['ledger:decided', 'ledger:reserved', 'ledger:started', 'queue:sending']);
  const ends: string[] = [];
  for (let stop = 1; stop <= all.length; stop++) {
    const { w } = await at(stop), x = await hostWorld({ after: w, audit: copy(w.auditStore), queue: copy(w.queueStore) });
    x.setReader(x.p.session('observer', { subject: 'agent:readback' }));
    let end = await x.runOne();
    ends.push(`${all[stop - 1]} ${end}`);
    // Nobody knows whether it was sent, so nobody can say so before it can no longer land.
    if (end === 'unknown') { x.clock.advance(15 * 60_000); end = await look(x, x.jobs.open()[0]!.jobRef); assert.equal(end, 'failed'); }
    assert.equal(x.effects, 0, 'a restart only looks');
    assert.equal(x.jobs.open().length, 0, 'nothing is left open');
  }
  // Before `queue:started` nothing was started, so the job is only cancelled. From `ledger:started` on it may have been sent.
  assert.deepEqual(ends, ['ledger:decided null', 'queue:queued null', 'ledger:decided null', 'queue:started failed', 'ledger:decided failed', 'ledger:reserved failed', 'ledger:started unknown', 'queue:sending unknown']);
});

test('a request that the ledger already answered ends as that write did', async () => {
  // Only the queue is lost. The same request comes again with a new plan and a new approval.
  const { w } = await crashed('crash-before', requestId(7)), x = await hostWorld({ after: w, queue: new MemoryJournal() }), d = x.connect(x.p.session());
  const r = await d.call('preview.release', { ...x.approved(d), requestId: requestId(7) });
  x.setReader(x.p.session('observer', { subject: 'agent:readback' }));
  assert.deepEqual([r.status, await x.runOne(), x.effects], ['pending', 'unknown', 0]);
  x.clock.advance(15 * 60_000);
  assert.equal(await look(x, job(r)), 'failed');
  assert.ok(x.events().includes('decided:DUPLICATE_REQUEST') && x.ledger.unresolved().length === 0, 'it was settled first, not passed over');
});

test('the ledger never calls a change a success because somebody asked for it', async () => {
  const w = await hostWorld(), c = w.connect(w.p.session()), input = { ...w.approved(c), requestId: requestId(3) }, r = await c.call('preview.release', input);
  assert.equal(w.ledger.entry(r.auditId)!.status, 'decided');
  w.setReader(w.p.session('observer', { subject: 'agent:readback' })); w.setAnswer('refused');
  assert.equal(await w.runOne(), 'failed');
  const again = await c.call('preview.release', input);
  assert.deepEqual([w.ledger.entry(r.auditId)!.status, w.ledger.entry(again.auditId)!.status], ['decided', 'decided']);
  assert.ok(!w.ledger.records.some((x) => x.operation === 'preview.release/traffic' && x.event === 'succeeded'));
});

test('a queue that is older than the ledger hides no change', async () => {
  for (const [answer, cut, end] of [['ok', 3, 'done'], ['crash-after', 2, 'done'], ['refused', 3, 'failed']] as const) {
    const w = await hostWorld(), c = w.connect(w.p.session()), r = await c.call('preview.release', w.approved(c)), queue = w.queueStore as MemoryJournal;
    w.setReader(w.p.session('observer', { subject: 'agent:readback' })); w.setAnswer(answer);
    if (answer === 'crash-after') { void w.manager.work((await w.manager.lease())!); for (let i = 0; i < 50; i++) await flush(); w.manager.close(); } else assert.equal(await w.runOne(), end);
    queue.lines = queue.lines.slice(0, -cut);
    assert.equal(queue.lines.length, 1, 'only that the job was queued');
    const x = await hostWorld({ after: w }), d = x.connect(x.p.session());
    x.setReader(x.p.session('observer', { subject: 'agent:readback' }));
    assert.equal(await x.runOne(), end);
    assert.deepEqual([state(await d.call('job.get', { target: job(r), jobRef: job(r) })), x.effects], [end, w.effects]);
  }
});

test('an earlier write for the same request is still found after a restart', async () => {
  const { w } = await crashed('crash-after', requestId(7)), x = await hostWorld({ after: w, queue: new MemoryJournal() }), d = x.connect(x.p.session()), now = x.p.state.get('api')!;
  // Planned from the old state, as the first one was. Nobody can look yet, so the job stays open.
  x.p.state.set('api', x.ledger.unresolved()[0]!.facts.beforeDigest!);
  const input = x.approved(d);
  x.p.state.set('api', now);
  assert.equal((await d.call('preview.release', { ...input, requestId: requestId(7) })).status, 'pending');
  void x.manager.work((await x.manager.lease())!);
  for (let i = 0; i < 50; i++) await flush();
  assert.ok(x.events().includes('decided:DUPLICATE_REQUEST'));
  x.manager.close();
  const y = await hostWorld({ after: x, audit: copy(x.auditStore), queue: copy(x.queueStore) });
  y.setReader(y.p.session('observer', { subject: 'agent:readback' }));
  assert.deepEqual([await y.runOne(), y.effects], ['done', 1]);
});
const copy = (store: unknown): MemoryJournal => { const { header, lines } = store as MemoryJournal, m = new MemoryJournal(); m.header = header; m.lines = [...lines]; return m; };

test('what ends while the intent is written stops the change', async () => {
  const cases: readonly [string, (w: World) => void, string][] = [['a stop', (w) => { w.p.stop = true; }, 'failed'], ['a revocation', (w) => w.p.t.authority.revokeSubject('agent:synthetic-builder'), 'failed'], ['time', (w) => { w.clock.advance(30_000); }, 'failed']];
  for (const [name, change, end] of cases) {
    const w = await hostWorld(), c = w.connect(w.p.session()), store = w.auditStore as MemoryJournal, append = store.append.bind(store);
    await c.call('preview.release', w.approved(c));
    let go: (() => void) | null = null;
    store.append = (line, previous) => (line.includes('"event":"started"') && !go ? new Promise((r) => { go = () => r(append(line, previous)); }) : append(line, previous));
    const work = w.manager.work((await w.manager.lease())!);
    for (let i = 0; i < 50; i++) await flush();
    assert.ok(go !== null && w.effects === 0);
    change(w);
    for (let i = 0; i < 50; i++) await flush();
    (go as () => void)();
    assert.deepEqual([await w.drive(work), w.effects], [end, 0], name);
    assert.equal(w.ledger.unresolved().length, 0);
    const last = JSON.parse((w.queueStore as MemoryJournal).lines.at(-1)!) as { reason: string };
    assert.equal(last.reason, name === 'time' ? 'change-did-not-happen' : 'not-sent', 'the provider was not asked');
  }
});

test('one session cannot get a new budget with a new connection', async () => {
  const w = await hostWorld(), real = w.p.session(), results: string[] = [];
  for (let i = 0; i < 70; i++) { const c = w.connect(real), r = await c.call('test.read', { view: 'settings', target: c.target('api') }); results.push(r.error?.code ?? r.status); }
  assert.deepEqual([results.filter((r) => r === 'ok').length, results.filter((r) => r === 'THROTTLED').length, w.reads.length], [60, 10, 60]);
});

test('a list names no variant that the role may not use', async () => {
  const w = await hostWorld(), views = (role: 'observer' | 'operator', entitlements: string[] = []) => { const t = w.connect(w.p.session(role, { entitlements } as never)).gateway.discover().find((x) => x.op.name === 'test.read')!; return t.op.variants.map((v) => v.name); };
  assert.ok(views('operator', ['sensitive-read']).includes('policies'));
  assert.ok(!views('observer').includes('policies') && views('observer').includes('settings'));
  const c = w.connect(w.p.session('observer')), r = await c.call('test.read', { view: 'policies', target: c.target('api') });
  assert.deepEqual([r.status, w.ledger.records.at(-1)!.reason], ['denied', 'UNKNOWN_OPERATION']);
});

test('nobody may ask to stop a job that they do not have', async () => {
  const w = await hostWorld(), c = w.connect(w.p.session()), r = await c.call('preview.release', w.approved(c)), nobody = 'ref_nobody-has-this-0000';
  const no = await c.call('job.cancel', { target: nobody, jobRef: nobody }), last = w.ledger.entry(no.auditId)!;
  assert.deepEqual([no.status, last.decision], ['denied', 'deny']);
  assert.equal(state(await c.call('job.cancel', { target: job(r), jobRef: job(r) })), 'cancelled');
});
