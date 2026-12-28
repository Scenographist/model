/**
 * Every test that is skipped in a run without the product, and why. The list is
 * contracts/testing/skips.v1.json; this compares it with a real run.
 *
 *   node bin/run.mjs scripts/skips.ts            run the suite as CI does and compare
 *   SCENO_BPY_PYTHON=P node bin/run.mjs scripts/skips.ts --with-renderer
 *                                                the same with an offline renderer: what only waits for it has to run, and nothing else
 *   node bin/run.mjs scripts/skips.ts --from F   compare the events of scripts/skip-reporter.mjs in F
 *   node bin/run.mjs scripts/skips.ts --write    run, then renew the names; needs, issue and remedy stay as they are
 */
import { spawnSync } from 'node:child_process';
import { globSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface Skip { readonly test: string; readonly file: string; readonly reason: string; readonly group: boolean }
export interface Entry {
  file: string;
  /** Names of single tests, and of groups whose inner tests are not counted until the group runs. */
  tests: string[]; groups: string[];
  /** What the test itself says. */
  reasons: string[];
  /** What it needs to run. */
  needs: string[];
  issue: number;
  /** What was seen when everything was there. */
  status: string;
  remedy: string;
  /** What is skipped even with an offline renderer, and what it says then. */
  withRenderer?: { tests: string[]; reasons: string[] };
}
export interface Inventory { schema: 'sceno.model.skipped-tests/v1'; note: string; entries: Entry[] }
export interface Totals { readonly skipped: number; readonly todo: number; readonly failed: number; readonly cancelled: number }
export interface Failure { readonly failed: string; readonly file: string | null; readonly why: string }

const root = fileURLToPath(new URL('../', import.meta.url)), LIST = join(root, 'contracts/testing/skips.v1.json');

export function readEvents(text: string): { skips: Skip[]; failures: Failure[]; totals: Totals | null } {
  const lines = text.split('\n').filter(Boolean).map((l) => JSON.parse(l) as Skip | Failure | { totals: Totals | null });
  const last = lines.at(-1);
  return { skips: lines.filter((l): l is Skip => 'test' in l), failures: lines.filter((l): l is Failure => 'failed' in l), totals: last && 'totals' in last ? last.totals : null };
}

export function problemsOf(list: Inventory, skips: readonly Skip[], totals: Totals | null): string[] {
  const out: string[] = [], key = (s: { file: string; test: string }): string => `${s.file}: ${s.test}`;
  if (!totals) return ['The test totals are missing'];
  if (totals.failed || totals.cancelled) out.push(`${totals.failed + totals.cancelled} tests failed or were cut off, so this run proves nothing about skips`);
  const single = skips.filter((s) => !s.group).length;
  if (single !== totals.skipped + totals.todo) out.push(`The run counted ${totals.skipped + totals.todo} skipped tests, but ${single} were named`);
  const listed = new Map<string, { e: Entry; group: boolean }>(list.entries.flatMap((e) => [...e.tests.map((test) => [key({ file: e.file, test }), { e, group: false }] as const), ...e.groups.map((test) => [key({ file: e.file, test }), { e, group: true }] as const)]));
  const seen = new Set<string>();
  for (const s of skips) {
    const k = key(s), x = listed.get(k);
    if (seen.has(k)) out.push(`Skipped twice under one name: ${k}`);
    seen.add(k);
    if (!s.reason) out.push(`Skipped without a reason: ${k}`);
    if (!x) out.push(`Skipped, but not on the list: ${k}`);
    else if (x.group !== s.group || !x.e.reasons.includes(s.reason)) out.push(`Skipped for another reason than the list gives: ${k}`);
  }
  for (const k of listed.keys()) if (!seen.has(k)) out.push(`On the list, but it ran or is gone: ${k}`);
  for (const e of list.entries) if (!e.needs.length || !e.issue || !e.status || !e.remedy) out.push(`Not explained: ${e.file}`);
  return out;
}

export function renew(list: Inventory, skips: readonly Skip[]): Inventory {
  const files = [...new Set(skips.map((s) => s.file))].sort();
  return { ...list, entries: files.map((file) => {
    const mine = skips.filter((s) => s.file === file), old = list.entries.find((e) => e.file === file), names = (group: boolean) => mine.filter((s) => s.group === group).map((s) => s.test).sort();
    return { file, tests: names(false), groups: names(true), reasons: [...new Set(mine.map((s) => s.reason))].sort(), needs: old?.needs ?? [], issue: old?.issue ?? 0, status: old?.status ?? '', remedy: old?.remedy ?? '', ...(old?.withRenderer ? { withRenderer: old.withRenderer } : {}) };
  }) };
}

/** What is left of the list where an offline renderer is there: the tests that only wait for it have to run. */
export function withRenderer(list: Inventory): Inventory {
  const waits = (e: Entry): boolean => e.reasons.every((r) => r.startsWith('SCENO_BPY_PYTHON '));
  return { ...list, entries: list.entries.flatMap((e) => !waits(e) ? [e] : e.withRenderer ? [{ ...e, ...e.withRenderer, groups: [] }] : []) };
}

function run(renderer: boolean): string {
  const dir = mkdtempSync(join(tmpdir(), 'skips-')), file = join(dir, 'events.jsonl'), env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of ['SCENO_PRODUCT_PATH', 'SCENO_PRODUCT_MODULES', 'SCENO_PLAYWRIGHT', 'CLOUDFLARE_ALL_BRANCHES', ...(renderer ? [] : ['SCENO_BPY_PYTHON'])]) delete env[k];
  try {
    const r = spawnSync(process.execPath, [join(root, 'bin/run-tests.mjs'), `--test-reporter=${join(root, 'scripts/skip-reporter.mjs')}`, '--test-reporter-destination=stdout', `--test-reporter-destination=${file}`, ...globSync('tests/**/*.test.ts', { cwd: root }).sort()], { cwd: root, env, stdio: ['ignore', 'ignore', 'inherit'] });
    if (r.error) throw r.error;
    return readFileSync(file, 'utf8');
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), from = args.indexOf('--from'), renderer = args.includes('--with-renderer');
  if (renderer && (args.includes('--write') || !process.env.SCENO_BPY_PYTHON)) { console.error('--with-renderer needs SCENO_BPY_PYTHON and does not go with --write'); process.exit(2); }
  const { skips, failures, totals } = readEvents(from >= 0 ? readFileSync(args[from + 1]!, 'utf8') : run(renderer));
  let list = JSON.parse(readFileSync(LIST, 'utf8')) as Inventory;
  if (args.includes('--write')) { list = renew(list, skips); writeFileSync(LIST, `${JSON.stringify(list, null, 1)}\n`); }
  if (renderer) list = withRenderer(list);
  const found = problemsOf(list, skips, totals), n = (k: 'tests' | 'groups'): number => list.entries.reduce((a, e) => a + e[k].length, 0);
  for (const p of found) console.error(p);
  for (const f of failures) console.error(`Failed or cut off: ${f.file ?? '-'}: ${f.failed}: ${f.why}`);
  console.log(`${n('tests')} skipped tests and ${n('groups')} skipped groups in ${list.entries.length} files are listed; ${found.length} problems.`);
  if (found.length) process.exitCode = 1;
}
