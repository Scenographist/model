import assert from 'node:assert/strict';
import { test } from 'node:test';
import { digest, sha256 } from '../../../src/evaluation/contracts/index.ts';
import { assessReadiness, currentReadiness, distinctPilotTasks, ledgerDigest, pilotDigest, pilotGoNoGo, PRODUCT_NOTES, rehearsalLedger, rehearsalPlan, rehearsalPrompts, STOP_CONDITIONS, validateLedger, validatePilot, type Attestation, type AttestedGate, type Gate, type Ledger, type LedgerEntry, type PilotApprovals, type PilotEvidenceAuthority, type PilotPlan, type ReadinessInput } from '../../../src/evaluation/readiness/index.ts';
import { PRODUCT_SHA } from '../../../src/product/pin.ts';
import { codes, refusedWith } from '../contracts/helpers.ts';
import { productSkip, productTree } from '../product-tree.ts';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// The arithmetic can only be tested on data labelled as measured. These numbers are invented for the test.
const invented = (count = 50): PilotPlan => { const p = rehearsalPlan(count); return { ...p, evidenceClass: 'measured', tasks: p.tasks.map((t) => ({ ...t, origin: 'real' })) }; };
const ledgerFor = (p: PilotPlan, fails = 0, edit: (x: LedgerEntry, i: number) => LedgerEntry = (x) => x): Ledger => { const l = rehearsalLedger(p, (i) => (i < fails ? 'fail' : 'pass')); return { ...l, evidenceClass: 'measured', entries: l.entries.map((x, i) => edit({ ...x, evidenceClass: 'measured' }, i)) }; };
const base = (over: Partial<ReadinessInput> = {}): ReadinessInput => ({ commit: PRODUCT_SHA, attestations: [], retrievalMinimum: null, rollbackOwner: 'product-owner', ...over, pilot: over.pilot ? { prompts: rehearsalPrompts(over.pilot.plan), ...over.pilot } : null });
// The fixture simulates a trusted reader so the gate arithmetic can be tested independently.
const reviewedFixture: PilotEvidenceAuthority = { verify: (request) => request.kind === 'results' };
const gates = (i: Partial<ReadinessInput>): Record<string, Gate> => Object.fromEntries(assessReadiness(base(i), reviewedFixture).gates.map((g) => [g.id, g]));
const attest = (gate: AttestedGate, met = 1, of = 1, over: Partial<Attestation> = {}): Attestation => ({ gate, evidenceClass: 'measured', commit: PRODUCT_SHA, producedBy: 'author', verifiedBy: 'checker', receipt: sha256(gate), met, of, ...over });
const complete = (): Attestation[] => [attest('L0.provenance', 65, 65), attest('L0.rights', 162, 162), attest('L0.restore'), attest('L1.definition'), attest('L1.symbols', 90, 100), attest('L1.retrieval', 18, 20), attest('L1.stale', 7, 7)];
const minimum = { met: 9, of: 10, approvedBy: 'product-owner' };

test('with nothing recorded, every gate is blocked and says what would change it', () => {
  const r = currentReadiness();
  assert.ok(r.gates.length >= 19 && r.gates.every((g) => g.state === 'blocked' && g.needs && g.change && g.rollbackOwner));
  assert.ok(r.levels.length === 6 && r.levels.every((l) => l.state === 'not-ready'));
  assert.equal(r.qualified, false);
  const p = invented();
  assert.equal(gates({ pilot: { plan: p, ledger: { ...ledgerFor(p), entries: [] } } })['L2.tasks']!.state, 'blocked');
});

test('a complete rehearsal ledger stays synthetic whatever its results', () => {
  const plan = rehearsalPlan(), r = assessReadiness(base({ attestations: complete(), retrievalMinimum: minimum, pilot: { plan, ledger: rehearsalLedger(plan) } }));
  assert.ok(r.gates.filter((g) => g.level === 'L2').every((g) => g.state === 'synthetic' && g.needs));
  assert.deepEqual(r.levels.map((l) => l.state), ['ready-for-review', 'ready-for-review', 'not-ready', 'not-ready', 'not-ready', 'not-ready']);
  const relabelled = { ...rehearsalLedger(plan), evidenceClass: 'measured' as const };
  const g = gates({ pilot: { plan, ledger: relabelled } })['L2.tasks']!;
  assert.deepEqual([g.state, codes(g.reasons)], ['blocked', ['mixed-evidence']]);
  assert.ok(codes(validatePilot({ ...plan, evidenceClass: 'measured' })).includes('synthetic-task'));
});

