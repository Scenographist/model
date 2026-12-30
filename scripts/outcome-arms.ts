// What the planner makes of nine requests, judged by the scene afterwards (#344).
//   SCENO_ML_PYTHON=... SCENO_PRODUCT_PATH=<clone> node bin/run.mjs scripts/outcome-arms.ts [--out FILE]
import { writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { missing, root, runArms } from '../tests/evaluation/outcome-arms/run.ts';

const programs = { python: process.env['SCENO_ML_PYTHON'] ?? '', program: `${root}native/target/release/sceno-native` }, gone = [...missing(programs), ...(process.env['SCENO_PRODUCT_PATH'] ? [] : ['SCENO_PRODUCT_PATH'])];
if (gone.length) { console.error(`blocked: ${gone.join('; ')}`); process.exit(3); }
const REPEATS = 5, out = await runArms(programs, REPEATS, (what) => console.error(what));
interface Rate { count: number; of: number }
const sum = (r: Record<string, unknown>, key: string): string => { const all = Object.values(r['families'] as Record<string, Record<string, Rate>>).map((f) => f[key]!); return `${all.reduce((n, x) => n + x.count, 0)} of ${all.reduce((n, x) => n + x.of, 0)}`; };
for (const [i, r] of out.reports.entries()) {
  console.log(`\n${ARM(i)}`);
  for (const key of ['successOfAll', 'successOfProposed', 'needlessAbstention', 'falseProceed', 'askedRightly', 'declinedRightly', 'claimsWithoutSupport']) console.log(`  ${key} ${sum(r, key)}`);
  for (const [k, row] of (r['rows'] as { case: string; verdict: string; code: string | null }[]).entries()) console.log(`  ${row.case}: ${row.verdict} ${row.code ?? ''} (${out.runs[i]!.rows[k]!.because}) ${Math.round(out.runs[i]!.rows[k]!.wallMs)} ms`);
}
function ARM(i: number): string { return out.runs[i]!.arm.name; }
const at = process.argv.indexOf('--out');
if (at > 0) writeFileSync(process.argv[at + 1]!, `${JSON.stringify({ about: 'The real planner on nine shared requests that an agent typed. It qualifies nothing.', machine: { cpu: cpus()[0]?.model, cores: cpus().length, node: process.version }, repeats: REPEATS, ...out }, null, 1)}\n`);
