// Copies chosen files out of an immutable product commit into a new private
// directory, so that code under test cannot come from a mutable working tree.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { sha256 } from '../core/digest.ts';
import { Refusal } from '../core/refusal.ts';
import { git, requireCommit } from './git.ts';

export interface Materialized { readonly dir: string; readonly digests: Readonly<Record<string, string>>; dispose(): void }

const PATH = /^(?!.*(?:^|\/)\.{1,2}(?:\/|$))[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/;

export function materialize(repoDir: string, sha: string, paths: readonly string[]): Materialized {
  requireCommit(repoDir, sha);
  const dir = mkdtempSync(join(tmpdir(), 'sceno-product-'));
  const dispose = (): void => rmSync(dir, { recursive: true, force: true });
  try {
    const digests: Record<string, string> = {};
    for (const path of paths) {
      if (!PATH.test(path)) throw new Refusal('INVALID_PATH', 'a product path must be plain and relative');
      const blob = git(repoDir, ['cat-file', 'blob', `${sha}:${path}`]);
      if (blob.status !== 0) throw new Refusal('PRODUCT_FILE_MISSING', `${path} is not in the pinned commit`);
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), blob.stdout, { flag: 'wx' });
      digests[path] = sha256(blob.stdout);
    }
    return { dir, digests, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}