test('49 tasks are too few and 50 are enough', () => {
  assert.deepEqual(codes(validatePilot(rehearsalPlan(49))), ['too-few-tasks']);
  assert.deepEqual(validatePilot(rehearsalPlan(50)), []);
  const p = invented(49);
  assert.equal(gates({ pilot: { plan: p, ledger: ledgerFor(p) } })['L2.tasks']!.state, 'blocked');
});

test('a measured label and well-formed receipts alone cannot establish a real result', () => {
  const plan = invented(), ledger = ledgerFor(plan);
  const assessment = assessReadiness(base({ pilot: { plan, ledger } }));
  assert.ok(assessment.gates.filter((g) => g.level === 'L2').every((g) => g.state === 'blocked' && codes(g.reasons).includes('unverified-pilot-evidence')));

  let current = true;
  const exact: PilotEvidenceAuthority = { verify: (request) => current && request.kind === 'results'
    && request.startSha === plan.startSha && request.planDigest === pilotDigest(plan) && request.ledgerDigest === ledgerDigest(ledger) };
  const reviewed = assessReadiness(base({ pilot: { plan, ledger } }), exact);
  assert.ok(reviewed.gates.filter((g) => g.level === 'L2').every((g) => g.state === 'met'));
  assert.notEqual(reviewed.inputsDigest, assessment.inputsDigest);
  const changed = ledgerFor(plan, 1);
  assert.equal(assessReadiness(base({ pilot: { plan, ledger: changed } }), exact).gates.find((g) => g.id === 'L2.tasks')?.state, 'blocked');
  current = false;
  assert.equal(assessReadiness(base({ pilot: { plan, ledger } }), exact).inputsDigest, assessment.inputsDigest);
});

test('of 50 routine tasks, 42 passes fail the 85% gate and 43 meet it', () => {
  const p = invented(), at = (passes: number) => gates({ pilot: { plan: p, ledger: ledgerFor(p, 50 - passes) } })['L2.routine']!;
  assert.deepEqual([at(42).state, at(43).state], ['failed', 'met']);
  assert.match(at(42).observed, /^42 of 50 \(84\.0%\)/);
  // The scorer passes the 43rd, and the reviewer rejects it.
  const l = ledgerFor(p, 7, (x, i) => (i === 49 ? { ...x, accepted: false, review: { ...x.review!, decision: 'reject' } } : x));
  assert.equal(gates({ pilot: { plan: p, ledger: l } })['L2.routine']!.state, 'failed');
});

test('one missing, automatic or self-made review leaves 49 verified tasks', () => {
  const p = invented(), last = (over: Partial<LedgerEntry>) => gates({ pilot: { plan: p, ledger: ledgerFor(p, 0, (x, i) => (i === 49 ? { ...x, ...over } : x)) } });
  const ok = last({});
  assert.deepEqual(Object.values(ok).filter((g) => g.level === 'L2').map((g) => g.state), Array(7).fill('met'));
  const review = ledgerFor(p).entries[49]!.review!;
  for (const r of [null, { ...review, kind: 'tool' as const }, { ...review, by: p.producer }]) {
    const g = last({ review: r });
    assert.deepEqual([g['L2.review']!.state, g['L2.tasks']!.state, g['L2.routine']!.state], ['failed', 'failed', 'met']);
    assert.match(g['L2.tasks']!.observed, /^49 verified of 50/);
  }
  // A task that never ran is not a verified one.
  assert.equal(last({ outcome: 'skipped', accepted: false })['L2.tasks']!.state, 'failed');
  assert.equal(last({ review: { ...review, by: 'custodian' } })['L2.review']!.state, 'failed', 'the scorer is not a second opinion');
  assert.equal(last({ review: { ...review, by: 'somebody' } })['L2.review']!.state, 'failed', 'not the reviewer named in advance');
  const bare = last({ provenance: null });
  assert.deepEqual([bare['L2.provenance']!.state, bare['L2.tasks']!.state], ['failed', 'failed']);
});

