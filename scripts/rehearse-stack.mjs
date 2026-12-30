// Puts the open native branches together in a throwaway repository, and says what fits (#287).
//   node scripts/rehearse-stack.mjs --manifest contracts/testing/native-stack.v1.json --offline [options]
//     --mode merge       merges every head onto the base, in the order of their dependencies (default)
//     --mode candidate   takes the commit in which a person already solved the conflicts, and checks that it holds every head
//     --stages all|a,b   also runs these checks on the result (default: none)
//     --product DIR      a clone of the product, for the checks that need it
//     --out DIR          the receipt and the logs go there; otherwise the receipt goes to standard output
//     --keep             leaves the throwaway repository where it is, and says where
//   node scripts/rehearse-stack.mjs --verify RECEIPT --manifest FILE   checks a receipt against the commits
//   node scripts/rehearse-stack.mjs --refresh --manifest FILE          asks GitHub for the newest heads. Needs `gh` and a network
//   node scripts/rehearse-stack.mjs --inventory OPEN_PRS --manifest FILE  compares a saved GitHub pull request listing
//   node scripts/rehearse-stack.mjs --fixture                          the whole way on a made-up history, for CI
// The repository that is read stays as it is: new objects, the working copy and the settings are all in the throwaway one.
// Exit code 0: complete. 1: a conflict, a failure or something missing. 2: the input was refused. 130: stopped.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { arch, cpus, platform, tmpdir, totalmem } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const MANIFEST = 'scenographist-model.native-stack/v1', RECEIPT = 'scenographist-model.native-stack-receipt/v1', SHA = /^[0-9a-f]{40}$/, MOST = 2 ** 30;
class Refused extends Error { constructor(code, message) { super(message); this.code = code; } }
const refuse = (code, message) => { throw new Refused(code, message); };
const sha256 = (x) => createHash('sha256').update(x).digest('hex');
const short = (sha) => sha.slice(0, 8);

