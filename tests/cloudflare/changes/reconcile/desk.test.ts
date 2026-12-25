// An operator's way out of an unknown outcome: evidence first, then a person, and never a second send.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { digestJson, sha256 } from '../../../../src/core/digest.ts';
import { contracts } from '../../../../src/cloudflare/changes/reconcile/contracts.ts';
import { DESK_REFUSALS, LOOK_VALID_MS, type OpenCase, type ReconciliationReceipt, ReconciliationDesk, soundReceipt } from '../../../../src/cloudflare/changes/reconcile/index.ts';
import { auditOf, drill, LATE_MS } from '../../../../src/cloudflare/changes/reconcile/drill.ts';
import { MemoryJournal, QUIET_MS, type Resolution } from '../../../../src/cloudflare/identity/audit/index.ts';
import { SyntheticAudit } from '../../../../src/cloudflare/identity/audit/synthetic.ts';
import { LOOK_LIMIT_MS } from '../../../../src/cloudflare/mcp/jobs/host.ts';
import { flush, hostWorld, job, state } from '../../mcp/host/support.ts';

const code = (c: string) => (e: unknown): boolean => (e as { code?: string }).code === c;
const isReceipt = (x: ReconciliationReceipt | OpenCase): x is ReconciliationReceipt => 'recordDigest' in x;
const deskOf = (a: SyntheticAudit): ReconciliationDesk => new ReconciliationDesk({ audit: auditOf(a) });
const MINUTE = 60_000;
type Seeing = string | null;
/** A lost answer, after which the target shows `now`: another state, or null for one that cannot be read. */
async function lost(now: Seeing = sha256('something of somebody else'), subject?: string, elapsed?: () => number) {
  const a = await SyntheticAudit.open(elapsed ? { ledger: { elapsed } } : {}); a.answer = 'lost-before';
  if (subject) a.p.approve = (s, action) => { const r = a.p.engine.requestApproval(s, action, a.p.plans.get(action.planRef!)!.beforeDigest); a.p.engine.submitApproval(a.p.sign(r, 'person:second')); return r; };
  const w = a.write('api', subject ? { session: a.p.session(undefined, { subject }) } : {}), before = a.p.state.get('api')!;
  const show = (s: Seeing): void => { if (s === null) a.p.state.delete('api'); else a.p.state.set('api', s); };
  const effect = async (): Promise<never> => { show(now); a.p.provider.push('effect'); throw new Error('timeout'); };
  const { auditId } = await a.audited.run(w.s, w.action, effect);
  return { a, w, before, show, id: auditId!, desk: deskOf(a) };
}
const cite = (c: OpenCase | undefined, outcome: Resolution['outcome']): Partial<Resolution> => ({ outcome, evidenceRef: c!.lastLook!.evidenceRef });

test('the board says what is known, what is missing and what comes next', async () => {
  const { a, desk, id, w } = await lost();
  const c = desk.board().cases[0]!;
  assert.deepEqual([c.auditId, c.state, c.operation, c.target, c.actor], [id, 'unknown', 'test.write/plain', { kind: 'worker', alias: 'api' }, 'agent:synthetic-builder']);
  assert.deepEqual([c.looks, c.lastLook!.seen, c.next, c.outcomes], [1, 'other', 'person', ['applied']], 'too early to say that it did not happen');
  assert.equal(Date.parse(c.mayLandUntil!) - Date.parse(c.unknownSince), QUIET_MS);
  assert.ok(desk.board().blocksAllChanges);
  a.p.t.clock.advance(LATE_MS);
  assert.deepEqual([desk.board().cases[0]!.next, desk.board().cases[0]!.outcomes], ['look', []], 'nobody can rely on that look any more');
  const again = await desk.look(w.s, id);
  assert.ok(!isReceipt(again));
  assert.deepEqual([again.looks, again.next, again.outcomes], [2, 'person', ['applied', 'not-applied']]);
  assert.deepEqual([JSON.stringify(desk.board()).includes(w.action.planRef), a.p.effects], [false, 1]);
});

