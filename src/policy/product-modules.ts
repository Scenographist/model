import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Refusal } from '../core/refusal.ts';
import { PRODUCT_SHA } from '../product/pin.ts';
import { git, requireCommit } from '../product/git.ts';
import { HEX40, sha256 } from './digest.ts';

/** Everything the product intelligence modules import or read. Nothing else is taken out of the repository. */
const INCLUDED = ['scripts/intelligence', 'scripts/ci', 'scripts/', 'schemas/intelligence', 'docs/intelligence', '.github/workflows/ci.yml', 'package.json'];
const MAX_OBJECT = 32 * 1024 ** 2;

export type ProductModulesCode = 'product-repo-missing' | 'pin-missing' | 'object-mismatch' | 'unsafe-tree' | 'unknown-path';
export class ProductModulesError extends Refusal {
  constructor(code: ProductModulesCode) {
    super(code, 'the product modules could not be taken from the pin');
    this.name = 'ProductModulesError';
  }
}

function object(repo: string, id: string, type: 'commit' | 'tree' | 'blob'): Buffer {
  const r = git(repo, ['cat-file', type, id], { maxBytes: MAX_OBJECT });
  if (r.status !== 0) throw new ProductModulesError('pin-missing');
  const actual = createHash('sha1').update(`${type} ${r.stdout.length}\0`).update(r.stdout).digest('hex');
  if (actual !== id) throw new ProductModulesError('object-mismatch');
  return r.stdout;
}

const wanted = (path: string): boolean => INCLUDED.some((p) => (p.endsWith('/') ? path.startsWith(p) && !path.slice(p.length).includes('/') && path.endsWith('.mjs') : path === p || path.startsWith(`${p}/`)));
const leadsToWanted = (dir: string): boolean => INCLUDED.some((p) => p.startsWith(`${dir}/`) || dir === p || dir.startsWith(`${p}/`));

/**
 * The product's own modules, taken from git objects at the pin and never from a
 * working tree. Every object is re-hashed from the commit down, so an edited
 * checkout, a replace ref or a damaged object store cannot change what runs.
 */
export class ProductModules {
  readonly pin: string = PRODUCT_SHA;
  readonly root: string;
  readonly #digests: ReadonlyMap<string, string>;

  private constructor(root: string, digests: ReadonlyMap<string, string>) {
    this.root = root;
    this.#digests = digests;
  }

  static open(repo: string | undefined = process.env['SCENO_PRODUCT_PATH']): ProductModules {
    if (!repo) throw new ProductModulesError('product-repo-missing');
    try {
      requireCommit(repo, PRODUCT_SHA);
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      throw new ProductModulesError(error.code === 'PRODUCT_COMMIT_MISSING' ? 'pin-missing' : 'product-repo-missing');
    }
    const commit = object(repo, PRODUCT_SHA, 'commit').toString('latin1');
    const tree = /^tree ([0-9a-f]{40})\n/.exec(commit)?.[1];
    if (!tree) throw new ProductModulesError('object-mismatch');
    const root = mkdtempSync(join(tmpdir(), 'sceno-product-'));
    const remove = (): void => rmSync(root, { recursive: true, force: true });
    process.once('exit', remove);
    const digests = new Map<string, string>();
    const walk = (id: string, prefix: string): void => {
      const body = object(repo, id, 'tree');
      for (let i = 0; i < body.length; ) {
        const space = body.indexOf(0x20, i);
        const nul = body.indexOf(0, space);
        const mode = body.toString('latin1', i, space);
        const name = body.toString('utf8', space + 1, nul);
        const child = body.toString('hex', nul + 1, nul + 21);
        i = nul + 21;
        const path = prefix + name;
        if (mode === '40000' ? !leadsToWanted(path) : !wanted(path)) continue;
        if (!/^[A-Za-z0-9._-]+$/.test(name) || name === '.' || name === '..' || !HEX40.test(child)) throw new ProductModulesError('unsafe-tree');
        if (mode === '40000') walk(child, `${path}/`);
        else if (mode === '100644' || mode === '100755') {
          const data = object(repo, child, 'blob');
          mkdirSync(dirname(join(root, path)), { recursive: true, mode: 0o700 });
          writeFileSync(join(root, path), data, { flag: 'wx', mode: 0o400 });
          digests.set(path, sha256(data));
        } else throw new ProductModulesError('unsafe-tree');
      }
    };
    try {
      walk(tree, '');
    } catch (error) {
      remove();
      throw error;
    }
    return new ProductModules(root, digests);
  }

  has(path: string): boolean {
    return this.#digests.has(path);
  }

  /** SHA-256 of a file at the pin, for a review packet. */
  digestOf(path: string): string {
    const d = this.#digests.get(path);
    if (!d) throw new ProductModulesError('unknown-path');
    return d;
  }

  file(path: string): string {
    this.digestOf(path);
    return join(this.root, path);
  }

  /** `T` is this repository's written-down view of the module; contract tests hold it to the real one. */
  async load<T>(path: string): Promise<T> {
    return (await import(pathToFileURL(this.file(path)).href)) as T;
  }
}
