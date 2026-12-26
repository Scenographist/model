// A private copy of the product at the pin, made from its Git objects. The
// working tree of the checkout is never read, only its installed node_modules.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { git, requireCommit } from '../../src/product/git.ts';
import { PRODUCT_SHA } from '../../src/product/pin.ts';

const checkout = process.env['SCENO_PRODUCT_PATH'];

/** Why a product comparison cannot run here, or false when it can. A skipped comparison is not a pass. */
export const productSkip = (dependencies = false): string | false => (!checkout ? 'SCENO_PRODUCT_PATH is not set'
  : dependencies && !existsSync(join(checkout, 'node_modules/tsx')) ? 'the product checkout has no installed dependencies' : false);

export function productTree(): { dir: string; dispose: () => void } {
  if (!checkout) throw new Error('SCENO_PRODUCT_PATH is not set');
  requireCommit(checkout, PRODUCT_SHA); // a wrong checkout fails the test; it does not skip it
  const archive = git(checkout, ['archive', '--format=tar', PRODUCT_SHA], { maxBytes: 1024 * 1024 * 1024 });
  if (archive.status !== 0) throw new Error(`git archive failed: ${archive.stderr}`);
  const dir = mkdtempSync(join(tmpdir(), 'sceno-product-'));
  const dispose = (): void => rmSync(dir, { recursive: true, force: true });
  const tar = spawnSync('tar', ['-x', '-C', dir], { input: archive.stdout });
  if (tar.status !== 0) { dispose(); throw new Error(`tar failed: ${tar.stderr.toString('utf8')}`); }
  const modules = join(checkout, 'node_modules');
  if (existsSync(modules)) symlinkSync(realpathSync(modules), join(dir, 'node_modules'));
  return { dir, dispose };
}