test('time alone, and looking alone at a foreign state, settle nothing', async () => {
  const { a, desk, id } = await lost();
  for (let i = 0; i < 4; i++) { a.p.t.clock.advance(QUIET_MS); await desk.look(a.p.session(), id); }
  assert.equal(desk.board().cases.length, 1);
  a.p.t.observeAll();
  assert.equal((await a.write('www').run()).code, 'RECONCILE_FIRST', 'every change waits');
  assert.equal(a.p.effects, 1);
});

test('a look that shows the change, or its absence late enough, needs no person', async () => {
  for (const [show, wait, outcome] of [['after', 0, 'applied'], ['before', QUIET_MS, 'not-applied']] as const) {
    const x = await lost();
    x.show(show === 'after' ? x.a.ledger.entry(x.id)!.facts.afterDigest! : x.before);
    x.a.p.t.clock.advance(wait);
    const r = await x.desk.look(x.a.p.session(), x.id);
    assert.ok(isReceipt(r));
    assert.deepEqual([r.outcome, r.settledBy, r.evidence.seen, r.by], [outcome, 'look', show, 'agent:synthetic-builder']);
    assert.ok(soundReceipt(r));
    assert.deepEqual(x.desk.board().cases, []);
  }
});

test('no look says that a change did not happen while it may still land, whatever the host waits', async () => {
  const { a, desk, id, show, before } = await lost(), after = a.ledger.entry(id)!.facts.afterDigest!;
  show(before);
  // The host's own policy would call it settled after a minute.
  for (const at of [61_000, QUIET_MS - 61_001]) {
    a.p.t.clock.advance(at);
    const c = await desk.look(a.p.session(), id);
    assert.ok(!isReceipt(c));
    assert.deepEqual([c.lastLook!.seen, c.next, c.outcomes], ['before', 'wait', []]);
  }
  show(after);
  const r = await desk.look(a.p.session(), id);
  assert.ok(isReceipt(r));
  assert.equal(r.outcome, 'applied');
  // Where a kind of resource takes longer, the desk waits as long. Where nobody knows, only a person can say so.
  for (const [given, until] of [[3 * QUIET_MS, 3 * QUIET_MS], [Number.POSITIVE_INFINITY, null], [() => 2 * QUIET_MS, 2 * QUIET_MS]] as const) {
    const x = await lost(), slow = new ReconciliationDesk({ audit: { ...auditOf(x.a), settleMs: given as number } }), c = slow.board().cases[0]!;
    assert.equal(c.mayLandUntil === null ? null : Date.parse(c.mayLandUntil) - Date.parse(c.unknownSince), until);
  }
});

test('the board names whoever asked for the change, also after somebody else looked', async () => {
  const { a, desk, id } = await lost();
  const c = await desk.look(a.p.session('observer', { subject: 'agent:readback' }), id);
  assert.ok(!isReceipt(c));
  assert.deepEqual([c.actor, c.lastLook!.by], ['agent:synthetic-builder', 'agent:readback']);
});

test('whoever asked for a change does not settle it, also when somebody else looked last', async () => {
  const { a, desk, id } = await lost(undefined, 'agent:owner');
  const c = await desk.look(a.p.session('observer', { subject: 'agent:readback' }), id);
  assert.ok(!isReceipt(c));
  assert.equal(c.lastLook!.by, 'agent:readback');
  await assert.rejects(desk.resolve(a.resolution(id, cite(c, 'applied'))), code('OWN_CHANGE'));
});

test('a clock that somebody sets makes no look late enough and none fresh again', async () => {
  let real = 0;
  // Set forward: the records are fifteen and a half minutes apart, and one second has passed.
  const x = await lost(undefined, undefined, () => real), s = x.a.p.session();
  x.a.p.t.clock.advance(LATE_MS); real += 1_000;
  const c = await x.desk.look(s, x.id);
  assert.ok(!isReceipt(c));
  assert.deepEqual([c.next, c.outcomes], ['person', ['applied']]);
  await assert.rejects(x.desk.resolve(x.a.resolution(x.id, cite(c, 'not-applied'))), code('EVIDENCE_EARLY'));
  // A desk that did not see the look itself has only the records and the time since the loss. It takes what says less.
  await assert.rejects(deskOf(x.a).resolve(x.a.resolution(x.id, cite(c, 'not-applied'))), code('EVIDENCE_EARLY'));
  // Set back: ten minutes by the clock, seventy in truth.
  x.a.p.t.clock.advance(600_000); real += 4_200_000;
  for (const desk of [x.desk, deskOf(x.a)]) await assert.rejects(desk.resolve(x.a.resolution(x.id, cite(c, 'applied'))), code('EVIDENCE_OLD'));
});

