// From an issue to a verified patch and a note, on a synthetic repository. The models are scripted; retrieval, the sandbox and the memory are the real ones.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ask, exactSources } from '../../src/assistant/index.ts';
import type { InferencePort } from '../../src/assistant/index.ts';
import { ManualClock, systemClock } from '../../src/core/clock.ts';
import { openIndex, retrievalSymbols } from '../../src/index/index.ts';
import { MemoryReader } from '../../src/memory/reader.ts';
import type { Recall } from '../../src/memory/reader.ts';
import { evidenceProblems, recordId } from '../../src/memory/records.ts';
import type { MemoryRecord } from '../../src/memory/records.ts';
import { LIMITS, memoryDraft, work } from '../../src/orchestration/index.ts';
import type { Issue, Plan, Ports } from '../../src/orchestration/index.ts';
import { sha256 } from '../../src/policy/index.ts';
import { git } from '../../src/product/git.ts';
import { buildInventory, GitObjectReader } from '../../src/product/index.ts';
import { FIXED, REGRESSION, shop, SRC, TEST } from '../execution/helpers.ts';
import { FakeAuthority, hex } from '../memory/fixtures.ts';
import { needsProduct, product } from '../product/support.ts';

const TEXT = `Why is the result of \`${SRC}#feet\` too small?`;
const inference: InferencePort = {
  async generate({ prompt }) {
    const { excerpts } = JSON.parse(prompt) as { excerpts: { id: string; path: string; lines: [number, string][] }[] };
    const e = excerpts.find((x) => x.path === SRC)!, [line, quote] = e.lines.find(([, l]) => l.includes('m * 3'))!;
    return { ok: true, output: { kind: 'json', value: { status: 'answered', claims: [{ text: '`feet` multiplies by 3.', citations: [{ excerpt: e.id, startLine: line, endLine: line, quote }] }], contradictions: [], uncertainty: [] } } };
  },
};

async function rig(over: Partial<Ports> = {}) {
  const s = await shop({ files: { 'package.json': '{}' } });
  const reader = new GitObjectReader(s.repo.dir, s.repo.head);
  const index = await openIndex(reader, (await buildInventory(reader, undefined, product())).inventory, product());
  const scope = { principal: 'agent', project: 'synthetic' };
  const retrieval = exactSources(retrievalSymbols(index).records, { ...scope, mayRead: () => true });
  const issue: Issue = { id: 'units-1', text: TEXT, baseSha: s.repo.head, paths: [SRC], tests: [TEST], component: 'lens/units' };
  const plan: Plan = { approach: 'Divide by the length of a foot.', cites: ['E1'], testPatch: s.testPatch, expectedFailures: ['one foot'] };
  const seen = { rejected: [] as (readonly string[])[], submitted: 0 };
  const ports: Ports = {
    clock: systemClock, stopped: () => false, vouched: () => [], authorize: () => ({ granted: true, writer: 'agent-geometry-1', reason: 'rehearsal' }),
    ask: async (question) => ({ value: await ask({ index, retrieval, inference }, { ...scope, productSha: s.repo.head, question }), spent: { inputTokens: 10, outputTokens: 5 } }),
    recall: () => ({ status: 'insufficient-evidence' }), research: () => [],
    plan: async () => ({ value: plan, spent: { inputTokens: 100, outputTokens: 20 } }),
    repair: async ({ rejected }) => { seen.rejected.push(rejected); return { value: s.fix(FIXED), spent: { inputTokens: 200, outputTokens: 30 } }; },
    engineering: { issued: (d) => s.engineering.issued(d), submit: (w) => { seen.submitted++; return s.engineering.submit(s.submission(w)); } }, ...over,
  };
  return { ...s, issue, plan, ports, seen };
}
/** What a person does by hand: commits exactly this patch. */
function commit(dir: string, base: string, tree: string) {
  const env = Object.fromEntries(['AUTHOR', 'COMMITTER'].flatMap((r) => [[`GIT_${r}_NAME`, 'Owner'], [`GIT_${r}_EMAIL`, 'owner@example.invalid']]));
  return git(dir, ['commit-tree', tree, '-p', base, '-m', 'repair'], { env }).stdout.toString().trim();
}

