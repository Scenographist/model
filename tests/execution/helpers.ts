import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Engineering, defineProfile, ProcessJobs, PROFILE_SCHEMA } from '../../src/execution/index.ts';
import type { ExecutionAuthority, JobRunner, Profile, Submission } from '../../src/execution/index.ts';
import { sha256 } from '../../src/policy/index.ts';
import { git } from '../../src/product/git.ts';
import { buildSyntheticRepo } from '../../src/testing/synthetic-repo.ts';
import { load } from '../admission/helpers.ts';

export const SRC = 'shared/lens/units.mjs';
export const TEST = 'shared/lens/units.test.mjs';
export const OTHER = 'shared/lens/other.test.mjs';
export const SEALED = 'shared/lens/sealed.mjs';
export const HARNESS = 'shared/lens/harness.mjs';

export const BROKEN = 'export const feet = (m) => m * 3;\nexport const metres = (cm) => cm / 100;\n';
export const FIXED = 'export const feet = (m) => m / 0.3048;\nexport const metres = (cm) => cm / 100;\n';
export const REGRESSION = `import { check } from './harness.mjs';\nimport { feet } from './units.mjs';\ncheck('one foot', () => feet(0.3048) === 1);\ncheck('zero', () => feet(0) === 0);\n`;
export const FILES: Readonly<Record<string, string>> = {
  [SRC]: BROKEN,
  [HARNESS]: `export const check = (name, f) => { let ok = false; try { ok = f() === true; } catch {} console.log(JSON.stringify({ case: name, ok })); if (!ok) process.exitCode = 1; };\n`,
  [OTHER]: `import { check } from './harness.mjs';\nimport { metres } from './units.mjs';\ncheck('centimetres', () => metres(250) === 2.5);\n`,
  [SEALED]: `import { feet } from './units.mjs';\nconsole.log(JSON.stringify([1, 2, 10].map((m) => feet(m).toFixed(6))));\n`,
  'README.md': '# synthetic\n',
};
export const ORACLE = sha256(`${JSON.stringify([1, 2, 10].map((m) => (m / 0.3048).toFixed(6)))}\n`);

const command = (script: string) => ({ script, timeoutMs: 10_000, memoryMb: 256 });
export const PROFILE: Profile = {
  schema: PROFILE_SCHEMA, source: [SRC], tests: [TEST], visible: [SRC, TEST, HARNESS, OTHER, SEALED],
  commands: { regression: command(TEST), other: command(OTHER), sealed: command(SEALED) }, regression: 'regression', unaffected: ['other'], sealed: 'sealed',
};

/** A patch between two sets of files on the synthetic base, made by git itself. */
export function patchFor(repo: string, base: string, before: Readonly<Record<string, string | Buffer | null>>, after: Readonly<Record<string, string | Buffer | null>>, act?: (dir: string) => void): Buffer {
  const dir = mkdtempSync(join(tmpdir(), 'sceno-patch-'));
  const run = (...args: string[]): Buffer => {
    const r = git(repo, args, { env: { GIT_INDEX_FILE: join(dir, 'index'), GIT_WORK_TREE: dir, GIT_DIR: join(repo, '.git') } });
    if (r.status !== 0) throw new Error(`git ${args[0]}: ${r.stderr}`);
    return r.stdout;
  };
  const put = (files: Readonly<Record<string, string | Buffer | null>>): string => {
    for (const [p, v] of Object.entries(files)) if (v === null) rmSync(join(dir, p)); else { run('version'); writeFileSync(join(dir, p), v); }
    run('--work-tree', dir, 'add', '-A', '--', '.', ':(exclude)index');
    return run('write-tree').toString().trim();
  };
  try {
    run('read-tree', base);
    run('--work-tree', dir, 'checkout-index', '-a', '-f');
    const one = put(before);
    act?.(dir);
    return run('diff', '--binary', '--full-index', '--no-renames', '--no-color', '--no-ext-diff', one, put(after));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
export { dirname };

export async function shop(o: { files?: Readonly<Record<string, string>>; profile?: Profile; jobs?: JobRunner } = {}) {
  const { product } = await load();
  const repo = buildSyntheticRepo([{ message: 'synthetic: units', files: { ...FILES, ...o.files } }]);
  process.once('exit', () => repo.dispose());
  const profile = o.profile ?? PROFILE;
  const s = { stop: false as unknown, profile: defineProfile(profile).digest as string | undefined, oracle: ORACLE as string | undefined, base: repo.head as string | undefined };
  const authority: ExecutionAuthority = { runner: 'runner-1', verifier: 'verifier-1', profileOf: () => s.profile, baseOf: () => s.base, oracleOf: () => s.oracle, stopped: () => s.stop };
  const jobs = o.jobs ?? new ProcessJobs(product);
  const engineering = new Engineering(jobs, authority);
  const testPatch = patchFor(repo.dir, repo.head, {}, { [TEST]: REGRESSION });
  const fix = (source: string): Buffer => patchFor(repo.dir, repo.head, { [TEST]: REGRESSION }, { [SRC]: source });
  const submission = (over: Partial<Submission> = {}): Submission => ({ taskId: 'units-1', repository: repo.dir, baseSha: repo.head, profile, testPatch, fixPatch: fix(FIXED), expectedFailures: ['one foot'], writer: 'agent-geometry-1', ...over });
  return { product, repo, s, authority, jobs, engineering, submission, testPatch, fix };
}
