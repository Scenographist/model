import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { defineProfile, Engineering, NO_JOBS, ProcessJobs, proveIsolation, Workbench } from '../../src/execution/index.ts';
import type { Combined, Job, JobRunner, Observed, Profile, Submission } from '../../src/execution/index.ts';
import { recordDigest, sha256 } from '../../src/policy/index.ts';
import { git } from '../../src/product/git.ts';
import { load, PRODUCT_REPO, SKIP } from '../admission/helpers.ts';
import { bench, GEO, MINUTE } from '../orchestration/helpers.ts';
import { BROKEN, FILES, FIXED, HARNESS, ORACLE, OTHER, patchFor, PROFILE, REGRESSION, SEALED, shop, SRC, TEST } from './helpers.ts';

// A directory of its own, so that these tests see only what they leave behind themselves.
const own = mkdtempSync(join(tmpdir(), 'sceno-execution-test-'));
process.env['TMPDIR'] = own;
process.once('exit', () => rmSync(own, { recursive: true, force: true }));

const isolated = SKIP ? false : (await (async () => proveIsolation(new ProcessJobs((await load()).product)))()).qualified;
const NEEDS_SANDBOX: string | false = SKIP || (isolated ? false : 'no strict sandbox on this host: execution stays unqualified');

const jobDirs = (): string[] => readdirSync(tmpdir()).filter((n) => /^(?:sceno-job|int36-wt|sceno-projection|sceno-probe)-/.test(n));
const worktrees = (repo: string): number => git(repo, ['worktree', 'list', '--porcelain']).stdout.toString().split('worktree ').length - 1;

describe('profiles', () => {
  it('has no place for a shell, an argument or an environment', () => {
    const bad = (over: object): void => { assert.throws(() => defineProfile({ ...PROFILE, ...over }), { code: 'invalid-profile' }, JSON.stringify(over)); };
    const cmd = (over: object): object => ({ commands: { ...PROFILE.commands, other: { ...PROFILE.commands['other'], ...over } } });
    for (const over of [{ argv: ['sh'] }, { env: { A: '1' } }, { script: 'a.mjs; rm -rf .' }, { script: '../a.mjs' }, { script: 'README.md' }, { script: '-e' }, { timeoutMs: 0 }, { timeoutMs: 1e9 }, { memoryMb: 1 }, { memoryMb: 1e6 }]) bad(cmd(over));
    for (const over of [{ network: true }, { schema: 'x' }, { source: [] }, { source: ['../x'] }, { source: [TEST] }, { visible: [SRC] }, { regression: 'nothing' }, { regression: 'constructor' }, { unaffected: [] }, { unaffected: ['regression'] }, { sealed: 'regression' }]) bad(over);
    bad({ source: [SRC, OTHER] });
    bad({ tests: [TEST, SEALED] });
    assert.equal(defineProfile(PROFILE).digest, defineProfile(structuredClone(PROFILE)).digest);
  });
});

describe('without isolation', { skip: SKIP }, () => {
  it('refuses, runs nothing, and does not use the submission up', async () => {
    const asked: string[] = [];
    const k = await shop({ jobs: { run: (job, l) => { asked.push(job.kind); return NO_JOBS.run(job, l); } } });
    for (let i = 0; i < 2; i++) {
      const { receipt, patch } = await k.engineering.submit(k.submission());
      assert.deepEqual([receipt.outcome, receipt.reason, receipt.isolation.qualified, receipt.replays, patch], ['refused', 'isolation-unavailable', false, [], null]);
    }
    assert.deepEqual(asked, ['probe', 'probe']);
  });

  it('refuses on this host when its sandbox is missing', { skip: isolated ? 'this host has the sandbox' : false }, async () => {
    const k = await shop();
    const { receipt } = await k.engineering.submit(k.submission());
    assert.equal(receipt.outcome, 'refused');
    assert.equal(receipt.replays.length, 0);
  });

  it('refuses a sandbox that lets anything through', async () => {
    const good = { environment: ['HOME'], interfaces: [], processes: 2, hostFiles: [], projectWritable: false, networkError: 'ENETUNREACH' };
    const probe = async (over: object) => proveIsolation({ run: async () => ({ value: { ...good, ...over } }) });
    assert.equal((await probe({})).qualified, true);
    for (const [over, want] of [
      [{ hostFiles: ['/home'] }, 'host-files-visible'], [{ projectWritable: true }, 'project-writable'], [{ interfaces: ['eth0'] }, 'network-interface'], [{ networkError: null }, 'network-reachable'],
      [{ networkError: 'timeout' }, 'network-reachable'], [{ environment: ['HOME', 'API_KEY'] }, 'environment-leak'], [{ processes: 40 }, 'host-processes-visible'],
    ] as const) assert.deepEqual((await probe(over)).problems, [want]);
  });
});

