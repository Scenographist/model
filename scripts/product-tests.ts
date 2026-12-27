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
import { existsSync, globSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PRODUCT_SHA } from '../src/product/pin.ts';

/**
 * The runner stops a file after 60 s. That fits the normal run, in which the
 * product tests are skipped. With the product some files need nearly that long
 * on an idle machine and more on a GitHub runner, so a hang ends here later.
 */
const LIMIT = '--test-timeout=240000';
const root = fileURLToPath(new URL('../', import.meta.url));

/** Skipped although everything is there, and why that is right. */
export const EXPECTED: readonly { readonly test: string; /** A variable, or a file of this repository, that ends the excuse. */ readonly unless: string | null; /** What the test itself has to say, where its name alone is not enough. */ readonly reason?: string; readonly why: string }[] = [
  { test: 'refuses on this host when its sandbox is missing', unless: null, why: 'It checks a host without Bubblewrap. It runs in the normal CI.' },
  { test: 'the golden film scenes fill the frame as worked out by hand, and repeat', unless: 'SCENO_PLAYWRIGHT', why: 'It needs a browser.' },
  { test: 'the renderer draws the hand-worked numbers', unless: 'SCENO_PLAYWRIGHT', why: 'It needs a browser.' },
  { test: 'a software-rasterized viewport repeats, reports itself as software, and survives a real context loss', unless: 'SCENO_PLAYWRIGHT', why: 'It needs a browser.' },
  { test: 'a golden scene drawn wrong in one way at a time', unless: 'SCENO_PLAYWRIGHT', why: 'It needs a browser.' },
  { test: 'the applications give the recorded results again', unless: 'SCENO_RECEIVERS', why: 'It needs the receiving applications. docs/receiver-qualification.md says how to run it.' },
  ...['the program gives the digest, the counts, the verdict and the volume of the reference', 'the program refuses with the codes of the reference and goes on']
    .map((test) => ({ test, unless: 'native/target/release/sceno-native', why: 'It needs the built Rust program. The workflow Native builds it and runs these.' })),
  { test: 'the Rust process gives the counted answers for every known mesh', unless: 'native/target/release/sceno-compute', why: 'It needs the built Rust program. The workflow Native builds it and runs this.' },
  { test: 'the native index over a synthetic repository', unless: 'SCENO_INDEX_BIN', reason: 'blocked: build native/ first (cargo build --release -p sceno-index)', why: 'It needs the index program, which the job builds from native/.' },
  { test: 'the native search over a synthetic corpus', unless: 'SCENO_RETRIEVAL_BIN', reason: 'blocked: build native/ first (cargo build --release -p sceno-retrieval)', why: 'It needs the search program, which the job builds from native/.' },
  ...['the real programs answer through the desk'].map((test) => ({ test, unless: 'native/target/release/sceno-native', reason: 'blocked: build native/ first (cargo build --release)', why: 'It needs the native programs, which the job builds from native/.' })),
  ...['an issue, a native lookup, a verified patch, a person, and a note that names the program', 'a stand-in is shown as one, and nothing is learned from it', 'a result that is old, foreign or withdrawn ends the run, and a missing program does not'].map((test) => ({ test, unless: 'native/target/release/sceno-index', reason: 'blocked: build native/ first (cargo build --release -p sceno-index)', why: 'They need the index program, which the job builds from native/.' })),
  { test: 'the native index over a synthetic repository', unless: 'SCENO_INDEX_BIN', reason: 'blocked: build native/ first (cargo build --release -p sceno-index)', why: 'It needs the index program, and this job builds none yet (#220).' },
  { test: 'the native search over a synthetic corpus', unless: 'SCENO_RETRIEVAL_BIN', reason: 'blocked: build native/ first (cargo build --release -p sceno-retrieval)', why: 'It needs the search program, and this job builds none yet (#220).' },
  ...['the real programs answer through the desk'].map((test) => ({ test, unless: null, reason: 'blocked: build native/ first (cargo build --release)', why: 'It needs the native programs, and this job builds none yet (#220).' })),
  ...['an issue, a native lookup, a verified patch, a person, and a note that names the program', 'a stand-in is shown as one, and nothing is learned from it', 'a result that is old, foreign or withdrawn ends the run, and a missing program does not'].map((test) => ({ test, unless: null, reason: 'blocked: build native/ first (cargo build --release -p sceno-index)', why: 'They need the index program, and this job builds none yet (#220).' })),
  ...['the program gives the digest, the counts, the verdict and the volume of the reference', 'the program refuses with the codes of the reference and goes on']
    .map((test) => ({ test, unless: 'native/target/release/sceno-native', why: 'It needs the built Rust program. The workflow Native builds it and runs these.' })),
  { test: 'the native index over a synthetic repository', unless: 'native/target/release/sceno-index', reason: 'blocked: build native/ first (cargo build --release -p sceno-index)', why: 'It needs the index program, and this job builds none yet (#220).' },
  { test: 'the native index over a synthetic repository', unless: 'native/target/release/sceno-index', reason: 'blocked: build native/ first (cargo build --release -p sceno-index)', why: 'It needs the index program, and this job builds none yet (#220).' },
  { test: 'the native search over a synthetic corpus', unless: 'native/target/release/sceno-retrieval', reason: 'blocked: build native/ first (cargo build --release -p sceno-retrieval)', why: 'It needs the search program, and this job builds none yet (#220).' },
  { test: 'the native index over a synthetic repository', unless: 'native/target/release/sceno-index', reason: 'blocked: build native/ first (cargo build --release -p sceno-index)', why: 'It needs the index program, and this job builds none yet (#220).' },
  { test: 'the native search over a synthetic corpus', unless: 'native/target/release/sceno-retrieval', reason: 'blocked: build native/ first (cargo build --release -p sceno-retrieval)', why: 'It needs the search program, and this job builds none yet (#220).' },
  ...['the real programs answer through the desk'].map((test) => ({ test, unless: 'native/target/release/sceno-native', reason: 'blocked: build native/ first (cargo build --release)', why: 'It needs the native programs, and this job builds none yet (#220).' })),
  ...['an issue, a native lookup, a verified patch, a person, and a note that names the program', 'a stand-in is shown as one, and nothing is learned from it', 'a result that is old, foreign or withdrawn ends the run, and a missing program does not'].map((test) => ({ test, unless: 'native/target/release/sceno-index', reason: 'blocked: build native/ first (cargo build --release -p sceno-index)', why: 'They need the index program, and this job builds none yet (#220).' })),
  ...['the program gives the digest, the counts, the verdict and the volume of the reference', 'the program refuses with the codes of the reference and goes on']
    .map((test) => ({ test, unless: 'native/target/release/sceno-native', why: 'It needs the built Rust program. The workflow Native builds it and runs these.' })),
  ...['mesh.unionVolume', 'mesh.intersectionVolume', 'polygon.offsetArea'].map((test) => ({ test, unless: null, reason: 'the product has no such operation', why: 'The pinned product does not offer it. The exact reference runs it.' })),
  ...['a loop, a lost parent and damaged columns are refused', 'an older revision, changed rights and another project get no answer at all', 'what a camera frames is what the scene query says, for every place and shape of its frame', 'what stands on the line from a camera is listed, and what is hidden from the reader is not', 'cues and their ticks are read from the score', 'distances, gaps, hierarchy, light and frames are those of the scene query', 'every golden scene goes through, and its boxes contain the corners the product gives', 'nothing that is sent out names a hidden thing', 'what a reader may not see is refused or marked, and cannot be told apart from what is not there']
    .map((test) => ({ test, unless: 'native/target/release/sceno-native', reason: 'native/target has no sceno-native; run "cargo build --locked" in native/', why: 'It needs the built Rust program and the product together. No workflow has both yet, so it runs by hand: docs/native/interface.md.' })),
  ...['damaged and impossible requests are refused', 'it passes the check that this repository has for every accelerator', 'moving boxes meet what the exact reference says, in its order', 'overlaps and layers are those of a loop with the reference']
    .map((test) => ({ test, unless: 'native/target/release/sceno-native', reason: 'native/target has no sceno-native; run "cargo build --locked" in native/', why: 'It needs the built Rust program. The workflow Native builds it and runs these.' })),
  ...['a planner in Python finds the same optimum by hand, and orders the layouts', 'a ranking can only order what is permitted', 'every layout that is given passes the reference, also for a way through a door', 'stale, without a scale, misspelt and about nothing', 'the same layouts, ids, values and proofs as the reference, for 50 random questions without a search for a way', 'ways, routes and sight never say the opposite of the exact reference']
    .map((test) => ({ test, unless: 'native/target/release/sceno-native', reason: 'native/target has no sceno-native; run "cargo build --locked" in native/', why: 'It needs the built Rust program. The workflow Native builds it and runs these.' })),
  ...['a good file keeps what an engine needs, a damaged one does not, and no application is qualified', 'both refuse damage, and the native reader says why by a code', 'one mesh in many places is counted as often as it is there', 'recorded runs of Blender and Godot put the same file in the same places', 'the fixtures of #29: the record of the reference, and the same losses against the source', 'the surface of each mesh is checked']
    .map((test) => ({ test, unless: 'native/target/release/sceno-native', reason: 'native/target has no sceno-native; run "cargo build --locked" in native/', why: 'It needs the built Rust program. The workflow Native builds it and runs these.' })),
  ...["a scene from the product's own GLB writer reads the same"]
    .map((test) => ({ test, unless: 'native/target/release/sceno-native', reason: 'native/target has no sceno-native; run "cargo build --locked" in native/', why: 'It needs the built Rust program and the product together. No workflow has both yet, so it runs by hand: docs/native/interface.md.' })),
  ...['the native scene settles what the scene query cannot, with its witnesses', 'a hidden object is one that does not exist, and a list that hides something says so']
    .map((test) => ({ test, unless: 'native/target/release/sceno-native', reason: 'native/target has no sceno-native; run "cargo build --locked" in native/', why: 'It needs the built Rust program and the product together.' })),
  ...['one withdrawn file leaves the worker, survives its restart, and takes nothing else along', 'a withdrawal while a plan is made leaves no plan'].map((test) => ({ test, unless: 'SCENO_ML_PYTHON', reason: 'blocked: set SCENO_ML_PYTHON to an interpreter with the packages of ml/uv.lock', why: 'They need the Python worker. docs/ml/ingest.md has the command.' })),
  { test: 'a text that is withdrawn from the search takes its weight along', unless: 'native/target/release/sceno-retrieval', reason: 'blocked: build native/ first (cargo build --release -p sceno-retrieval)', why: 'It needs the search program, and this job builds none yet (#220).' },
];