/** Code of a branch sees none of the caller's settings, and no home folder in which credentials could lie. */
const quiet = (home) => ({
  PATH: process.env.PATH ?? '', LANG: 'C.UTF-8', TZ: 'UTC', HOME: home, CI: 'true', NO_COLOR: '1',
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0',
  CARGO_HOME: process.env.CARGO_HOME || join(process.env.HOME ?? '', '.cargo'), RUSTUP_HOME: process.env.RUSTUP_HOME || join(process.env.HOME ?? '', '.rustup'),
  CARGO_NET_OFFLINE: 'true', UV_OFFLINE: '1', UV_CACHE_DIR: process.env.UV_CACHE_DIR || join(process.env.HOME ?? '', '.cache/uv'), npm_config_offline: 'true', npm_config_cache: process.env.npm_config_cache || join(process.env.HOME ?? '', '.npm'),
});
function gitIn(folder, home) {
  const run = (args, input) => spawnSync('git', ['-C', folder, '-c', 'core.hooksPath=/dev/null', '-c', 'protocol.allow=never', '-c', 'gc.auto=0', '-c', 'rerere.enabled=false', ...args], {
    encoding: 'utf8', maxBuffer: MOST, input,
    env: { ...quiet(home), GIT_AUTHOR_NAME: 'rehearsal', GIT_AUTHOR_EMAIL: 'rehearsal@invalid', GIT_COMMITTER_NAME: 'rehearsal', GIT_COMMITTER_EMAIL: 'rehearsal@invalid', GIT_AUTHOR_DATE: '2000-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2000-01-01T00:00:00Z' },
  });
  const git = (...args) => { const r = run(args); if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr.trim()}`); return r.stdout.trim(); };
  return { git, run, ok: (...args) => run(args).status === 0, lines: (...args) => git(...args).split('\n').filter(Boolean) };
}

// The manifest.

const PR_KEYS = ['number', 'branch', 'head', 'baseBranch', 'base', 'dependsOn', 'packages'], STAGE_KEYS = ['id', 'needs', 'folder', 'command', 'env', 'passEnv', 'product', 'device', 'timeoutMs'];
function readManifest(text) {
  const m = JSON.parse(text), bad = (why) => refuse('MANIFEST', why), list = (x) => Array.isArray(x) && x.every((v) => typeof v === 'string');
  if (m.schema !== MANIFEST) bad(`the schema is ${MANIFEST}`);
  for (const [name, sha] of [['model.base', m.model?.base], ['product.pinned', m.product?.pinned], ['product.candidate', m.product?.candidate], ...(m.candidate ? [['candidate.head', m.candidate.head]] : [])]) if (!SHA.test(sha ?? '')) bad(`${name} is no full commit`);
  if (!Array.isArray(m.pullRequests) || !m.pullRequests.length || !Array.isArray(m.stages)) bad('there are no pull requests or no stages');
  const numbers = new Set(), ids = new Set();
  for (const p of m.pullRequests) {
    const extra = Object.keys(p).filter((k) => !PR_KEYS.includes(k));
    if (extra.length || !Number.isInteger(p.number) || !SHA.test(p.head) || !SHA.test(p.base) || typeof p.branch !== 'string' || !list(p.packages) || !Array.isArray(p.dependsOn)) bad(`pull request ${p.number}: ${extra[0] ?? 'a field is missing or wrong'}`);
    if (numbers.has(p.number)) bad(`${p.number} is there twice`);
    numbers.add(p.number);
  }
  for (const p of m.pullRequests) for (const d of p.dependsOn) if (!numbers.has(d)) bad(`${p.number} depends on ${d}, which is not in the list`);
  if (m.inventory !== undefined) {
    if (!Array.isArray(m.inventory)) bad('inventory is not a list');
    const seen = new Set();
    for (const p of m.inventory) {
      if (!Number.isInteger(p.number) || seen.has(p.number) || !SHA.test(p.base) || !SHA.test(p.head) || typeof p.branch !== 'string'
        || typeof p.baseBranch !== 'string' || typeof p.reason !== 'string' || !p.reason
        || !['selected', 'already-on-main', 'integration-only', 'blocked', 'out-of-scope'].includes(p.disposition)) bad(`inventory: invalid or repeated PR ${p.number}`);
      seen.add(p.number);
      const selected = m.pullRequests.find((x) => x.number === p.number);
      if (p.disposition === 'selected' || p.disposition === 'already-on-main') {
        if (!selected || ['branch', 'head', 'baseBranch', 'base'].some((k) => selected[k] !== p[k])) bad(`inventory: PR ${p.number} differs from the selected input`);
      } else if (selected) bad(`inventory: PR ${p.number} is excluded and selected`);
    }
    for (const p of m.pullRequests) if (!seen.has(p.number)) bad(`inventory: selected PR ${p.number} is absent`);
  }
  if (m.samePatch !== undefined && !(Array.isArray(m.samePatch) && m.samePatch.every((g) => list(g) && g.length > 1 && g.every((c) => SHA.test(c))))) bad('samePatch is a list of groups of full commits');
  for (const s of m.stages) {
    const extra = Object.keys(s).filter((k) => !STAGE_KEYS.includes(k));
    if (extra.length || ids.has(s.id) || !/^[a-z0-9-]+$/.test(s.id) || !list(s.command) || !s.command.length || !list(s.needs) || s.needs.some((n) => !ids.has(n)) || !Number.isInteger(s.timeoutMs)) bad(`stage ${s.id}: ${extra[0] ?? 'a field is wrong, or it needs a stage that does not come before it'}`);
    if (s.device !== undefined && !['software', 'hardware'].includes(s.device)) bad(`stage ${s.id}: the device`);
    ids.add(s.id);
  }
  return m;
}
/** Every pull request after the ones it depends on, and otherwise as listed. */
export function order(all) {
  const done = [], state = new Map(), visit = (p, path) => {
    if (state.get(p.number) === 'done') return;
    if (state.get(p.number) === 'open') refuse('CYCLE', [...path, p.number].join(' depends on '));
    state.set(p.number, 'open');
    for (const d of p.dependsOn) visit(all.find((x) => x.number === d), [...path, p.number]);
    state.set(p.number, 'done'); done.push(p);
  };
  for (const p of all) visit(p, []);
  return done;
}
const upstream = (p, all) => { const out = new Set(), add = (x) => { for (const d of x.dependsOn) if (!out.has(d)) { out.add(d); add(all.find((y) => y.number === d)); } }; add(p); return out; };

/** What Git itself knows about the heads. Refuses what would make the result ambiguous. */
function inspect({ git, ok, run }, m, source) {
  const all = m.pullRequests;
  const named = [['base', m.model.base], ...(m.candidate ? [['candidate', m.candidate.head]] : []),
    ...all.flatMap((p) => [[p.number, p.head], [`${p.number} base`, p.base]])];
  const gone = named.filter(([, sha]) => !ok('cat-file', '-e', `${sha}^{commit}`));
  if (gone.length) refuse('OBJECT_MISSING', `${gone.map(([n, s]) => `${n} at ${s}`).join(', ')}. Get them with: git fetch origin ${[...new Set(gone.map(([, s]) => s))].join(' ')}`);
  const within = (a, b) => ok('merge-base', '--is-ancestor', a, b), patches = new Map(), facts = {};
  for (const p of all) {
    const own = upstream(p, all), before = [m.model.base, ...all.filter((x) => own.has(x.number)).map((x) => x.head)];
    if (!ok('merge-base', m.model.base, p.head)) refuse('UNRELATED', `${p.number} shares no history with the base`);
    const incorporated = all.filter((x) => x !== p && !own.has(x.number) && within(x.head, p.head)).map((x) => x.number);
    const known = [...before, ...all.filter((x) => incorporated.includes(x.number)).map((x) => x.head)];
    const text = run(['log', '-p', '--no-merges', '--no-textconv', '--no-ext-diff', '--format=commit %H', p.head, ...known.map((k) => `^${k}`)]).stdout;
    for (const line of run(['patch-id', '--stable'], text).stdout.split('\n').filter(Boolean)) { const [id, commit] = line.split(' '); if (!patches.has(id)) patches.set(id, new Map()); patches.get(id).set(commit, p.number); }
    const tracked = source.run(['rev-parse', '--verify', '-q', `refs/remotes/origin/${p.branch}`]).stdout.trim();
    facts[p.number] = {
      incorporates: incorporated, containsDeclaredBase: ok('cat-file', '-e', p.base) && within(p.base, p.head),
      behind: p.dependsOn.filter((d) => !within(all.find((x) => x.number === d).head, p.head)), moved: tracked && tracked !== p.head ? tracked : null,
      paths: new Set(git('diff', '--name-only', `${git('merge-base', m.model.base, p.head)}`, p.head).split('\n').filter(Boolean)),
    };
  }
  // The same change as two commits: whichever goes in second changes nothing, or conflicts with itself.
  const said = (m.samePatch ?? []).map((g) => new Set(g)), twice = [...patches.values()].filter((c) => c.size > 1 && !said.some((g) => [...c.keys()].every((x) => g.has(x)))).map((c) => [...c].map(([commit, n]) => `${short(commit)} in ${n}`).join(' and '));
  if (twice.length) refuse('AMBIGUOUS_PATCH', `the same change is there as different commits: ${twice.slice(0, 5).join('; ')}. Whoever knows that this is meant writes the full commits into samePatch`);
  return { facts, within };
}

function mergeAll({ git, run, ok }, m, { facts, within }) {
  git('checkout', '-q', '--detach', m.model.base);
  const results = [], bad = new Map(), merged = [];
  for (const p of order(m.pullRequests)) {
    const f = facts[p.number], blocked = p.dependsOn.filter((d) => bad.has(d)), base = { number: p.number, branch: p.branch, head: p.head, incorporates: f.incorporates, containsDeclaredBase: f.containsDeclaredBase, behind: f.behind, moved: f.moved };
    if (blocked.length) { bad.set(p.number, true); results.push({ ...base, status: 'blocked', reason: `depends on ${blocked.join(', ')}` }); continue; }
    if (within(p.head, 'HEAD')) { results.push({ ...base, status: 'already there' }); merged.push(p); continue; }
    if (run(['merge', '-q', '--no-ff', '--no-edit', '-m', `Merge ${p.number}`, p.head]).status === 0) { results.push({ ...base, status: 'merged' }); merged.push(p); continue; }
    const paths = git('diff', '--name-only', '--diff-filter=U').split('\n').filter(Boolean).sort();
    run(['merge', '--abort']);
    if (!paths.length) throw new Error(`${p.number} could not be merged, and Git names no conflict`);
    const path = paths[0], others = merged.filter((x) => facts[x.number].paths.has(path) && !within(x.head, p.head));
    // The smallest case: two heads that already conflict in this file without anything else.
    const pair = others.find((x) => run(['merge-tree', '--write-tree', '--name-only', '--no-messages', x.head, p.head]).stdout.split('\n').slice(1).includes(path));
    bad.set(p.number, true);
    results.push({ ...base, status: 'conflict', paths, first: { path, owners: [...others.map((x) => x.number), p.number], reproduce: pair ? `git merge-tree --write-tree --name-only ${pair.head} ${p.head}` : `needs more than two of them: ${[...others, p].map((x) => x.number).join(', ')}` } });
  }
  if (!ok('diff', '--quiet', 'HEAD')) throw new Error('the working copy is not clean');
  return results;
}

/** Every package and lock of a tree, found by looking and not by a list. */
export function discover({ lines, git }, tree) {
  const files = new Set(lines('ls-tree', '-r', '--name-only', tree)), packages = {}, locks = {}, unlocked = [], show = (f) => git('show', `${tree}:${f}`);
  for (const f of files) {
    const kind = /(^|\/)Cargo\.toml$/.test(f) ? 'cargo' : /(^|\/)pyproject\.toml$/.test(f) ? 'python' : null;
    if (/(^|\/)(Cargo|uv)\.lock$/.test(f)) locks[f] = git('rev-parse', `${tree}:${f}`);
    if (!kind || /(^|\/)(fixtures|tests)\//.test(f)) continue;
    const text = show(f), section = text.split(/^\[/m).find((s) => s.startsWith(kind === 'cargo' ? 'package]' : 'project]')), name = /^name\s*=\s*"([^"]+)"/m.exec(section ?? '')?.[1];
    if (name) packages[`${kind}:${name}`] = dirname(f);
    if (kind === 'cargo' && /^\[workspace\]/m.test(text) && !files.has(join(dirname(f), 'Cargo.lock'))) unlocked.push(f);
  }
  return { packages, locks, unlocked };
}

// The checks.

const running = new Set();
const SOFTWARE = /llvmpipe|lavapipe|softpipe|swiftshader|\bsoftware\b|\bcpu\b/i;
const lockStages = (locks) => Object.keys(locks).sort().map((l) => ({
  id: `lock-${l.toLowerCase().replaceAll(/[^a-z0-9]+/g, '-')}`, needs: [], folder: dirname(l), timeoutMs: 120_000, lock: true,
  command: l.endsWith('uv.lock') ? ['uv', 'lock', '--check', '--offline'] : ['cargo', 'metadata', '--locked', '--offline', '--format-version', '1'],
}));
function observedDevice(text, expected) {
  const explicit = /^device: (.+)$/m.exec(text)?.[1]?.trim();
  if (explicit) return explicit;
  const line = text.split('\n').find((l) => l.startsWith('{') && l.includes('"schema":"sceno.model.gpu-capabilities/v1"'));
  if (!line) return null;
  let adapters;
  try { adapters = JSON.parse(line).adapters?.value; } catch { return null; }
  const kind = expected === 'software' ? 'software' : 'reported-hardware';
  const adapter = Array.isArray(adapters) && adapters.find((a) => a.kind === kind && a.status?.state === 'ready');
  return adapter ? `${adapter.name} (${adapter.class})` : null;
}
const deviceMatches = (device, expected) => device?.claimed === expected && !!device.seen && SOFTWARE.test(device.seen) === (expected === 'software');
function execute(command, { cwd, env, timeoutMs, log }) {
  return new Promise((done) => {
    const hash = createHash('sha256'), from = performance.now(), kept = [];
    let size = 0, ended = null, over = false;
    if (log) writeFileSync(log, '');
    const child = spawn(command[0], command.slice(1), { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] }), stop = (why) => { ended ??= why; try { process.kill(-child.pid, 'SIGKILL'); } catch { /* it has ended */ } };
    running.add(stop);
    const timer = setTimeout(() => stop('timeout'), timeoutMs), take = (b) => { hash.update(b); if (log) appendFileSync(log, b); size += b.length; kept.push(b); while (size > 2 ** 24 && kept.length > 1) size -= kept.shift().length; };
    child.stdout.on('data', take); child.stderr.on('data', take);
    const finish = (code, missing) => { if (over) return; over = true; clearTimeout(timer); running.delete(stop); done({ code, missing, ended, text: Buffer.concat(kept).toString('utf8'), sha256: hash.digest('hex'), ms: Math.round(performance.now() - from) }); };
    child.once('error', (e) => finish(null, e.code === 'ENOENT'));
    child.once('close', (code) => finish(code, false));
  });
}
/** Reads what node:test, pytest and cargo say at the end. Null when none of them ran. */
export function counts(text) {
  // Cargo's "test result:" lines also hold "3 passed" and "in 0.1s", so pytest is read without them.
  const pytest = text.replaceAll(/^test result: .*$/gm, '');
  const sum = (re, from = text) => [...from.matchAll(re)].reduce((n, m) => n + Number(m[1]), 0), seen = /^ℹ tests \d/m.test(text) || /^test result: /m.test(text) || /\b\d+ (passed|failed|skipped)\b.* in [\d.]+s/m.test(pytest);
  return seen ? {
    passed: sum(/^ℹ pass (\d+)/gm) + sum(/^test result: \w+\. (\d+) passed/gm) + sum(/\b(\d+) passed\b(?=.* in [\d.]+s)/gm, pytest), failed: sum(/^ℹ fail (\d+)/gm) + sum(/; (\d+) failed;/gm) + sum(/\b(\d+) failed\b(?=.* in [\d.]+s)/gm, pytest),
    skipped: sum(/^ℹ skipped (\d+)/gm) + sum(/; (\d+) ignored;/gm) + sum(/\b(\d+) skipped\b(?=.* in [\d.]+s)/gm, pytest),
    reasons: [...new Set([...text.matchAll(/^\s*﹣ .*? # (.+)$/gm)].map((m) => m[1]))].sort().slice(0, 50),
  } : null;
}
async function stages(m, wanted, { folder, home, product, out, found, scratch }) {
  const results = [], disk = () => Number(/^\d+/.exec(spawnSync('du', ['-sk', scratch], { encoding: 'utf8' }).stdout ?? '')?.[0] ?? 0) * 1024;
  for (const s of [...lockStages(found.locks), ...m.stages]) {
    const base = { id: s.id, command: s.command.join(' '), folder: s.folder ?? '.' }, say = (status, reason) => results.push({ ...base, status, reason });
    if (!(wanted === 'all' || wanted.includes(s.id) || (s.lock && wanted.includes('locks')))) { say('not run', 'nobody asked for it'); continue; }
    const without = s.needs.filter((n) => results.find((r) => r.id === n)?.status !== 'passed'), unset = (s.passEnv ?? []).filter((n) => !process.env[n]);
    if (without.length) { say('blocked', `needs ${without.join(', ')}`); continue; }
    if (unset.length) { say('blocked', `${unset.join(', ')} is not set`); continue; }
    if (s.product) {
      const want = m.product[s.product], at = product ? gitIn(product, home).run(['rev-parse', 'HEAD']).stdout.trim() : '';
      if (at !== want) { say('blocked', product ? `the product is at ${at || 'no commit'}, not at ${want}` : `needs the product at ${want}`); continue; }
    }
    const cwd = join(folder, s.folder ?? '.');
    if (!existsSync(cwd)) { say('blocked', 'the folder is not in this tree'); continue; }
    const env = { ...quiet(home), ...(s.env ?? {}), ...Object.fromEntries((s.passEnv ?? []).map((n) => [n, process.env[n]])), ...(s.product ? { SCENO_PRODUCT_PATH: product, SCENO_PRODUCT_MODULES: product } : {}) };
    const r = await execute(s.command, { cwd, env, timeoutMs: s.timeoutMs, log: out ? join(out, `${s.id}.log`) : null }), tests = counts(r.text);
    // A cache without a package says nothing about the lock.
    const offline = s.lock && r.code !== 0 && !/needs to be updated|out of date/i.test(r.text) && /offline|network|not found in the cache|failed to download/i.test(r.text);
    const device = s.device ? { claimed: s.device, seen: observedDevice(r.text, s.device) } : null;
    let status = r.missing || offline ? 'blocked' : r.ended ? 'cancelled' : r.code === 0 ? 'passed' : 'failed';
    let reason = r.missing ? `${s.command[0]} is not on this machine` : offline ? 'a package is not in the local cache' : r.ended ? `${r.ended} after ${r.ms} ms` : status === 'failed' ? r.text.trim().split('\n').slice(-3).join(' | ').slice(-400) : null;
    if (status === 'passed' && tests?.failed) { status = 'failed'; reason = `${tests.failed} tests failed`; }
    if (status === 'passed' && device && !deviceMatches(device, s.device)) {
      status = device.seen ? 'failed' : 'blocked';
      reason = device.seen ? `${device.seen} does not match the requested ${s.device} device` : `no ${s.device} device was observed`;
    }
    results.push({
      ...base, status, reason, ms: r.ms, outputSha256: r.sha256, tests, diskBytes: disk(), ...(device ? { device } : {}),
    });
  }
  return results;
}
const verdictOf = (r) => (r.pullRequests.some((p) => p.status === 'conflict') ? 'conflict' : r.stages.some((s) => s.status === 'failed') || r.packages.missing.length || r.unlocked.length ? 'failed'
  : r.pullRequests.some((p) => p.moved || !['merged', 'already there'].includes(p.status)) || r.stages.some((s) => s.status !== 'passed') ? 'incomplete' : 'complete');

// One rehearsal.

let clean = () => {};
export async function rehearse(source, text, { mode = 'merge', wanted = [], product = null, out = null, keep = false } = {}) {
  const m = readManifest(text), scratch = mkdtempSync(join(tmpdir(), 'sceno-stack-')), folder = join(scratch, 'repository'), home = join(scratch, 'home'), timing = {}, start = performance.now();
  clean = () => { for (const stop of running) stop('cancelled'); if (!keep) rmSync(scratch, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); };
  try {
    order(m.pullRequests);
    const known = new Set([...m.stages.map((s) => s.id), 'locks']);
    if (wanted !== 'all') for (const w of wanted) if (!known.has(w)) refuse('STAGE', `there is no stage ${w}`);
    if (mode === 'candidate' && !m.candidate) refuse('MANIFEST', 'it names no candidate');
    mkdirSync(home); mkdirSync(folder);
    if (out) mkdirSync(out, { recursive: true });
    const own = gitIn(source, home), here = gitIn(folder, home);
    here.git('init', '-q');
    // Reads the objects of the other repository, and writes its own ones only here.
    writeFileSync(join(folder, '.git/objects/info/alternates'), `${resolve(source, own.git('rev-parse', '--git-path', 'objects'))}\n`);
    const known_ = inspect(here, m, own);
    timing.inspectMs = Math.round(performance.now() - start);
    let results;
    if (mode === 'candidate') {
      if (!known_.within(m.model.base, m.candidate.head)) refuse('CANDIDATE_BASE', 'the model base is not in the candidate');
      here.git('checkout', '-q', '--detach', m.candidate.head);
      results = order(m.pullRequests).map((p) => { const f = known_.facts[p.number], there = known_.within(p.head, 'HEAD'); return { number: p.number, branch: p.branch, head: p.head, incorporates: f.incorporates, containsDeclaredBase: f.containsDeclaredBase, behind: f.behind, moved: f.moved, status: there ? 'already there' : 'not included' }; });
    } else results = mergeAll(here, m, known_);
    timing.mergeMs = Math.round(performance.now() - start) - timing.inspectMs;
    const tree = here.git('rev-parse', 'HEAD^{tree}'), found = discover(here, tree), expected = [...new Set(m.pullRequests.flatMap((p) => p.packages))].sort();
    const receipt = {
      schema: RECEIPT, manifestSha256: sha256(text), mode, model: m.model, product: m.product, candidate: { commit: here.git('rev-parse', 'HEAD'), tree }, pullRequests: results,
      packages: { expected, found: found.packages, missing: expected.filter((e) => !(e in found.packages)) }, locks: found.locks, unlocked: found.unlocked,
      stages: await stages(m, wanted, { folder, home, product: product && resolve(product), out, found, scratch }),
      host: { platform: platform(), arch: arch(), cpu: cpus()[0]?.model ?? 'unknown', cores: cpus().length, memoryBytes: totalmem(), node: process.version }, timing: { ...timing, totalMs: Math.round(performance.now() - start) }, at: new Date().toISOString(),
    };
    return { ...receipt, verdict: verdictOf(receipt), ...(keep ? { keptAt: scratch } : {}) };
  } finally { clean(); clean = () => {}; }
}

/** Why a receipt does not count. Everything that Git can say is worked out again from the commits. */
export function verify(source, text, r) {
  const m = readManifest(text), wrong = [], { git, ok, lines, run } = gitIn(source, tmpdir()), at = { git, ok, lines, run };
  if (r.schema !== RECEIPT) return ['another schema'];
  if (r.manifestSha256 !== sha256(text)) wrong.push('made for another manifest');
  for (const p of m.pullRequests) {
    const matching = r.pullRequests?.filter((y) => y.number === p.number) ?? [];
    if (matching.length !== 1 || matching[0].head !== p.head) wrong.push(`${p.number}: another head than the manifest names`);
  }
  if (r.product?.pinned !== m.product.pinned || r.product?.candidate !== m.product.candidate || r.model?.base !== m.model.base) wrong.push('another product or base');
  const required = [...m.stages];
  if (r.mode === 'candidate' && m.candidate) {
    const tree = ok('cat-file', '-e', m.candidate.head) ? git('rev-parse', `${m.candidate.head}^{tree}`) : null;
    if (r.candidate?.commit !== m.candidate.head || r.candidate?.tree !== tree) wrong.push('another commit or tree than the candidate');
    if (!ok('merge-base', '--is-ancestor', m.model.base, m.candidate.head)) wrong.push('the model base is not in the candidate');
    if (tree) {
      const found = discover(at, tree);
      for (const l of new Set([...Object.keys(found.locks), ...Object.keys(r.locks ?? {})])) if (found.locks[l] !== r.locks?.[l]) wrong.push(`${l} is not the lock of this tree`);
      const expected = [...new Set(m.pullRequests.flatMap((x) => x.packages))].sort();
      const missing = expected.filter((p) => !(p in found.packages));
      for (const p of missing) wrong.push(`${p} is not in this tree`);
      const reported = r.packages?.found ?? {};
      if (JSON.stringify(r.packages?.expected) !== JSON.stringify(expected) || JSON.stringify(r.packages?.missing) !== JSON.stringify(missing)
        || [...new Set([...Object.keys(found.packages), ...Object.keys(reported)])].some((p) => reported[p] !== found.packages[p])) wrong.push('another package inventory than this tree');
      for (const f of found.unlocked) wrong.push(`${f} has no Cargo lock`);
      for (const p of m.pullRequests) if (!ok('merge-base', '--is-ancestor', p.head, m.candidate.head)) wrong.push(`${p.number} is not in the candidate`);
      required.push(...lockStages(found.locks));
    }
  } else wrong.push('only the candidate can carry checks: a merge without a person solves no conflict');
  for (const s of required) {
    const matching = r.stages?.filter((y) => y.id === s.id) ?? [], x = matching[0];
    if (matching.length > 1) { wrong.push(`${s.id}: ${matching.length} reports, not one`); continue; }
    if (!x || x.status !== 'passed') { wrong.push(`${s.id}: ${x?.status ?? 'left out'}`); continue; }
    if (x.command !== s.command.join(' ')) wrong.push(`${s.id}: another command`);
    if (x.folder !== (s.folder ?? '.')) wrong.push(`${s.id}: another folder`);
    if (!/^[0-9a-f]{64}$/.test(x.outputSha256 ?? '')) wrong.push(`${s.id}: no digest of its output`);
    if (x.tests?.failed) wrong.push(`${s.id}: ${x.tests.failed} failed`);
    if (s.device === 'hardware' && !deviceMatches(x.device, s.device)) wrong.push(`${s.id}: ${x.device?.seen ?? 'no device'} is no hardware`);
    if (s.device === 'software' && !deviceMatches(x.device, s.device)) wrong.push(`${s.id}: no software device was observed`);
  }
  if (r.verdict !== 'complete' && !wrong.length) wrong.push(`its own verdict is ${r.verdict}`);
  return wrong;
}

/** Newest heads and bases from GitHub. The packages, stages and declared order stay as people wrote them. */
function refresh(file) {
  const m = readManifest(readFileSync(file, 'utf8'));
  if (m.inventory) refuse('MANIFEST', 'freeze a new inventory before changing the inputs of this replay');
  const ask = (path) => { const r = spawnSync('gh', ['api', path], { encoding: 'utf8', maxBuffer: MOST }); return r.status === 0 ? JSON.parse(r.stdout) : refuse('GITHUB', r.stderr.trim() || 'gh is not on this machine'); };
  const changed = [], take = (p, number) => { const now = ask(`repos/${m.repository}/pulls/${number}`); if (now.state !== 'open') changed.push(`${number} is ${now.merged ? 'merged' : 'closed'}: take it out`); if (now.head.sha !== p.head) changed.push(`${number}: ${short(p.head)} is now ${short(now.head.sha)}`); return now; };
  for (const p of m.pullRequests) { const now = take(p, p.number); p.head = now.head.sha; p.base = now.base.sha; p.branch = now.head.ref; p.baseBranch = now.base.ref; const on = m.pullRequests.find((x) => x.branch === p.baseBranch); if (on && !p.dependsOn.includes(on.number)) { p.dependsOn.push(on.number); changed.push(`${p.number} now stands on ${on.number}`); } }
  if (m.candidate) m.candidate.head = take(m.candidate, m.candidate.pullRequest).head.sha;
  writeFileSync(file, `${JSON.stringify(m, null, 1)}\n`);
  console.log(changed.length ? changed.join('\n') : 'nothing changed');
}

function compareInventory(m, open) {
  if (!m.inventory || !Array.isArray(open)) refuse('MANIFEST', 'the replay needs an inventory and a saved list of open pull requests');
  const frozen = new Map(m.inventory.filter((p) => p.disposition !== 'already-on-main').map((p) => [p.number, p]));
  const seen = new Set(), problems = [];
  for (const { number, base, head } of open) {
    const prior = frozen.get(number);
    if (seen.has(number)) problems.push(`#${number}: repeated in the open listing`);
    if (!prior) problems.push(`#${number}: missing from the frozen inventory`);
    else if (prior.head !== head?.sha || prior.base !== base?.sha || prior.branch !== head?.ref || prior.baseBranch !== base?.ref) problems.push(`#${number}: head or base changed`);
    seen.add(number);
  }
  for (const number of frozen.keys()) if (!seen.has(number)) problems.push(`#${number}: no longer in the open listing`);
  return problems;
}

