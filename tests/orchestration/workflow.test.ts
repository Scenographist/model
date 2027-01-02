// From an issue to a verified patch and a note, on a synthetic repository. The models are scripted; retrieval, the sandbox and the memory are the real ones.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ManualClock } from '../../src/core/clock.ts';
import { MemoryReader } from '../../src/memory/reader.ts';
import type { Recall } from '../../src/memory/reader.ts';
import { evidenceProblems, recordId } from '../../src/memory/records.ts';
import type { MemoryRecord } from '../../src/memory/records.ts';
import { LIMITS, memoryDraft, work } from '../../src/orchestration/index.ts';
import type { Issue, Plan, Ports } from '../../src/orchestration/index.ts';
import { git } from '../../src/product/git.ts';
import { FIXED, SRC, TEST } from '../execution/helpers.ts';
import { FakeAuthority, hex } from '../memory/fixtures.ts';
import { needsProduct } from '../product/support.ts';
import { rig, commit } from './workflow-rig.ts';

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
  const end = async (ports: Partial<Ports>, issue: Partial<Issue> = {}, limits = {}) => { s.seen.submitted = 0; const { run, patch } = await work({ ...s.ports, routingScope: { ...s.ports.routingScope!, paths: [...(issue.paths ?? s.issue.paths), ...s.issue.tests] }, ...ports }, { ...s.issue, ...issue }, { ...LIMITS, ...limits }); assert.deepEqual([patch, s.seen.submitted], [null, 0]); return [run.outcome, run.reason, run.cost.toolCalls]; };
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
