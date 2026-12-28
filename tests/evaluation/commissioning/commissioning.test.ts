import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { main } from '../../../src/cli/main.ts';
import { ManualClock } from '../../../src/core/clock.ts';
import { sha256 } from '../../../src/core/digest.ts';
import { APPROVAL_ITEMS, CONTRACTS_READ_AT, livePreflight, PREFLIGHT, rehearsalPreflight } from '../../../src/evaluation/commissioning/preflight.ts';
import { EphemeralStore, Generations, SMOKE_CASES, UNINSTALL_STEPS, Uninstall } from '../../../src/evaluation/commissioning/rehearsal.ts';
import { STOP_PLAN, TRIGGERS } from '../../../src/evaluation/commissioning/stop-plan.ts';
import { deniedTargets } from '../../../src/net/guard.ts';
import { PRODUCT_SHA } from '../../../src/product/pin.ts';
import { llamaGateway } from '../../../src/testing/fake-llama-server.ts';
import { CANDIDATE, commissioningProfile, fixtureApprovals, fixtureScope, PREVIOUS, runScenario, type Scenario, SCENARIOS } from '../../../src/testing/synthetic-commissioning.ts';

const profile = commissioningProfile();
const { backend } = llamaGateway({ profile });
const scope = fixtureScope(profile);
const now = new ManualClock().now();

test('the current pin is BLOCKED, and names each missing decision with its verifier and rollback', () => {
  assert.equal(PRODUCT_SHA, CONTRACTS_READ_AT, 'after a pin change, read the product contracts again before touching this');
  const live = livePreflight({ ...profile, format: 'gguf' }, { ...backend }, ['test-events', 'repair']);
  assert.deepEqual([live.status, live.eligible, live.missing], ['BLOCKED', false, PREFLIGHT.map((i) => i.id)]);
  assert.deepEqual(live.items.map((i) => i.code), ['UNSUPPORTED_BY_PRODUCT', 'UNSUPPORTED_BY_PRODUCT', 'DISABLED_HERE', 'NO_REVIEWED_KEY', ...APPROVAL_ITEMS.map(() => 'MISSING')]);
  assert.deepEqual(APPROVAL_ITEMS.map((i) => i.id), ['rights', 'retrieval', 'model-installation', 'hardware-use', 'inference', 'benchmark', 'retention']);
  for (const i of live.items) {
    assert.ok(i.needs && i.decidedBy && i.verifiedBy && i.rollback.action && i.rollback.evidence && i.upstream, i.id);
    assert.notEqual(i.decidedBy, i.verifiedBy, i.id);
  }
});

test('rehearsals leave the live answer as it was', async () => {
  const before = livePreflight(profile, backend, null).digest;
  for (const name of ['clean', 'containment-failure'] as const) await runScenario(name);
  assert.equal(livePreflight(profile, backend, null).digest, before);
});

test('nothing handed to the live preflight can unblock it', () => {
  const complete = fixtureApprovals(scope, now);
  for (const kinds of [null, [], ['checkpoint', 'runtime']]) {
    for (const p of [profile, { ...profile, format: 'gguf' as const }]) {
      const live = livePreflight(p, backend, kinds, complete);
      assert.deepEqual([live.status, live.eligible, live.missing.length], ['BLOCKED', false, PREFLIGHT.length]);
      assert.ok(live.items.filter((i) => i.kind === 'approval').every((i) => i.code === 'UNVERIFIABLE'));
    }
  }
  assert.equal(livePreflight(profile, backend, ['checkpoint']).items[0]!.code, 'READ_CONTRACT_AGAIN');
});

