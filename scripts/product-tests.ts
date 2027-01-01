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
import { existsSync, globSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PRODUCT_SHA } from '../src/product/pin.ts';
import type { Inventory } from './skips.ts';

/**
 * The runner stops a file after 60 s. That fits the normal run, in which the
 * product tests are skipped. With the product some files need nearly that long
 * on an idle machine and more on a GitHub runner, so a hang ends here later.
 */
const LIMIT = '--test-timeout=240000';
const root = fileURLToPath(new URL('../', import.meta.url));

/** The tests that wait for an offline renderer, from the list that scripts/skips.ts compares with every CI run. */
const NO_RENDERER = 'SCENO_BPY_PYTHON is not set: no offline renderer was run';
const drawn = (JSON.parse(readFileSync(join(root, 'contracts/testing/skips.v1.json'), 'utf8')) as Inventory).entries.filter((e) => e.reasons.length === 1 && e.reasons[0] === NO_RENDERER).flatMap((e) => e.tests);

/** Skipped although everything is there, and why that is right. */
const SIDE: readonly (readonly [string, readonly string[]])[] = [
  ['sceno-index', ['sceno-index: says its contract, and an unreadable line ends the channel', 'sceno-index: a line over its limit is refused without waiting for its end', 'sceno-index: bytes are checked against their Git id, and too many or too few end it', 'sceno-index: a scope answers its own project, reader, commit and epoch only', 'the control side refuses another contract, and a program that stays silent is ended once and for all']],
  ['sceno-retrieval', ['sceno-retrieval: says its contract, and an unreadable line ends the channel', 'sceno-retrieval: a line over its limit is refused without waiting for its end', 'sceno-retrieval: announced vectors have to be whole, finite and not too many', 'sceno-retrieval: a scope answers its own project, reader, commit and epoch only']],
  ['sceno-job', ['sceno-job: refuses by exit code, writes a whole answer or none, and the same one each time']],
];
const CLIENT_TESTS = ['both sides accept and refuse the same altered messages, with the same code', 'the product takes a signed proposal, also after the model looked at the scene', 'a brief becomes the table that the product asks for, and nothing beside it', 'the product takes nothing that is altered, unsigned, of another key, off its schema or made by a script', 'a caller who stops waiting ends the run in the service', 'a permission that ends during the run gives the product nothing, and the next request does not run', 'each answer names the exact request, model and work, and the same request again costs nothing', 'the verified usage handoff can observe both consumers without turning fixture output into a debit'];
export const EXPECTED: readonly { readonly test: string; /** A variable, or a file of this repository, that ends the excuse. */ readonly unless: string | null; /** What the test itself has to say, where its name alone is not enough. */ readonly reason?: string; readonly why: string }[] = [
  { test: 'refuses on this host when its sandbox is missing', unless: null, why: 'It checks a host without Bubblewrap. It runs in the normal CI.' },
  { test: 'the golden film scenes fill the frame as worked out by hand, and repeat', unless: 'SCENO_PLAYWRIGHT', why: 'It needs a browser.' },
  { test: 'the renderer draws the hand-worked numbers', unless: 'SCENO_PLAYWRIGHT', why: 'It needs a browser.' },
  ...drawn.map((test) => ({ test, unless: 'SCENO_BPY_PYTHON', reason: NO_RENDERER, why: 'It needs a Python with Blender. docs/gpu/render.md says how to run it.' })),
  { test: 'three.js and Cycles show the same objects in the same places, and the same direct light', unless: 'SCENO_PLAYWRIGHT', reason: 'SCENO_PLAYWRIGHT is not set', why: 'With Blender it also needs a browser.' },
  { test: 'a software-rasterized viewport repeats, reports itself as software, and survives a real context loss', unless: 'SCENO_PLAYWRIGHT', why: 'It needs a browser.' },
  { test: 'a golden scene drawn wrong in one way at a time', unless: 'SCENO_PLAYWRIGHT', why: 'It needs a browser.' },
  { test: 'the applications give the recorded results again', unless: 'SCENO_RECEIVERS', why: 'It needs the receiving applications. docs/receiver-qualification.md says how to run it.' },
  ...['the program gives the digest, the counts, the verdict and the volume of the reference', 'the program refuses with the codes of the reference and goes on']
    .map((test) => ({ test, unless: 'native/target/release/sceno-native', why: 'It needs the built Rust program. The workflow Native builds it and runs these.' })),
  { test: 'the Rust process gives the counted answers for every known mesh', unless: 'native/target/release/sceno-native', why: 'It needs the built Rust program. The workflow Native builds it and runs this.' },
  { test: 'the native index over a synthetic repository', unless: 'native/target/release/sceno-index', reason: 'blocked: build native/ first (cargo build --release -p sceno-index)', why: 'It needs the index program, which the workflow Product tests builds.' },
  { test: 'the native search over a synthetic corpus', unless: 'native/target/release/sceno-retrieval', reason: 'blocked: build native/ first (cargo build --release -p sceno-retrieval)', why: 'It needs the search program, which the workflow Product tests builds.' },
  ...['the real programs answer through the desk'].map((test) => ({ test, unless: 'native/target/release/sceno-native', reason: 'blocked: build native/ first (cargo build --release)', why: 'It needs the native programs, which the workflow Product tests builds.' })),
  ...['an issue, a native lookup, a verified patch, a person, and a note that names the program', 'a stand-in is shown as one, and nothing is learned from it', 'a result that is old, foreign or withdrawn ends the run, and a missing program does not'].map((test) => ({ test, unless: 'native/target/release/sceno-index', reason: 'blocked: build native/ first (cargo build --release -p sceno-index)', why: 'They need the index program, which the workflow Product tests builds.' })),
  ...['mesh.unionVolume', 'mesh.intersectionVolume', 'polygon.offsetArea'].map((test) => ({ test, unless: null, reason: 'the product has no such operation', why: 'The pinned product does not offer it. The exact reference runs it.' })),
  ...['a loop, a lost parent and damaged columns are refused', 'an older revision, changed rights and another project get no answer at all', 'what a camera frames is what the scene query says, for every place and shape of its frame', 'what stands on the line from a camera is listed, and what is hidden from the reader is not', 'cues and their ticks are read from the score', 'distances, gaps, hierarchy, light and frames are those of the scene query', 'every golden scene goes through, and its boxes contain the corners the product gives', 'nothing that is sent out names a hidden thing', 'the native programs give the same answers', 'a no beside a door that nobody measured is a no of the exact reference too', 'the rules of the scene stand as the product says, kept, broken or without their object', 'after a removal the old revision is stale, the new one does not know the thing, and nothing may still hang on it', 'what a reader may not see is refused or marked, and cannot be told apart from what is not there']
    .map((test) => ({ test, unless: 'native/target/release/sceno-native', reason: 'native/target has no sceno-native; run "cargo build --locked" in native/', why: 'It needs the built Rust program and the product together. The workflow Product tests has both.' })),
  ...['the solver finds what a count by hand finds, and says what it did not prove', 'the gallery with the product']
    .map((test) => ({ test, unless: 'native/target/release/sceno-native', reason: 'native/target has no sceno-native; run "cargo build --locked" in native/', why: 'It needs the built Rust program, and most of it the product too. docs/native/roundtrip.md says how to run it.' })),
  ...['damaged and impossible requests are refused', 'it passes the check that this repository has for every accelerator', 'moving boxes meet what the exact reference says, in its order', 'overlaps and layers are those of a loop with the reference']
    .map((test) => ({ test, unless: 'native/target/release/sceno-native', reason: 'native/target has no sceno-native; run "cargo build --locked" in native/', why: 'It needs the built Rust program. The workflow Native builds it and runs these.' })),
  ...['Rust and TypeScript find the same boxes', 'Rust and TypeScript say the same about chosen layouts, and a changed move has no answer', 'a broken limit, changed moves, another revision and a missing question are never signed as a result', 'a chosen layout is checked in both languages, signed, and still a proposal', 'a program that dies or says something else gives way to the present check']
    .map((test) => ({ test, unless: 'native/target/release/sceno-native', reason: 'native/target has no sceno-native; run "cargo build --locked" in native/', why: 'It needs the built Rust program. The workflow Native builds it and runs these.' })),
  ...['a planner in Python finds the same optimum by hand, and orders the layouts', 'a ranking can only order what is permitted', 'every layout that is given passes the reference, also for a way through a door', 'stale, without a scale, misspelt and about nothing', 'the same layouts, ids, values and proofs as the reference, for 50 random questions without a search for a way', 'ways, routes and sight never say the opposite of the exact reference']
    .map((test) => ({ test, unless: 'native/target/release/sceno-native', reason: 'native/target has no sceno-native; run "cargo build --locked" in native/', why: 'It needs the built Rust program. The workflow Native builds it and runs these.' })),
  ...['a good file keeps what an engine needs, a damaged one does not, and no application is qualified', 'both refuse damage, and the native reader says why by a code', 'one mesh in many places is counted as often as it is there', 'recorded runs of Blender and Godot put the same file in the same places', 'the fixtures of #29: the record of the reference, and the same losses against the source', 'the surface of each mesh is checked', 'what is an object, and under which one it stands', 'a movement inside a moved and scaled parent is told in the world', 'a picture outside the folder is never found, and one inside the file says its kind']
    .map((test) => ({ test, unless: 'native/target/release/sceno-native', reason: 'native/target has no sceno-native; run "cargo build --locked" in native/', why: 'It needs the built Rust program. The workflow Native builds it and runs these.' })),
  ...["a scene from the product's own GLB writer reads the same"]
    .map((test) => ({ test, unless: 'native/target/release/sceno-native', reason: 'native/target has no sceno-native; run "cargo build --locked" in native/', why: 'It needs the built Rust program and the product together. The workflow Product tests has both.' })),
  ...['the native scene settles what the scene query cannot, with its witnesses', 'a hidden object is one that does not exist, and a list that hides something says so', 'a rule of the scene enters with its state, and not without the objects that it rests on', 'a rule of the author is a fact with what it needs, and rests on the things it is about']
    .map((test) => ({ test, unless: 'native/target/release/sceno-native', reason: 'native/target has no sceno-native; run "cargo build --locked" in native/', why: 'It needs the built Rust program and the product together.' })),
  ...['one withdrawn file leaves the worker, survives its restart, and takes nothing else along', 'a withdrawal while a plan is made leaves no plan',
    'the planner with and without a context, judged by the scene it leaves', 'a request becomes a preview: the expected move, checked four times, reversible, and applied by nobody', 'what changes on the way ends in a refusal with a code, and nothing is shown', 'a planner that is stopped gives no plan, and a new one gives the same plan as before'].map((test) => ({ test, unless: 'SCENO_ML_PYTHON', reason: 'blocked: set SCENO_ML_PYTHON to an interpreter with the packages of ml/uv.lock', why: 'They need the Python worker. The workflow Product tests installs it. By hand: docs/ml/ingest.md and docs/native-migration/cutover.md.' })),
  ...['one file is withdrawn at every step, way: epoch', 'one file is withdrawn at every step, way: restart', 'one file is withdrawn at every step, way: silent', 'one file is withdrawn at every step, way: told', 'the same bytes, allowed again, start a new life and end no old refusal', 'a withdrawal among 10 records', 'a withdrawal among 1000 records'].map((test) => ({ test, unless: 'SCENO_ML_PYTHON', reason: 'blocked: set SCENO_ML_PYTHON to an interpreter with the packages of ml/uv.lock', why: 'They need the Python worker and two Rust programs. scripts/withdrawal-chain.ts runs them, and fails if one is missing.' })),
  { test: 'a text that is withdrawn from the search takes its weight along', unless: 'native/target/release/sceno-retrieval', reason: 'blocked: build native/ first (cargo build --release -p sceno-retrieval)', why: 'It needs the search program, which the workflow Product tests builds.' },
  ...SIDE.flatMap(([program, tests]) => tests.map((test) => ({ test, unless: `native/target/release/${program}`, reason: `blocked: build native/ first (cargo build --release -p ${program})`, why: 'It needs the built Rust program. The workflow Native builds it and runs this.' }))),
  ...CLIENT_TESTS.map((test) => ({ test, unless: null, reason: 'the product has no client of the model service at this commit', why: 'The client is on product main since cce8c410 and not at the pin. docs/native-migration/product-parity.md says how it was run.' })),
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