test('a statement waits for a look that is under way, and the look counts', async () => {
  const { a, desk, id, show } = await lost();
  a.p.t.clock.advance(LATE_MS);
  const c = await desk.look(a.p.session(), id);
  assert.ok(!isReceipt(c));
  show(a.ledger.entry(id)!.facts.afterDigest!);
  const [seen, said] = await Promise.allSettled([desk.look(a.p.session(), id), desk.resolve(a.resolution(id, cite(c, 'not-applied')))]);
  assert.ok(seen.status === 'fulfilled' && isReceipt(seen.value) && said.status === 'rejected');
  assert.deepEqual([seen.value.outcome, (said.reason as { code: string }).code], ['applied', 'CASE_NOT_OPEN']);
});

test('a look of this process counts from the time of the ledger, also if a clock was put back', async () => {
  for (const restarted of [false, true]) {
    let real = 0;
    const x = await lost(undefined, undefined, () => real);
    // Sixteen minutes in truth, one by the clock.
    x.a.p.t.clock.advance(MINUTE); real += LATE_MS;
    const c = await x.desk.look(x.a.p.session(), x.id);
    assert.ok(!isReceipt(c));
    // Whoever has only the records cannot know that, and has to look again.
    const a = restarted ? await SyntheticAudit.open({ after: x.a }) : x.a, said = deskOf(a).resolve(a.resolution(x.id, cite(c, 'not-applied')));
    if (restarted) await assert.rejects(said, code('EVIDENCE_EARLY')); else assert.equal((await said).outcome, 'not-applied');
  }
});

test('two desks on one ledger wait for each other', async () => {
  const { a, desk, id, show } = await lost(), other = deskOf(a);
  a.p.t.clock.advance(LATE_MS);
  const c = await desk.look(a.p.session(), id);
  assert.ok(!isReceipt(c));
  show(a.ledger.entry(id)!.facts.afterDigest!);
  const [seen, said] = await Promise.allSettled([other.look(a.p.session(), id), desk.resolve(a.resolution(id, cite(c, 'not-applied')))]);
  assert.ok(seen.status === 'fulfilled' && isReceipt(seen.value) && said.status === 'rejected');
});

test('a look that never ends does not keep a person from settling the case', async () => {
  const { a, id } = await lost(), desk = new ReconciliationDesk({ audit: auditOf(a), read: () => new Promise(() => {}) });
  const hanging = desk.look(a.p.session(), id), said = desk.resolve(a.resolution(id, cite(desk.board().cases[0], 'applied')));
  for (let i = 0; i < 5; i++) await flush();
  a.p.t.clock.advance(LOOK_LIMIT_MS);
  const c = await hanging;
  assert.ok(!isReceipt(c));
  assert.deepEqual([c.looks, (await said).outcome], [1, 'applied']);
});

