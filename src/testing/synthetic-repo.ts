// Builds tiny Git repositories whose commit SHAs depend only on their input.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { digestJson } from '../core/digest.ts';
import { FIXTURE_EPOCH } from '../core/clock.ts';
import { git } from '../product/git.ts';

export interface SyntheticCommit {
  readonly message: string;
  /** Path to new content; null deletes the path. */
  readonly files: Readonly<Record<string, string | null>>;
}

export interface SyntheticRepo {
  readonly dir: string;
  /** Oldest first. */
  readonly commits: readonly string[];
  readonly head: string;
  /** Digest of the description the repository was built from. */
  readonly inputDigest: string;
  dispose(): void;
}

export const DEFAULT_COMMITS: readonly SyntheticCommit[] = [
  { message: 'synthetic: add a scene', files: { 'README.md': '# Synthetic product\n', 'shared/scene.ts': 'export const revision = 1;\n' } },
  { message: 'synthetic: second revision', files: { 'shared/scene.ts': 'export const revision = 2;\n' } },
];

const PATH = /^(?!\/)(?!.*(?:^|\/)(?:\.{1,2}|\.git)(?:\/|$))(?!.*\/\/)[A-Za-z0-9._@+\-/]{1,200}(?<!\/)$/;

export function buildSyntheticRepo(commits: readonly SyntheticCommit[] = DEFAULT_COMMITS): SyntheticRepo {
  if (!commits.length) throw new RangeError('a synthetic repository needs a commit');
  for (const c of commits) for (const p of Object.keys(c.files)) if (!PATH.test(p)) throw new RangeError(`unsafe path ${JSON.stringify(p)}`);
  const dir = mkdtempSync(join(tmpdir(), 'sceno-synthetic-'));
  const dispose = (): void => rmSync(dir, { recursive: true, force: true });
  const run = (args: readonly string[], input?: string, env?: Record<string, string>): string => {
    const r = git(dir, args, { ...(input === undefined ? {} : { input }), ...(env ? { env } : {}) });
    if (r.status !== 0) throw new Error(`git ${args[0]} failed: ${r.stderr.trim()}`);
    return r.stdout.toString('utf8').trim();
  };
  try {
    run(['init', '--quiet', '--object-format=sha1', '--initial-branch=main', '--template=']);
    const shas: string[] = [];
    commits.forEach((commit, i) => {
      for (const path of Object.keys(commit.files).sort()) {
        const content = commit.files[path];
        if (content === null || content === undefined) run(['update-index', '--force-remove', '--', path]);
        else run(['update-index', '--add', '--cacheinfo', `100644,${run(['hash-object', '-w', '--no-filters', '--stdin'], content)},${path}`]);
      }
      const tree = run(['write-tree']);
      const date = `${Math.floor(FIXTURE_EPOCH / 1000) + i * 60} +0000`;
      const who = { NAME: 'Synthetic Fixture', EMAIL: 'fixture@example.invalid', DATE: date };
      const env = Object.fromEntries(['AUTHOR', 'COMMITTER'].flatMap((r) => Object.entries(who).map(([k, v]) => [`GIT_${r}_${k}`, v])));
      const parent = shas.at(-1);
      shas.push(run(['commit-tree', tree, ...(parent ? ['-p', parent] : [])], `${commit.message}\n`, env));
    });
    const head = shas.at(-1) as string;
    run(['update-ref', 'refs/heads/main', head]);
    return { dir, commits: shas, head, inputDigest: digestJson(commits), dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}
