/**
 * Runs product modules straight from Git objects at the pinned commit. No
 * product working tree is read, so an edit in progress there cannot change a
 * result.
 *
 * Third-party packages are not Git objects. They come from a separate install
 * of the product's own lockfile, and each one is refused unless its installed
 * version and recorded integrity equal the pinned lockfile's.
 */
import { readFileSync, realpathSync } from 'node:fs';
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Refusal } from '../../core/refusal.ts';
import { git, requireCommit } from '../../product/git.ts';
import { PRODUCT_SHA } from '../../product/pin.ts';

export interface ProductSource {
  readonly sha: string;
  /** The committed text of one file. */
  text(path: string): string;
  load(path: string): Promise<Record<string, any>>;
}

const SCHEME = 'sceno-product:';
interface Loaded { readonly read: (path: string) => string; readonly has: (path: string) => boolean; readonly packages: (specifier: string) => string }
const sources = new Map<string, Loaded>();
let hooked = false;

function hook() {
  if (hooked) return;
  hooked = true;
  registerHooks({
    resolve(specifier, context, next) {
      if (specifier.startsWith(SCHEME)) return { url: specifier, shortCircuit: true };
      const parent = context.parentURL;
      if (!parent?.startsWith(SCHEME) || specifier.startsWith('node:')) return next(specifier, context);
      const from = new URL(parent), source = sources.get(from.host)!;
      if (!specifier.startsWith('.')) return next(specifier, { ...context, parentURL: source.packages(specifier) });
      const base = new URL(specifier, from);
      // The product resolves imports as a bundler does, without extensions.
      for (const tail of ['', '.ts', '/index.ts'])
        if (source.has(base.pathname.slice(1) + tail)) return { url: base.href + tail, shortCircuit: true };
      throw new Refusal('PRODUCT_FILE_MISSING', `${base.pathname.slice(1)} is not in the pinned commit`);
    },
    load(url, context, next) {
      if (!url.startsWith(SCHEME)) return next(url, context);
      const at = new URL(url), path = at.pathname.slice(1), text = sources.get(at.host)!.read(path);
      if (path.endsWith('.json')) return { format: 'json', source: text, shortCircuit: true };
      // The product uses constructor parameter properties, which stripping alone cannot erase.
      return { format: 'module', source: path.endsWith('.ts') ? stripTypeScriptTypes(text, { mode: 'transform' }) : text, shortCircuit: true };
    },
  });
}

/** `modules` is a directory whose node_modules was installed from the pinned lockfile. */
export function productSource(repository: string, modules?: string, sha: string = PRODUCT_SHA): ProductSource {
  requireCommit(repository, sha);
  const dir = realpathSync(repository);
  const listed = git(dir, ['ls-tree', '-r', '-z', '--name-only', sha]);
  if (listed.status !== 0) throw new Refusal('GIT_FAILED', 'the pinned tree could not be listed');
  const files = new Set(listed.stdout.toString('utf8').split('\0').filter(Boolean));
  const read = (path: string): string => {
    if (!files.has(path)) throw new Refusal('PRODUCT_FILE_MISSING', `${path} is not in the pinned commit`);
    const r = git(dir, ['cat-file', 'blob', `${sha}:${path}`]);
    if (r.status !== 0) throw new Refusal('GIT_FAILED', `${path} could not be read`);
    return r.stdout.toString('utf8');
  };
  let lock: Record<string, any> | undefined, installed: Record<string, any> | undefined;
  const checked = new Set<string>();
  const packages = (specifier: string): string => {
    const name = specifier.split('/').slice(0, specifier.startsWith('@') ? 2 : 1).join('/'), key = `node_modules/${name}`;
    if (!modules) throw new Refusal('PRODUCT_MODULES_MISSING', `${name} is needed and no installed packages were given`);
    const root = resolve(modules);
    if (!checked.has(name)) {
      try {
        lock ??= JSON.parse(read('package-lock.json')).packages;
        installed ??= JSON.parse(readFileSync(join(root, 'node_modules/.package-lock.json'), 'utf8')).packages;
        const want = lock?.[key], got = installed?.[key], real = JSON.parse(readFileSync(join(root, key, 'package.json'), 'utf8')).version;
        if (!want?.integrity || want.integrity !== got?.integrity || want.version !== real) throw new Error('differs');
      } catch (error) {
        if (error instanceof Refusal) throw error;
        throw new Refusal('PRODUCT_MODULES_MISMATCH', `${name} is not installed as the pinned lockfile records it`);
      }
      checked.add(name);
    }
    return pathToFileURL(join(root, 'package.json')).href;
  };
  hook();
  // One host per repository, commit and install, so two sources never share a module instance.
  const host = `s${sources.size}`;
  sources.set(host, { read, has: (p) => files.has(p), packages });
  return { sha, text: read, load: (path) => import(`${SCHEME}//${host}/${path}`) as Promise<Record<string, any>> };
}

/** The product named by the environment, or the reason there is none. */
export function productFromEnvironment(env: NodeJS.ProcessEnv = process.env): ProductSource | { readonly unavailable: string } {
  const path = env['SCENO_PRODUCT_PATH'];
  if (!path) return { unavailable: 'SCENO_PRODUCT_PATH is not set' };
  try {
    return productSource(path, env['SCENO_PRODUCT_MODULES'] || undefined);
  } catch (error) {
    if (error instanceof Refusal) return { unavailable: error.message };
    throw error;
  }
}
