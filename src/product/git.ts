// Read-only Git access to immutable objects. The working tree of a product
// checkout is never read: it can change while a command runs.
import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { GIT_SHA } from '../core/digest.ts';
import { Refusal } from '../core/refusal.ts';

export interface GitOptions {
  readonly input?: string | Uint8Array;
  readonly env?: Readonly<Record<string, string>>;
  readonly maxBytes?: number;
}

export interface GitResult { readonly status: number; readonly stdout: Buffer; readonly stderr: string }

/** Runs git with no user or system configuration, prompts, replacement objects or transports. */
export function git(dir: string, args: readonly string[], options: GitOptions = {}): GitResult {
  const cwd = realpathSync(dir);
  const r = spawnSync('git', args, {
    cwd,
    input: options.input ?? '',
    maxBuffer: options.maxBytes ?? 16 * 1024 * 1024,
    timeout: 60_000,
    // Built from nothing, so GIT_DIR and friends cannot leak in.
    env: {
      PATH: process.env['PATH'] ?? '',
      LC_ALL: 'C',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_TERMINAL_PROMPT: '0',
      GIT_NO_REPLACE_OBJECTS: '1',
      GIT_NO_LAZY_FETCH: '1',
      GIT_OPTIONAL_LOCKS: '0',
      // An empty list wins over any protocol.<name>.allow in the repository's own config.
      GIT_ALLOW_PROTOCOL: '',
      GIT_CONFIG_COUNT: '3',
      GIT_CONFIG_KEY_0: 'protocol.allow',
      GIT_CONFIG_VALUE_0: 'never',
      GIT_CONFIG_KEY_1: 'safe.directory',
      GIT_CONFIG_VALUE_1: '*',
      GIT_CONFIG_KEY_2: 'core.fsmonitor',
      GIT_CONFIG_VALUE_2: 'false',
      ...options.env,
    },
  });
  if (r.error) {
    const { code } = r.error as NodeJS.ErrnoException;
    if (code === 'ENOENT') throw new Refusal('GIT_UNAVAILABLE', 'the git command was not found');
    throw new Refusal('GIT_FAILED', `git ${args[0] ?? ''} failed: ${code ?? 'unknown'}`);
  }
  return { status: r.status ?? 1, stdout: r.stdout, stderr: r.stderr.toString('utf8') };
}

/** Refuses unless `dir` is a repository that holds `sha` as a commit. */
export function requireCommit(dir: string, sha: string): void {
  if (!GIT_SHA.test(sha)) throw new Refusal('INVALID_SHA', 'a commit must be 40 lowercase hex characters');
  let inside: GitResult;
  try {
    inside = git(dir, ['rev-parse', '--git-dir']);
  } catch (error) {
    if (error instanceof Refusal) throw error;
    throw new Refusal('PRODUCT_CHECKOUT_MISSING', 'the product path does not exist');
  }
  if (inside.status !== 0) throw new Refusal('PRODUCT_CHECKOUT_MISSING', 'the product path is not a Git repository');
  const type = git(dir, ['cat-file', '-t', sha]);
  if (type.status !== 0 || type.stdout.toString('utf8').trim() !== 'commit') {
    throw new Refusal('PRODUCT_COMMIT_MISSING', `the product repository does not hold commit ${sha}`);
  }
}
