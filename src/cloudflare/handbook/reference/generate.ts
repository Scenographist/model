// Writes the handbook and its index, or with --check says what is out of date.
//   node --disable-warning=ExperimentalWarning src/cloudflare/handbook/reference/generate.ts [--all] [--check] [--out <folder>]
// Without --all it covers the stand-ins only, so that a new fragment of another
// session does not make the committed files stale.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileCatalog, loadFragments, loadReviewed } from '../../architecture/catalog/index.ts';
import { loadFamilies } from './families.ts';
import { drift, handbookFiles, type HandbookIndex } from './handbook.ts';

export const HANDBOOK_DIR = fileURLToPath(new URL('../../../../contracts/cloudflare/handbook/reference/', import.meta.url));

export async function currentFiles(all: boolean): Promise<Readonly<Record<string, string>>> {
  const which = { seedsOnly: !all };
  return handbookFiles(compileCatalog(await loadFragments(which), { reviewed: loadReviewed(which) }), loadFamilies(), all ? 'all' : 'seeds');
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
  const at = args.indexOf('--out');
  const dir = at < 0 ? HANDBOOK_DIR : resolve(args[at + 1] ?? '');
  if (at >= 0 && !args[at + 1]) throw new Error('name a folder after --out');
  const files = await currentFiles(args.includes('--all'));
  const stale = outOfDate(files, dir);
  if (args.includes('--check')) {
    if (stale.length) { console.error(`Out of date:\n${stale.map((s) => `  ${s}`).join('\n')}\nRun this without --check and review the difference.`); process.exitCode = 1; }
    return;
  }
  mkdirSync(dir, { recursive: true });
  for (const [f, content] of Object.entries(files)) writeFileSync(join(dir, f), content);
}
if (process.argv[1] === fileURLToPath(import.meta.url)) await main(process.argv.slice(2));