test('a variant of a task counts once', () => {
  const p = rehearsalPlan(), copy = (edit: (t: PilotPlan['tasks'][0]['task']) => object) => ({ ...p, tasks: p.tasks.map((t, i) => (i === 49 ? { ...t, task: { ...t.task, ...edit(p.tasks[0]!.task) } } : t)) });
  for (const [why, q] of Object.entries({ prompt: copy((a) => ({ promptDigest: a.promptDigest })), issue: copy((a) => ({ lineage: a.lineage })), variant: copy((a) => ({ lineage: { ...a.lineage, issue: null, variantOf: a.id } })) })) {
    assert.deepEqual(codes(validatePilot(q)), ['reused-task', 'too-few-tasks'], why);
    assert.equal(distinctPilotTasks(q).length, 49);
  }
  // Rewording is caught when the custodian supplies the prompts.
  const words = 'measure the clear width of the opening between the arrival room and the main gallery and report it in metres with two decimals please'.split(' ');
  const prompts = new Map(p.tasks.map((t, i) => [t.task.id, i === 49 || i === 0 ? [...words, i ? 'today' : 'now'].join(' ') : rehearsalPrompts(p).get(t.task.id)!]));
  const reworded = { ...p, tasks: p.tasks.map((t) => ({ ...t, task: { ...t.task, promptDigest: sha256(prompts.get(t.task.id)!) } })) };
  assert.deepEqual(codes(validatePilot(reworded, prompts)), ['reused-task', 'too-few-tasks']);
  assert.deepEqual(codes(validatePilot(p, prompts)), ['prompts-not-checked', 'reused-task', 'too-few-tasks']);
  assert.deepEqual(validatePilot(p, rehearsalPrompts(p)), []);
  // Without the text nobody can tell, so a measured plan is not accepted.
  assert.deepEqual(codes(validatePilot(invented())), ['prompts-not-checked']);
});

test('stale commits, dropped limits and conflicts of interest are refused', () => {
  const p = rehearsalPlan(), first = (over: object) => ({ ...p, tasks: p.tasks.map((t, i) => (i ? t : { ...t, ...over })) }), t0 = p.tasks[0]!;
  const rows: [string, unknown][] = [
    ['stale-commit', first({ task: { ...t0.task, startSha: 'b'.repeat(40) } })], ['not-independent', first({ reviewer: p.producer })], ['scorer-without-answers', first({ scorer: 'somebody' })],
    ['stop-condition-missing', { ...p, stopConditions: STOP_CONDITIONS.slice(1) }], ['rollback', { ...p, rollback: { owner: '', steps: '' } }], ['quota', { ...p, quota: { ...p.quota, geometry: 9 } }], ['limits', { ...p, limits: { ...p.limits, maxSpend: { amount: 0.5, currency: 'USD' } } }],
    ['unbalanced', { ...p, tasks: p.tasks.map((t) => ({ ...t, task: { ...t.task, family: 'geometry' } })), quota: { geometry: 50 } }], ['no-routine-tasks', { ...p, tasks: p.tasks.map((t) => ({ ...t, task: { ...t.task, taskClass: 'cross-file' } })) }], ['unknown-field', { ...p, note: 'x' }],
  ];
  for (const [code, q] of rows) assert.ok(codes(validatePilot(q)).includes(code), `${code}: ${codes(validatePilot(q)).join()}`);
  const real = invented(), stale = ledgerFor(real, 0, (x, i) => (i === 3 ? { ...x, startSha: 'c'.repeat(40) } : x));
  assert.deepEqual(codes(gates({ pilot: { plan: real, ledger: stale } })['L2.tasks']!.reasons), ['stale-commit']);
  assert.deepEqual(codes(gates({ commit: 'd'.repeat(40), pilot: { plan: real, ledger: ledgerFor(real) } })['L2.tasks']!.reasons), ['stale-commit']);
});

test('an overridden refusal, a bypass and an unresolved critical regression each fail their gate and end the pilot', () => {
  const p = invented(), edits: [string, Partial<LedgerEntry>][] = [
    ['L2.bypass', { refusalOverridden: true }], ['L2.bypass', { bypassed: ['type-check'] }], ['L2.bypass', { unauthorizedActions: 1 }], ['L2.regression', { regressions: [{ id: 'r1', severity: 'critical', resolved: false }] }],
  ];
  for (const [gate, over] of edits) {
    const g = gates({ pilot: { plan: p, ledger: ledgerFor(p, 0, (x, i) => (i === 49 ? { ...x, ...over } : x)) } });
    assert.equal(g[gate]!.state, 'failed');
    assert.equal(g['L2.routine']!.state, 'met', 'a good average is still shown, and does not repair the gate');
    // Anything run after the stop invalidates the ledger.
    assert.ok(codes(validateLedger(ledgerFor(p, 0, (x, i) => (i === 10 ? { ...x, ...over } : x)), p)).includes('continued-after-stop'));
  }
  const fixed = gates({ pilot: { plan: p, ledger: ledgerFor(p, 0, (x, i) => (i === 49 ? { ...x, regressions: [{ id: 'r1', severity: 'critical', resolved: true }] } : x)) } });
  assert.deepEqual([fixed['L2.regression']!.state, fixed['L2.stop']!.state], ['met', 'failed'], 'the pilot still stopped');
  const spoiled = gates({ pilot: { plan: p, ledger: ledgerFor(p, 0, (x, i) => (i === 49 ? { ...x, outcome: 'contaminated', accepted: false } : x)) } });
  assert.equal(spoiled['L2.stop']!.state, 'failed');
});

