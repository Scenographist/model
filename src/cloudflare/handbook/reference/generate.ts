// Writes the handbook and its index, or with --check says what is out of date.
//   node --disable-warning=ExperimentalWarning src/cloudflare/handbook/reference/generate.ts [--seeds] [--check] [--out <folder>]
// It covers every fragment in the checkout. With --seeds, the stand-ins only.
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { compileCatalog, fragmentFiles, loadFragments, loadReviewed } from '../../architecture/catalog/index.ts';
import { SEEDS } from '../../architecture/catalog/load.ts';
import { loadFamilies } from './families.ts';
import { drift, handbookFiles, type HandbookIndex } from './handbook.ts';

export const HANDBOOK_DIR = fileURLToPath(new URL('../../../../contracts/cloudflare/handbook/reference/', import.meta.url));

export async function currentFiles(seedsOnly = false): Promise<Readonly<Record<string, string>>> {
  const which = { seedsOnly }, only = seedsOnly || fragmentFiles().every((f) => f.startsWith(SEEDS));
  return handbookFiles(compileCatalog(await loadFragments(which), { reviewed: loadReviewed(which) }), loadFamilies(), only ? 'seeds' : 'all');
}
/** Names of files that differ, and what differs in the index. */
export function outOfDate(files: Readonly<Record<string, string>>, dir = HANDBOOK_DIR): string[] {
  const read = (f: string): string | null => (existsSync(join(dir, f)) ? readFileSync(join(dir, f), 'utf8') : null);
  const wrong = Object.keys(files).filter((f) => read(f) !== files[f]);
  const old = wrong.includes('index.v1.json') ? read('index.v1.json') : null;
  let why: readonly string[] = [];
  try { if (old !== null) why = drift(JSON.parse(old) as HandbookIndex, JSON.parse(files['index.v1.json']!) as HandbookIndex); } catch { why = ['the old index cannot be read']; }
  return [...wrong, ...why];
}

async function main(args: readonly string[]): Promise<void> {
  // Strict: a misspelt --check must not write.
  const { seeds, check, out } = parseArgs({ args: [...args], options: { seeds: { type: 'boolean' }, check: { type: 'boolean' }, out: { type: 'string' } } }).values;
  if (out === '') throw new Error('name a folder after --out');
  const dir = out === undefined ? HANDBOOK_DIR : resolve(out);
  const files = await currentFiles(seeds === true);
  const stale = outOfDate(files, dir);
  if (check) {
    if (stale.length) { console.error(`Out of date:\n${stale.map((s) => `  ${s}`).join('\n')}\nRun this without --check and review the difference.`); process.exitCode = 1; }
    return;
  }
  mkdirSync(dir, { recursive: true });
  for (const [f, content] of Object.entries(files)) writeFileSync(join(dir, f), content);
}
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) await main(process.argv.slice(2));