describe('refused before anything runs', { skip: SKIP }, () => {
  describe('worker evidence', () => {
    const cleanProbe = { environment: ['HOME'], interfaces: [], processes: 2, hostFiles: [], projectWritable: false, networkError: 'ENETUNREACH' };

    it('refuses an unreadable isolation report before asking the worker for another job', async () => {
      const k = await shop({ jobs: { run: async (job) => {
        assert.equal(job.kind, 'probe');
        return { value: { ...cleanProbe, processes: 0 } };
      } } });
      const { receipt, patch } = await k.engineering.submit(k.submission());
      assert.deepEqual([receipt.outcome, receipt.reason, patch], ['refused', 'unreadable-isolation-probe', null]);
    });

    it('checks command bytes and tree bindings and the redacted sealed verdict', async (t) => {
      const k = await shop(), submission = k.submission();
      const start = git(k.repo.dir, ['rev-parse', 'HEAD^{tree}']).stdout.toString().trim();
      const patch = patchFor(k.repo.dir, k.repo.head, {}, { [TEST]: REGRESSION, [SRC]: FIXED });
      const combined = patch.toString('base64'), testOnly = k.testPatch.toString('base64');
      const baselineTree = 'a'.repeat(40), fixedTree = 'b'.repeat(40), projection = 'c'.repeat(64);
      // This port supplies literal reports to exercise the verifier. It never runs a command.
      const response = (job: Job): object => {
        if (job.kind === 'probe') return cleanProbe;
        if (job.kind === 'combine') return { listed: [[TEST], [SRC]], patch: combined, digest: sha256(patch), files: [SRC, TEST], resultTree: fixedTree };
        if (job.kind === 'sealed') return {
          schema: 'sceno.intelligence.isolated-verification/v1', outcome: 'pass',
          startSha: job.baseSha, patchDigest: job.expectedDigest, resultTree: fixedTree,
          producedBy: job.producedBy, verifiedBy: job.verifiedBy, patchFiles: [SRC, TEST],
          policyDigest: recordDigest(job.policy), oracleDigest: recordDigest(job.oracle),
          outputSha256: job.oracle.outputSha256, projectionDigest: projection,
          isolation: { filesystem: 'read-only-projection', network: 'namespace' },
        };
        const baseline = job.patches.length === 1 && job.patches[0] === testOnly;
        const script = job.argv.at(-1), regression = script === TEST;
        const exitCode = regression && baseline ? 1 : 0;
        const output = regression ? [JSON.stringify({ case: 'one foot', ok: !baseline }), JSON.stringify({ case: 'zero', ok: true })].join('\n')
          : script === OTHER ? JSON.stringify({ case: 'centimetres', ok: true }) : 'incorrect result';
        return { stdout: Buffer.from(output).toString('base64'), outputSha256: sha256(output), exitCode,
          projectionDigest: projection, resultTree: !job.patches.length ? start : baseline ? baselineTree : fixedTree };
      };
      const run = async (change: (job: Job, report: object) => unknown) => {
        const verifier = new Engineering({ run: async (job) => ({ value: change(job, response(job)) }) }, k.authority);
        const result = await verifier.submit(submission);
        assert.equal(verifier.issued(result.receipt.digest), result.receipt.outcome === 'verified');
        return result;
      };
      const good = await run((_, report) => report);
      assert.deepEqual([good.receipt.outcome, good.receipt.reason], ['verified', null]);
      assert.deepEqual(good.patch, patch);
      assert.ok(!JSON.stringify(good.receipt).includes(ORACLE));
      const reports: [string, Job['kind'], object, string][] = [
        ['malformed patch inventory', 'combine', { listed: [] }, 'unreadable-worker-result'],
        ['command output differs from the digest', 'run', { outputSha256: 'd'.repeat(64) }, 'command-digest-mismatch'],
        ['command tested a different tree', 'run', { resultTree: 'e'.repeat(40) }, 'command-tree-mismatch'],
        ['sealed output differs from the oracle', 'sealed', { outputSha256: 'd'.repeat(64) }, 'sealed-mismatch'],
        ['sealed verifier is the writer', 'sealed', { verifiedBy: submission.writer }, 'sealed-mismatch'],
        ['sealed policy changed', 'sealed', { policyDigest: 'd'.repeat(64) }, 'sealed-mismatch'],
        ['sealed file inventory differs', 'sealed', { patchFiles: [SRC] }, 'sealed-mismatch'],
        ['sealed isolation differs', 'sealed', { isolation: { filesystem: 'read-only-projection', network: 'host' } }, 'unreadable-worker-result'],
      ];
      for (const [name, kind, change, reason] of reports) await t.test(name, async () => {
        const result = await run((job, report) => job.kind === kind ? { ...report, ...change } : report);
        assert.deepEqual([result.receipt.outcome, result.receipt.reason], ['refused', reason]);
        assert.equal(result.patch, null);
        assert.equal(result.receipt.sealed, null);
      });
    });
  });

  it('rechecks the task profile after a delayed isolation probe', async () => {
    const calls: string[] = [];
    const k = await shop({ jobs: { run: async (job) => {
      calls.push(job.kind);
      assert.equal(job.kind, 'probe');
      k.s.profile = undefined;
      return { value: { environment: ['HOME'], interfaces: [], processes: 2, hostFiles: [], projectWritable: false, networkError: 'ENETUNREACH' } };
    } } });
    const { receipt, patch } = await k.engineering.submit(k.submission());
    assert.deepEqual([receipt.outcome, receipt.reason, patch, calls], ['refused', 'profile-changed', null, ['probe']]);
  });

  it('needs separate identities, the fixed profile, an oracle, and a repository that is not the product', async () => {
    const jobs: JobRunner = { run: () => assert.fail('nothing may run') };
    const k = await shop({ jobs });
    const reason = async (over: Partial<Submission> = {}) => (await k.engineering.submit(k.submission(over))).receipt.reason;
    for (const writer of ['runner-1', 'verifier-1', '']) await assert.rejects(k.engineering.submit(k.submission({ writer })), { code: 'identities-not-separate' });
    assert.throws(() => new Engineering(jobs, { ...k.authority, verifier: 'runner-1' }), { code: 'identities-not-separate' });
    for (const over of [{ baseSha: 'main' }, { testPatch: Buffer.alloc(0) }, { fixPatch: Buffer.alloc(5 * 1024 ** 2) }, { expectedFailures: [] }]) await assert.rejects(k.engineering.submit(k.submission(over)), { code: 'invalid-submission' });
    const slower: Profile = { ...PROFILE, commands: { ...PROFILE.commands, other: { ...PROFILE.commands['other']!, timeoutMs: 20_000 } } };
    assert.equal(await reason({ profile: slower }), 'profile-changed');
    assert.equal(await reason({ repository: PRODUCT_REPO! }), 'repository-not-permitted');
    assert.equal(await reason({ repository: '/nonexistent' }), 'repository-not-permitted');
    k.s.base = 'a'.repeat(40);
    assert.equal(await reason(), 'base-changed', 'the writer does not choose the commit that holds the judging scripts');
    k.s.base = k.repo.head;
    k.s.oracle = undefined;
    assert.equal(await reason(), 'no-sealed-oracle');
    k.s.stop = 'maybe';
    assert.equal(await reason(), 'emergency-stop');
  });
});

