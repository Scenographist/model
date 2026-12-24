// Writes the generated files of the stand-in operations, or with --check says
// whether they are current. Other sessions' fragments are not in them, so that
// adding one changes no file here.
//   node --disable-warning=ExperimentalWarning src/cloudflare/architecture/catalog/generate.ts [--check]
//   ... generate.ts --records <area>/<name> <pull request URL>   prints the review records for one owner
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { catalogFiles, compileCatalog, type Fragment, loadFragments, loadReviewed, reviewedAs } from './index.ts';

export const CATALOG_DIR = fileURLToPath(new URL('../../../../contracts/cloudflare/architecture/catalog/', import.meta.url));

/** Generated files that are missing, different or no longer wanted. */
export function staleFiles(files: Readonly<Record<string, string>>, dir = CATALOG_DIR): string[] {
  const wrong = Object.entries(files).filter(([f, text]) => !existsSync(join(dir, f)) || readFileSync(join(dir, f), 'utf8') !== text).map(([f]) => f);
  const tools = join(dir, 'tools');
  return [...wrong, ...(existsSync(tools) ? readdirSync(tools) : []).map((f) => `tools/${f}`).filter((f) => !Object.hasOwn(files, f))].sort();
}

/** Records of the normalised operations, for the file `reviewed.v1.json` of their owner. */
export const recordsOf = (all: readonly Fragment[], own: readonly Fragment[], pullRequest: string) => {
  const ids = new Set(own.flatMap((f) => f.operations.map((o) => `${o.tool}/${o.variant}`)));
  return compileCatalog(all, { ungated: true }).operations.filter((o) => ids.has(`${o.tool}/${o.variant}`)).map((o) => reviewedAs(o, pullRequest));
};

async function main(args: readonly string[]): Promise<void> {
  if (args[0] === '--records') {
    const [, owner = '', url = ''] = args;
    if (!/^[a-z0-9-]+\/[a-z0-9-]+$/.test(owner)) throw new Error('name the owner as <area>/<name>');
    const seeds = await loadFragments({ seedsOnly: true });
    const own = owner === 'architecture/catalog' ? seeds : [((await import(pathToFileURL(join(CATALOG_DIR, '../../../../src/cloudflare', owner, 'fragment.ts')).href)) as { default: Fragment }).default];
    console.log(JSON.stringify(recordsOf(owner === 'architecture/catalog' ? seeds : await loadFragments(), own, url), null, 2));
    return;
  }
  const files = catalogFiles(compileCatalog(await loadFragments({ seedsOnly: true }), { reviewed: loadReviewed({ seedsOnly: true }) }));
  const stale = staleFiles(files);
  if (args.includes('--check')) {
    if (stale.length) { console.error(`Out of date: ${stale.join(', ')}. Run this without --check and review the difference.`); process.exitCode = 1; }
    return;
  }
  mkdirSync(join(CATALOG_DIR, 'tools'), { recursive: true });
  for (const f of stale) if (Object.hasOwn(files, f)) writeFileSync(join(CATALOG_DIR, f), files[f]!); else rmSync(join(CATALOG_DIR, f));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main(process.argv.slice(2));
