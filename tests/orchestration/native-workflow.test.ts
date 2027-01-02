// From an issue to a verified patch with native checks as evidence (#245), beside the same run without them. The models are scripted; index, desk, sandbox and memory are the real ones.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { systemClock } from '../../src/core/clock.ts';
import { NativeIndex, NativeIndexProcess } from '../../src/index/native.ts';
import { MemoryReader } from '../../src/memory/reader.ts';
import { evidenceProblems, recordId, type MemoryRecord } from '../../src/memory/records.ts';
import { memoryDraft, NativeDesk, referencesAdapter, work } from '../../src/orchestration/index.ts';
import type { Adapter, Checked, Issue, Plan, Ports } from '../../src/orchestration/index.ts';
import { git } from '../../src/product/git.ts';
import { GitObjectReader } from '../../src/product/index.ts';
import { sha256 } from '../../src/policy/index.ts';
import { FIXED, shop, SRC, TEST } from '../execution/helpers.ts';
import { FakeAuthority, hex } from '../memory/fixtures.ts';
import { needsProduct } from '../product/support.ts';

const binary = fileURLToPath(new URL('../../native/target/release/sceno-index', import.meta.url));
const built = existsSync(binary) ? needsProduct : { skip: 'blocked: build native/ first (cargo build --release -p sceno-index)' };
const RATIO = 'native/feet.rs', RUST = '/// One foot is 0.3048 metres.\npub fn feet(m: f64) -> f64 {\n    m / 0.3048\n}\n';

