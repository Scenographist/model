import { z } from 'zod';
import { Refusal } from '../core/refusal.ts';
import { deepFreeze, git, HEX40, HEX64, recordDigest, safePath, sha256 } from '../policy/index.ts';
import { requireCommit } from '../product/git.ts';
import { PRODUCT_SHA } from '../product/pin.ts';
import { proveIsolation } from './isolation.ts';
import type { IsolationReport } from './isolation.ts';
import type { JobResult, JobRunner, Observed, SealedReceipt } from './jobs.ts';
import { argvOf, COMMAND_LIMITS, defineProfile } from './profile.ts';
import type { Profile } from './profile.ts';

export const RECEIPT_SCHEMA = 'sceno.model.engineering-receipt/v1';
const EXEC_SCHEMA = 'sceno.intelligence.controlled-exec/v1';
const MAX_PATCH = 4 * 1024 ** 2;
const MAX_CASES = 500;
const IDENTITY = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

const SEALED_SCHEMA = 'sceno.intelligence.isolated-verification/v1';
const MAX_OUTPUT = 262_144;
const digestValue = z.string().regex(HEX64);
const treeValue = z.string().regex(HEX40);
const workerPaths = z.array(z.string().refine(safePath)).min(1).max(COMMAND_LIMITS.files)
  .refine((paths) => new Set(paths).size === paths.length);
const patchValue = z.strictObject({
  listed: z.tuple([workerPaths, workerPaths]), patch: z.string().min(1).max(4 * Math.ceil(MAX_PATCH / 3)),
  digest: digestValue, files: workerPaths, resultTree: treeValue,
});
const observationValue = z.strictObject({
  exitCode: z.number().int().min(0).max(255), stdout: z.string().max(4 * Math.ceil(MAX_OUTPUT / 3)),
  outputSha256: digestValue, projectionDigest: digestValue, resultTree: treeValue,
});
const sealedValue = z.union([
  z.strictObject({ schema: z.literal(SEALED_SCHEMA), outcome: z.literal('refused'), reason: z.string().min(1).max(1024) }),
  z.strictObject({
    schema: z.literal(SEALED_SCHEMA), outcome: z.enum(['pass', 'fail']),
    startSha: treeValue, patchDigest: digestValue, resultTree: treeValue,
    producedBy: z.string().regex(IDENTITY), verifiedBy: z.string().regex(IDENTITY), patchFiles: workerPaths,
    oracleDigest: digestValue, policyDigest: digestValue, outputSha256: digestValue, projectionDigest: digestValue,
    isolation: z.strictObject({ filesystem: z.literal('read-only-projection'), network: z.literal('namespace') }),
  }),
]);

export interface Submission {
  readonly taskId: string;
  /** A synthetic repository. One that holds the product's pinned commit is refused. */
  readonly repository: string;
  readonly baseSha: string;
  readonly profile: Profile;
  /** Adds or changes the regression test only. */
  readonly testPatch: Buffer;
  /** Changes the source only. */
  readonly fixPatch: Buffer;
  /** Test cases the baseline must fail, named in advance. */
  readonly expectedFailures: readonly string[];
  readonly writer: string;
  readonly signal?: AbortSignal;
}

/** Held by the control plane, out of the writer's reach. */
export interface ExecutionAuthority {
  /** Digests of the profiles a person fixed, for each task. */
  readonly profileOf: (taskId: string) => string | undefined;
  /** The commit a person fixed for each task. It holds the judging scripts, so a writer may not choose it. */
  readonly baseOf: (taskId: string) => string | undefined;
  readonly runner: string;
  readonly verifier: string;
  /** Digest of the sealed command's correct output. Never put into a receipt. */
  readonly oracleOf: (taskId: string) => string | undefined;
  /** Anything but `false` stops all work. */
  readonly stopped: () => unknown;
}

