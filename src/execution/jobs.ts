import { spawn, type ChildProcess } from 'node:child_process';
import { accessSync, constants, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ProductModules } from '../policy/index.ts';
import { sweep } from './sweep.ts';

/** One unit of work in a separate process. Patches are base64. */
export type Job =
  | { readonly kind: 'probe' }
  | { readonly kind: 'combine'; readonly repository: string; readonly baseSha: string; readonly patches: readonly string[] }
  | { readonly kind: 'run'; readonly repository: string; readonly baseSha: string; readonly patches: readonly string[]; readonly files: readonly string[]; readonly argv: readonly string[]; readonly timeoutMs: number }
  | { readonly kind: 'sealed'; readonly repository: string; readonly baseSha: string; readonly patch: string; readonly expectedDigest: string; readonly producedBy: string; readonly verifiedBy: string; readonly oracle: { readonly outputSha256: string }; readonly policy: object; readonly command: string; readonly files: readonly string[] };

export interface Observed { readonly exitCode: number; readonly stdout: string; readonly outputSha256: string; readonly projectionDigest: string; readonly resultTree: string }
/** `listed` holds the files each patch names, in order. `files` is what the repository says changed in the end. */
export interface Combined { readonly listed: readonly (readonly string[])[]; readonly patch: string; readonly digest: string; readonly files: readonly string[]; readonly resultTree: string }
export interface SealedReceipt {
  readonly schema: string; readonly outcome: 'pass' | 'fail' | 'refused'; readonly reason?: string; readonly startSha?: string; readonly patchDigest?: string; readonly resultTree?: string;
  readonly producedBy?: string; readonly verifiedBy?: string; readonly patchFiles?: readonly string[]; readonly oracleDigest?: string; readonly policyDigest?: string; readonly outputSha256?: string; readonly projectionDigest?: string;
  readonly isolation?: { readonly filesystem: string; readonly network: string };
}
export interface Probe { readonly environment: readonly string[]; readonly interfaces: readonly string[]; readonly processes: number; readonly hostFiles: readonly string[]; readonly projectWritable: boolean; readonly networkError: string | null }
export type JobResult = { readonly refused: string } | { readonly refused?: undefined; readonly value: unknown };

export interface JobLimits { readonly timeoutMs: number; readonly memoryMb: number; readonly signal?: AbortSignal }
/** Runs one job. A refusal is an answer; it never means "run it some other way". */
export interface JobRunner { run(job: Job, limits: JobLimits): Promise<JobResult> }

/** A host without a sandbox. */
export const NO_JOBS: JobRunner = Object.freeze({ run: async () => ({ refused: 'isolation-unavailable' }) });

const WORKER = fileURLToPath(new URL('./job-worker.ts', import.meta.url));
const WATCHER = fileURLToPath(new URL('./watch.ts', import.meta.url));
const PRLIMIT = '/usr/bin/prlimit';
/** Ends the job when this process ends, however it ends. */
const SETPRIV = '/usr/bin/setpriv';
const MAX_ANSWER = 16 * 1024 ** 2;
/** Room for git, the probe and start-up around the command's own time. */
const GRACE_MS = 30_000;

/**
 * Starts each job as its own process group, under limits the sandbox inherits,
 * with an empty environment and a private temporary directory. Stopping kills
 * the group and then whatever has left it. The directory goes either way, and
 * with it the job's private copy of the repository. If this process is killed
 * itself, a watcher does the same.
 */
export class ProcessJobs implements JobRunner {
  readonly #product: ProductModules;
  constructor(product: ProductModules) {
    this.#product = product;
  }

  async run(job: Job, { timeoutMs, memoryMb, signal }: JobLimits): Promise<JobResult> {
    if (process.platform !== 'linux') return { refused: 'isolation-unavailable' };
    try {
      for (const tool of [PRLIMIT, SETPRIV]) accessSync(tool, constants.X_OK);
    } catch {
      return { refused: 'limits-unavailable' };
    }
    if (signal?.aborted) return { refused: 'cancelled' };
    const dir = mkdtempSync(join(realpathSync(tmpdir()), 'sceno-job-'));
    let watcher: ChildProcess | null = null, started = false;
    try {
      // Before the job, so that no job is ever without it. In a session of its own, so that what ends this process does not end it.
      const w = watcher = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', WATCHER, dir], { detached: true, stdio: ['pipe', 'ignore', 'ignore'], cwd: '/', env: {} });
      const watching = new Promise<boolean>((resolve) => { w.on('spawn', () => resolve(true)); w.on('error', () => resolve(false)); });
      // Without a free file descriptor there is no pipe.
      w.stdin?.on('error', () => {});
      w.unref();
      if (!(await watching)) return { refused: 'limits-unavailable' };
      if (signal?.aborted) return { refused: 'cancelled' };
      started = true;
      return await new Promise<JobResult>((resolve) => {
        const child = spawn(SETPRIV, [
          '--pdeathsig', 'KILL', PRLIMIT,
          `--data=${memoryMb * 1024 ** 2}`, `--cpu=${Math.ceil(timeoutMs / 1000) + 5}`, '--core=0', '--nofile=256', `--fsize=${64 * 1024 ** 2}`, '--',
          process.execPath, '--disable-warning=ExperimentalWarning', WORKER, this.#product.root,
        ], { detached: true, stdio: ['pipe', 'pipe', 'ignore'], cwd: dir, env: { PATH: '/usr/bin:/bin', HOME: dir, TMPDIR: dir, LANG: 'C', TZ: 'UTC' } });
        let refused: string | null = null;
        child.on('error', () => { refused ??= 'worker-failed'; if (!child.stdout) resolve({ refused }); });
        if (!child.stdout || !child.stdin) return;
        const stop = (reason: string): void => {
          refused ??= reason;
          try { process.kill(-child.pid!, 'SIGKILL'); } catch { /* already gone */ }
        };
        const cancel = (): void => stop('cancelled');
        const timer = setTimeout(() => stop('timeout'), timeoutMs + GRACE_MS);
        signal?.addEventListener('abort', cancel, { once: true });
        const chunks: Buffer[] = [];
        let size = 0;
        child.stdout.on('data', (b: Buffer) => { size += b.length; if (size > MAX_ANSWER) stop('answer-too-large'); else chunks.push(b); });
        child.stdin.on('error', () => {});
        child.on('close', (code) => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', cancel);
          if (refused) return resolve({ refused });
          try {
            const answer = JSON.parse(Buffer.concat(chunks).toString('utf8')) as JobResult;
            resolve(code === 0 ? answer : { refused: 'worker-failed' });
          } catch {
            resolve({ refused: 'worker-failed' });
          }
        });
        child.stdin.end(JSON.stringify(job));
      });
    } finally {
      if (started) await sweep(dir);
      // The watcher removes it too, for when this fails.
      try { rmSync(dir, { recursive: true, force: true }); } finally { watcher?.stdin?.end(); }
    }
  }
}