/** The skipped tests in the output of the spec reporter, by name and reason. */
export const skippedIn = (output: string): { test: string; reason: string }[] =>
  [...output.matchAll(/^\s*﹣ (.*?) \([\d.]+ms\)(?: # (.*))?$/gm)].map((m) => ({ test: m[1]!, reason: m[2] ?? '' }));
const here = (path: string): boolean => existsSync(join(root, path));
/** Each excuse holds once: the reference and the product run tests of the same name. */
export const unexpected = (skipped: readonly { test: string; reason?: string }[], env: NodeJS.ProcessEnv, exists = here): string[] =>
  skipped.filter((s, i) => skipped.findIndex((o) => o.test === s.test) < i || !EXPECTED.some((e) => e.test === s.test && (e.reason === undefined || e.reason === s.reason)
    && !(e.unless && (e.unless.includes('/') ? exists(e.unless) : env[e.unless])))).map((s) => s.test);

/** The skips the reporter counted but this script could not read by name. Null when its totals are missing. */
export function unread(output: string): number | null {
  const m = [...output.matchAll(/^ℹ skipped (\d+)$/gm)].at(-1);
  return m ? Number(m[1]) - skippedIn(output).length : null;
}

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
  const env = { ...process.env, SCENO_PRODUCT_PATH: dir, SCENO_PRODUCT_MODULES: dir, CLOUDFLARE_ALL_BRANCHES: '1' } as NodeJS.ProcessEnv;
  // Colours would hide the marks this script reads.
  delete env['FORCE_COLOR'];
  const run = spawn(process.execPath, [join(root, 'bin/run-tests.mjs'), LIMIT, ...(files.length ? files : globSync('tests/**/*.test.ts', { cwd: root }).sort())], { cwd: root, env, stdio: ['ignore', 'pipe', 'inherit'] });
  const chunks: Buffer[] = [];
  run.stdout.on('data', (d: Buffer) => { process.stdout.write(d); chunks.push(d); });
  run.on('close', (code) => {
    const output = Buffer.concat(chunks).toString('utf8'), extra = unexpected(skippedIn(output), env), lost = unread(output);
    for (const t of extra) console.error(`Skipped without a listed reason: ${t}`);
    if (lost !== 0) console.error(lost === null ? 'The test totals are missing' : `${lost} skipped tests could not be read by name`);
    process.exitCode = code !== 0 || extra.length || lost !== 0 ? 1 : 0;
  });
}
