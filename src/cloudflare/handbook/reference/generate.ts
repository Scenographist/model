// Writes the handbook and its index, or with --check says what is out of date.
//   node --disable-warning=ExperimentalWarning src/cloudflare/handbook/reference/generate.ts [--seeds] [--check] [--out <folder>]
// It covers every fragment in the checkout. With --seeds, the stand-ins only.
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { compileCatalog, fragmentFiles, loadFragments, loadReviewed } from '../../architecture/catalog/index.ts';
import { SEEDS } from '../../architecture/catalog/load.ts';
import { allOperations } from '../../changes/planner/index.ts';
import { loadFamilies } from './families.ts';
import { drift, handbookFiles, type HandbookIndex, INDEX_SCHEMA } from './handbook.ts';
import { SHARD_FILE, readShards } from './shards.ts';

export const HANDBOOK_DIR = fileURLToPath(new URL('../../../../contracts/cloudflare/handbook/reference/', import.meta.url));

export async function currentFiles(seedsOnly = false): Promise<Readonly<Record<string, string>>> {
  const which = { seedsOnly }, only = seedsOnly || fragmentFiles().every((f) => f.startsWith(SEEDS));
  return handbookFiles(compileCatalog(await loadFragments(which), { reviewed: loadReviewed(which) }), loadFamilies(), only ? 'seeds' : 'all', { proposed: only ? [] : allOperations().map(({ id, method, path, permission }) => ({ operation: id, method, path, permission })) });
}
/** Files with a name of the generator that this catalogue does not make any more. */
export function leftOver(files: Readonly<Record<string, string>>, dir = HANDBOOK_DIR): string[] {
  const own = join(dir, 'operations');
  return existsSync(own) ? readdirSync(own).map((f) => `operations/${f}`).filter((f) => SHARD_FILE.test(f) && !Object.hasOwn(files, f)).sort() : [];
}
/** Names of files that differ, and what differs in the index. */
export function outOfDate(files: Readonly<Record<string, string>>, dir = HANDBOOK_DIR): string[] {
  const read = (f: string): string | null => (existsSync(join(dir, f)) ? readFileSync(join(dir, f), 'utf8') : null);
  const wrong = Object.keys(files).filter((f) => read(f) !== files[f]);
  let why: readonly string[] = [];
  if (wrong.length && read('manifest.v1.json') !== null) {
    let old: HandbookIndex | null = null;
    try { old = readShards(read, INDEX_SCHEMA); } catch { why = ['the old index cannot be read']; }
    if (old) why = drift(old, readShards((f) => files[f] ?? null, INDEX_SCHEMA));
  }
  return [...wrong, ...leftOver(files, dir).map((f) => `${f}: not made any more`), ...why];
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
  for (const [f, content] of Object.entries(files)) { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), content); }
  // Only in our own folder. Elsewhere such a file may be somebody's own, and `--check` names it.
  if (dir === resolve(HANDBOOK_DIR)) for (const f of leftOver(files, dir)) unlinkSync(join(dir, f));
}
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) await main(process.argv.slice(2));