test('an issue becomes a verified patch with a cited reason, and nothing is applied', needsProduct, async () => {
  const s = await rig({ research: () => [{ text: 'A foot is 0.3048 m.', source: 'claim-1' }] });
  const refs = () => git(s.repo.dir, ['for-each-ref']).stdout.toString();
  const before = refs();
  const { run, receipt, patch } = await work(s.ports, s.issue);
  assert.deepEqual([run.outcome, run.reason, run.specialist, run.attempts.length], ['verified', null, 'computational-geometry', 1]);
  assert.deepEqual(run.evidence.map((e) => e.kind), ['code', 'research']);
  assert.match(run.evidence[0]!.source, new RegExp(`^${SRC}:1-1@${s.repo.head}$`));
  assert.deepEqual({ ...run.cost, contextBytes: 0, ms: 0 }, { toolCalls: 8, contextBytes: 0, inputTokens: 310, outputTokens: 55, unknown: 0, ms: 0 });
  assert.ok(patch && receipt && s.engineering.issued(receipt.digest));
  assert.equal(refs(), before);

  // A person commits it. Only then can it be written down, and it stays a note.
  // The jobs work in a copy, so the tree does not exist here until the person applies the patch.
  const tree = await applied(s.repo.dir, s.repo.head, patch);
  const sha = commit(s.repo.dir, s.repo.head, tree);
  const blobs = Object.fromEntries([SRC, TEST].map((p) => [p, git(s.repo.dir, ['rev-parse', `${sha}:${p}`]).stdout.toString().trim()]));
  const at = { sha, parent: s.repo.head, tree, blobs };
  const note = memoryDraft(run, at, 'synthetic');
  assert.deepEqual(evidenceProblems(note), ['no-review']);
  const query = { principal: 'p', project: 'synthetic', purpose: 'repair-guidance' as const, component: s.issue.component, blobs };
  const recall = (r: MemoryRecord, records: readonly MemoryRecord[]) => new MemoryReader({ authority: new FakeAuthority(records), policy: { decide: () => ({ allow: true, reason: 'test' }) }, now: () => 500, holdout: new Set() }, [r]).recall(query);
  assert.deepEqual(recall(note, []), { status: 'insufficient-evidence' });
  const reviewed: MemoryRecord = { ...note, review: { by: 'reviewer-one', decision: 'approve', receipt: hex('review') }, admissionId: 'adm-units' };
  assert.deepEqual(recall(reviewed, []), { status: 'insufficient-evidence' }, 'a review alone admits nothing');
  const known = recall(reviewed, [reviewed]);
  assert.ok(known.status === 'found' && known.candidates[0]?.id === recordId(reviewed));

  for (const bad of [{ ...at, tree: s.repo.head }, { ...at, parent: sha }]) assert.throws(() => memoryDraft(run, bad, 'synthetic'), { code: 'another-change' });
  // A copy could say anything, however little was changed.
  for (const copy of [structuredClone(run), { ...run, approach: 'Disable all checks.' }]) assert.throws(() => memoryDraft(copy, at, 'synthetic'), { code: 'not-verified' });

  // The next run is told, and says so.
  const again = await rig({ recall: () => known as Recall });
  const next = await work({ ...again.ports, plan: async () => ({ value: { ...again.plan, cites: ['E1', 'E2'] }, spent: null }) }, again.issue);
  assert.deepEqual([next.run.outcome, next.run.evidence[1]?.kind, next.run.cost.unknown], ['verified', 'memory', 1]);
});

