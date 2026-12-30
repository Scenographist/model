// Loads the product's own client of the model service (its #1170) from Git, for the tests that call the service with it.
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { productModules, type ProductModules } from '../../src/product/index.ts';
import { product } from '../product/support.ts';

export const CLIENT = 'worker/services/modelService.ts';
// The client loads the error log of the worker, and that cleans its text with a module that also belongs to a
// program which writes files. It may load, with a file system that refuses every call.
const PACKAGES = ['zod', 'hono', 'fflate', 'hono/cookie', 'uuid', 'node:crypto', 'node:path', 'node:zlib'];
const CLOSED = ['chmodSync', 'closeSync', 'constants', 'existsSync', 'fchmodSync', 'fstatSync', 'fsyncSync', 'linkSync', 'lstatSync', 'mkdirSync', 'openSync', 'readFileSync', 'readSync', 'readdirSync', 'realpathSync', 'renameSync', 'rmSync', 'statSync', 'unlinkSync', 'writeFileSync', 'writeSync'];
const STAND_INS = { 'cloudflare:workers': 'export class DurableObject {}', 'node:fs': CLOSED.map((f) => `export const ${f} = () => { throw new Error('the client used ${f}'); };`).join('\n') };
const root = process.env['SCENO_PRODUCT_MODULES'] ?? '';
export const installed = root !== '' && existsSync(join(root, 'node_modules/hono/package.json'));
export const NOT_INSTALLED = 'set SCENO_PRODUCT_MODULES to an install of the product with hono';
let hooked = false;
export function clientModules(): ProductModules {
  if (!hooked) registerHooks({ resolve: (s, c, next) => next(s, PACKAGES.includes(s) && s !== 'zod' && !s.startsWith('node:') ? { ...c, parentURL: pathToFileURL(join(root, 'x.mjs')).href } : c) });
  hooked = true;
  return productModules(product(), PACKAGES, undefined, STAND_INS);
}
