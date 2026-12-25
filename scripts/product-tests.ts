/**
 * Runs the whole test suite against a real checkout of the pinned product, so
 * that no test is skipped for want of one.
 *
 *   node bin/run.mjs scripts/product-tests.ts <clone or address of the product> [test files]
 *
 * It makes its own checkout in .scratch/ and changes nothing in the clone. It
 * needs Bubblewrap, and stops when that is missing: the sandbox tests must run
 * in a sandbox or not at all. SCENO_PLAYWRIGHT is optional.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PRODUCT_SHA } from '../src/product/pin.ts';

/** Skipped although everything is there, and why that is right. */
export const EXPECTED: readonly { readonly test: string; readonly unless: string | null; readonly why: string }[] = [
  { test: 'refuses on this host when its sandbox is missing', unless: null, why: 'It checks a host without Bubblewrap. It runs in the normal CI.' },
  { test: 'a software-rasterized viewport repeats, reports itself as software, and survives a real context loss', unless: 'SCENO_PLAYWRIGHT', why: 'It needs a browser.' },
];

/** The skipped tests in the output of the spec reporter, by name and reason. */
export const skippedIn = (output: string): { test: string; reason: string }[] =>
  [...output.matchAll(/^\s*﹣ (.*?) \([\d.]+ms\)(?: # (.*))?$/gm)].map((m) => ({ test: m[1]!, reason: m[2] ?? '' }));
export const unexpected = (skipped: readonly { test: string }[], env: NodeJS.ProcessEnv): string[] =>
  skipped.map((s) => s.test).filter((t) => !EXPECTED.some((e) => e.test === t && !(e.unless && env[e.unless])));

const root = fileURLToPath(new URL('../', import.meta.url));
function must(cwd: string, command: string, ...args: string[]): string {
  const r = spawnSync(command, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
  if (r.status !== 0) throw new Error(`${command} ${args[0]} failed`);
  return r.stdout.trim();
}

function checkout(from: string): string {
  const dir = join(root, '.scratch', `product-${PRODUCT_SHA.slice(0, 12)}`);
  if (!existsSync(join(dir, '.git'))) {
    mkdirSync(join(root, '.scratch'), { recursive: true });
    must(root, 'git', 'clone', '--quiet', '--no-checkout', from, dir);
    must(dir, 'git', 'checkout', '--quiet', '--detach', PRODUCT_SHA);
  }
  if (must(dir, 'git', 'rev-parse', 'HEAD') !== PRODUCT_SHA || must(dir, 'git', 'status', '--porcelain')) throw new Error(`${dir} is not a clean checkout of the pin; remove it and run again`);
  // Its lifecycle scripts never run. The tests compare each package they load with the pinned lockfile.
  if (!existsSync(join(dir, 'node_modules/.package-lock.json'))) must(dir, 'npm', 'ci', '--ignore-scripts', '--no-audit', '--no-fund');
  return dir;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [from, ...files] = process.argv.slice(2);
  if (!from) throw new Error('usage: product-tests.ts <clone or address of the product> [test files]');
  const box = spawnSync('bwrap', ['--unshare-all', '--ro-bind', '/', '/', 'true'], { encoding: 'utf8' });
  if (box.status !== 0) throw new Error(`Bubblewrap does not work here (${box.error ? 'not installed' : box.stderr.trim()}). See docs/product-tests.md`);
  const dir = checkout(existsSync(from) ? fileURLToPath(new URL(from.endsWith('/') ? from : `${from}/`, `file://${process.cwd()}/`)) : from);
  const env = { ...process.env, SCENO_PRODUCT_PATH: dir, SCENO_PRODUCT_MODULES: dir, CLOUDFLARE_ALL_BRANCHES: '1' };
  const run = spawn(process.execPath, [join(root, 'bin/run-tests.mjs'), ...files], { cwd: root, env, stdio: ['ignore', 'pipe', 'inherit'] });
  let output = '';
  run.stdout.on('data', (d: Buffer) => { process.stdout.write(d); output += d.toString('utf8'); });
  run.on('close', (code) => {
    const extra = unexpected(skippedIn(output), env);
    for (const t of extra) console.error(`Skipped without a listed reason: ${t}`);
    process.exitCode = code !== 0 ? 1 : extra.length ? 1 : 0;
  });
}
