// An operator's way out of an unknown outcome: evidence first, then a person, and never a second send.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { digestJson, sha256 } from '../../../../src/core/digest.ts';
import { contracts } from '../../../../src/cloudflare/changes/reconcile/contracts.ts';
import { DESK_REFUSALS, LOOK_VALID_MS, type OpenCase, type ReconciliationReceipt, ReconciliationDesk, soundReceipt } from '../../../../src/cloudflare/changes/reconcile/index.ts';
import { drill } from '../../../../src/cloudflare/changes/reconcile/drill.ts';
import { MemoryJournal, QUIET_MS, type Resolution } from '../../../../src/cloudflare/identity/audit/index.ts';
import { SyntheticAudit } from '../../../../src/cloudflare/identity/audit/synthetic.ts';
import { flush, hostWorld, job, state } from '../../mcp/host/support.ts';

const code = (c: string) => (e: unknown): boolean => (e as { code?: string }).code === c;
const isReceipt = (x: ReconciliationReceipt | OpenCase): x is ReconciliationReceipt => 'recordDigest' in x;
const deskOf = (a: SyntheticAudit): ReconciliationDesk => new ReconciliationDesk({ ledger: a.ledger, audited: a.audited, clock: a.p.t.clock });
type Seeing = string | null;
/** A lost answer, after which the target shows `now`: another state, or null for one that cannot be read. */
async function lost(now: Seeing = sha256('something of somebody else'), change: Parameters<SyntheticAudit['write']>[1] = {}) {
  const a = await SyntheticAudit.open(); a.answer = 'lost-before';
  const w = a.write('api', change), before = a.p.state.get('api')!;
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
  assert.equal(Date.parse(c.mayLandUntil) - Date.parse(c.unknownSince), QUIET_MS);
  assert.ok(desk.board().blocksAllChanges);
  a.p.t.clock.advance(QUIET_MS);
  assert.deepEqual([desk.board().cases[0]!.next, desk.board().cases[0]!.outcomes], ['person', ['applied']], 'an early look stays an early look');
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

test('a person settles it with the look that they cite, and the receipt is the same for ever', async () => {
  const { a, desk, id } = await lost();
  a.p.t.clock.advance(QUIET_MS);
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
    ['a machine as the signer', 'RESOLUTION_INVALID', async (x) => say(x, cite(x.desk.board().cases[0], 'applied'), 'machine')],
    ['another signature', 'SIGNATURE_UNTRUSTED', async (x) => x.desk.resolve({ ...x.a.resolution(x.id, cite(x.desk.board().cases[0], 'applied')), signature: x.a.resolution(x.id).signature })],
    ['no document at all', 'CASE_NOT_OPEN', async (x) => x.desk.resolve({ keyId: 'operator-key', body: 'it surely worked', signature: '' })],
  ];
  for (const [name, expected, attempt] of cases) {
    const x = await lost(), before = x.a.ledger.records.length;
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
  a.p.t.clock.advance(QUIET_MS);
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
  const w = await hostWorld(), c = w.connect(w.p.session()), r = await c.call('preview.release', w.approved(c)), desk = new ReconciliationDesk({ ledger: w.ledger, audited: w.audited, clock: w.clock, jobs: { queue: w.jobs, manager: w.manager } });
  w.setAnswer('lost-before'); w.setReader(w.p.session('observer', { subject: 'agent:readback' }));
  const lease = (await w.manager.lease())!, work = w.manager.work(lease);
  // Somebody else changes the target meanwhile, so no look can tell.
  for (let i = 0; i < 30; i++) await flush();
  w.p.state.set('api', digestJson('a change by somebody else'));
  assert.equal(await w.drive(work), 'unknown');
  const id = desk.board().cases[0]!.auditId;
  assert.deepEqual([desk.board().cases[0]!.jobRefs, desk.board().strays], [[job(r)], []]);
  w.clock.advance(QUIET_MS);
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

test('a job whose change the ledger does not have is shown as a stray, and nothing here can settle it', async () => {
  const w = await hostWorld(), c = w.connect(w.p.session()), r = await c.call('preview.release', w.approved(c));
  w.setAnswer('crash-after');
  void w.manager.work((await w.manager.lease())!);
  for (let i = 0; i < 50; i++) await flush();
  w.manager.close();
  const x = await hostWorld({ after: w, audit: new MemoryJournal() }), desk = new ReconciliationDesk({ ledger: x.ledger, audited: x.audited, clock: x.clock, jobs: { queue: x.jobs, manager: x.manager } });
  assert.equal(await x.runOne(), 'unknown');
  assert.deepEqual(desk.board().strays, [{ jobRef: job(r), resource: x.jobs.open()[0]!.resource, environment: 'production', next: 'restore-ledger' }]);
  await assert.rejects(desk.look(x.p.session(), job(r)), code('CASE_NOT_OPEN'));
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
