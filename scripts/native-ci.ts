// The steps of .github/workflows/native.yml that are more than one command.
//   node bin/run.mjs scripts/native-ci.ts plan                    which parts are on this branch, as name=true lines
//   node bin/run.mjs scripts/native-ci.ts folders <job>           where its locks are
//   node bin/run.mjs scripts/native-ci.ts supply <job> <folder>   locks, licences and a list of the parts
//   node bin/run.mjs scripts/native-ci.ts repeat <job> <folder>   builds twice and compares the files
//   node bin/run.mjs scripts/native-ci.ts report <job> <folder>   writes <folder>/<job>.report.json
//   node bin/run.mjs scripts/native-ci.ts hardware <folder>       looks for a GPU; exits with 1 without one
//   node bin/run.mjs scripts/native-ci.ts collect <folder>        checks that all reports are there and true
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256 } from '../src/core/digest.ts';
import { declined } from '../src/native/review.ts';
import { absentProblems, cargoLock, type Expected, type Installed, installedLicences, licenceProblems, type Locked, lockProblems, REPORT, type Report, reportProblems, sbom, uvLock } from '../src/native/supply.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
interface Job { readonly kind: 'cargo' | 'pypi' | 'node'; readonly marker: string; readonly folders: () => string[] }
const GPU = 'native/crates/sceno-gpu';
/** Folders with a Cargo.lock: the workspace, and crates that keep a lock of their own. */
const cargoFolders = (): string[] => spawnSync('git', ['-C', root, 'ls-files', '--', 'native/Cargo.lock', 'native/**/Cargo.lock'], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean).map(dirname).sort();
export const JOBS: Readonly<Record<string, Job>> = {
  rust: { kind: 'cargo', marker: 'native/Cargo.toml', folders: () => cargoFolders().filter((f) => f !== GPU) },
  'software-gpu': { kind: 'cargo', marker: `${GPU}/Cargo.toml`, folders: () => [GPU] },
  python: { kind: 'pypi', marker: 'ml/pyproject.toml', folders: () => ['ml'] },
  protocol: { kind: 'node', marker: 'contracts/native-compute/protocol.v1.json', folders: () => [] },
};
export const locksOf = (job: Job): string[] => job.folders().map((f) => `${f}/${job.kind === 'pypi' ? 'uv.lock' : 'Cargo.lock'}`);
const at = (path: string): string => join(root, path);
function run(command: string, args: string[], cwd: string, env: Record<string, string> = {}): string {
  const r = spawnSync(command, args, { cwd, encoding: 'utf8', maxBuffer: 2 ** 28, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'inherit'] });
  if (r.status !== 0) throw new Error(`${command} ${args.join(' ')}: ${r.error?.message ?? `exit ${String(r.status)}`}`);
  return r.stdout;
}
const write = (folder: string, name: string, value: unknown): void => { mkdirSync(folder, { recursive: true }); writeFileSync(join(folder, name), `${JSON.stringify(value, null, 1)}\n`); };
const read = (path: string): unknown => JSON.parse(readFileSync(path, 'utf8')) as unknown;
const commit = (): string => run('git', ['rev-parse', 'HEAD'], root).trim();

function toolchain(job: Job): Record<string, string> {
  if (job.kind === 'cargo') return Object.fromEntries(job.folders().map((f) => [`rustc in ${f}`, /^release: (.*)$/m.exec(run('rustc', ['--version', '--verbose'], at(f)))?.[1] ?? '']));
  if (job.kind === 'pypi') return { python: run('uv', ['run', '--locked', 'python', '-c', 'import sys; print("%d.%d" % sys.version_info[:2])'], at('ml')).trim(), uv: run('uv', ['--version'], at('ml')).split(' ')[1]?.trim() ?? '' };
  return { node: process.version };
}
/** What the files of this repository ask for. */
function wanted(job: Job): Record<string, string> {
  if (job.kind === 'pypi') return { python: readFileSync(at('ml/.python-version'), 'utf8').trim(), uv: /uv==(\S+)/.exec(readFileSync(at('.github/native/uv.txt'), 'utf8'))?.[1] ?? '' };
  if (job.kind !== 'cargo') return {};
  return Object.fromEntries(job.folders().map((f) => {
    const file = [`${f}/rust-toolchain.toml`, 'native/rust-toolchain.toml'].find((p) => existsSync(at(p)));
    return [`rustc in ${f}`, file ? (/^channel = "(.*)"$/m.exec(readFileSync(at(file), 'utf8'))?.[1] ?? '') : 'a version in rust-toolchain.toml'];
  }));
}
const locks = (job: Job): Record<string, string> => Object.fromEntries(locksOf(job).map((l) => [l, existsSync(at(l)) ? sha256(readFileSync(at(l))) : 'missing']));