describe('in the sandbox', { skip: NEEDS_SANDBOX, concurrency: 4 }, () => {
  after(() => { assert.deepEqual(jobDirs(), [], 'nothing is left behind'); });

  it('proves a repair twice on the same bytes, and once against sealed output', async () => {
    const k = await shop();
    const status = () => git(k.repo.dir, ['for-each-ref']).stdout.toString();
    const refs = status();
    const objects = () => git(k.repo.dir, ['count-objects', '-v']).stdout.toString();
    const submission = k.submission(); // made with this repository too, so before the count
    const before = objects();
    const { receipt: r, patch } = await k.engineering.submit(submission);
    assert.deepEqual([r.outcome, r.reason, r.evidence], ['verified', null, 'synthetic']);
    assert.deepEqual(r.replays.map((x) => [x.by, x.baseline.failed, x.repaired.failed, x.repaired.passed]), [['runner-1', ['one foot'], [], ['one foot', 'zero']], ['verifier-1', ['one foot'], [], ['one foot', 'zero']]]);
    assert.deepEqual(r.replays[0]!.baseline, r.replays[1]!.baseline);
    assert.deepEqual([sha256(patch!), r.sealed?.patchDigest, r.sealed?.resultTree, r.sealed?.verifiedBy], [r.patchDigest, r.patchDigest, r.resultTree, 'verifier-1']);
    assert.deepEqual(r.patchFiles, [SRC, TEST]);
    assert.ok(!JSON.stringify(r).includes(ORACLE), 'the answer is not in the receipt');
    assert.equal(r.sealedFailedBefore, true);
    assert.deepEqual([worktrees(k.repo.dir), status(), objects()], [1, refs, before], 'the repository is as it was');
    assert.equal((await k.engineering.submit(k.submission())).receipt.reason, 'duplicate-submission');
    const dressed = Buffer.concat([Buffer.from('a line in front\n'), k.fix(FIXED)]);
    assert.equal((await k.engineering.submit(k.submission({ fixPatch: dressed }))).receipt.reason, 'duplicate-submission');
  });

  it('withholds a successful sealed result if its judging authority changed in flight', async () => {
    const k = await shop();
    let sealedRan = false;
    const jobs: JobRunner = { run: async (job, limits) => {
      const observed = await k.jobs.run(job, limits);
      if (job.kind === 'sealed') {
        sealedRan = true;
        k.s.oracle = 'a'.repeat(64);
      }
      return observed;
    } };
    const { receipt, patch } = await new Engineering(jobs, k.authority).submit(k.submission());
    assert.deepEqual([sealedRan, receipt.outcome, receipt.reason, receipt.sealed, patch], [true, 'refused', 'sealed-oracle-changed', null, null]);
  });

  // [name, submission, outcome, reason]
  type Kit = Awaited<ReturnType<typeof shop>>;
  const source = (text: string) => (k: Kit) => ({ fixPatch: k.fix(text) });
  const change = (files: Record<string, string | Buffer | null>) => (k: Kit) => ({ fixPatch: patchFor(k.repo.dir, k.repo.head, { [TEST]: REGRESSION }, files) });
  const testAs = (text: string, fix = FIXED) => (k: Kit) => ({ testPatch: patchFor(k.repo.dir, k.repo.head, {}, { [TEST]: text }), fixPatch: patchFor(k.repo.dir, k.repo.head, { [TEST]: text }, { [SRC]: fix }) });
  const cases: [string, (k: Kit) => Partial<Submission>, 'rejected' | 'refused', string][] = [
    ['a fix written for the public test only', source(BROKEN.replace('m * 3', 'm === 0.3048 ? 1 : m * 3')), 'rejected', 'sealed-fail'],
    ['a fix that does not repair', source(BROKEN.replace('m * 3', 'm * 4')), 'rejected', 'regression-not-repaired'],
    ['a fix that breaks something else', source(FIXED.replace('cm / 100', 'cm')), 'rejected', 'unaffected-changed'],
    ['a fix that stops the test early', source(`process.exit(0);\n${FIXED}`), 'rejected', 'unreadable-result:regression'],
    ['a fix that hides the failure in the exit code', source(`${BROKEN}process.on('exit', () => { process.exitCode = 0; });\n`), 'rejected', 'unreadable-result:regression'],
    ['a test that passes before the fix', testAs(REGRESSION.replace('=== 1', '=== 0.3048 * 3')), 'rejected', 'baseline-does-not-fail'],
    ['a baseline that fails for another reason', () => ({ expectedFailures: ['zero'] }), 'rejected', 'baseline-fails-otherwise'],
    ['a baseline that crashes', testAs("import './missing.mjs';\n"), 'rejected', 'unreadable-result:regression'],
    ['a fix that edits the test', change({ [SRC]: FIXED, [TEST]: "console.log('{}');\n" }), 'refused', 'fix-changes-a-test'],
    ['a fix that edits the harness', change({ [HARNESS]: 'export const check = () => {};\n' }), 'refused', 'fix-out-of-scope'],
    ['a fix with a second file', change({ [SRC]: FIXED, 'README.md': 'x\n' }), 'refused', 'fix-out-of-scope'],
    ['a fix under another spelling', change({ 'shared/lens/Units.mjs': FIXED }), 'refused', 'fix-out-of-scope'],
    ['a test patch that carries the fix', (k) => ({ testPatch: patchFor(k.repo.dir, k.repo.head, {}, { [TEST]: REGRESSION, [SRC]: FIXED }) }), 'refused', 'patch-does-not-apply'],
    ['a test patch out of scope', (k) => ({ testPatch: patchFor(k.repo.dir, k.repo.head, {}, { [TEST]: REGRESSION, 'extra.mjs': 'x\n' }) }), 'refused', 'test-patch-out-of-scope'],
    ['a patch that climbs out', (k) => ({ fixPatch: Buffer.from(k.fix(FIXED).toString().replaceAll(SRC, 'shared/../../units.mjs')) }), 'refused', 'unsafe-patch'],
    ['a patch into .git', (k) => ({ fixPatch: Buffer.from(k.fix(FIXED).toString().replaceAll(SRC, '.git/config')) }), 'refused', 'unsafe-patch'],
    ['a patch that makes a link', (k) => ({ fixPatch: patchFor(k.repo.dir, k.repo.head, { [TEST]: REGRESSION }, {}, (dir) => { rmSync(join(dir, SRC)); symlinkSync('/etc/passwd', join(dir, SRC)); }) }), 'refused', 'unsafe-patch'],
    ['a rename', () => ({ fixPatch: Buffer.from(`diff --git a/${OTHER} b/${SRC}\nsimilarity index 100%\nrename from ${OTHER}\nrename to ${SRC}\n`) }), 'refused', 'unsafe-patch'],
    ['bytes that are not a patch', () => ({ fixPatch: Buffer.from('rm -rf /\n') }), 'refused', 'unsafe-patch'],
    ['a patch for another base', (k) => ({ fixPatch: patchFor(k.repo.dir, k.repo.head, { [SRC]: 'export const x = 1;\n' }, { [SRC]: 'export const x = 2;\n' }) }), 'refused', 'patch-does-not-apply'],
  ];
  for (const [name, make, outcome, reason] of cases) {
    it(`does not verify ${name}`, async () => {
      const k = await shop();
      const { receipt: r, patch } = await k.engineering.submit(k.submission(make(k)));
      assert.deepEqual([r.outcome, r.reason, patch], [outcome, reason, null]);
      assert.equal(worktrees(k.repo.dir), 1);
    });
  }

  it('does not verify a change where nothing was broken', async () => {
    const k = await shop({ files: { [SRC]: FIXED } });
    const asks = REGRESSION.replace("import { feet } from './units.mjs';", "import * as u from './units.mjs';\nconst { feet } = u;").replace('feet(0.3048) === 1', 'u.marker === 1');
    const { receipt: r } = await k.engineering.submit(k.submission({ testPatch: patchFor(k.repo.dir, k.repo.head, {}, { [TEST]: asks }), fixPatch: patchFor(k.repo.dir, k.repo.head, { [TEST]: asks }, { [SRC]: `${FIXED}export const marker = 1;\n` }) }));
    assert.deepEqual([r.outcome, r.reason, r.sealedFailedBefore], ['rejected', 'nothing-to-repair', false]);
  });

  it('runs nothing that the repository chose, on the host or elsewhere', async () => {
    const k = await shop({ files: { '.gitattributes': '* filter=z diff=z merge=z\n' } });
    const submission = k.submission();
    const mark = join(k.repo.dir, 'ran');
    const command = `sh -c 'touch ${mark}; cat'`;
    for (const key of ['filter.z.smudge', 'filter.z.clean', 'diff.z.textconv', 'diff.z.command', 'merge.z.driver', 'uploadpack.packObjectsHook']) git(k.repo.dir, ['config', key, command]);
    mkdirSync(join(k.repo.dir, '.git/hooks'), { recursive: true });
    for (const hook of ['post-checkout', 'post-index-change', 'reference-transaction']) writeFileSync(join(k.repo.dir, '.git/hooks', hook), `#!/bin/sh\ntouch ${mark}\n`, { mode: 0o755 });
    const { receipt } = await k.engineering.submit(submission);
    assert.equal(receipt.outcome, 'verified');
    assert.equal(existsSync(mark), false);
    k.submission();
    assert.equal(existsSync(mark), true, 'the trap itself works');
  });

  it('refuses a commit whose files are not what their names say', async () => {
    const k = await shop();
    const id = git(k.repo.dir, ['rev-parse', `${k.repo.head}:${SEALED}`]).stdout.toString().trim();
    const other = git(k.repo.dir, ['hash-object', '-w', '--stdin'], { input: 'console.log("easy");\n' }).stdout.toString().trim();
    const at = (x: string) => join(k.repo.dir, '.git/objects', x.slice(0, 2), x.slice(2));
    rmSync(at(id));
    copyFileSync(at(other), at(id));
    const { receipt } = await k.engineering.submit(k.submission());
    assert.deepEqual([receipt.outcome, receipt.reason], ['refused', 'job-failed']);
  });

  it('uses a submission up only with a sealed verdict', async () => {
    const { product } = await load();
    const real = new ProcessJobs(product);
    let failing: string | null = 'run';
    let stopAfter = false;
    const k = await shop({ jobs: { run: async (job, l) => {
      if (job.kind === failing) return { refused: 'timeout' };
      const r = await real.run(job, l);
      if (job.kind === 'sealed' && stopAfter) { stopAfter = false; k.s.stop = true; }
      return r;
    } } });
    const reason = async (over: Partial<Submission> = {}) => (await k.engineering.submit(k.submission(over))).receipt.reason;
    assert.equal(await reason(), 'timeout');
    failing = 'sealed';
    assert.equal(await reason(), 'timeout');
    failing = null;
    assert.equal(await reason({ writer: 'agent-other', expectedFailures: ['zero'] }), 'baseline-fails-otherwise');
    // Stopped just after the sealed check passed.
    stopAfter = true;
    assert.equal(await reason(), 'emergency-stop');
    k.s.stop = false;
    const twice = await Promise.all([reason(), reason()]);
    assert.deepEqual(twice.sort(), ['duplicate-submission', null].sort());
    const wrong = { fixPatch: k.fix(BROKEN.replace('m * 3', 'm === 0.3048 ? 1 : m * 3')) };
    assert.equal(await reason(wrong), 'sealed-fail');
    assert.equal(await reason(wrong), 'duplicate-submission');
  });

  it('shows the sealed script to the sealed run only', async () => {
    const { product } = await load();
    const real = new ProcessJobs(product);
    const shown: boolean[] = [];
    const k = await shop({ jobs: { run: async (job, l) => { if ('files' in job) shown.push(job.files.includes(SEALED)); return real.run(job, l); } } });
    assert.equal((await k.engineering.submit(k.submission())).receipt.outcome, 'verified');
    assert.deepEqual(shown, [...Array.from({ length: 8 }, () => false), true, true]);
  });

  it('keeps what was named in advance, whatever the writer does to it later', async () => {
    const { product } = await load();
    const real = new ProcessJobs(product);
    const named = ['zero'];
    const k = await shop({ jobs: { run: async (job, l) => { const r = await real.run(job, l); if (job.kind === 'run') named[0] = 'one foot'; return r; } } });
    assert.equal((await k.engineering.submit(k.submission({ expectedFailures: named }))).receipt.reason, 'baseline-fails-otherwise');
  });

  it('leaves the repository alone when a job is cancelled or killed at any point', async () => {
    const { product } = await load();
    const k = await shop();
    const objects = () => git(k.repo.dir, ['count-objects', '-v']).stdout.toString() + String(worktrees(k.repo.dir));
    const before = objects();
    await Promise.all(Array.from({ length: 12 }, async (_, i) => {
      const stop = new AbortController();
      setTimeout(() => stop.abort(), 60 + i * 40);
      return new ProcessJobs(product).run({ kind: 'combine', repository: k.repo.dir, baseSha: k.repo.head, patches: [k.testPatch.toString('base64')] }, { timeoutMs: 10_000, memoryMb: 256, signal: stop.signal });
    }));
    assert.equal(objects(), before);
  });

  it('does not verify when the second run differs', async () => {
    const { product } = await load();
    const real = new ProcessJobs(product);
    let runs = 0;
    const k = await shop({ jobs: { run: async (job, limits) => {
      const r = await real.run(job, limits);
      return job.kind === 'run' && ++runs > 4 && r.refused === undefined ? { value: { ...(r.value as Observed), projectionDigest: 'f'.repeat(64) } } : r;
    } } });
    assert.equal((await k.engineering.submit(k.submission())).receipt.reason, 'not-reproduced');
  });

  it('gives a script no environment, files, processes or network, and bounds its memory and time', async () => {
    const { product } = await load();
    const jobs = new ProcessJobs(product);
    const k = await shop();
    process.env['SCENO_TEST_SECRET'] = 'canary-7f3a';
    const run = async (text: string, limits: { timeoutMs?: number; memoryMb?: number } = {}) => {
      const patch = patchFor(k.repo.dir, k.repo.head, {}, { 'probe.mjs': text });
      const { timeoutMs, memoryMb } = { timeoutMs: 10_000, memoryMb: 256, ...limits };
      const r = await jobs.run({ kind: 'run', repository: k.repo.dir, baseSha: k.repo.head, patches: [patch.toString('base64')], files: ['probe.mjs'], argv: [process.execPath, '--permission', '--allow-fs-read=/project', 'probe.mjs'], timeoutMs }, { timeoutMs, memoryMb });
      return r.refused ?? `${(r.value as Observed).exitCode}:${Buffer.from((r.value as Observed).stdout, 'base64')}`;
    };
    try {
      const attempt = (code: string) => `const t = async (f) => { try { await f(); return 'yes'; } catch (e) { return e.code ?? 'no'; } };\nprocess.stdout.write(String(await t(async () => { ${code} })));`;
      const [env, read, write, spawn, worker, net, memory, time, output] = await Promise.all([
        run('process.stdout.write(JSON.stringify(process.env));'),
        run(attempt("(await import('node:fs')).readFileSync('/etc/passwd')")),
        run(attempt("(await import('node:fs')).writeFileSync('/tmp/x', 'x')")),
        run(attempt("(await import('node:child_process')).execFileSync('/runtime/node', ['-v'])")),
        run(attempt("new (await import('node:worker_threads')).Worker('1', { eval: true })")),
        run(attempt("await fetch('http://192.0.2.1/')")),
        run('const a = []; for (let i = 0; i < 60; i++) a.push(Buffer.alloc(10485760, 1)); console.log("allocated");'),
        run('for (;;);', { timeoutMs: 1500 }),
        run('process.stdout.write("x".repeat(400000));'),
      ]);
      assert.ok(!env.includes('canary') && !env.includes('SCENO') && !env.includes(tmpdir() + '/'));
      assert.deepEqual([read, write, spawn, worker].map((x) => x), ['0:ERR_ACCESS_DENIED', '0:ERR_ACCESS_DENIED', '0:ERR_ACCESS_DENIED', '0:ERR_ACCESS_DENIED']);
      assert.notEqual(net, '0:yes');
      assert.equal(memory.includes('allocated'), false);
      assert.deepEqual([time, output], ['isolated command timed out or exceeded output limits', 'isolated command timed out or exceeded output limits']);
    } finally {
      delete process.env['SCENO_TEST_SECRET'];
    }
  });

  it('stops a running job at once and leaves no process or worktree', async () => {
    const { product } = await load();
    const marker = `marker-${process.pid}.mjs`;
    const k = await shop({ files: { [marker]: 'for (;;);\n' } });
    const stop = new AbortController();
    const running = () => readdirSync('/proc').filter((n) => /^\d+$/.test(n)).filter((n) => { try { return readFileSync(`/proc/${n}/cmdline`, 'utf8').includes(marker); } catch { return false; } });
    const job = new ProcessJobs(product).run({ kind: 'run', repository: k.repo.dir, baseSha: k.repo.head, patches: [], files: [marker], argv: [process.execPath, marker], timeoutMs: 30_000 }, { timeoutMs: 30_000, memoryMb: 256, signal: stop.signal });
    const until = async (want: (n: number) => boolean) => { for (let i = 0; i < 200 && !want(running().length); i++) await new Promise((r) => setTimeout(r, 25)); return running().length; };
    assert.ok(await until((n) => n > 0) > 0, 'the job started');
    stop.abort();
    assert.deepEqual(await job, { refused: 'cancelled' });
    assert.equal(await until((n) => n === 0), 0);
    assert.equal(worktrees(k.repo.dir), 1);
    assert.deepEqual(await new ProcessJobs(product).run({ kind: 'probe' }, { timeoutMs: 1000, memoryMb: 256, signal: stop.signal }), { refused: 'cancelled' });
  });

  it('ends the job when the process that asked for it is killed', async () => {
    const marker = `orphan-${process.pid}.mjs`;
    const k = await shop({ files: { [marker]: 'for (;;);\n' } });
    const { product } = await load();
    const src = (p: string) => JSON.stringify(new URL(`../../src/${p}`, import.meta.url).href);
    const text = `const { ProcessJobs } = await import(${src('execution/index.ts')});
      await new ProcessJobs({ root: ${JSON.stringify(product.root)} }).run({ kind: 'run', repository: ${JSON.stringify(k.repo.dir)}, baseSha: '${k.repo.head}', patches: [], files: ['${marker}'], argv: [process.execPath, '${marker}'], timeoutMs: 20000 }, { timeoutMs: 20000, memoryMb: 256 });`;
    const dir = mkdtempSync(join(tmpdir(), 'orphan-'));
    const owner = spawn(process.execPath, ['--input-type=module', '-e', text], { stdio: 'ignore', env: { ...process.env, TMPDIR: dir } });
    const running = () => readdirSync('/proc').filter((n) => /^\d+$/.test(n) && n !== String(owner.pid)).filter((n) => { try { return readFileSync(`/proc/${n}/cmdline`, 'utf8').includes(marker); } catch { return false; } }).length;
    // The job itself, under the name that Node has in the sandbox. A child of the owner shows the owner's command line, and so the marker, until it runs a program of its own.
    const started = () => readdirSync('/proc').some((n) => { try { return /^\d+$/.test(n) && readFileSync(`/proc/${n}/cmdline`, 'utf8').startsWith(`/runtime/node\0${marker}`); } catch { return false; } });
    const until = async (done: () => boolean) => { for (let i = 0; i < 400 && !done(); i++) await new Promise((r) => setTimeout(r, 25)); return done(); };
    assert.ok(await until(started), 'the job started');
    assert.ok(running() > 0);
    owner.kill('SIGKILL');
    // 5 seconds, as before.
    for (let i = 0; i < 200 && running() > 0; i++) await new Promise((r) => setTimeout(r, 25));
    assert.equal(running(), 0);
    rmSync(dir, { recursive: true, force: true });
  });

  it('leaves no job behind when its owner is killed while the sandbox starts, also not one that sleeps', async () => {
    // Bubblewrap follows its parent into the grave only from a point in its own start. Before that, nothing but a watcher can end it.
    const marker = `asleep-${process.pid}.mjs`, k = await shop({ files: { [marker]: 'setInterval(() => {}, 1000);\n' } }), { product } = await load();
    const src = JSON.stringify(new URL('../../src/execution/index.ts', import.meta.url).href), job = { kind: 'run', repository: k.repo.dir, baseSha: k.repo.head, patches: [], files: [marker], argv: [process.execPath, marker], timeoutMs: 20_000 };
    const text = `const { ProcessJobs } = await import(${src}); await new ProcessJobs({ root: ${JSON.stringify(product.root)} }).run(${JSON.stringify(job)}, { timeoutMs: 20000, memoryMb: 512 });`;
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    for (let round = 0; round < 6; round++) {
      const dir = mkdtempSync(join(tmpdir(), 'asleep-')), owner = spawn(process.execPath, ['--input-type=module', '-e', text], { stdio: 'ignore', env: { ...process.env, TMPDIR: dir } });
      // The directory of this round is in the command line of its sandbox.
      const running = () => readdirSync('/proc').filter((n) => /^\d+$/.test(n)).filter((n) => { try { const c = readFileSync(`/proc/${n}/cmdline`, 'utf8'); return c.startsWith('/usr/bin/bwrap') && c.includes(dir) && c.includes(marker); } catch { return false; } });
      const end = Date.now() + 15_000;
      while (!running().length && Date.now() < end) await wait(0);
      assert.ok(running().length > 0, 'the sandbox started');
      if (round % 2) await wait(round);
      owner.kill('SIGKILL');
      for (let i = 0; i < 200 && (running().length || readdirSync(dir).length); i++) await wait(25);
      assert.deepEqual([running(), readdirSync(dir)], [[], []], `round ${round}: neither a process nor its files stay`);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('leaves nothing behind when a job is cancelled while the sandbox starts', async () => {
    // It held before the watcher came, too: killing the group is enough here, as far as anybody has seen.
    const marker = `dropped-${process.pid}.mjs`, k = await shop({ files: { [marker]: 'setInterval(() => {}, 1000);\n' } }), { product } = await load();
    const running = () => readdirSync('/proc').filter((n) => { try { if (!/^\d+$/.test(n)) return false; const c = readFileSync(`/proc/${n}/cmdline`, 'utf8'); return c.startsWith('/usr/bin/bwrap') && c.includes(marker); } catch { return false; } });
    for (let round = 0; round < 4; round++) {
      const stop = new AbortController(), job = { kind: 'run' as const, repository: k.repo.dir, baseSha: k.repo.head, patches: [], files: [marker], argv: [process.execPath, marker], timeoutMs: 20_000 };
      const done = new ProcessJobs(product).run(job, { timeoutMs: 20_000, memoryMb: 512, signal: stop.signal }), end = Date.now() + 15_000;
      while (!running().length && Date.now() < end) await new Promise((r) => setTimeout(r, 0));
      assert.ok(running().length > 0, 'the sandbox started');
      stop.abort();
      assert.deepEqual([await done, running()], [{ refused: 'cancelled' }, []]);
    }
  });

  it('refuses a submission that was cancelled or stopped part-way', async () => {
    const { product } = await load();
    const real = new ProcessJobs(product);
    const at = (act: () => void): JobRunner => ({ run: async (job, l) => { const r = await real.run(job, l); if (job.kind === 'combine') act(); return r; } });
    const stop = new AbortController();
    const k = await shop({ jobs: at(() => stop.abort()) });
    assert.equal((await k.engineering.submit(k.submission({ signal: stop.signal }))).receipt.reason, 'cancelled');
    const j = await shop({ jobs: at(() => { j.s.stop = true; }) });
    assert.equal((await j.engineering.submit(j.submission())).receipt.reason, 'emergency-stop');
  });

  it('keeps binary files byte for byte', async () => {
    const { product } = await load();
    const k = await shop();
    const bytes = Buffer.from(Array.from({ length: 512 }, (_, i) => i % 256));
    const patch = patchFor(k.repo.dir, k.repo.head, {}, { 'icon.bin': bytes });
    const r = await new ProcessJobs(product).run({ kind: 'combine', repository: k.repo.dir, baseSha: k.repo.head, patches: [patch.toString('base64')] }, { timeoutMs: 10_000, memoryMb: 256 });
    assert.ok(r.refused === undefined);
    const c = r.value as Combined;
    assert.equal(sha256(Buffer.from(c.patch, 'base64')), c.digest);
    assert.equal(sha256(patch), c.digest);
  });
});

describe('the writer', { skip: NEEDS_SANDBOX }, () => {
  it('works only through the broker and its lease, up to a verified receipt', async () => {
    const b = await bench();
    const k = await shop();
    const plan = b.api.decompose({ schema: b.api.TASK_SCHEMA, id: 'units', baseSha: k.repo.head, taskClass: 'routine', domains: [], paths: [SRC, TEST], actions: ['read_repo', 'run_tests', 'propose_patch'] }, b.roles);
    const { key } = b.register({ plan, functions: { 'units-1': 'geometry' } });
    const claimed = b.supervisor.claim(key, 'units-1', GEO, 10 * MINUTE);
    assert.ok(claimed.granted);
    const { lease } = claimed;
    const bench1 = await Workbench.open(b.product, b.supervisor, lease, k.repo.dir, [SRC, TEST], () => new Date(b.clock.now()).toISOString());
    assert.ok(bench1 instanceof Workbench);
    assert.deepEqual(await Workbench.open(b.product, b.supervisor, lease, k.repo.dir, [SRC], () => ''), { refused: 'worktree-held' });
    const write = (path: string, content: string) => bench1.handle({ tool: 'write', args: { path, content } as { path: string } });
    for (const request of [{ tool: 'run', args: { command: 'sh' } }, { tool: 'shell' }, null]) assert.equal(bench1.handle(request as never).allowed, false);
    for (const path of [HARNESS, '../x', '.git/config', 'package.json', '/etc/passwd']) assert.equal(write(path, 'x').allowed, false, path);
    assert.equal(bench1.handle({ tool: 'read', args: { path: SRC } }).allowed, true);
    assert.equal(bench1.handle({ tool: 'read', args: { path: '.git' } }).allowed, false);
    assert.deepEqual(bench1.take(), { refused: 'no-usable-change' });
    assert.equal(write(TEST, REGRESSION).allowed, true);
    const test = bench1.take();
    assert.equal(write(SRC, FIXED).allowed, true);
    const fix = bench1.take();
    assert.ok('bytes' in test && 'bytes' in fix);
    assert.deepEqual([test.digest, fix.digest], [sha256(k.testPatch), sha256(k.fix(FIXED))]);
    const { receipt } = await k.engineering.submit(k.submission({ testPatch: test.bytes, fixPatch: fix.bytes, writer: GEO, signal: lease.signal }));
    assert.equal(receipt.outcome, 'verified');
    assert.deepEqual([bench1.audit.intact, bench1.audit.entries], [true, 4]);
    b.supervisor.revoke(GEO);
    assert.deepEqual([bench1.handle({ tool: 'read', args: { path: SRC } }), bench1.take()], [{ allowed: false, reason: 'stale-lease' }, { refused: 'stale-lease' }]);
    bench1.close();
    const { receipt: late } = await k.engineering.submit(k.submission({ taskId: 'units-2', writer: GEO, signal: lease.signal }));
    assert.equal(late.reason, 'cancelled');
  });
});

it('fixtures agree with each other', () => { assert.ok(FILES[SEALED] && ORACLE.length === 64); });