async function fixture() {
  const at = mkdtempSync(join(tmpdir(), 'sceno-stack-fixture-'));
  try {
    const { git } = gitIn(at, at), put = (f, text) => { mkdirSync(dirname(join(at, f)), { recursive: true }); writeFileSync(join(at, f), text); };
    const commit = (from, files) => { git('checkout', '-q', '--detach', from); for (const [f, t] of Object.entries(files)) put(f, t); git('add', '-A'); git('commit', '-q', '-m', 'step'); return git('rev-parse', 'HEAD'); };
    git('init', '-q'); put('a.txt', 'a\n'); git('add', '-A'); git('commit', '-q', '-m', 'base');
    const base = git('rev-parse', 'HEAD'), one = commit(base, { 'one/pyproject.toml': '[project]\nname = "one"\n' }), two = commit(one, { 'two.txt': '2\n' }), three = commit(base, { 'three.txt': '3\n' }), pr = (number, head, dependsOn = [], packages = []) => ({ number, branch: `b${number}`, head, baseBranch: 'main', base, dependsOn, packages });
    const text = JSON.stringify({ schema: MANIFEST, model: { base }, product: { pinned: 'a'.repeat(40), candidate: 'b'.repeat(40) }, pullRequests: [pr(2, two, [1]), pr(1, one, [], ['python:one']), pr(3, three)], stages: [{ id: 'files', needs: [], command: ['test', '-f', 'three.txt'], timeoutMs: 10_000 }] });
    const [a, b] = [await rehearse(at, text, { wanted: 'all' }), await rehearse(at, text, { wanted: 'all' })];
    if (a.verdict !== 'complete' || a.candidate.commit !== b.candidate.commit) throw new Error(`the fixture gave ${a.verdict}, ${a.candidate.commit} and ${b.candidate.commit}`);
    console.log(`fixture: ${a.pullRequests.map((p) => `${p.number} ${p.status}`).join(', ')}; the same tree twice, ${a.candidate.tree}`);
  } finally { rmSync(at, { recursive: true, force: true }); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), has = (n) => args.includes(n), value = (n) => { const i = args.indexOf(n); return i < 0 ? undefined : args[i + 1]; };
  for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143]]) process.on(signal, () => { clean(); process.exit(code); });
  try {
    const file = value('--manifest'), source = value('--repository') ?? process.cwd();
    if (has('--fixture')) await fixture();
    else if (!file) refuse('USAGE', 'see the first lines of scripts/rehearse-stack.mjs');
    else if (value('--inventory')) {
      const issues = compareInventory(readManifest(readFileSync(file, 'utf8')), JSON.parse(readFileSync(value('--inventory'), 'utf8')));
      console.log(issues.length ? issues.join('\n') : 'Every open pull request matches the frozen inventory.');
      process.exitCode = issues.length ? 1 : 0;
    }
    else if (has('--refresh')) refresh(file);
    else if (value('--verify')) { const wrong = verify(source, readFileSync(file, 'utf8'), JSON.parse(readFileSync(value('--verify'), 'utf8'))); console.log(wrong.length ? wrong.map((w) => `does not count: ${w}`).join('\n') : 'the receipt counts'); process.exitCode = wrong.length ? 1 : 0; }
    else {
      if (!has('--offline')) refuse('USAGE', 'a rehearsal runs with --offline. Fetch before it');
      const mode = value('--mode') ?? 'merge', out = value('--out'), list = value('--stages');
      if (!['merge', 'candidate'].includes(mode)) refuse('USAGE', 'the mode is merge or candidate');
      const r = await rehearse(source, readFileSync(file, 'utf8'), { mode, wanted: list === 'all' ? 'all' : (list?.split(',') ?? []), product: value('--product') ?? null, out: out ? resolve(out) : null, keep: has('--keep') });
      if (out) {
        writeFileSync(join(out, 'receipt.json'), `${JSON.stringify(r, null, 1)}\n`);
        for (const p of r.pullRequests) if (!['merged', 'already there'].includes(p.status)) console.log(`${p.number} ${p.status}: ${p.first ? `${p.first.path}, between ${p.first.owners.join(', ')}\n    ${p.first.reproduce}` : p.reason ?? ''}`);
        for (const s of r.stages) console.log(`${s.id}: ${s.status}${s.tests ? `, ${s.tests.passed} passed, ${s.tests.failed} failed, ${s.tests.skipped} skipped` : ''}${s.reason ? `. ${s.reason}` : ''}`);
        if (r.keptAt) console.log(`kept: ${r.keptAt}\nremove it with: rm -r ${r.keptAt}`);
        console.log(`${r.verdict}, tree ${r.candidate.tree}`);
      } else console.log(JSON.stringify(r, null, 1));
      process.exitCode = r.verdict === 'complete' ? 0 : 1;
    }
  } catch (e) {
    if (!(e instanceof Refused)) throw e;
    console.error(`refused ${e.code}: ${e.message}`); process.exitCode = 2;
  }
}