test('what a look saw before it was given up counts from when it began, also when it is written later', async () => {
  const { a, id, show, before } = await lost();
  let go = (): void => {}, held = true;
  const slow = async (): Promise<void> => {
    const observedDigest = a.p.state.get('api')!;
    if (held) await new Promise<void>((done) => { go = done; });
    await a.ledger.reconcile(id, { outcome: null, observedDigest, actor: 'agent:slow' });
  };
  const desk = new ReconciliationDesk({ audit: auditOf(a), read: slow });
  show(before);
  a.p.t.clock.advance(QUIET_MS - 2 * MINUTE);
  const gone = desk.look(a.p.session(), id);
  for (let i = 0; i < 5; i++) await flush();
  a.p.t.clock.advance(LOOK_LIMIT_MS);
  await gone;
  // The change lands after all, and only then the old read writes what it saw.
  show(a.ledger.entry(id)!.facts.afterDigest!);
  a.p.t.clock.advance(5 * MINUTE);
  held = false; go();
  for (let i = 0; i < 5; i++) await flush();
  const c = desk.board().cases[0]!;
  assert.deepEqual([c.looks, c.lastLook!.seen, c.outcomes], [2, 'before', []]);
  await assert.rejects(desk.resolve(a.resolution(id, cite(c, 'not-applied'))), code('EVIDENCE_EARLY'));
  // A new look sees it.
  const next = await desk.look(a.p.session(), id);
  assert.ok(!isReceipt(next));
  assert.deepEqual([next.lastLook!.seen, next.outcomes], ['after', ['applied']]);
});

test('while a look that was given up may still write, no line counts as newer than it', async () => {
  const { a, id, show, before } = await lost(), desk = deskOf(a), stuck = new ReconciliationDesk({ audit: auditOf(a), read: () => new Promise(() => {}) });
  show(before);
  a.p.t.clock.advance(QUIET_MS - 2 * MINUTE);
  const gone = stuck.look(a.p.session(), id);
  for (let i = 0; i < 5; i++) await flush();
  a.p.t.clock.advance(LOOK_LIMIT_MS);
  await gone;
  a.p.t.clock.advance(5 * MINUTE); show(sha256('something of somebody else'));
  const c = await desk.look(a.p.session(), id);
  assert.ok(!isReceipt(c));
  await assert.rejects(desk.resolve(a.resolution(id, cite(c, 'not-applied'))), code('EVIDENCE_EARLY'));
});

test('where nobody knows how long a change can take, the board asks for a person and not for another look', async () => {
  const { a, id, show, before } = await lost(), desk = new ReconciliationDesk({ audit: { ...auditOf(a), settleMs: Number.POSITIVE_INFINITY } });
  show(before);
  a.p.t.clock.advance(LATE_MS);
  const c = await desk.look(a.p.session(), id);
  assert.ok(!isReceipt(c));
  assert.deepEqual([c.next, c.outcomes, c.mayLandUntil], ['person', ['not-applied'], null]);
});

test('without the signature of a person nobody learns whether a case exists', async () => {
  const { a, desk, id } = await lost(), say = (auditId: string, change: object) => desk.resolve({ ...a.resolution(id), body: { ...a.resolution(id).body as object, auditId, ...change } }).then(() => 'accepted', (e: { code?: string }) => e.code);
  assert.deepEqual([await say(id, { decidedAt: '2026-01-01T00:00:00.001Z' }), await say('ref_nothing-like-this-0000', {}), await say(id, { outcome: 'applied' })], ['SIGNATURE_UNTRUSTED', 'SIGNATURE_UNTRUSTED', 'SIGNATURE_UNTRUSTED']);
});

test('a person settles it with the look that they cite, and the receipt is the same for ever', async () => {
  const { a, desk, id } = await lost();
  a.p.t.clock.advance(LATE_MS);
  const c = await desk.look(a.p.session(), id);
  assert.ok(!isReceipt(c));
  const r = await desk.resolve(a.resolution(id, cite(c, 'not-applied')));
  assert.deepEqual([r.outcome, r.settledBy, r.by, r.evidence], ['not-applied', 'person', 'person:owner', c.lastLook]);
  assert.ok(soundReceipt(r) && !soundReceipt({ ...r, outcome: 'applied' }) && !soundReceipt({ ...r, note: 'x' }));
  assert.deepEqual(desk.receipt(id), r);
  // Another process, much later.
  a.p.t.clock.advance(86_400_000);
  const b = await SyntheticAudit.open({ after: a });
  assert.deepEqual(deskOf(b).receipt(id), r);
  assert.deepEqual(await deskOf(b).look(b.p.session(), id), r, 'looking again changes nothing');
  assert.equal(a.p.effects, 1);
});

