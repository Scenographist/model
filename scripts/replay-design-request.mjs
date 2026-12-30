// One made-up request for a gallery, through every process, to a preview, an undo and a report (#345).
//   node scripts/replay-design-request.mjs --offline --product pinned --clone DIR [--seed TEXT] [--out FILE]
//   node scripts/replay-design-request.mjs --offline --product <commit> --clone DIR ...   the same with another commit of the product
//   node scripts/replay-design-request.mjs --verify FILE --clone DIR                      does this report still count here?
// Needs SCENO_ML_PYTHON (Python with ml/uv.lock) and native/target/release/sceno-native, or SCENO_NATIVE for another place.
// Another commit of the product runs in a throwaway copy of this commit, and never counts for the pin.
// Exit code 0: passed. 1: failed. 2: the input was refused. 3: blocked, because something it needs is not here.
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const root = fileURLToPath(new URL('../', import.meta.url)), end = (code, text) => { console.error(text); process.exit(code); };
let v;
try { ({ values: v } = parseArgs({ options: { offline: { type: 'boolean' }, product: { type: 'string', default: 'pinned' }, clone: { type: 'string', default: process.env.SCENO_PRODUCT_PATH }, seed: { type: 'string', default: 'design-request' }, out: { type: 'string' }, verify: { type: 'string' } } })); } catch (e) { end(2, e.message); }
if (!v.verify && !v.offline) end(2, 'say --offline: this never uses a network, and never a live scene');
if (v.product !== 'pinned' && !/^[0-9a-f]{40}$/.test(v.product)) end(2, '--product is "pinned" or a full commit');
const programs = { python: process.env.SCENO_ML_PYTHON, program: process.env.SCENO_NATIVE ?? join(root, 'native/target/release/sceno-native') };

const git = (folder, ...args) => spawnSync('git', ['-C', folder, ...args], { encoding: 'utf8', maxBuffer: 2 ** 30 });
const PIN = /[0-9a-f]{40}/, pinFile = 'src/product/pin.ts', pinned = PIN.exec(readFileSync(join(root, pinFile), 'utf8'))[0];
if (!v.clone || !existsSync(v.clone)) end(3, 'blocked: --clone or SCENO_PRODUCT_PATH has to name a clone of the product');
const wanted = v.product === 'pinned' ? pinned : v.product;
if (git(v.clone, 'cat-file', '-e', `${wanted}^{commit}`).status !== 0) end(3, `blocked: the clone has no commit ${wanted}`);
process.env.SCENO_PRODUCT_PATH = resolve(v.clone);

if (wanted !== pinned) {
  // The pin is one constant that every reader uses. Only the copy gets another one.
  if (git(root, 'status', '--porcelain').stdout) end(2, 'commit first: the copy is made from the commit');
  const copy = mkdtempSync(join(tmpdir(), 'design-candidate-'));
  try {
    const quiet = ['-c', 'user.name=replay', '-c', 'user.email=replay@invalid', '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false'];
    if (git(root, 'clone', '-q', '--no-hardlinks', root, copy).status !== 0 || git(copy, 'checkout', '-q', '--detach', git(root, 'rev-parse', 'HEAD').stdout.trim()).status !== 0) end(1, 'the copy could not be made');
    const { proposeLock, readLock } = await import('../src/product/lock.ts'), lockFile = 'contracts/product-lock.json';
    const lock = proposeLock(resolve(v.clone), wanted, readLock(join(root, lockFile)).repository);
    writeFileSync(join(copy, pinFile), readFileSync(join(root, pinFile), 'utf8').replace(pinned, wanted));
    writeFileSync(join(copy, lockFile), `${JSON.stringify(lock, null, 2)}\n`);
    // The same reviewed source and candidate reconstruct the same commit when verifying an earlier receipt.
    const date = '2000-01-01T00:00:00Z';
    const saved = spawnSync('git', ['-C', copy, ...quiet, 'commit', '-qam', `the product at ${wanted}`], {
      env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date }, encoding: 'utf8',
    });
    if (saved.status !== 0) throw new Error(`the candidate commit could not be made: ${saved.stderr}`);
    cpSync(join(root, 'node_modules'), join(copy, 'node_modules'), { recursive: true });
    const reportArgs = v.verify ? ['--verify', resolve(v.verify)] : v.out ? ['--out', resolve(v.out)] : [];
    const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', join(copy, 'scripts/replay-design-request.mjs'), '--offline', '--clone', resolve(v.clone), '--seed', v.seed, ...reportArgs], { cwd: copy, stdio: 'inherit', env: { ...process.env, SCENO_NATIVE: resolve(programs.program) } });
    process.exitCode = r.status ?? 1;
  } finally { rmSync(copy, { recursive: true, force: true }); }
} else {
  const R = await import('../tests/integration/design-request/replay.ts');
  const { fixture } = await import('../tests/integration/design-request/gallery.ts');
  const gone = R.missing(programs);
  if (gone.length) end(3, `blocked: ${gone.join('; ')}`);
  const mode = pinned === fixture.product.pinned ? 'pinned' : 'candidate', now = () => ({ inputs: R.inputs(programs), model: R.modelCommit(), boundaries: R.boundaries() });
  let report;
  if (v.verify) report = JSON.parse(readFileSync(v.verify, 'utf8'));
  else {
    try { report = await R.replay(programs, { seed: v.seed, mode, say: (what) => console.error(what) }); } catch (e) { end(1, `failed: ${e.stack}`); }
    if (v.out) { mkdirSync(dirname(resolve(v.out)), { recursive: true }); writeFileSync(v.out, `${JSON.stringify(report, null, 1)}\n`); }
  }
  const problems = R.reportProblems(report, now());
  if (!v.verify) {
    const { measured: m, runs } = report, kinds = Object.groupBy(report.boundaries, (b) => b.kind);
    console.log(`${mode} product ${report.product.commit.slice(0, 8)}, model ${report.model.commit.slice(0, 8)}`);
    console.log(`edit ${runs[0].verified.candidateId}, ${runs[0].cases.length} refusals in each of ${runs.length} runs, ${report.interruptions.rounds.length} interruptions`);
    console.log(`cold p50 ${m.cold.p50Ms} ms, p95 ${m.cold.p95Ms} ms (${m.cold.samples}); warm p50 ${m.warm.p50Ms} ms, p95 ${m.warm.p95Ms} ms (${m.warm.samples})`);
    for (const [kind, list] of Object.entries(kinds)) console.log(`${kind}: ${list.map((b) => b.part).join('; ')}`);
  }
  if (problems.length) end(1, `failed:\n${problems.map((p) => `- ${p}`).join('\n')}`);
  console.log(v.verify ? 'the report counts for this commit' : 'passed. This qualifies nothing: the model is a script, and no person looked at the edit');
}
