/**
 * Runs the whole connector conformance suite on this checkout and prints one
 * table by area. Everything runs on the simulator. Two compositions, six
 * profiles, plus the suites for writes, releases, recovery and local tools.
 *
 *   node bin/run.mjs scripts/measure-conformance.ts [file for the JSON]
 *
 * A row that belongs to no profile is counted once for each composition.
 */
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadErrorMap, loadExpectations, loadRequests, runConformance, type Row } from '../src/cloudflare/verification/conformance/index.ts';
import { loadSiblings } from '../tests/cloudflare/verification/conformance/siblings.ts';

const HERE = 'contracts/cloudflare/verification/conformance/', JOBS = 4;
const COMPOSITIONS = ['stand-in', 'identity'] as const, EXTRA = ['writes', 'releases', 'recoveries', 'locals', 'planners', 'optional', 'optional-identity'] as const;
/** Each check belongs to one area, so the areas add up to the whole. */
export const AREAS: Readonly<Record<string, readonly string[]>> = {
  'Read-only operations': ['success', 'one-of-many'],
  'Contract compliance': ['coverage', 'provider-request', 'errors', 'deadline', 'cancellation'],
  Refusal: ['closed-input', 'invalid-target', 'not-a-tool'],
  Authentication: ['dead-credential'],
  'Permission requirements': ['grant-source', 'missing-scope', 'approval-to-read'],
  'Redaction and audit': ['redaction', 'audit'],
  'Cross-project isolation': ['isolation', 'provider-mixup'],
  'Rate limiting and retries': ['retry-after', 'recovers'],
  Pagination: ['pagination'],
  'Write policy in the reading suite': ['approval', 'single-use', 'drift', 'lost-answer'],
  'Operations the suite cannot drive': ['behaviour'],
};
const AREA_OF = new Map(Object.entries(AREAS).flatMap(([a, checks]) => checks.map((c) => [c, a] as const)));
const EXTRA_AREA = { writes: 'Write operations', releases: 'Deployment to development', recoveries: 'Production release and rollback', locals: 'Jobs, usage and health', planners: 'Planning and validating a change', optional: 'Optional services, switched on (stand-in)', 'optional-identity': 'Optional services, switched on (identity)' } as const;

export interface Count { tested: number; failed: number; blocked: number; notApplicable: number }
const none = (): Count => ({ tested: 0, failed: 0, blocked: 0, notApplicable: 0 });

/** Counts each row once. The same row from two profiles' runs has the same key. */
export function byArea(rows: readonly Row[]): Record<string, Count> {
  const out: Record<string, Count> = Object.fromEntries(Object.keys(AREAS).map((a) => [a, none()])), seen = new Map<string, string>();
  for (const r of rows) {
    const key = `${r.operation} ${r.profile} ${r.check}`, before = seen.get(key);
    if (before !== undefined) { if (before !== r.outcome) throw new Error(`${key} ended in two ways`); continue; }
    seen.set(key, r.outcome);
    const area = AREA_OF.get(r.check);
    if (!area) throw new Error(`${r.check} belongs to no area`);
    out[area]![r.outcome === 'skipped' ? 'notApplicable' : r.outcome]++;
  }
  return out;
}

/** Areas in which the reading suite judges nothing by design. */
const UNJUDGED = ['Write policy in the reading suite', 'Operations the suite cannot drive'];
/** Every area and suite that judged nothing although it should. Nothing tested is no pass. */
export const empty = (areas: Readonly<Record<string, Count>>, suites: Readonly<Record<string, { tested: number }>>): string[] => [
  ...Object.entries(areas).filter(([a, c]) => !UNJUDGED.includes(a) && c.tested + c.failed === 0).map(([a]) => a),
  ...Object.entries(suites).filter(([, s]) => s.tested === 0).map(([a]) => a),
];

async function part(kind: string, profile: string): Promise<unknown> {
  if (kind === 'writes') return (await import('../tests/cloudflare/verification/conformance/writes.ts')).checkWrites();
  if (kind === 'releases') return (await import('../tests/cloudflare/verification/conformance/releases.ts')).checkReleases();
  if (kind === 'recoveries') return (await import('../tests/cloudflare/verification/conformance/recoveries.ts')).checkRecoveries();
  if (kind === 'locals') return (await import('../tests/cloudflare/verification/conformance/locals.ts')).checkLocals();
  if (kind === 'planners') return (await import('../tests/cloudflare/verification/conformance/planners.ts')).checkPlanners();
  if (kind.startsWith('optional')) {
    const { againstOptional } = await import('../tests/cloudflare/verification/conformance/siblings.ts'), { fresh, gone, report } = await againstOptional(undefined, kind === 'optional-identity');
    if (gone.length) throw new Error(`no longer fails, so take it off the list: ${gone.join('; ')}`);
    return report.rows.filter((r) => ['tested', 'failed'].includes(r.outcome)).map((r) => ({ operation: r.operation, check: r.check, known: r.outcome === 'failed' && !fresh.includes(`${r.operation} ${r.check}: ${r.detail}`), problems: r.outcome === 'failed' ? [r.detail] : [] }));
  }
  const siblings = await loadSiblings({ identity: kind === 'identity' });
  if (!siblings) throw new Error('a part of the connector is missing');
  const r = await runConformance({ subject: 'reading tools', ...siblings, profiles: [profile], requests: loadRequests(`${HERE}requests.json`), expectations: loadExpectations(`${HERE}expectations.catalog.json`), errors: loadErrorMap(`${HERE}errors.json`) });
  return { digest: r.digest, rows: r.rows };
}