test('a statement without fitting evidence settles nothing, and the refusal is on record', async () => {
  type World = Awaited<ReturnType<typeof lost>>;
  const say = (x: World, o: Partial<Resolution>, key?: string) => x.desk.resolve(x.a.resolution(x.id, o, key));
  const look = async (x: World): Promise<OpenCase> => { const c = await x.desk.look(x.a.p.session(), x.id); assert.ok(!isReceipt(c)); return c; };
  const cases: readonly (readonly [string, string, (x: World) => Promise<unknown>])[] = [
    ['invented evidence', 'EVIDENCE_MISSING', async (x) => say(x, { outcome: 'applied' })],
    ['the record of the loss itself', 'EVIDENCE_MISSING', async (x) => say(x, { outcome: 'applied', evidenceRef: `ref_${x.desk.board().cases[0]!.unknownDigest}` })],
    ['an older look', 'EVIDENCE_OLD', async (x) => { const old = x.desk.board().cases[0]; await look(x); return say(x, cite(old, 'applied')); }],
    ['a look from long ago', 'EVIDENCE_OLD', async (x) => { x.a.p.t.clock.advance(LOOK_VALID_MS + 1); return say(x, cite(x.desk.board().cases[0], 'applied')); }],
    ['a look that could not read', 'EVIDENCE_UNREADABLE', async (x) => { x.show(null); const c = await look(x); assert.deepEqual([c.next, c.outcomes], ['restore-read-access', []]); return say(x, cite(c, 'applied')); }],
    ['the opposite of what was seen', 'EVIDENCE_CONTRADICTS', async (x) => { x.show(x.before); const c = await look(x); assert.deepEqual([c.next, c.outcomes], ['wait', []]); return say(x, cite(c, 'applied')); }],
    ['not applied, while it may still land', 'EVIDENCE_EARLY', async (x) => say(x, cite(x.desk.board().cases[0], 'not-applied'))],
    ['another case', 'CASE_NOT_OPEN', async (x) => x.desk.resolve(x.a.resolution('ref_nothing-like-this-0000'))],
    ['not applied, in the last seconds in which a read could have begun too early', 'EVIDENCE_EARLY', async (x) => { x.a.p.t.clock.advance(QUIET_MS); const c = await look(x); return say(x, cite(c, 'not-applied')); }],
    ['somebody who asked for the change', 'OWN_CHANGE', async (x) => say(x, cite(x.desk.board().cases[0], 'applied'))],
    ['a machine as the signer', 'RESOLUTION_INVALID', async (x) => say(x, cite(x.desk.board().cases[0], 'applied'), 'machine')],
    ['another signature', 'SIGNATURE_UNTRUSTED', async (x) => x.desk.resolve({ ...x.a.resolution(x.id, cite(x.desk.board().cases[0], 'applied')), signature: x.a.resolution(x.id).signature })],
    ['no document at all', 'ENVELOPE_INVALID', async (x) => x.desk.resolve({ keyId: 'operator-key', body: 'it surely worked', signature: '' })],
  ];
  for (const [name, expected, attempt] of cases) {
    // For policy an agent and a person of one name are the same as well.
    const x = await lost(undefined, expected === 'OWN_CHANGE' ? 'agent:owner' : undefined), before = x.a.ledger.records.length;
    await assert.rejects(attempt(x), code(expected), name);
    assert.equal(x.desk.board().cases.length, 1, name);
    const last = x.a.ledger.records.at(-1)!;
    assert.deepEqual([x.a.ledger.records.length > before, last.event, last.decision, last.operation], [true, 'decided', 'deny', 'audit.ledger/resolve'], name);
    assert.equal(x.a.p.effects, 1);
  }
  assert.ok(Object.keys(DESK_REFUSALS).every((k) => cases.some(([, c]) => c === k)), 'every refusal is covered');
});

