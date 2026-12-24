// Writes the generated catalogue, or with --check says whether it is current.
//   node --disable-warning=ExperimentalWarning src/cloudflare/architecture/catalog/generate.ts [--check]
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { catalogFiles, compileCatalog, loadFragments } from './index.ts';

export const CATALOG_DIR = fileURLToPath(new URL('../../../../contracts/cloudflare/architecture/catalog/', import.meta.url));

/** Generated files that are missing, different or no longer wanted. */
export function staleFiles(files: Readonly<Record<string, string>>, dir = CATALOG_DIR): string[] {
  const wrong = Object.entries(files).filter(([f, text]) => !existsSync(join(dir, f)) || readFileSync(join(dir, f), 'utf8') !== text).map(([f]) => f);
  const tools = join(dir, 'tools');
  return [...wrong, ...(existsSync(tools) ? readdirSync(tools) : []).map((f) => `tools/${f}`).filter((f) => !Object.hasOwn(files, f))].sort();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const files = catalogFiles(compileCatalog(await loadFragments()));
  const stale = staleFiles(files);
  if (process.argv.includes('--check')) {
    if (stale.length) { console.error(`Out of date: ${stale.join(', ')}. Run this without --check and review the difference.`); process.exitCode = 1; }
  } else {
    mkdirSync(join(CATALOG_DIR, 'tools'), { recursive: true });
    for (const f of stale) if (Object.hasOwn(files, f)) writeFileSync(join(CATALOG_DIR, f), files[f]!); else rmSync(join(CATALOG_DIR, f));
  }
}