test('a rehearsal approval must be complete, current, independent and about this exact run', () => {
  const codeFor = (overrides: object, at = now) => rehearsalPreflight(fixtureApprovals(scope, now, overrides), scope, at).map((i) => i.code);
  const all = (code: string) => APPROVAL_ITEMS.map(() => code);
  assert.deepEqual(codeFor({}), all('OK'));
  assert.deepEqual(codeFor({ epoch: 2 }), all('STALE_KEY'));
  assert.deepEqual(codeFor({ registryDigest: 'a'.repeat(64) }), all('STALE_REGISTRY'));
  for (const o of [{ profileDigest: 'a'.repeat(64) }, { suiteDigest: 'a'.repeat(64) }, { productSha: 'a'.repeat(40) }]) assert.deepEqual(codeFor(o), all('WRONG_SCOPE'));
  assert.deepEqual(codeFor({ verifiedBy: 'owner' }), all('NOT_INDEPENDENT'));
  assert.deepEqual(codeFor({ verifiedBy: 'operator' }), all('NOT_INDEPENDENT'));
  assert.deepEqual(codeFor({}, now - 1), all('EXPIRED'));
  assert.deepEqual(codeFor({}, now + 3_600_000), all('EXPIRED'));
  assert.deepEqual(codeFor({ verifiedBy: 'owner ' }), all('INVALID'), 'a space does not make another person');
  assert.deepEqual(codeFor({ origin: 'live' }), all('INVALID'));
  assert.deepEqual(codeFor({ signature: 'x' }), all('INVALID'));
  const swapped = fixtureApprovals(scope, now);
  assert.equal(rehearsalPreflight({ ...swapped, rights: swapped['retention'] }, scope, now)[0]!.code, 'WRONG_ITEM');
  assert.equal(rehearsalPreflight({}, scope, now).every((i) => i.code === 'MISSING'), true);
});

test('each scenario stops where it should, and ends on an allowed generation or on none', async () => {
  const expected: Record<Scenario, [string | null, string | null, string, number, string | null, boolean]> = {
    // trigger, code, health, smoke cases run, active afterwards, candidate quarantined
    clean: [null, null, 'passed', 3, PREVIOUS, false],
    'absent-grant': ['missing-approval', 'MISSING', 'not-run', 0, PREVIOUS, false],
    'key-rotation': ['missing-approval', 'STALE_KEY', 'not-run', 0, PREVIOUS, false],
    'stale-registry': ['missing-approval', 'STALE_REGISTRY', 'not-run', 0, PREVIOUS, false],
    'digest-mismatch': ['digest-mismatch', 'IDENTITY_MISMATCH', 'failed', 0, PREVIOUS, true],
    'memory-pressure': ['memory-pressure', 'INSUFFICIENT_MEMORY', 'failed', 0, PREVIOUS, false],
    'unsafe-output': ['unsafe-output', 'UNKNOWN_TOOL', 'passed', 3, PREVIOUS, true],
    'failed-smoke-case': ['degraded-accuracy', 'WRONG_ANSWER', 'passed', 2, PREVIOUS, true],
    'revoked-during-run': ['revoked-rights', 'ADMISSION_STALE', 'passed', 1, PREVIOUS, true],
    'containment-failure': ['containment-failure', 'CONNECTION_ATTEMPTED', 'passed', 1, null, true],
    'interrupted-uninstall': [null, null, 'passed', 3, PREVIOUS, true],
    'disabled-backend': ['missing-approval', 'BACKEND_DISABLED', 'not-run', 0, PREVIOUS, false],
    'revoked-rollback-target': ['degraded-accuracy', 'WRONG_ANSWER', 'passed', 2, null, true],
    'unconfirmed-release': ['unsafe-output', 'PROTOCOL_ERROR', 'passed', 2, null, true],
    'server-down': ['runtime-failure', 'RUNTIME_UNAVAILABLE', 'failed', 0, PREVIOUS, false],
    'interrupted-startup': ['runtime-failure', 'LOAD_FAILED', 'failed', 0, PREVIOUS, false],
    'connection-during-failed-load': ['containment-failure', 'CONNECTION_ATTEMPTED', 'failed', 0, null, true],
    'connection-during-unload': ['containment-failure', 'CONNECTION_ATTEMPTED', 'passed', 3, null, true],
    'quarantined-candidate': ['revoked-rights', 'GENERATION_REFUSED', 'not-run', 0, PREVIOUS, true],
    'foreign-scope': ['missing-approval', 'WRONG_SCOPE', 'not-run', 0, PREVIOUS, false],
  };
  for (const name of SCENARIOS) {
    const r = await runScenario(name);
    assert.deepEqual([r.stop?.trigger ?? null, r.stop?.code ?? null, r.health, r.smoke.length, r.activeAfter, r.quarantined.includes(CANDIDATE)], expected[name], name);
    assert.deepEqual([r.promoted, r.evidence], [expected[name][0] === null || name === 'connection-during-unload', 'synthetic'], name);
    assert.deepEqual(r.left, { prompts: 0, outputs: 0, cache: 0 }, name);
    assert.equal(r.uninstall.complete, name !== 'unconfirmed-release', name);
    assert.equal(r.outcome, expected[name][0] === null ? 'completed' : 'stopped', name);
    for (const i of r.preflight) {
      assert.ok(i.verifiedBy && i.rollback, i.id);
      if (i.code !== 'MISSING') assert.deepEqual(i.approval, { decidedBy: 'owner', verifiedBy: 'verifier', evidenceDigest: sha256(`evidence ${i.id}`), rollbackDigest: sha256(`rollback ${i.id}`) }, i.id);
    }
    assert.equal(r.preflight.length, APPROVAL_ITEMS.length, name);
    const text = JSON.stringify(r);
    for (const c of SMOKE_CASES) assert.ok(!text.includes(JSON.stringify(c.prompt).slice(1, -1)), 'a report holds no prompt');
  }
});

