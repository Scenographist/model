import { Refusal } from '../core/refusal.ts';
import { deepFreeze, git, HEX40, recordDigest, safePath, sha256 } from '../policy/index.ts';
import { requireCommit } from '../product/git.ts';

const MAX_FILES = 256;
const MAX_FILE = 1024 ** 2;

export interface Projection {
  readonly baseSha: string;
  readonly files: readonly { readonly path: string; readonly sha256: string; readonly text: string }[];
  /** Over the commit and each path and file digest. */
  readonly digest: string;
}

/**
 * What a read-only role may see: frozen copies of files at one commit, read
 * from git objects. Roles that work in parallel therefore cannot see each
 * other's worktrees, or a file somebody is half-way through writing.
 */
export function project(repository: string, baseSha: string, paths: readonly string[]): Projection {
  if (!HEX40.test(baseSha)) throw new Refusal('invalid-projection', 'the base must be a full commit');
  if (!paths.length || paths.length > MAX_FILES || new Set(paths).size !== paths.length || !paths.every(safePath)) throw new Refusal('invalid-projection', 'the paths are not a bounded list of safe paths');
  requireCommit(repository, baseSha);
  const files = [...paths].sort().map((path) => {
    const entry = git(repository, ['ls-tree', '-z', baseSha, '--', `:(literal)${path}`]).stdout.toString('utf8');
    const id = /^100(?:644|755) blob ([0-9a-f]{40})\t([^\0]+)\0$/.exec(entry);
    if (!id || id[2] !== path) throw new Refusal('not-a-file', 'a path is not one regular file at the base');
    const { status, stdout } = git(repository, ['cat-file', 'blob', id[1]!]);
    if (status !== 0 || stdout.length > MAX_FILE) throw new Refusal('unreadable-file', 'a file is missing or too large');
    return { path, sha256: sha256(stdout), text: stdout.toString('utf8') };
  });
  return deepFreeze({ baseSha, files, digest: recordDigest({ baseSha, files: files.map(({ path, sha256: d }) => [path, d]) }) });
}