test('a change that no look can show needs a person', async () => {
  const a = await SyntheticAudit.open(), desk = deskOf(a), s = a.p.session(), action = a.p.planned(s, 'test.write/plain', 'api', { afterDigest: a.p.state.get('api')! });
  a.p.approve(s, action); a.answer = 'lost-before';
  const { auditId } = await a.audited.run(s, action, a.effect);
  assert.deepEqual([desk.board().cases[0]!.lastLook!.seen, desk.board().cases[0]!.outcomes], ['same', ['applied']]);
  a.p.t.clock.advance(LATE_MS);
  const c = await desk.look(s, auditId!);
  assert.ok(!isReceipt(c));
  assert.deepEqual([c.next, c.outcomes], ['person', ['applied', 'not-applied']]);
  assert.equal((await desk.resolve(a.resolution(auditId!, cite(c, 'applied')))).evidence.seen, 'same');
});

test('after a restart the case is there, without a look, and nothing can be claimed yet', async () => {
  const a = await SyntheticAudit.open(), w = a.write('api');
  void a.audited.run(w.s, w.action, () => new Promise<never>(() => {}));
  for (let i = 0; i < 20; i++) await flush();
  const b = await SyntheticAudit.open({ after: a }), c = deskOf(b).board().cases[0]!;
  assert.deepEqual([c.looks, c.lastLook, c.next, c.outcomes], [0, null, 'look', []]);
});

test('the job of a settled case ends with it, and its target is free for a new plan after the quiet time', async () => {
  const w = await hostWorld(), c = w.connect(w.p.session()), r = await c.call('preview.release', w.approved(c)), desk = new ReconciliationDesk({ audit: auditOf(w), jobs: { queue: w.jobs, manager: w.manager } });
  w.setAnswer('lost-before'); w.setReader(w.p.session('observer', { subject: 'agent:readback' }));
  const lease = (await w.manager.lease())!, work = w.manager.work(lease);
  // Somebody else changes the target meanwhile, so no look can tell.
  for (let i = 0; i < 30; i++) await flush();
  w.p.state.set('api', digestJson('a change by somebody else'));
  assert.equal(await w.drive(work), 'unknown');
  const id = desk.board().cases[0]!.auditId;
  assert.deepEqual([desk.board().cases[0]!.jobRefs, desk.board().strays], [[job(r)], []]);
  w.clock.advance(LATE_MS);
  const seen = await desk.look(w.p.session('observer', { subject: 'agent:readback' }), id);
  assert.ok(!isReceipt(seen));
  const a = await SyntheticAudit.open();
  const signed = a.resolution.call({ ledger: w.ledger, p: w.p } as never, id, cite(seen, 'not-applied'));
  await desk.resolve(signed);
  const d = w.connect(w.p.session());
  assert.equal(state(await d.call('job.get', { target: job(r), jobRef: job(r) })), 'failed');
  assert.deepEqual([w.effects, w.jobs.open(), desk.board()], [0, [], { project: 'alpha-stage', environment: 'production', blocksAllChanges: false, cases: [], strays: [] }]);
  w.setAnswer('ok');
  const next = await d.call('preview.release', w.approved(d));
  assert.deepEqual([next.status, await w.runOne(), w.effects], ['pending', 'done', 1]);
});

test('a statement waits for the look of a job, and that look counts', async () => {
  const w = await hostWorld(), c = w.connect(w.p.session()), r = await c.call('preview.release', w.approved(c)), desk = new ReconciliationDesk({ audit: auditOf(w), jobs: { queue: w.jobs, manager: w.manager } }), observer = w.p.session('observer', { subject: 'agent:readback' });
  w.setAnswer('lost-before'); w.setReader(observer);
  const work = w.manager.work((await w.manager.lease())!);
  for (let i = 0; i < 30; i++) await flush();
  w.p.state.set('api', digestJson('a change by somebody else'));
  assert.equal(await w.drive(work), 'unknown');
  const id = desk.board().cases[0]!.auditId, after = w.ledger.entry(id)!.facts.afterDigest!;
  w.clock.advance(LATE_MS);
  const old = await desk.look(w.p.session('observer', { subject: 'agent:readback' }), id);
  assert.ok(!isReceipt(old));
  // The change lands. The worker has read it, and its line is not written yet.
  w.p.state.set('api', after);
  const get = w.p.state.get.bind(w.p.state);
  let go = (): void => {}, held = true;
  w.p.state.get = ((k: string) => (held ? new Promise((done) => { go = () => { held = false; done(get(k)); }; }) : get(k))) as typeof get;
  w.setReader(w.p.session('observer', { subject: 'agent:readback' }));
  const looking = w.manager.work(w.manager.reconcileUnknown(job(r))!);
  for (let i = 0; i < 10; i++) await flush();
  const a = await SyntheticAudit.open(), said = desk.resolve(a.resolution.call({ ledger: w.ledger, p: w.p } as never, id, cite(old, 'not-applied'))).then(() => 'accepted', (e: { code?: string }) => e.code);
  for (let i = 0; i < 10; i++) await flush();
  go();
  assert.deepEqual([await said, await looking, w.ledger.entry(id)!.outcome], ['CASE_NOT_OPEN', 'done', 'applied']);
});