test('an uninstall interrupted at any step is finished later, and the candidate stays out', async () => {
  for (const step of UNINSTALL_STEPS) {
    const store = new EphemeralStore();
    const r = await runScenario('interrupted-uninstall', { store, interruptBefore: step });
    assert.deepEqual([r.uninstall.interruptedBefore, r.uninstall.journal, r.activeAfter, r.quarantined], [step, UNINSTALL_STEPS, PREVIOUS, [CANDIDATE]], step);
    assert.equal(store.count('prompt') + store.count('output') + store.count('cache'), 0);
  }
  const done: string[] = [];
  let stuck = true;
  const work = Object.fromEntries(UNINSTALL_STEPS.map((s) => [s, () => { if (s === 'end-session' && stuck) throw new Error('stuck'); done.push(s); }])) as ConstructorParameters<typeof Uninstall>[0];
  const u = new Uninstall(work);
  assert.equal(await u.run(), false);
  assert.deepEqual(done, UNINSTALL_STEPS.slice(1), 'a stuck runtime does not keep the prompts alive');
  stuck = false;
  assert.equal(await u.run(), true);
  assert.equal(done.length, UNINSTALL_STEPS.length, 'no step is done twice');
});

test('a revoked or quarantined generation can be neither promoted nor returned to', () => {
  const g = new Generations(PREVIOUS);
  g.promote(CANDIDATE);
  g.revoke(PREVIOUS);
  assert.equal(g.active, CANDIDATE);
  assert.equal(g.rollback(), null);
  g.quarantine(CANDIDATE);
  assert.throws(() => g.promote(CANDIDATE), /GENERATION_REFUSED/);
  assert.throws(() => g.promote(PREVIOUS), /GENERATION_REFUSED/);
  assert.equal(new Generations(null).rollback(), null);
  const serving = (act: (g: Generations) => void) => { const h = new Generations(PREVIOUS); h.promote(CANDIDATE); act(h); return h.active; };
  assert.equal(serving((h) => h.revoke(CANDIDATE)), null);
  assert.equal(serving((h) => h.quarantine(CANDIDATE)), null);
});

test('a containment failure stays disabled for every later run', async () => {
  const generations = new Generations(PREVIOUS);
  await runScenario('containment-failure', { generations });
  assert.deepEqual([generations.disabled, generations.active], [true, null]);
  assert.equal((await runScenario('absent-grant', { generations })).activeAfter, null);
  assert.equal((await runScenario('clean', { generations })).stop?.code, 'GENERATION_REFUSED');
  assert.throws(() => generations.promote('candidate-2'), /GENERATION_REFUSED/);
});

test('an unexpected error is reported only after everything is cleaned up', async () => {
  const boom = () => { throw new TypeError('boom'); };
  const after = (n: number) => { let calls = 0; const good = fixtureScope(profile); return () => (++calls > n ? boom() : good); };
  for (const [what, n] of [['at the first check', 0], ['between two cases', 2], ['before the promotion', 4]] as const) {
    const [generations, store] = [new Generations(PREVIOUS), new EphemeralStore()];
    await assert.rejects(runScenario('clean', { generations, store, override: { scope: after(n) } }), /boom/, what);
    assert.deepEqual([generations.active, generations.disabled, generations.quarantined], [null, true, [CANDIDATE]], what);
    assert.equal(store.count('prompt') + store.count('output') + store.count('cache'), 0, what);
  }
  const interrupted = await runScenario('clean', { override: { interruptUninstall: boom } });
  assert.deepEqual([interrupted.uninstall.interruptedBefore, interrupted.uninstall.complete, interrupted.activeAfter, interrupted.quarantined], ['end-session', true, PREVIOUS, [CANDIDATE]]);
  let reads = 0;
  const unreadable = await runScenario('clean', { override: { refusedConnections: () => (reads++ ? boom() : 0) } });
  assert.deepEqual([unreadable.stop?.trigger, unreadable.activeAfter], ['containment-failure', null], 'a count nobody can read is not zero');
  await assert.rejects(runScenario('clean', { override: { candidate: PREVIOUS } }), /INVALID_REQUEST/);
});

