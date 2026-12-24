// Finds fragments by file name, so that no session has to edit a shared list.
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Refusal } from '../../../core/refusal.ts';
import type { Fragment } from './spec.ts';

const CLOUDFLARE = fileURLToPath(new URL('../../', import.meta.url));

/** Paths under src/cloudflare: `<area>/<name>/fragment.ts`, and the stand-ins here. */
export const fragmentFiles = (root = CLOUDFLARE): string[] =>
  (readdirSync(root, { recursive: true }) as string[]).map((f) => f.replaceAll('\\', '/')).filter((f) => /^[a-z0-9-]+\/[a-z0-9-]+\/(fragment|fragments\/[a-z0-9-]+)\.ts$/.test(f)).sort();

export async function loadFragments(root = CLOUDFLARE): Promise<Fragment[]> {
  const out: Fragment[] = [];
  for (const file of fragmentFiles(root)) {
    const { default: fragment } = (await import(pathToFileURL(join(root, file)).href)) as { default?: Fragment };
    if (!fragment) throw new Refusal('INVALID_CATALOG', `${file} has no default export`);
    out.push(fragment);
  }
  return out;
}
