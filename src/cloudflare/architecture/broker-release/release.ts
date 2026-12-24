// What a package is: exact pins, the digest of every file, and what it fits.
// This describes and checks a release. It does not publish one.
import { digestJson, sha256 } from '../../../core/digest.ts';
import { isPlainObject, type Schema, validate } from '../../../core/json-schema.ts';
import { Refusal } from '../../../core/refusal.ts';
import { type Catalog, isCatalog } from '../catalog/catalog.ts';
import { DIGEST, int, list, object, oneOf, text } from '../catalog/primitives.ts';
import { operationId } from '../catalog/spec.ts';

export const RELEASE_SCHEMA = 'sceno.model.cloudflare.broker-release/v1';
export interface Pin { readonly name: string; readonly version: string; readonly integrity: string; readonly license: string; readonly source: string }
export interface ReleaseMeta {
  readonly version: string;
  /** The contract of BrokerPort that it offers. */
  readonly contract: string;
  readonly profileSchemas: readonly number[];
  /** Versions of the stored audit, ledger and queue records. */
  readonly state: { readonly reads: readonly number[]; readonly writes: number };
  readonly node: string;
  readonly pins: readonly Pin[];
  /** The commit it was built from. */
  readonly commit: string;
  readonly catalogDigest: string;
  readonly operations: readonly string[];
  readonly host: 'none' | 'separate-package' | 'product-repository';
}
export interface ReleaseManifest extends ReleaseMeta { readonly schema: typeof RELEASE_SCHEMA; readonly files: readonly { readonly path: string; readonly sha256: string }[] }
export interface VerifiedRelease { readonly manifest: ReleaseManifest; readonly digest: string }

const VERSION = '(0|[1-9][0-9]{0,3})\\.(0|[1-9][0-9]{0,3})\\.(0|[1-9][0-9]{0,3})';
const PATH = '[A-Za-z0-9_-]+(\\.[A-Za-z0-9_-]+)*';
export const PIN: Schema = object({ name: oneOf('cloudflare'), version: text(`^${VERSION}$`, 20), integrity: text('^sha512-[A-Za-z0-9+/]{86}==$', 95), license: text('^[A-Za-z0-9.-]+$', 30), source: text('^https://registry\\.npmjs\\.org/[a-z0-9/._-]+\\.tgz$', 200) });
const MANIFEST: Schema = object({
  schema: { const: RELEASE_SCHEMA }, version: text(`^${VERSION}$`, 20), contract: text('^[0-9]{1,4}\\.[0-9]{1,4}$', 9), profileSchemas: list(int(1, 1000), 10, { minItems: 1, uniqueItems: true }),
  state: object({ reads: list(int(1, 1000), 10, { minItems: 1, uniqueItems: true }), writes: int(1, 1000) }), node: text('^>=22\\.[0-9]+\\.[0-9]+ <23$', 30), pins: list(PIN, 5), commit: text('^[0-9a-f]{40}$', 40), catalogDigest: DIGEST,
  operations: list(text('^[a-z][a-zA-Z0-9]*\\.[a-z][a-zA-Z0-9]*/[a-z][a-z0-9-]*$', 100), 500, { uniqueItems: true }), host: oneOf('none', 'separate-package', 'product-repository'),
  files: list(object({ path: text(`^${PATH}(/${PATH})*$`, 200), sha256: DIGEST }), 2000, { minItems: 1 }),
});

function checked(given: unknown): ReleaseManifest {
  const { valid, errors } = validate(MANIFEST, given);
  if (!valid || !isPlainObject(given)) throw new Refusal('INVALID_RELEASE', errors.slice(0, 10).map((e) => `${e.path || '/'} ${e.keyword}`));
  const m = structuredClone(given) as unknown as ReleaseManifest;
  const paths = m.files.map((f) => f.path), low = paths.map((p) => p.toLowerCase());
  if (new Set(low).size !== low.length || new Set(m.pins.map((p) => p.name)).size !== m.pins.length) throw new Refusal('INVALID_RELEASE', 'a file or a package is listed twice');
  if (!m.state.reads.includes(m.state.writes)) throw new Refusal('INVALID_RELEASE', 'a release must be able to read what it writes');
  return m;
}
const freeze = <T>(v: T): T => { if (typeof v === 'object' && v !== null) { Object.values(v).forEach(freeze); Object.freeze(v); } return v; };

/** Describes a set of files. The same input always gives the same digest. */
export function describeRelease(files: Readonly<Record<string, string>>, meta: ReleaseMeta): VerifiedRelease {
  const manifest = freeze(checked({ schema: RELEASE_SCHEMA, ...meta, operations: [...meta.operations].sort(), pins: [...meta.pins].sort((a, b) => (a.name < b.name ? -1 : 1)), files: Object.keys(files).sort().map((path) => ({ path, sha256: sha256(files[path]!) })) }));
  return { manifest, digest: digestJson(manifest) };
}

const verified = new WeakSet<object>();
export const isVerified = (r: unknown): r is VerifiedRelease => typeof r === 'object' && r !== null && verified.has(r);

/**
 * Checks what was received against a digest that came another way, for example
 * from the reviewed pull request. A digest that lies next to the files proves nothing.
 */
export function verifyRelease(given: unknown, files: Readonly<Record<string, string>>, published: string | null | undefined): VerifiedRelease {
  if (typeof published !== 'string' || !/^[0-9a-f]{64}$/.test(published)) throw new Refusal('NO_INTEGRITY_PROOF', 'there is no published digest to compare with');
  const manifest = freeze(checked(given));
  if (digestJson(manifest) !== published) throw new Refusal('INTEGRITY', 'the manifest is not the published one');
  const wrong = [...manifest.files.filter((f) => !Object.hasOwn(files, f.path) || sha256(files[f.path]!) !== f.sha256).map((f) => `${f.path} is missing or different`), ...Object.keys(files).filter((p) => !manifest.files.some((f) => f.path === p)).map(() => 'a file is not in the manifest')];
  if (wrong.length) throw new Refusal('INTEGRITY', wrong.slice(0, 10));
  const release = Object.freeze({ manifest, digest: published });
  verified.add(release);
  return release;
}

/** The digest covers the operations as well. The list is compared too, because people read the list. */
export const isCatalogOf = (m: ReleaseManifest, catalog: Catalog): boolean => isCatalog(catalog) && catalog.digest === m.catalogDigest && digestJson(catalog.operations.map(operationId).sort()) === digestJson([...m.operations].sort());

/** Every file that an entry point needs. `importsOf` gives the module names in a text. */
export function buildGraph(entry: string, read: (path: string) => string, importsOf: (text: string) => readonly string[]): { readonly files: readonly string[]; readonly modules: readonly string[] } {
  const files = new Set<string>(), modules = new Set<string>(), todo = [entry];
  for (let path = todo.pop(); path !== undefined; path = todo.pop()) {
    if (files.has(path)) continue;
    if (!/^src\/(core|cloudflare)\//.test(path)) throw new Refusal('BUILD_GRAPH', 'the package would contain a file from outside src/core and src/cloudflare');
    files.add(path);
    for (const name of importsOf(read(path))) {
      if (!name.startsWith('.')) { modules.add(name); continue; }
      const parts = path.split('/').slice(0, -1);
      for (const p of name.split('/')) if (p === '..') parts.pop(); else if (p !== '.') parts.push(p);
      todo.push(parts.join('/'));
    }
  }
  return { files: [...files].sort(), modules: [...modules].sort() };
}