async function rig(adapterOf?: (real: Adapter) => Adapter) {
  const s = await shop({ files: { [RATIO]: RUST, 'package.json': '{}' } }), native = await NativeIndexProcess.start(binary), reader = new GitObjectReader(s.repo.dir, s.repo.head);
  const index = await NativeIndex.open(native, reader, { project: 'synthetic', principal: 'agent-geometry-1', epoch: () => 1, allowed: () => true });
  const issue: Issue = { id: 'units-1', text: `Why is the result of \`${SRC}#feet\` too small?`, baseSha: s.repo.head, paths: [SRC], tests: [TEST], component: 'lens/units' };
  const plan: Plan = { approach: 'Divide by the length of a foot, as the Rust kernel does.', cites: ['E1', 'E2'], testPatch: s.testPatch, expectedFailures: ['one foot'] };
  const state = { withdrawn: false, stop: false, shown: [] as readonly { kind: string; text: string }[], submitted: 0 }, real = referencesAdapter(native, index);
  const desk = new NativeDesk({
    clock: systemClock, stopped: () => state.stop, use: () => ({ granted: true }), holds: () => ({ granted: true }), epoch: () => 1, withdrawn: () => state.withdrawn,
    scope: { project: 'synthetic', baseSha: s.repo.head, agent: 'agent-geometry-1', specialist: 'computational-geometry' }, adapters: { 'code.references': adapterOf ? adapterOf(real) : real },
  });
  const spent = { inputTokens: 1, outputTokens: 1 };
  const ports: Ports = {
    routingScope: { issueId: issue.id, baseSha: issue.baseSha, operation: 'propose-patch', environment: 'synthetic-worktree', paths: [...issue.paths, ...issue.tests] },
    clock: systemClock, stopped: () => state.stop, vouched: () => [], authorize: () => ({ granted: true, writer: 'agent-geometry-1', reason: 'rehearsal' }),
    ask: async () => ({ value: { status: 'answered', productSha: s.repo.head, claims: [{ text: '`feet` multiplies by 3.', citations: [{ quote: 'export const feet = (m) => m * 3;', span: { path: SRC, startLine: 1, endLine: 1, commit: s.repo.head } }] }] } as never, spent }),
    recall: () => ({ status: 'insufficient-evidence' }), research: () => [],
    checks: { ask: async () => { const r = await desk.call('code.references', { name: 'feet', path: RATIO }); return r.granted ? [r.result.receipt.digest] : []; }, issued: (d) => desk.issued(d) },
    plan: async ({ evidence }) => { state.shown = evidence; return { value: plan, spent }; }, repair: async () => ({ value: s.fix(FIXED), spent }),
    engineering: { issued: (d) => s.engineering.issued(d), submit: (w) => { state.submitted++; return s.engineering.submit(s.submission(w)); } },
  };
  return { s, native, issue, plan, ports, state, desk, spent };
}
/** What a person does by hand: applies exactly this patch and commits it. */
async function commit(dir: string, base: string, patch: Buffer) {
  const { mkdtempSync, rmSync, writeFileSync } = await import('node:fs'), { join } = await import('node:path'), { tmpdir } = await import('node:os'), scratch = mkdtempSync(join(tmpdir(), 'sceno-apply-'));
  const env = { GIT_INDEX_FILE: join(scratch, 'index'), ...Object.fromEntries(['AUTHOR', 'COMMITTER'].flatMap((r) => [[`GIT_${r}_NAME`, 'Owner'], [`GIT_${r}_EMAIL`, 'owner@example.invalid']])) };
  const run = (...a: string[]) => { const r = git(dir, a, { env }); assert.equal(r.status, 0, r.stderr); return r.stdout.toString().trim(); };
  try {
    writeFileSync(join(scratch, 'p'), patch);
    run('read-tree', base); run('apply', '--cached', join(scratch, 'p'));
    const tree = run('write-tree'), sha = run('commit-tree', tree, '-p', base, '-m', 'repair');
    return { sha, parent: base, tree, blobs: Object.fromEntries([SRC, TEST].map((p) => [p, run('rev-parse', `${sha}:${p}`)])) };
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}

test('an issue, a native lookup, a verified patch, a person, and a note that names the program', built, async () => {
  const r = await rig();
  try {
    const { run, patch, receipt } = await work(r.ports, r.issue);
    assert.deepEqual([run.outcome, run.specialist, run.evidence.map((e) => e.kind)], ['verified', 'computational-geometry', ['code', 'check']]);
    assert.deepEqual(run.checks.map((c) => [c.id, c.tool, c.kind, c.build]), [['E2', 'code.references', 'native', r.native.build.sha256]]);
    assert.match(r.state.shown[1]!.text, /^Shows where a name is declared.*"path":"native\/feet.rs","lines":\[2,4\]/s);
    // The same issue without native tools: the same patch, one step and one piece of evidence fewer.
    const other = await rig(), { checks: _, ...plain } = other.ports, base = await work({ ...plain, plan: async () => ({ value: { ...other.plan, cites: ['E1'] }, spent: other.spent }) }, other.issue);
    other.native.close();
    assert.equal(base.run.reason, null);
    assert.deepEqual([base.run.outcome, base.receipt?.patchDigest, base.run.checks, base.run.cost.toolCalls], ['verified', receipt?.patchDigest, [], run.cost.toolCalls - 1]);

    const at = await commit(r.s.repo.dir, r.s.repo.head, patch!), note = memoryDraft(run, at, 'synthetic');
    assert.deepEqual([evidenceProblems(note), note.summary.split('\n')[1]], [['no-review'], `Checked with code.references, build ${r.native.build.sha256}, receipt ${run.checks[0]!.receipt}.`]);
    const read = (m: MemoryRecord, admitted: MemoryRecord[]) => new MemoryReader({ authority: new FakeAuthority(admitted), policy: { decide: () => ({ allow: true, reason: 'test' }) }, now: () => 500, holdout: new Set() }, [m]).recall({ principal: 'p', project: 'synthetic', purpose: 'repair-guidance', component: 'lens/units', blobs: at.blobs });
    assert.equal(read(note, []).status, 'insufficient-evidence', 'nobody has looked at it');
    const reviewed: MemoryRecord = { ...note, review: { by: 'reviewer-one', decision: 'approve', receipt: hex('review') }, admissionId: 'adm-units' }, known = read(reviewed, [reviewed]);
    assert.ok(known.status === 'found' && known.candidates[0]?.id === recordId(reviewed));
    // Once the source is withdrawn, nothing can be learned from the run.
    r.state.withdrawn = true;
    assert.throws(() => memoryDraft(run, at, 'synthetic'), { code: 'evidence-withdrawn' });
  } finally { r.native.close(); }
});

test('a stand-in is shown as one, and nothing is learned from it', built, async () => {
  const r = await rig((real) => ({ ...real, kind: 'simulated', build: sha256('stand-in') }));
  try {
    const { run, patch } = await work(r.ports, r.issue);
    assert.deepEqual([run.outcome, run.checks[0]!.kind, r.state.shown[1]!.text.startsWith('SIMULATED, nothing was measured.')], ['verified', 'simulated', true]);
    const at = await commit(r.s.repo.dir, r.s.repo.head, patch!);
    assert.throws(() => memoryDraft(run, at, 'synthetic'), { code: 'simulated-evidence' });
    // Shown and not cited is still shown.
    const other = await rig((real) => ({ ...real, kind: 'simulated' })), quiet = await work({ ...other.ports, plan: async () => ({ value: { ...other.plan, cites: ['E1'] }, spent: null }) }, other.issue);
    other.native.close();
    const then = await commit(other.s.repo.dir, other.s.repo.head, quiet.patch!);
    assert.throws(() => memoryDraft(quiet.run, then, 'synthetic'), { code: 'simulated-evidence' });
  } finally { r.native.close(); }
});

test('a result that is old, foreign or withdrawn ends the run, and a missing program does not', built, async () => {
  const r = await rig();
  try {
    const end = async (over: Partial<Ports>) => { r.state.submitted = 0; const { run, patch } = await work({ ...r.ports, ...over }, r.issue); assert.equal(patch, null); return [run.outcome, run.reason]; };
    const [digest] = await r.ports.checks!.ask({ issue: r.issue, specialist: 'computational-geometry' }, new AbortController().signal) as [string], good = r.desk.issued(digest)!;
    const given = (c: unknown, name: unknown = digest) => ({ checks: { ask: async () => [name as string], issued: () => c as Checked | null } });
    assert.deepEqual(await end(given({ ...good, receipt: { ...good.receipt, baseSha: 'b'.repeat(40) } })), ['declined', 'evidence-from-another-commit']);
    assert.deepEqual(await end(given(good, 'c'.repeat(64))), ['failed', 'retrieve:receipt-not-issued']);
    assert.deepEqual(await end(given(null)), ['failed', 'retrieve:receipt-not-issued']);
    assert.deepEqual(await end(given({ ...good, receipt: { ...good.receipt, specialist: 'security' } })), ['failed', 'retrieve:receipt-not-issued']);
    // A whole result with changed words has no way in: only its name is taken.
    assert.deepEqual(await end(given(good, { ...good, measures: true })), ['failed', 'retrieve:error']);
    assert.deepEqual(await end({ checks: { ask: async () => { throw new Error('x'); }, issued: () => good } }), ['failed', 'retrieve:error']);
    // Withdrawn while the repair was being tested: the patch works, and it is not handed out.
    assert.deepEqual(await end({ repair: async () => { r.state.withdrawn = true; return { value: r.s.fix(FIXED), spent: null }; } }), ['declined', 'evidence-withdrawn']);
    assert.equal(r.state.submitted, 1);
    r.state.withdrawn = false;
    // Without the program the plan has one source less, and a plan that cites it is refused.
    r.native.close();
    assert.deepEqual(await end({}), ['declined', 'plan-without-evidence']);
    assert.equal(r.desk.log.at(-1)!.reason?.startsWith('tool:'), true);
  } finally { r.native.close(); }
});
