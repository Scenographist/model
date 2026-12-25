// Finds fragments and review records by file name, so that no session has to
// edit a shared list.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Refusal } from '../../../core/refusal.ts';
import type { Reviewed } from './diff.ts';
import type { Fragment } from './spec.ts';

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
export const SEEDS = 'architecture/catalog/fragments/';

/** Paths under src/cloudflare: `<area>/<name>/fragment.ts`, and the stand-ins here. */
export const fragmentFiles = (root = ROOT): string[] =>
  (readdirSync(join(root, 'src/cloudflare'), { recursive: true }) as string[]).map((f) => f.replaceAll('\\', '/')).filter((f) => /^[a-z0-9-]+\/[a-z0-9-]+\/fragment\.ts$/.test(f) || (f.startsWith(SEEDS) && /\/[a-z0-9-]+\.ts$/.test(f))).sort();

export async function loadFragments({ root = ROOT, seedsOnly = false }: { root?: string; seedsOnly?: boolean } = {}): Promise<Fragment[]> {
  const out: Fragment[] = [];
  for (const file of fragmentFiles(root).filter((f) => !seedsOnly || f.startsWith(SEEDS))) {
    const { default: fragment } = (await import(pathToFileURL(join(root, 'src/cloudflare', file)).href)) as { default?: Fragment };
    if (!fragment) throw new Refusal('INVALID_CATALOG', `${file} has no default export`);
    out.push(fragment);
  }
  return out;
}

/** The review records next to the contracts of each owner: `contracts/cloudflare/<area>/<name>/reviewed.v1.json`. */
export function loadReviewed({ root = ROOT, seedsOnly = false }: { root?: string; seedsOnly?: boolean } = {}): Reviewed[] {
  // By the records themselves, so that a fragment that disappeared is still missed.
  const top = join(root, 'contracts/cloudflare');
  const files = (existsSync(top) ? (readdirSync(top, { recursive: true }) as string[]) : []).map((f) => f.replaceAll('\\', '/')).filter((f) => /^[a-z0-9-]+\/[a-z0-9-]+\/reviewed\.v1\.json$/.test(f) && (!seedsOnly || SEEDS.startsWith(f.slice(0, f.lastIndexOf('/') + 1)))).sort();
  const records = files.flatMap((f) => JSON.parse(readFileSync(join(top, f), 'utf8')) as Reviewed[]);
  // A pull request somewhere else is no review of what lies here.
  if (!Array.isArray(records) || records.some((r) => !/^https:\/\/github\.com\/scenographist\/model\/pull\/[0-9]+$/i.test(r?.reviewedIn))) throw new Refusal('INVALID_CATALOG', 'a review record names no pull request of this repository');
  return records;
}