const PYTHON_LICENCES = `
import importlib.metadata as m, json, re
names = {"Apache Software License": "Apache-2.0", "MIT License": "MIT", "BSD License": "BSD-3-Clause", "ISC License (ISCL)": "ISC", "Python Software Foundation License": "PSF-2.0", "Mozilla Public License 2.0 (MPL 2.0)": "MPL-2.0"}
out = {}
for d in m.distributions():  # a folder that is on the path twice shows its packages twice
    meta = d.metadata
    text = meta.get("License-Expression") or ""
    if not text:
        kinds = {names.get(c.split(" :: ")[-1], c.split(" :: ")[-1]) for c in meta.get_all("Classifier") or [] if c.startswith("License ::")} - {"OSI Approved"}
        short = (meta.get("License") or "").strip()
        text = " AND ".join(sorted(kinds)) or (short if re.fullmatch(r"[A-Za-z0-9.+ -]{1,60}", short) else "")
    out[str(d.locate_file("")) + "|" + meta["Name"] + "|" + d.version] = {"name": re.sub(r"[-_.]+", "-", meta["Name"]).lower(), "version": d.version, "licence": text}
print(json.dumps(list(out.values())))
`;
function supply(job: Job, folder: string): { packages: Locked[]; licences: Map<string, string>; used: Locked[]; other: string[] } {
  const lock = readFileSync(at(`${folder}/${job.kind === 'pypi' ? 'uv.lock' : 'Cargo.lock'}`), 'utf8');
  if (job.kind === 'cargo') {
    // A lock names the optional parts too, so their licences have to be read with it.
    const meta = JSON.parse(run('cargo', ['metadata', '--locked', '--all-features', '--format-version', '1'], at(folder))) as { packages: { name: string; version: string; license: string | null }[] };
    const packages = cargoLock(lock);
    return { packages, used: packages, other: [], licences: new Map(meta.packages.map((p) => [`${p.name} ${p.version}`, p.license ?? ''])) };
  }
  const packages = uvLock(lock), found = JSON.parse(run('uv', ['run', '--locked', 'python', '-c', PYTHON_LICENCES], at(folder))) as Installed[], { licences, problems } = installedLicences(found);
  // Packages for another system are in the lock and not here, so their licence cannot be read.
  return { packages, licences, used: packages.filter((p) => p.own || licences.has(`${p.name} ${p.version}`)), other: [...problems, ...absentProblems(lock, (id) => licences.has(id))] };
}
/** Python locks that this job does not install, such as the one for NVIDIA. Their digests and declined versions can be checked, and their licences cannot. */
const otherLocks = (): string[] => spawnSync('git', ['-C', root, 'ls-files', '--', 'ml/**/uv.lock'], { encoding: 'utf8' }).stdout.split('\n').filter((f) => f && f !== 'ml/uv.lock').sort();

/** Programs and libraries that others load, by name. Always from an empty folder of the same name: generated code can carry the path of its folder. */
function build(folder: string, target: string): Record<string, string> {
  rmSync(target, { recursive: true, force: true });
  // Without a flag Cargo builds the libraries and programs that there are. With --lib it stops where a workspace has none.
  const text = [[], ['--examples']].map((only) => run('cargo', ['build', '--release', '--locked', '--workspace', ...only, '--message-format=json'], at(folder), { CARGO_TARGET_DIR: target })).join('\n');
  const files = text.split('\n').filter(Boolean).map((l) => JSON.parse(l) as { reason: string; filenames?: string[]; target?: { crate_types: string[] } })
    .filter((m) => m.reason === 'compiler-artifact' && m.target?.crate_types.some((t) => ['bin', 'cdylib', 'staticlib'].includes(t)))
    .flatMap((m) => m.filenames ?? []).filter((f) => !/\/build\/|\.(rlib|rmeta|d)$/.test(f));
  return Object.fromEntries(files.map((f) => [basename(f), sha256(readFileSync(f))]).sort());
}