test('a job that was sent and whose start the ledger does not have is a stray, and nothing here can settle it', async () => {
  // The ledger is new, or an older copy: from before the reservation, or from before the start.
  for (const last of [null, 'decided', 'reserved'] as const) {
    const w = await hostWorld(), c = w.connect(w.p.session()), r = await c.call('preview.release', w.approved(c)), audit = new MemoryJournal();
    w.setAnswer('crash-after');
    void w.manager.work((await w.manager.lease())!);
    for (let i = 0; i < 50; i++) await flush();
    w.manager.close();
    const whole = w.auditStore as MemoryJournal;
    if (last) { audit.header = whole.header; audit.lines = whole.lines.slice(0, whole.lines.findLastIndex((l) => (JSON.parse(l) as { event: string }).event === last) + 1); }
    const x = await hostWorld({ after: w, audit }), desk = new ReconciliationDesk({ audit: auditOf(x), jobs: { queue: x.jobs, manager: x.manager } });
    assert.equal(await x.runOne(), 'unknown');
    assert.deepEqual(desk.board().strays, [{ jobRef: job(r), resource: x.jobs.open()[0]!.resource, environment: 'production', next: 'restore-ledger' }], String(last));
    await assert.rejects(desk.look(x.p.session(), job(r)), code('CASE_NOT_OPEN'));
  }
});

test('a look that settles the case ends its job at once', async () => {
  const w = await hostWorld(), c = w.connect(w.p.session()), r = await c.call('preview.release', w.approved(c)), desk = new ReconciliationDesk({ audit: auditOf(w), jobs: { queue: w.jobs, manager: w.manager } });
  w.setAnswer('lost-before'); w.setReader(w.p.session('observer', { subject: 'agent:readback' }));
  const work = w.manager.work((await w.manager.lease())!);
  for (let i = 0; i < 30; i++) await flush();
  const id = desk.board().cases[0]!.auditId;
  w.p.state.set('api', digestJson('a change by somebody else'));
  assert.equal(await w.drive(work), 'unknown');
  assert.equal(w.jobs.open().length, 1);
  w.p.state.set('api', w.ledger.entry(id)!.facts.afterDigest!);
  assert.ok(isReceipt(await desk.look(w.p.session('observer', { subject: 'agent:readback' }), id)));
  assert.deepEqual([w.jobs.open(), state(await w.connect(w.p.session()).call('job.get', { target: job(r), jobRef: job(r) }))], [[], 'done']);
});

test('the published contract is the one in the code', () => {
  for (const [name, body] of Object.entries(contracts())) assert.equal(readFileSync(new URL(`../../../../contracts/cloudflare/changes/reconcile/${name}`, import.meta.url), 'utf8'), body);
});

test('the practice run for operators goes as the runbook says, and is the same each time', async () => {
  const run = async (): Promise<unknown[]> => { const shown: unknown[] = []; await drill((_, x) => { shown.push(x); }); return shown; }, a = await run();
  assert.deepEqual([a[1], a[3], a[4], a[6], a[8], a[9]], ['RECONCILE_FIRST', 'EVIDENCE_EARLY', 'EVIDENCE_MISSING', 'RESOLUTION_INVALID', 'ok', 1]);
  assert.ok(soundReceipt(a[7]));
  assert.deepEqual(await run(), a);
});
