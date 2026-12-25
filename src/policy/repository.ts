import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Refusal } from '../core/refusal.ts';
import { git as plainGit } from '../product/git.ts';
import type { GitOptions, GitResult } from '../product/git.ts';
import { HEX40 } from './digest.ts';
import { safePath } from './engine.ts';

/** Git for repositories that are not trusted: as the product reader's, and without hooks. */
export const git = (dir: string, args: readonly string[], options: GitOptions = {}): GitResult =>
  plainGit(dir, args, { ...options, env: { ...options.env, GIT_CONFIG_COUNT: '4', GIT_CONFIG_KEY_3: 'core.hooksPath', GIT_CONFIG_VALUE_3: '/dev/null' } });

const MAX_PACK = 64 * 1024 ** 2;
/** Settings that cannot name a program, another file or another place. */
const PLAIN = /^(?:core\.(?:repositoryformatversion|filemode|bare|logallrefupdates|ignorecase|precomposeunicode|symlinks|autocrlf|eol)|user\.(?:name|email)|init\.defaultbranch|gc\.auto|branch\..*|remote\..*\.(?:url|fetch))$/;

/**
 * Whether a repository's settings are only ones that cannot make git run a
 * program or read another file. Hooks need no check: `git` here never runs them.
 */
export function plainRepository(dir: string): boolean {
  try {
    const config = git(dir, ['config', '--local', '--no-includes', '--list', '--name-only', '-z']);
    return config.status === 0 && config.stdout.toString('utf8').split('\0').filter(Boolean).every((k) => PLAIN.test(k));
  } catch {
    return false;
  }
}

/**
 * Copies one commit, without its history, into a new repository at `dir`. The
 * copy hashes every object again, and takes no setting, hook, attribute file
 * or reference along. Whatever happens in it leaves the source as it was.
 */
export function copyCommit(source: string, sha: string, dir: string): string {
  const step = (ok: boolean): void => { if (!ok) throw new Refusal('commit-not-copied', 'the commit could not be copied intact'); };
  step(HEX40.test(sha));
  const objects = git(source, ['rev-list', '--objects', '--no-walk', '--no-object-names', sha], { maxBytes: MAX_PACK });
  step(objects.status === 0);
  const pack = git(source, ['pack-objects', '--stdout', '--quiet'], { input: objects.stdout, maxBytes: MAX_PACK });
  step(pack.status === 0);
  mkdirSync(dir, { mode: 0o700 });
  step(git(dir, ['init', '--quiet', '--object-format=sha1', '--template=']).status === 0);
  writeFileSync(join(dir, '.git/shallow'), `${sha}\n`);
  step(git(dir, ['index-pack', '--stdin'], { input: pack.stdout }).status === 0);
  // A name that did not match its content is missing here.
  step(git(dir, ['rev-list', '--objects', '--no-walk', '--quiet', sha]).status === 0 && git(dir, ['cat-file', '-t', sha]).stdout.toString('utf8').trim() === 'commit');
  return dir;
}

/** A header that takes a second path. The product's file list would show only one of the two. */
export const namesTwoPaths = (patch: Uint8Array): boolean => /^(?:rename|copy) (?:from|to|old|new) /m.test(Buffer.from(patch).toString('latin1'));

/** Paths that differ between two trees or commits, both sides of a rename included. */
export function changedPaths(repository: string, before: string, after: string): readonly string[] | null {
  const r = git(repository, ['diff-tree', '-r', '-z', '--no-renames', '--name-only', before, after]);
  const paths = r.stdout.toString('utf8').split('\0').filter(Boolean).sort();
  return r.status === 0 && paths.every(safePath) ? paths : null;
}

/** What a patch really does to a base commit, worked out in a private copy. Null when it does not apply cleanly or changes nothing. */
export function patchEffect(repository: string, baseSha: string, patch: Uint8Array): { readonly tree: string; readonly changed: readonly string[] } | null {
  if (namesTwoPaths(patch)) return null;
  const root = mkdtempSync(join(tmpdir(), 'sceno-effect-'));
  try {
    const dir = copyCommit(repository, baseSha, join(root, 'repo'));
    if (git(dir, ['read-tree', baseSha]).status !== 0 || git(dir, ['apply', '--cached', '--whitespace=nowarn', '-'], { input: patch }).status !== 0) return null;
    const tree = git(dir, ['write-tree']).stdout.toString('utf8').trim();
    const changed = HEX40.test(tree) ? changedPaths(dir, baseSha, tree) : null;
    return changed?.length ? { tree, changed } : null;
  } catch (error) {
    if (error instanceof Refusal) return null;
    throw error;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
