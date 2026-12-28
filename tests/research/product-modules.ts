import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { TestContext } from 'node:test';
import { pathToFileURL } from 'node:url';
import { git, requireCommit } from '../../src/product/git.ts';
import { PRODUCT_SHA } from '../../src/product/pin.ts';

/** The product's own modules, taken from its Git objects at the pinned commit. Never from its working tree. */
export async function productModules(t: TestContext): Promise<((name: string) => Promise<Record<string, any>>) | null> {
  const repo = process.env['SCENO_PRODUCT_PATH'];
  if (!repo) return null;
  requireCommit(repo, PRODUCT_SHA);
  const root = mkdtempSync(join(tmpdir(), 'sceno-product-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const names = git(repo, ['ls-tree', '-r', '--name-only', PRODUCT_SHA, 'scripts/intelligence', 'schemas/intelligence', 'docs/intelligence/authority-matrix.json']).stdout.toString().trim().split('\n');
  for (const name of names.filter((n) => /^scripts\/intelligence\/([a-z0-9-]+\/)*[a-z0-9-]+\.mjs$|\.json$/.test(n) && !n.includes('.test.'))) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), git(repo, ['show', `${PRODUCT_SHA}:${name}`]).stdout);
  }
  return (name) => import(pathToFileURL(join(root, 'scripts/intelligence', `${name}.mjs`)).href);
}