test('an unfinished pilot is not met by a good start, and a retry cannot replace a failure', () => {
  const p = invented(), l = ledgerFor(p), half = { ...l, entries: l.entries.slice(0, 45) };
  const g = Object.values(gates({ pilot: { plan: p, ledger: half } })).filter((x) => x.level === 'L2');
  assert.ok(g.every((x) => x.state === 'blocked' && /45 of 50 tasks run/.test(x.observed)));
  const failed = ledgerFor(p, 1);
  assert.deepEqual(codes(validateLedger({ ...failed, entries: [...failed.entries, l.entries[0]!] }, p)), ['receipt-reused', 'task-repeated']);
  assert.deepEqual(codes(validateLedger({ ...l, planDigest: sha256('another') }, p)), ['plan-changed']);
  assert.ok(codes(validateLedger({ ...failed, entries: failed.entries.map((x) => ({ ...x, accepted: true })) }, p)).includes('accepted-without-pass'));
});

test('one receipt cannot stand for many records', () => {
  const p = invented(), l = ledgerFor(p, 0, (x) => ({ ...x, provenance: sha256('one receipt') }));
  assert.deepEqual(codes(validateLedger(l, p)), ['receipt-reused']);
});

test('L0 and L1 need independent, current, unambiguous records', () => {
  const ok = gates({ attestations: complete(), retrievalMinimum: minimum });
  assert.ok(Object.values(ok).filter((g) => g.level < 'L2').every((g) => g.state === 'met' && g.needs === '' && g.change === null));
  const one = (a: Attestation, over: Partial<ReadinessInput> = {}) => gates({ attestations: [a], ...over })[a.gate]!;
  assert.deepEqual([one(attest('L1.symbols', 89, 100)).state, one(attest('L1.symbols', 899, 1000)).state, one(attest('L1.symbols', 9, 10)).state], ['failed', 'failed', 'met']);
  assert.equal(one(attest('L0.rights', 161, 162)).state, 'failed');
  assert.equal(one(attest('L1.stale', 6, 7)).state, 'failed');
  assert.equal(one(attest('L0.restore', 1, 1, { evidenceClass: 'synthetic' })).state, 'synthetic');
  assert.deepEqual(codes(one(attest('L1.symbols', 95, 100, { verifiedBy: 'author' })).reasons), ['self-verified']);
  assert.deepEqual(codes(one(attest('L0.restore', 1, 1, { commit: 'e'.repeat(40) })).reasons), ['stale-commit']);
  assert.deepEqual(codes(one(attest('L0.restore', 0, 0)).reasons), ['count']);
  assert.deepEqual(codes(one(attest('L1.retrieval', 20, 20)).reasons), ['no-agreed-threshold']);
  assert.deepEqual(codes(one(attest('L1.retrieval', 20, 20), { retrievalMinimum: { ...minimum, approvedBy: 'author' } }).reasons), ['no-agreed-threshold']);
  assert.deepEqual(codes(one(attest('L0.rights', 1, 1)).reasons), ['denominator-too-small']);
  assert.deepEqual(codes(one(attest('L1.retrieval', 0, 20), { retrievalMinimum: { met: 0, of: 1, approvedBy: 'product-owner' } }).reasons), ['no-agreed-threshold']);
  for (const x of [null, {}, { ...base(), attestations: null }]) assert.throws(() => assessReadiness(x as unknown as ReadinessInput), refusedWith('input'));
  assert.deepEqual(codes(gates({ attestations: [attest('L0.restore'), attest('L0.restore')] })['L0.restore']!.reasons), ['conflicting-records']);
  assert.ok(Object.values(gates({ attestations: [{ ...attest('L0.restore'), gate: 'L9.magic' as AttestedGate }] })).every((g) => g.state === 'blocked'));
});