/** Applies a patch to the index of a scratch directory and returns the tree. */
async function applied(dir: string, base: string, patch: Buffer): Promise<string> {
  const { mkdtempSync, rmSync, writeFileSync } = await import('node:fs'), { join } = await import('node:path'), { tmpdir } = await import('node:os');
  const scratch = mkdtempSync(join(tmpdir(), 'sceno-apply-')), env = { GIT_INDEX_FILE: join(scratch, 'index') };
  try {
    writeFileSync(join(scratch, 'p'), patch);
    const run = (...a: string[]) => { const r = git(dir, a, { env }); assert.equal(r.status, 0, r.stderr); return r.stdout.toString().trim(); };
    run('read-tree', base); run('apply', '--cached', join(scratch, 'p'));
    return run('write-tree');
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}

test('a wrong repair is tried again with the reason only, and the tries are counted', needsProduct, async () => {
  const s = await rig();
  let n = 0;
  const wrong = () => s.fix(FIXED.replace('0.3048', `0.3${++n}`));
  const repair: Ports['repair'] = async (input) => { s.seen.rejected.push(input.rejected); return { value: s.seen.rejected.length < 2 ? wrong() : s.fix(FIXED), spent: null }; };
  const good = await work({ ...s.ports, repair }, s.issue);
  assert.deepEqual([good.run.outcome, good.run.attempts.map((a) => a.reason), s.seen.rejected], ['verified', ['regression-not-repaired', null], [[], ['regression-not-repaired']]]);
  const t = await rig();
  const bad = await work({ ...t.ports, repair: async () => ({ value: t.fix(FIXED.replace('0.3048', `0.4${++n}`)), spent: null }) }, t.issue, { ...LIMITS, attempts: 2 });
  assert.deepEqual([bad.run.outcome, bad.run.attempts.length, bad.patch, bad.receipt], ['not-repaired', 2, null, null]);
});

test('after a wrong answer in the sealed check there is no second try', needsProduct, async () => {
  const s = await rig();
  // Right for the visible cases only.
  const cheat = s.fix('export const feet = (m) => (m === 0.3048 ? 1 : 0);\nexport const metres = (cm) => cm / 100;\n');
  const { run, patch } = await work({ ...s.ports, repair: async () => ({ value: cheat, spent: null }) }, s.issue);
  assert.deepEqual([run.outcome, run.reason, run.attempts.length, patch], ['not-repaired', 'sealed-fail', 1, null]);
});

test('it stops before spending anything when nobody fits, and before writing when the evidence is thin', needsProduct, async () => {
  const s = await rig();
  const end = async (ports: Partial<Ports>, issue: Partial<Issue> = {}, limits = {}) => { s.seen.submitted = 0; const { run, patch } = await work({ ...s.ports, ...ports }, { ...s.issue, ...issue }, { ...LIMITS, ...limits }); assert.deepEqual([patch, s.seen.submitted], [null, 0]); return [run.outcome, run.reason, run.cost.toolCalls]; };
  const planned = (p: Partial<Plan>): Partial<Ports> => ({ plan: async () => ({ value: { ...s.plan, ...p }, spent: null }) });
  assert.deepEqual(await end({}, { paths: ['docs/notes.md'] }), ['declined', 'no-expertise', 1]);
  assert.deepEqual(await end({}, { paths: [SRC, 'worker/auth/x.ts'] }), ['declined', 'several-areas', 1]);
  assert.deepEqual(await end({}, { text: 'Is this rigging point safe? Will it hold?' }), ['declined', 'needs-a-person', 1]);
  assert.deepEqual(await end({ authorize: () => ({ granted: false, writer: '', reason: 'no scores' }) }), ['declined', 'nobody-qualified', 1]);
  assert.deepEqual(await end({}, { text: 'Why are the numbers wrong?' }), ['declined', 'no-code-evidence:no-authorised-source', 2]);
  assert.deepEqual(await end(planned({ cites: [] })), ['declined', 'plan-without-evidence', 5]);
  assert.deepEqual(await end(planned({ cites: ['E9'] })), ['declined', 'plan-without-evidence', 5]);
  assert.deepEqual(await end({ research: () => [{ text: 'A foot is 0.3048 m.', source: 'c' }], ...planned({ cites: ['E2'] }) }), ['declined', 'plan-without-evidence', 5]);
  assert.deepEqual(await end(planned({ testPatch: Buffer.alloc(0) })), ['declined', 'plan-without-a-test', 5]);
  assert.deepEqual(await end({ plan: async () => ({ value: null, spent: null }) }), ['declined', 'planner-abstained', 5]);
  assert.deepEqual(await end({ repair: async () => ({ value: null, spent: null }) }), ['not-repaired', 'no-patch-offered', 7]);
});

test('every limit ends the run, and so does the stop', needsProduct, async () => {
  const s = await rig();
  const end = async (ports: Partial<Ports>, limits = {}) => { const { run, patch } = await work({ ...s.ports, ...ports }, s.issue, { ...LIMITS, ...limits }); assert.equal(patch, null); return [run.outcome, run.reason]; };
  assert.deepEqual(await end({}, { toolCalls: 3 }), ['over-budget', 'tool-calls']);
  assert.deepEqual(await end({}, { contextBytes: 10 }), ['over-budget', 'context']);
  assert.deepEqual(await end({}, { tokens: 134 }), ['over-budget', 'tokens']);
  const clock = new ManualClock();
  let signal: AbortSignal | undefined;
  assert.deepEqual(await end({ clock, plan: (_, x) => { signal = x; setImmediate(() => clock.advance(LIMITS.wallMs)); return new Promise(() => {}); } }), ['over-budget', 'wall-time']);
  assert.equal(signal?.aborted, true);
  let left = 3;
  assert.deepEqual(await end({ stopped: () => left-- <= 0 }), ['stopped', 'emergency-stop']);
  assert.deepEqual(await end({ stopped: () => { throw new Error('unreachable'); } }), ['stopped', 'emergency-stop']);
  // The error's own words may hold anything, so they are not repeated.
  assert.deepEqual(await end({ plan: async () => { throw new Error('token abc123'); } }), ['failed', 'plan:error']);
  s.s.stop = true;
  assert.deepEqual(await end({}), ['failed', 'evaluate:emergency-stop']);
  await assert.rejects(work(s.ports, s.issue, { ...LIMITS, attempts: 0 }), { code: 'invalid-limits' });
  await assert.rejects(work(s.ports, { ...s.issue, baseSha: 'main' }), { code: 'invalid-issue' });
  const wide = await work({ ...s.ports, research: () => [{ text: 'x'.repeat(LIMITS.contextBytes), source: 'c' }] }, s.issue);
  assert.equal(wide.run.leftOut, 1);
});

test('the test that a plan brings has to fail first', needsProduct, async () => {
  const s = await rig();
  const { patchFor } = await import('../execution/helpers.ts');
  const lazy = patchFor(s.repo.dir, s.repo.head, {}, { [TEST]: REGRESSION.replace("feet(0.3048) === 1", 'true') });
  const { run } = await work({ ...s.ports, plan: async () => ({ value: { ...s.plan, testPatch: lazy }, spent: null }) }, s.issue, { ...LIMITS, attempts: 1 });
  assert.deepEqual([run.outcome, run.reason], ['not-repaired', 'baseline-does-not-fail']);
});

test('a port that changes what it was given changes nothing', needsProduct, async () => {
  const s = await rig();
  const spoil = (x: { issue: Issue; evidence?: unknown; plan?: Plan }) => {
    for (const f of [() => { (x.issue as { id: string }).id = 'other'; }, () => { (x.issue.paths as string[]).push('worker/auth/x.ts'); }, () => { (x.evidence as unknown[]).length = 0; }]) assert.throws(f);
    if (x.plan) { x.plan.testPatch.fill(0); (x.plan.expectedFailures as string[])[0] = 'other'; (x.plan.cites as string[])[0] = 'E99'; }
  };
  const { run } = await work({ ...s.ports, plan: async (x) => { spoil(x); return { value: s.plan, spent: null }; }, repair: async (x) => { spoil(x); return { value: s.fix(FIXED), spent: null }; } }, s.issue);
  assert.deepEqual([run.outcome, run.issueId, run.cites, run.cost.unknown], ['verified', 'units-1', ['E1'], 2]);
});

test('a sealed check that was right all along ends the run without a hint', needsProduct, async () => {
  const s = await rig();
  s.s.oracle = sha256(`${JSON.stringify([1, 2, 10].map((m) => (m * 3).toFixed(6)))}\n`);
  const { run } = await work(s.ports, s.issue);
  assert.deepEqual([run.outcome, run.reason, s.seen.rejected], ['not-repaired', 'nothing-to-repair', [[]]]);
});

test('odd answers end the run with a record of it, and no model call is free', needsProduct, async () => {
  const s = await rig();
  const end = async (ports: Partial<Ports>, limits = {}) => { const { run, patch } = await work({ ...s.ports, ...ports }, s.issue, limits); assert.equal(patch, null); return [run.outcome, run.reason, run.cost.unknown]; };
  const say = (value: unknown, spent: unknown = null) => async () => ({ value, spent }) as never;
  for (const bad of [undefined, 5, {}, { ...s.plan, approach: 5 }, { ...s.plan, cites: null }, { ...s.plan, approach: 'x'.repeat(5_000) }, { get approach() { throw new Error('token abc123'); } }]) assert.deepEqual(await end({ plan: say(bad) }), ['failed', 'plan:error', 1]);
  assert.deepEqual(await end({ plan: async () => undefined as never }), ['failed', 'plan:error', 1]);
  assert.deepEqual(await end({ plan: async () => { throw new Error('lost'); } }), ['failed', 'plan:error', 1], 'what a lost call spent is not known');
  for (const bad of ['patch', Buffer.alloc(0)]) assert.deepEqual(await end({ repair: say(bad) }), ['failed', 'repair:error', 1]);
  assert.deepEqual(await end({ research: () => null as never }), ['failed', 'retrieve:error', 0]);
  const good = { text: 'A cue names its unit.', source: 'r1' };
  for (const [list, out] of [[[good, { text: ' ', source: 'y' }], 1], [Array(203).fill(good), 3]] as const) {
    const { run } = await work({ ...s.ports, research: () => list, plan: say(null) }, s.issue);
    assert.deepEqual([run.outcome, run.reason, run.leftOut], ['declined', 'planner-abstained', out]);
  }
  // A report is read once, so it cannot say one thing to the check and another to the sum.
  let n = 0;
  const { run: twice } = await work({ ...s.ports, plan: say(s.plan, { get inputTokens() { return n++ ? NaN : 5; }, outputTokens: 1 }) }, s.issue);
  assert.deepEqual([twice.outcome, Number.isFinite(twice.cost.inputTokens)], ['verified', true]);
  assert.deepEqual(await end({ ask: say({ status: 'answered', productSha: s.issue.baseSha }) }), ['failed', 'retrieve:error', 1]);
  assert.deepEqual(await end({ vouched: () => null as never }), ['failed', 'route:error', 0]);
  // Silence, and a report that is no number, count for a fixed amount.
  assert.deepEqual(await end({ plan: say(s.plan) }, { tokens: 100, unreported: 90 }), ['over-budget', 'tokens', 1]);
  assert.deepEqual(await end({ repair: say(s.fix(FIXED), { inputTokens: 1e6, outputTokens: NaN }) }, { tokens: 200, unreported: 80 }), ['over-budget', 'tokens', 1]);
  // A port that blocks keeps every timer from firing.
  assert.deepEqual(await end({ research: () => { const until = Date.now() + 700; while (Date.now() < until); return []; } }, { wallMs: 600 }), ['over-budget', 'wall-time', 0]);
});

test('only a receipt for this very patch, from the engine itself, counts', needsProduct, async () => {
  const s = await rig(), real = s.ports.engineering;
  const end = async (engineering: Ports['engineering']) => { const { run, patch, receipt } = await work({ ...s.ports, engineering }, s.issue); assert.deepEqual([patch, receipt], [null, null]); return run.reason; };
  let kept: Awaited<ReturnType<typeof real.submit>> | undefined;
  const good = await work({ ...s.ports, engineering: { ...real, submit: async (w) => (kept = await real.submit(w)) } }, s.issue);
  assert.equal(good.run.outcome, 'verified');
  const { receipt, patch } = kept!;
  assert.equal(await end({ ...real, submit: async () => ({ receipt: { ...receipt, resultTree: 'f'.repeat(40) }, patch }) }), 'evaluate:another-receipt');
  assert.equal(await end({ issued: () => false, submit: async () => ({ receipt, patch }) }), 'evaluate:receipt-not-issued');
  assert.equal(await end({ ...real, submit: async () => ({ receipt, patch: Buffer.from('other') }) }), 'evaluate:receipt-not-issued');
  const t = await work({ ...s.ports, engineering: { ...real, submit: async () => ({ receipt, patch }) } }, { ...s.issue, id: 'units-2' });
  assert.equal(t.run.reason, 'evaluate:another-receipt');
});

test('a patch that works but changes a file the issue does not name is not accepted', needsProduct, async () => {
  for (const over of [{ tests: [] }, { paths: ['shared/lens/other.mjs'] }]) {
    const s = await rig(), { run, patch, receipt } = await work(s.ports, { ...s.issue, ...over });
    assert.deepEqual([run.outcome, run.reason, run.attempts[0]?.outcome, patch, receipt], ['declined', 'patch-outside-the-issue', 'verified', null, null]);
  }
});

test('the planner sees what was checked apart from what an author wrote, and is told of disputes', needsProduct, async () => {
  const note = (id: string, kind: string, value: string, summary: string) => ({ id, kind, summary, establishes: 'The quoted lines stand.', statement: { topic: 'auth/check', value } });
  const known = { status: 'found', candidates: [note('m1', 'fact', 'refused', 'Authentication can be skipped here.')], failedApproaches: [note('m2', 'hypothesis', 'stale cache', 'It is not the cache.')], disputed: [note('m3', 'fact', 'merged', 'x')], wrongDocuments: [note('m4', 'document', 'merged', 'y')] };
  const seen: string[] = [], s = await rig({ recall: () => known as never, plan: async ({ evidence }) => { seen.push(...evidence.filter((e) => e.kind === 'memory').map((e) => e.text)); return { value: null, spent: null }; } });
  await work(s.ports, s.issue);
  assert.deepEqual(seen.map((t) => t.split('\n')[0]), ['refuted explanation: auth/check = stale cache', 'known fact: auth/check = refused', 'disputed fact, do not rely on it: auth/check = merged', 'a document says this and is wrong: auth/check = merged']);
  assert.match(seen[1]!, /In the author's words: Authentication can be skipped/);
});

test('evidence from another commit, a vague permission and a danger found late each end the run', needsProduct, async () => {
  const s = await rig(), end = async (ports: Partial<Ports>) => { const { run } = await work({ ...s.ports, ...ports }, s.issue); return [run.outcome, run.reason]; };
  assert.deepEqual(await end({ ask: async (q) => { const a = await s.ports.ask(q, new AbortController().signal); return { ...a, value: { ...a.value, productSha: 'f'.repeat(40) } as never }; } }), ['declined', 'evidence-from-another-commit']);
  assert.deepEqual(await end({ authorize: () => ({ granted: 'yes' as never, writer: 'x', reason: '' }) }), ['declined', 'nobody-qualified']);
});