const child = (kind: string, profile: string): Promise<any> => new Promise((done, fail) => {
  const p = spawn(process.execPath, [...process.execArgv, fileURLToPath(import.meta.url), '--part', kind, profile], { stdio: ['ignore', 'pipe', 'inherit'] });
  let text = '';
  p.stdout.on('data', (d: Buffer) => { text += d.toString('utf8'); });
  p.on('close', (code) => (code === 0 ? done(JSON.parse(text)) : fail(new Error(`${kind} ${profile} ended with ${code}`))));
});

async function whole(file: string | undefined): Promise<void> {
  const profiles = Object.keys(loadExpectations(`${HERE}expectations.catalog.json`).profiles);
  // The slow composition first, so the last minutes are not spent on one process.
  const todo = [...[...COMPOSITIONS].reverse().flatMap((c) => profiles.map((p) => [c, p] as const)), ...EXTRA.map((e) => [e, '-'] as const)], results = new Map<string, any>(), queue = [...todo];
  await Promise.all(Array.from({ length: JOBS }, async () => { for (let next = queue.shift(); next; next = queue.shift()) results.set(next.join(' '), await child(next[0], next[1])); }));
  const compositions = Object.fromEntries(COMPOSITIONS.map((c) => {
    const runs = profiles.map((p) => results.get(`${c} ${p}`)), rows = runs.flatMap((r) => r.rows as Row[]), areas = byArea(rows), total = none();
    for (const a of Object.values(areas)) for (const k of Object.keys(total) as (keyof Count)[]) total[k] += a[k];
    const why: Record<string, string[]> = {};
    for (const r of rows) if (r.outcome === 'blocked' || r.outcome === 'failed') why[`${r.outcome}: ${r.detail}`] = [...new Set([...(why[`${r.outcome}: ${r.detail}`] ?? []), r.operation])].sort();
    return [c, { total, areas, why, digests: Object.fromEntries(profiles.map((p, i) => [p, runs[i].digest])) }];
  }));
  const extra = Object.fromEntries(EXTRA.map((e) => { const rows = results.get(`${e} -`) as { operation?: string; problems: string[]; known?: boolean }[]; return [EXTRA_AREA[e], { tested: rows.length, failed: rows.filter((r) => r.problems.length).length, known: rows.filter((r) => r.known).length }]; }));
  const line = (name: string, c: Count) => `| ${name} | ${c.tested + c.failed} | ${c.failed} | ${c.blocked} | ${c.notApplicable} |`;
  for (const [c, r] of Object.entries(compositions)) {
    console.log(`\n${c}\n\n| Area | Judged | Failed | Blocked | Not applicable |\n| --- | ---: | ---: | ---: | ---: |`);
    for (const [a, n] of Object.entries(r.areas)) console.log(line(a, n));
    console.log(line('All', r.total));
    for (const [w, ops] of Object.entries(r.why)) console.log(`- ${w}: ${ops.length} (${ops.join(', ')})`);
  }
  console.log('\n| Suite | Judged | Failed | Of those, known and reported |\n| --- | ---: | ---: | ---: |');
  for (const [a, n] of Object.entries(extra)) console.log(`| ${a} | ${n.tested} | ${n.failed} | ${n.known} |`);
  if (file) writeFileSync(file, `${JSON.stringify({ evidence: 'simulated', compositions, suites: extra }, null, 1)}\n`);
  const nothing = Object.entries(compositions).flatMap(([c, r]) => empty(r.areas, {}).map((a) => `${c}: ${a}`)).concat(empty({}, extra));
  for (const n of nothing) console.error(`Nothing was judged in ${n}`);
  if (nothing.length || Object.values(compositions).some((c) => c.total.failed) || Object.values(extra).some((e) => e.failed)) process.exitCode = 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args[0] === '--part') process.stdout.write(JSON.stringify(await part(args[1]!, args[2]!)));
  else await whole(args[0]);
}