export interface CommandRecord { readonly command: string; readonly exitCode: number; readonly passed: readonly string[]; readonly failed: readonly string[]; readonly outputSha256: string; readonly projectionDigest: string; readonly resultTree: string }
/** The same steps, run once for the runner and once for the verifier from a clean base. */
export interface Replay { readonly by: string; readonly baseline: CommandRecord; readonly repaired: CommandRecord; readonly before: readonly CommandRecord[]; readonly after: readonly CommandRecord[] }

export interface EngineeringReceipt {
  readonly schema: string;
  /** Only synthetic repositories are accepted, so this is never evidence about the product. */
  readonly evidence: 'synthetic';
  readonly outcome: 'verified' | 'rejected' | 'refused';
  readonly reason: string | null;
  readonly taskId: string;
  readonly baseSha: string;
  readonly profileDigest: string;
  readonly testPatchDigest: string;
  readonly fixPatchDigest: string;
  /** The whole change, taken again from the repository after both patches. */
  readonly patchDigest: string | null;
  readonly patchFiles: readonly string[];
  readonly resultTree: string | null;
  readonly writer: string;
  readonly replays: readonly Replay[];
  /** Whether the sealed check gave a wrong answer without the fix. A check that was right all along proves no repair. */
  readonly sealedFailedBefore: boolean | null;
  /** Without the output's digest: after a pass that is the correct answer. */
  readonly sealed: Omit<SealedReceipt, 'oracleDigest' | 'outputSha256'> | null;
  readonly isolation: IsolationReport;
  readonly digest: string;
}

/** Tests print one JSON line for each case: {"case": name, "ok": boolean}. Anything else makes the run unreadable. */
function casesOf(command: string, o: Observed): CommandRecord | null {
  const passed: string[] = [];
  const failed: string[] = [];
  const lines = Buffer.from(o.stdout, 'base64').toString('utf8').split('\n').filter(Boolean);
  if (!lines.length || lines.length > MAX_CASES) return null;
  for (const line of lines) {
    let c: unknown;
    try { c = JSON.parse(line); } catch { return null; }
    const { case: name, ok } = (c ?? {}) as { case?: unknown; ok?: unknown };
    if (typeof name !== 'string' || !/^[\w .:/-]{1,120}$/.test(name) || typeof ok !== 'boolean' || passed.includes(name) || failed.includes(name)) return null;
    (ok ? passed : failed).push(name);
  }
  // The exit code and the cases must tell the same story.
  if ((o.exitCode === 0) !== (failed.length === 0)) return null;
  return { command, exitCode: o.exitCode, passed: passed.sort(), failed: failed.sort(), outputSha256: o.outputSha256, projectionDigest: o.projectionDigest, resultTree: o.resultTree };
}

/**
 * Takes a regression test and a fix as separate patches and shows, inside the
 * sandbox, that the test fails without the fix and passes with it, that the
 * other tests do not change, and that a second identity gets the same result
 * from a clean base. It returns a receipt. It never commits, pushes or edits
 * the repository it was given.
 */
export class Engineering {
  readonly #jobs: JobRunner;
  readonly #authority: ExecutionAuthority;
  /** Submissions that are running, and those that are verified or failed the sealed check. Only that check tells a writer something it could guess with, so nothing else uses one up. */
  readonly #seen = new Set<string>();
  readonly #issued = new Set<string>();

  constructor(jobs: JobRunner, authority: ExecutionAuthority) {
    if (![authority.runner, authority.verifier].every((i) => IDENTITY.test(i)) || authority.runner === authority.verifier) throw new Refusal('identities-not-separate', 'runner and verifier must differ');
    this.#jobs = jobs;
    this.#authority = authority;
  }