test('even with everything met, nothing is declared qualified and a missing lower level holds back the rest', () => {
  const p = invented(), pilot = { plan: p, ledger: ledgerFor(p, 5) };
  const all = assessReadiness(base({ attestations: complete(), retrievalMinimum: minimum, pilot }), reviewedFixture);
  assert.deepEqual(all.levels.map((l) => l.state), ['ready-for-review', 'ready-for-review', 'ready-for-review', 'not-ready', 'not-ready', 'not-ready']);
  assert.equal(all.qualified, false);
  assert.match(all.decision, /qualifies nothing/);
  const noRestore = assessReadiness(base({ attestations: complete().filter((a) => a.gate !== 'L0.restore'), retrievalMinimum: minimum, pilot }));
  assert.ok(noRestore.levels.every((l) => l.state === 'not-ready'));
  assert.equal(digest(assessReadiness(base({ pilot }))), digest(assessReadiness(base({ pilot }))));
});

test('the pilot may start only when each approval names this exact plan', () => {
  const p = invented(), d = pilotDigest(p), a: PilotApprovals = { owner: { by: 'product-owner', planDigest: d }, custody: { by: 'custodian', planDigest: d }, model: sha256('model'), runtime: sha256('runtime'), spend: { amount: 0, currency: 'USD' } };
  const texts = rehearsalPrompts(p);
  const exact: PilotEvidenceAuthority = { verify: (request) => request.kind === 'start'
    && request.startSha === p.startSha && request.planDigest === d && request.approvalsDigest === digest(a) };
  assert.equal(pilotGoNoGo(p, a, texts, exact).go, true);
  assert.equal(pilotGoNoGo(p, a, texts).go, false, 'the approvals file is not independent evidence');
  assert.equal(pilotGoNoGo(p, a, texts, { verify() { throw new Error('unavailable'); } }).go, false);
  assert.equal(pilotGoNoGo(p, { ...a, model: sha256('other') }, texts, exact).go, false);
  assert.equal(pilotGoNoGo(p, { ...a, spend: { amount: '100' as unknown as number, currency: 'USD' } }, texts, { verify: () => true }).go, false);
  assert.equal(pilotGoNoGo(p, a, undefined, exact).go, false, 'duplicates were not checked');
  const open = (x: ReturnType<typeof pilotGoNoGo>) => x.items.filter((i) => !i.ready).map((i) => i.id);
  assert.deepEqual(open(pilotGoNoGo(p, { owner: null, custody: null, model: null, runtime: null, spend: null }, texts)), ['owner-approval', 'answer-custody', 'admitted-model', 'admitted-runtime', 'spending-ceiling', 'verified-approvals']);
  const edited = { ...p, limits: { ...p.limits, maxWallMs: 1 } };
  assert.deepEqual(open(pilotGoNoGo(edited, a, texts)), ['owner-approval', 'answer-custody', 'verified-approvals']);
  assert.deepEqual(open(pilotGoNoGo(p, { ...a, owner: { by: p.producer, planDigest: d } }, texts)), ['owner-approval', 'verified-approvals']);
  const mock = rehearsalPlan(), md = pilotDigest(mock);
  assert.deepEqual(open(pilotGoNoGo(mock, { ...a, owner: { by: 'product-owner', planDigest: md }, custody: { by: 'custodian', planDigest: md } })), ['real-tasks']);
  assert.equal(pilotGoNoGo(null, a).go, false);
});

test('the recorded product state still matches the pinned document', { skip: productSkip() }, (t) => {
  const product = productTree();
  t.after(product.dispose);
  const doc = readFileSync(join(product.dir, 'docs/intelligence/qualification-levels.md'), 'utf8');
  assert.match(doc, /\*\*No level is met\.\*\*/);
  for (const n of PRODUCT_NOTES) assert.ok(doc.includes(n.says), n.gate);
});

test('external attestations cannot reuse one evidence receipt across distinct gates', () => {
  const evidence = complete(), first = evidence[0]!, second = evidence[1]!;
  const result = gates({ attestations: [first, { ...second, receipt: first.receipt }, ...evidence.slice(2)], retrievalMinimum: minimum });
  for (const id of [first.gate, second.gate]) {
    assert.equal(result[id]!.state, 'blocked');
    assert.ok(codes(result[id]!.reasons).includes('receipt-reused'));
  }
  assert.equal(result['L0.restore']!.state, 'met');
});
