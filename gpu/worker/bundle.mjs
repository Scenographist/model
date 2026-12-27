// Packs the worker as one tar file that is named by its digest, with the product's own bundle code.
//   cd <product> && node --import tsx <model>/gpu/worker/bundle.mjs <sceno-job> <cpu|gpu> <revision> <bundle.tar>
// The files go into the product's worker bundle (native/cloud/bundle-pack.ts). This one is not an agent by itself.
import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const product = name => import(pathToFileURL(path.resolve(name)).href);

/**
 * Every crate that the source builds the program from: version and licence as the crate states them, digest as the lock
 * file does. The program itself cannot prove this list.
 */
export function crates(kind) {
  const manifest = path.join(import.meta.dirname, '../../native/crates/sceno-job/Cargo.toml');
  const args = ['--locked', '--manifest-path', manifest, ...(kind === 'gpu' ? ['--features', 'gpu'] : [])];
  const cargo = a => execFileSync('cargo', [...a, ...args], { encoding: 'utf8', maxBuffer: 1 << 28 });
  const about = new Map(JSON.parse(cargo(['metadata', '--format-version', '1', '--filter-platform', 'x86_64-unknown-linux-gnu'])).packages.map(p => [`${p.name} v${p.version}`, p]));
  const names = cargo(['tree', '--edges', 'normal', '--prefix', 'none', '--target', 'x86_64-unknown-linux-gnu']).split('\n').map(l => l.split(' ').slice(0, 2).join(' '));
  const lock = readFileSync(path.join(path.dirname(manifest), 'Cargo.lock'), 'utf8');
  const digests = new Map([...lock.matchAll(/^name = "(.+)"\nversion = "(.+)"\nsource = .+\nchecksum = "([0-9a-f]{64})"$/gm)].map(([, name, version, sum]) => [`${name} v${version}`, sum]));
  return [...new Set(names.filter(Boolean))].sort().map(name => { const p = about.get(name); return { name: p.name, version: p.version, licence: p.license ?? (p.source ? null : 'this repository'), source: p.source ?? 'this repository', sha256: digests.get(name) ?? null }; });
}

export async function workerFiles(program, kind) {
  // The list of crates is worked out from the source, so the program has to be of the same kind.
  const built = execFileSync(path.resolve(program), ['kind'], { encoding: 'utf8' }).trim();
  if (built !== kind) throw new Error(`${program} was built as ${built}, not ${kind}`);
  const here = name => readFile(path.join(import.meta.dirname, name));
  return new Map([
    ['native/worker/crates.json', { bytes: Buffer.from(`${JSON.stringify(crates(kind), null, 1)}\n`) }],
    ['native/worker/recipe.mjs', { bytes: await here('recipe.mjs') }],
    ['native/worker/recipes.mjs', { bytes: await here('recipes.mjs') }],
    ['native/worker/sceno-job', { bytes: await readFile(program), executable: true }],
  ]);
}

export async function pack(files, revision) {
  const [{ BUNDLE_SCHEMA, buildBundle }, { sha256 }] = await Promise.all([product('native/cloud/bundle.ts'), product('native/cloud/canonical.ts')]);
  const mirror = new Map([...files.values()].map(f => [sha256(f.bytes), f.bytes]));
  const manifest = {
    schema: BUNDLE_SCHEMA, revision, uncontrolled: { bootImage: 'unknown', driver: 'unknown' },
    files: [...files].map(([name, f]) => ({ path: name, bytes: f.bytes.length, sha256: sha256(f.bytes), executable: f.executable ?? false })).sort((a, b) => (a.path < b.path ? -1 : 1)),
  };
  return { ...await buildBundle(manifest, async digest => mirror.get(digest) ?? null), manifest };
}

if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) {
  const [program, kind, revision, out] = process.argv.slice(2);
  if (!out || !['cpu', 'gpu'].includes(kind)) { console.error('usage: bundle.mjs <sceno-job> <cpu|gpu> <revision> <bundle.tar>'); process.exit(2); }
  const { tar, sha256, bytes, manifest } = await pack(await workerFiles(program, kind), revision);
  await writeFile(out, tar);
  console.log(JSON.stringify({ sha256, bytes, files: manifest.files }));
}