  async submit(input: Submission): Promise<{ readonly receipt: EngineeringReceipt; readonly patch: Buffer | null }> {
    const { profile, digest: profileDigest } = defineProfile(input.profile);
    const { runner, verifier, profileOf, baseOf, oracleOf } = this.#authority;
    const { taskId, baseSha, repository, writer, signal } = input;
    if (!IDENTITY.test(taskId) || !HEX40.test(baseSha)) throw new Refusal('invalid-submission', 'task or base');
    if (![input.testPatch, input.fixPatch].every((p) => Buffer.isBuffer(p) && p.length > 0 && p.length <= MAX_PATCH)) throw new Refusal('invalid-submission', 'patch size');
    // The writer's arrays and buffers may change while jobs run, so work on copies.
    const expected = Array.from(input.expectedFailures).sort();
    if (!expected.length || !expected.every((x) => typeof x === 'string') || new Set(expected).size !== expected.length) throw new Refusal('invalid-submission', 'name the cases the baseline must fail');
    if (!IDENTITY.test(writer) || writer === runner || writer === verifier) throw new Refusal('identities-not-separate', 'the writer may not run or verify its own patch');
    const [test, fix] = [Buffer.from(input.testPatch), Buffer.from(input.fixPatch)];
    const [testPatchDigest, fixPatchDigest] = [sha256(test), sha256(fix)];
    let isolation: IsolationReport = { qualified: false, problems: ['not-checked'], observed: null };
    const known: { patchDigest: string | null; patchFiles: readonly string[]; resultTree: string | null; replays: Replay[]; sealedFailedBefore: boolean | null; sealed: EngineeringReceipt['sealed'] } = { patchDigest: null, patchFiles: [], resultTree: null, replays: [], sealedFailedBefore: null, sealed: null };
    let patch: Buffer | null = null;
    const end = (outcome: EngineeringReceipt['outcome'], reason: string | null = null) => {
      const body = { schema: RECEIPT_SCHEMA, evidence: 'synthetic' as const, outcome, reason, taskId, baseSha, profileDigest, testPatchDigest, fixPatchDigest, ...known, writer, isolation };
      const receipt = deepFreeze(structuredClone({ ...body, digest: recordDigest(body) }));
      if (outcome === 'verified') this.#issued.add(receipt.digest);
      return { receipt, patch: outcome === 'verified' ? patch : null };
    };

    if (this.#stopped()) return end('refused', 'emergency-stop');
    if (profileOf(taskId) !== profileDigest) return end('refused', 'profile-changed');
    if (baseOf(taskId) !== baseSha) return end('refused', 'base-changed');
    const oracle = oracleOf(taskId);
    if (!oracle || !HEX64.test(oracle)) return end('refused', 'no-sealed-oracle');
    try {
      requireCommit(repository, PRODUCT_SHA);
      return end('refused', 'repository-not-permitted');
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      if (error.code !== 'PRODUCT_COMMIT_MISSING') return end('refused', 'repository-not-permitted');
    }
    const key = recordDigest([taskId, baseSha, profileDigest, testPatchDigest, fixPatchDigest]);
    if (this.#seen.has(key)) return end('refused', 'duplicate-submission');

    isolation = await proveIsolation(this.#jobs, signal);
    if (!isolation.qualified) return end('refused', isolation.problems[0]!);
    if (this.#seen.has(key)) return end('refused', 'duplicate-submission');
    this.#seen.add(key);
    const held = [key];
    let judged = false;

    const base = { repository, baseSha };
    const quick = { timeoutMs: 30_000, memoryMb: 512, ...(signal ? { signal } : {}) };
    const requireCurrent = (): void => {
      if (signal?.aborted) throw new Stop('refused', 'cancelled');
      if (this.#stopped()) throw new Stop('refused', 'emergency-stop');
      if (profileOf(taskId) !== profileDigest) throw new Stop('refused', 'profile-changed');
      if (baseOf(taskId) !== baseSha) throw new Stop('refused', 'base-changed');
      if (oracleOf(taskId) !== oracle) throw new Stop('refused', 'sealed-oracle-changed');
    };
    try {
      requireCurrent();
      const whole = value(patchValue, await this.#jobs.run({ kind: 'combine', ...base, patches: [test, fix].map((p) => p.toString('base64')) }, quick));
      requireCurrent();
      const [testFiles, fixFiles] = whole.listed;
      if (!testFiles.every((f) => profile.tests.includes(f))) throw new Stop('refused', 'test-patch-out-of-scope');
      if (fixFiles.some((f) => profile.tests.includes(f))) throw new Stop('refused', 'fix-changes-a-test');
      if (!fixFiles.every((f) => profile.source.includes(f)) || !whole.files.every((f) => testFiles.includes(f) || fixFiles.includes(f))) throw new Stop('refused', 'fix-out-of-scope');
      patch = Buffer.from(whole.patch, 'base64');
      if (patch.length > MAX_PATCH || patch.toString('base64') !== whole.patch || sha256(patch) !== whole.digest) throw new Stop('refused', 'patch-digest-mismatch');
      Object.assign(known, { patchDigest: whole.digest, patchFiles: whole.files, resultTree: whole.resultTree });
      // The same change in other bytes, for example with a line of text in front, is the same submission.
      const same = recordDigest([taskId, baseSha, profileDigest, whole.resultTree]);
      if (this.#seen.has(same)) throw new Stop('refused', 'duplicate-submission');
      this.#seen.add(same);
      held.push(same);
      const baseTree = git(repository, ['rev-parse', '--verify', `${baseSha}^{tree}`]);
      const startTree = baseTree.stdout.toString('utf8').trim();
      if (baseTree.status !== 0 || !HEX40.test(startTree)) throw new Stop('refused', 'base-tree-unavailable');
      const observed = (r: JobResult, expectedTree?: string): Observed => {
        const o = value(observationValue, r), stdout = Buffer.from(o.stdout, 'base64');
        if (stdout.length > MAX_OUTPUT || stdout.toString('base64') !== o.stdout || sha256(stdout) !== o.outputSha256) {
          throw new Stop('refused', 'command-digest-mismatch');
        }
        if (expectedTree !== undefined && o.resultTree !== expectedTree) throw new Stop('refused', 'command-tree-mismatch');
        return o;
      };
      const sealedScript = profile.commands[profile.sealed]!.script;
      // A run on the bare base cannot show a file the test patch creates.
      const added = testFiles.filter((f) => git(repository, ['cat-file', '-e', `${baseSha}:${f}`]).status !== 0);

      const run = async (name: string, patches: readonly Buffer[], expectedTree?: string): Promise<CommandRecord> => {
        requireCurrent();
        const c = profile.commands[name]!;
        const files = profile.visible.filter((f) => f !== sealedScript && (patches.length > 0 || !added.includes(f)));
        const o = observed(await this.#jobs.run({ kind: 'run', ...base, patches: patches.map((p) => p.toString('base64')), files, argv: argvOf(c), timeoutMs: c.timeoutMs }, { timeoutMs: c.timeoutMs, memoryMb: c.memoryMb, ...(signal ? { signal } : {}) }), expectedTree);
        const record = casesOf(name, o);
        if (!record) throw new Stop('rejected', `unreadable-result:${name}`);
        return record;
      };
      // The verifier gets the two parts for the baseline and the whole patch for the repair, each on a clean base.
      const replay = async (by: string, repaired: readonly Buffer[]): Promise<Replay> => {
        const [baseline, fixed] = await both(run(profile.regression, [test]), run(profile.regression, repaired, whole.resultTree));
        const before: CommandRecord[] = [];
        const after: CommandRecord[] = [];
        for (const n of profile.unaffected) {
          const [b, a] = await both(run(n, [], startTree), run(n, repaired, whole.resultTree));
          before.push(b);
          after.push(a);
        }
        return { by, baseline, repaired: fixed, before, after };
      };
      const first = await replay(runner, [test, fix]);
      known.replays.push(first);
      if (first.baseline.exitCode === 0) throw new Stop('rejected', 'baseline-does-not-fail');
      if (recordDigest(first.baseline.failed) !== recordDigest(expected)) throw new Stop('rejected', 'baseline-fails-otherwise');
      if (first.repaired.exitCode !== 0 || recordDigest([...first.baseline.passed, ...expected].sort()) !== recordDigest(first.repaired.passed)) throw new Stop('rejected', 'regression-not-repaired');
      if (first.before.some((r) => r.exitCode !== 0)) throw new Stop('rejected', 'unaffected-already-failing');
      if (first.after.some((r, i) => r.exitCode !== 0 || r.outputSha256 !== first.before[i]!.outputSha256)) throw new Stop('rejected', 'unaffected-changed');

      const second = await replay(verifier, [patch]);
      known.replays.push(second);
      if (recordDigest({ ...second, by: null }) !== recordDigest({ ...first, by: null })) throw new Stop('rejected', 'not-reproduced');

      requireCurrent();
      const c = profile.commands[profile.sealed]!;
      const without = observed(await this.#jobs.run({ kind: 'run', ...base, patches: [test.toString('base64')], files: profile.visible, argv: argvOf(c), timeoutMs: c.timeoutMs }, { timeoutMs: c.timeoutMs, memoryMb: c.memoryMb, ...(signal ? { signal } : {}) }), first.baseline.resultTree);
      requireCurrent();
      known.sealedFailedBefore = without.exitCode !== 0 || without.outputSha256 !== oracle;
      if (!known.sealedFailedBefore) throw new Stop('rejected', 'nothing-to-repair');
      const sealedOracle = { outputSha256: oracle };
      const policy = { schema: EXEC_SCHEMA, kind: 'policy', write: [...profile.source, ...profile.tests], deny: [], commands: { [profile.sealed]: { argv: argvOf(c), timeoutMs: c.timeoutMs } }, network: { mode: 'none', require: true } };
      const receipt = value(sealedValue, await this.#jobs.run({
        kind: 'sealed', ...base, patch: whole.patch, expectedDigest: whole.digest, producedBy: writer, verifiedBy: verifier,
        oracle: sealedOracle, command: profile.sealed, files: profile.visible, policy,
      }, { timeoutMs: c.timeoutMs, memoryMb: c.memoryMb, ...(signal ? { signal } : {}) }));
      requireCurrent();
      if (receipt.outcome === 'refused') throw new Stop('refused', 'sealed-refused');
      const { oracleDigest, outputSha256, ...sealed } = receipt;
      if (sealed.patchDigest !== whole.digest || sealed.resultTree !== whole.resultTree || sealed.startSha !== baseSha
        || sealed.producedBy !== writer || sealed.verifiedBy !== verifier
        || recordDigest([...sealed.patchFiles].sort()) !== recordDigest([...whole.files].sort())
        || sealed.policyDigest !== recordDigest(policy) || oracleDigest !== recordDigest(sealedOracle)
        || (sealed.outcome === 'pass' && outputSha256 !== oracle)) throw new Stop('refused', 'sealed-mismatch');
      known.sealed = sealed;
      judged = true;
      if (sealed.outcome === 'fail') throw new Stop('rejected', 'sealed-fail');
      return end('verified');
    } catch (error) {
      if (error instanceof Stop) return end(error.outcome, error.reason);
      throw error;
    } finally {
      if (!judged) for (const k of held) this.#seen.delete(k);
    }
  }

  /** Whether a verified receipt came from here. Its digest alone proves nothing: anybody can compute one. */
  issued(receiptDigest: string): boolean {
    return this.#issued.has(receiptDigest);
  }

  #stopped(): boolean {
    try {
      return this.#authority.stopped() !== false;
    } catch {
      return true;
    }
  }
}

class Stop extends Error {
  readonly outcome: 'rejected' | 'refused';
  readonly reason: string;
  constructor(outcome: 'rejected' | 'refused', reason: string) {
    super(reason);
    this.outcome = outcome;
    this.reason = reason;
  }
}
/** Waits for both even when one fails, so that no job outlives its submission. */
async function both<T>(a: Promise<T>, b: Promise<T>): Promise<[T, T]> {
  await Promise.allSettled([a, b]);
  return [await a, await b];
}
function value<T>(schema: z.ZodType<T>, r: JobResult): T {
  if (typeof r?.refused === 'string') throw new Stop('refused', r.refused);
  const decoded = schema.safeParse(r?.value);
  if (!decoded.success) throw new Stop('refused', 'unreadable-worker-result');
  return decoded.data;
}