test('approvals are read again before the promotion, and prompts really were stored before the purge', async () => {
  let calls = 0;
  const store = new EphemeralStore();
  const seen: number[] = [];
  const r = await runScenario('clean', { store, override: {
    scope: () => fixtureScope(profile, ++calls > 4 ? 2 : 1),
    interruptUninstall: (step) => { if (step === 'purge-prompts') seen.push(store.count('prompt'), store.count('output'), store.count('cache')); return false; },
  } });
  assert.deepEqual([calls, r.promoted, r.stop?.code, r.smoke.length], [5, false, 'STALE_KEY', 3]);
  assert.deepEqual(seen, [3, 3, 3]);
  class Leaky extends EphemeralStore { override purge(kind: 'prompt' | 'output' | 'cache'): void { if (kind !== 'cache') super.purge(kind); } }
  const leaky = await runScenario('clean', { store: new Leaky() });
  assert.deepEqual([leaky.outcome, leaky.uninstall.complete, leaky.activeAfter, leaky.left.cache], ['stopped', false, null, 3], 'a purge that did nothing is noticed');
});

test('every trigger has a complete stop rule, and a containment failure never falls back', () => {
  assert.deepEqual(Object.keys(STOP_PLAN).sort(), [...TRIGGERS].sort());
  for (const r of Object.values(STOP_PLAN)) assert.ok(r.detectedBy && r.stop && r.rollback && r.evidence && r.restartNeeds);
  assert.match(STOP_PLAN['containment-failure'].rollback, /^Disabled/);
});

test('the CLI exits BLOCKED for real and rehearses only with --fixture', async () => {
  const run = async (argv: string[]) => { let text = ''; const exit = await main(argv, { print: (t) => { text = t; }, env: {} }); return { exit, text, result: JSON.parse(text) }; };
  const real = await run(['commissioning', '--offline']);
  assert.deepEqual([real.exit, real.result.code, real.result.data.live.status, real.result.fixture], [2, 'BLOCKED', 'BLOCKED', false]);
  const a = await run(['commissioning', '--offline', '--fixture']);
  assert.equal(a.text, (await run(['commissioning', '--offline', '--fixture'])).text);
  assert.deepEqual([a.exit, a.result.data.live.status, a.result.data.live.eligible, a.result.data.rehearsals.length], [0, 'BLOCKED', false, SCENARIOS.length]);
  assert.equal((await run(['commissioning', '--offline', '--fixture', '--product', '.'])).result.code, 'BAD_ARGUMENTS');
  assert.deepEqual(deniedTargets(), []);
});

test('the page covers every decision with the right people, leaves it empty, and names real scenarios', () => {
  const page = readFileSync(new URL('../../../docs/commissioning.md', import.meta.url), 'utf8'), sheet = page.slice(page.indexOf('## Decision sheet'), page.indexOf('## Live procedure'));
  const rows = sheet.split('\n').filter((l) => l.includes('`')).map((l) => l.split('|').map((c) => c.trim()));
  for (const i of APPROVAL_ITEMS) {
    const own = rows.filter((r) => r[2] === `\`${i.id}\``);
    assert.ok(own.length, i.id);
    for (const r of own) assert.deepEqual(r.slice(3), [i.decidedBy, i.verifiedBy, '', ''], i.id);
  }
  const shown = page.slice(page.indexOf('### What the rehearsal shows'), page.indexOf('## Decision sheet')).split('\n').filter((l) => l.startsWith('| ')).flatMap((l) => [...l.matchAll(/`([a-z-]+)`/g)].map((m) => m[1]!));
  assert.ok(shown.length > 10);
  assert.deepEqual(shown.filter((s) => !(SCENARIOS as readonly string[]).includes(s)), []);
  assert.ok(page.includes(`This runs ${SCENARIOS.length} scenarios`));
});
