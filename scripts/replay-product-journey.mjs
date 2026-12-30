// The request of scripts/replay-design-request.mjs through the product's own route, accounts, database and credit tables (#345).
//   node scripts/replay-product-journey.mjs --offline --product <commit> --clone DIR --modules DIR [--out FILE]
// The product runs in its test Worker, in a throwaway checkout of that commit. Nothing leaves this machine, and it qualifies no model.
// Needs SCENO_ML_PYTHON and native/target/release/sceno-native, or SCENO_NATIVE. --modules has node_modules and package-lock.json of that commit.
// Exit code 0: passed. 1: failed. 2: the input was refused. 3: blocked, because something it needs is not here.
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const root = fileURLToPath(new URL('../', import.meta.url)), end = (code, text) => { console.error(text); process.exit(code); };
let v;
try { ({ values: v } = parseArgs({ options: { offline: { type: 'boolean' }, product: { type: 'string', default: 'pinned' }, clone: { type: 'string', default: process.env.SCENO_PRODUCT_PATH }, modules: { type: 'string', default: process.env.SCENO_PRODUCT_MODULES }, out: { type: 'string' } } })); } catch (e) { end(2, e.message); }
if (!v.offline) end(2, 'say --offline: this never uses a network, and never a live scene');
if (v.product !== 'pinned' && !/^[0-9a-f]{40}$/.test(v.product)) end(2, '--product is "pinned" or a full commit');
if (!v.clone || !existsSync(v.clone)) end(3, 'blocked: --clone or SCENO_PRODUCT_PATH has to name a clone of the product');
const git = (folder, ...args) => spawnSync('git', ['-C', folder, ...args], { encoding: 'utf8', maxBuffer: 2 ** 30 });
const programs = { python: process.env.SCENO_ML_PYTHON, program: resolve(process.env.SCENO_NATIVE ?? join(root, 'native/target/release/sceno-native')) };
const pinFile = 'src/product/pin.ts', pinned = /[0-9a-f]{40}/.exec(readFileSync(join(root, pinFile), 'utf8'))[0], wanted = v.product === 'pinned' ? pinned : v.product;
if (git(v.clone, 'cat-file', '-e', `${wanted}^{commit}`).status !== 0) end(3, `blocked: the clone has no commit ${wanted}`);
Object.assign(process.env, { SCENO_PRODUCT_PATH: resolve(v.clone), SCENO_NATIVE: programs.program, ...(v.modules && { SCENO_PRODUCT_MODULES: resolve(v.modules) }) });

if (wanted !== pinned) {
  // As in replay-design-request.mjs: the pin is one constant that every reader uses, and only the copy gets another one.
  if (git(root, 'status', '--porcelain').stdout) end(2, 'commit first: the copy is made from the commit');
  const copy = mkdtempSync(join(tmpdir(), 'journey-candidate-'));
  try {
    if (git(root, 'clone', '-q', '--no-hardlinks', root, copy).status !== 0 || git(copy, 'checkout', '-q', '--detach', git(root, 'rev-parse', 'HEAD').stdout.trim()).status !== 0) end(1, 'the copy could not be made');
    const { proposeLock, readLock } = await import('../src/product/lock.ts'), lockFile = 'contracts/product-lock.json';
    const lock = proposeLock(resolve(v.clone), wanted, readLock(join(root, lockFile)).repository);
    writeFileSync(join(copy, pinFile), readFileSync(join(root, pinFile), 'utf8').replace(pinned, wanted));
    writeFileSync(join(copy, lockFile), `${JSON.stringify(lock, null, 2)}\n`);
    cpSync(join(root, 'node_modules'), join(copy, 'node_modules'), { recursive: true });
    const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', join(copy, 'scripts/replay-product-journey.mjs'), '--offline', ...(v.out ? ['--out', resolve(v.out)] : [])], { stdio: 'inherit' });
    process.exitCode = r.status ?? 1;
  } finally { rmSync(copy, { recursive: true, force: true }); }
} else {
  const { journey, missingFor } = await import('../tests/integration/design-request/journey.ts');
  const gone = missingFor(programs, process.env.SCENO_PRODUCT_MODULES);
  if (gone.length) end(3, `blocked: ${gone.join('; ')}`);
  const { inputs, modelCommit } = await import('../tests/integration/design-request/replay.ts');
  const model = modelCommit().commit, observedInputs = inputs(programs);
  let out;
  try { out = await journey(programs, process.env.SCENO_PRODUCT_MODULES, (text) => console.error(text)); } catch (e) { end(1, `failed: ${e.stack}`); }
  if (modelCommit().commit !== model || JSON.stringify(inputs(programs)) !== JSON.stringify(observedInputs)) end(1, 'failed: the model commit or input digests changed during the journey');
  if (v.out) {
    const productTree = git(v.clone, 'rev-parse', `${pinned}^{tree}`).stdout.trim();
    writeFileSync(v.out, `${JSON.stringify({ schema: 'sceno.model.product-journey/v1', product: pinned, productTree, model, inputs: observedInputs, ...out }, null, 1)}\n`);
  }
  for (const s of out.steps) console.log(`${s.status === 'passed' ? 'ok    ' : 'FAILED'} ${s.name}`);
  if (!out.passed) end(1, 'failed');
  console.log(`passed: ${out.steps.length} journeys. The model is a script, the accounts are made up, and nothing was paid`);
}