export function expected(sha: string): Expected {
  return { commit: sha, jobs: Object.fromEntries(Object.entries(JOBS).map(([name, job]) => { const present = existsSync(at(job.marker)); return [name, { present, toolchain: present ? wanted(job) : {}, locks: present ? locks(job) : {} }]; })) };
}
function finish(problems: readonly string[], good: string): void {
  if (problems.length) { console.error(problems.map((p) => `- ${p}`).join('\n')); process.exitCode = 1; } else console.log(good);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [command, ...rest] = process.argv.slice(2);
  const name = rest.length > 1 ? (rest[0] as string) : '', folder = resolve(rest.at(-1) ?? '.'), job = JOBS[name];
  if (name && !job) throw new Error(`no job ${name}`);
  if (command === 'plan') for (const [n, j] of Object.entries(JOBS)) console.log(`${n}=${String(existsSync(at(j.marker)))}`);
  else if (command === 'folders' && JOBS[rest[0] ?? '']) console.log((JOBS[rest[0] as string] as Job).folders().join('\n'));
  else if (command === 'supply' && job) {
    const kind = job.kind as 'cargo' | 'pypi', problems: string[] = [], good: string[] = [], seen: unknown[] = [];
    for (const f of job.folders()) {
      const { packages, licences, used, other } = supply(job, f), own = [...lockProblems(kind, packages), ...other, ...licenceProblems(kind, used, licences)].map((p) => `${f}: ${p}`);
      const notRead = packages.filter((p) => !used.includes(p)).map((p) => `${p.name} ${p.version}`);
      write(folder, `${f.replaceAll('/', '.')}.cdx.json`, sbom(kind, packages, licences));
      seen.push({ folder: f, packages: packages.length, licencesRead: used.length, notRead, problems: own });
      problems.push(...own);
      good.push(`${f}: ${packages.length} packages, all locked with a digest; the licence of ${used.length} was read.${notRead.length ? ` Not for this system: ${notRead.join(', ')}.` : ''}`);
    }
    for (const l of kind === 'pypi' ? otherLocks() : []) {
      const packages = uvLock(readFileSync(at(l), 'utf8')), own = [...lockProblems(kind, packages), ...packages.flatMap((p) => { const no = declined(kind, p); return no ? [`${p.name} ${p.version}: ${no}`] : []; })].map((p) => `${l}: ${p}`);
      seen.push({ folder: dirname(l), packages: packages.length, licencesRead: 0, notRead: packages.map((p) => `${p.name} ${p.version}`), problems: own });
      problems.push(...own);
      good.push(`${dirname(l)}: ${packages.length} packages, all locked with a digest. It is not installed here, so NO licence was read.`);
    }
    write(folder, `${name}.licences.json`, seen);
    finish(problems, good.join('\n'));
  } else if (command === 'repeat' && job) {
    const outputs: Record<string, string> = {}, problems: string[] = [];
    for (const f of job.folders()) {
      const first = build(f, join(folder, 'twice')), second = build(f, join(folder, 'twice'));
      for (const n of new Set([...Object.keys(first), ...Object.keys(second)])) { if (first[n] !== second[n]) problems.push(`${f}: ${n}: two builds of the same source differ`); outputs[`${f}: ${n}`] = first[n] ?? 'missing'; }
    }
    rmSync(join(folder, 'twice'), { recursive: true, force: true });
    write(folder, `${name}.outputs.json`, outputs);
    finish(Object.keys(outputs).length ? problems : ['nothing was built'], `${Object.keys(outputs).length} files are the same in both builds.`);
  } else if (command === 'report' && job) {
    const present = existsSync(at(job.marker)), outputs = join(folder, `${name}.outputs.json`);
    const report: Report = {
      schema: REPORT, job: name, commit: commit(), status: present ? 'passed' : 'absent', reason: present ? null : `${job.marker} is not on this branch`,
      toolchain: present ? toolchain(job) : {}, locks: present ? locks(job) : {}, outputs: existsSync(outputs) ? (read(outputs) as Record<string, string>) : {},
    };
    write(folder, `${name}.report.json`, report);
  } else if (command === 'hardware') {
    const seen = spawnSync('nvidia-smi', ['--query-gpu=name,driver_version,memory.total', '--format=csv,noheader'], { encoding: 'utf8' });
    const gpu = seen.status === 0 ? seen.stdout.trim() : '', reason = gpu ? null : 'no NVIDIA GPU answered on this machine';
    write(folder, 'hardware.report.json', { schema: REPORT, job: 'hardware', commit: commit(), status: gpu ? 'passed' : 'blocked', reason, toolchain: gpu ? { gpu } : {}, locks: {}, outputs: {} } satisfies Report);
    finish(reason ? [`hardware: blocked: ${reason}. This is not a result.`] : [], gpu);
  } else if (command === 'collect') {
    // Without any report there is no folder, as in a run that a newer commit stopped.
    const reports = (existsSync(folder) ? readdirSync(folder) : []).filter((f) => f.endsWith('.report.json')).map((f) => read(join(folder, f)) as Report);
    for (const r of reports) console.log(`${r.job}: ${r.status}${r.reason ? `, ${r.reason}` : ''}`);
    const want = expected(commit()), problems = reportProblems(reports, want);
    for (const r of reports) {
      if (r.status !== 'passed' || !want.jobs[r.job]?.present || !['rust', 'python'].includes(r.job)) continue;
      const files = Object.entries(r.outputs ?? {});
      if (!files.length || files.some(([, digest]) => !/^[0-9a-f]{64}$/.test(digest))
        || (r.job === 'python' && (files.length !== 1 || !files[0]?.[0].endsWith('.whl')))) {
        problems.push(`${r.job}: missing or invalid build digests`);
      }
    }
    finish(problems, 'All reports are there and belong to this commit.');
  } else throw new Error('see the first lines of scripts/native-ci.ts');
}
