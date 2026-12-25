/**
 * The public regression set.
 *   node bin/run.mjs scripts/regression-set.ts              check the committed manifest
 *   node bin/run.mjs scripts/regression-set.ts --write      write it again after a reviewed change
 *   node bin/run.mjs scripts/regression-set.ts --prompts    print id and question only, as JSON
 *   node bin/run.mjs scripts/regression-set.ts --score FILE score {"<id>": {"status": "completed" or "refused", "output": "..."}}
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { regressionCases, regressionManifest, scoreRegression, type Row } from '../src/evaluation/regression/index.ts';
import type { Response } from '../src/evaluation/contracts/oracle.ts';

const FILE = fileURLToPath(new URL('../contracts/evaluation/regression-set.json', import.meta.url));
const [mode = '--check', path] = process.argv.slice(2);
const text = (): string => `${JSON.stringify(regressionManifest(), null, 1)}\n`;
const table = (title: string, rows: readonly Row[]): string => [`\n${title.padEnd(26)}${['cases', 'pass', 'fail', 'refused', 'skipped', 'wrongly answered'].map((h) => h.padStart(18)).join('')}`,
  ...rows.map((r) => r.group.padEnd(26) + [r.assigned, r.counts.pass, r.counts.fail, r.counts.refusal, r.counts.skipped, r.falseAcceptances].map((n) => String(n).padStart(18)).join(''))].join('\n');

if (mode === '--write') writeFileSync(FILE, text());
else if (mode === '--prompts') console.log(JSON.stringify(regressionCases().map((c) => ({ id: c.draft.id, input: c.draft.prompt })), null, 1));
else if (mode === '--score' && path) {
  const s = scoreRegression(JSON.parse(readFileSync(path, 'utf8')) as Record<string, Response>);
  console.log(`Regression set ${s.datasetVersion}, ${s.tasks.length} public cases. This is no qualification evidence.`);
  console.log(table('category', s.byCategory), table('risk', s.byRisk));
  for (const t of s.tasks) if (t.outcome !== 'pass') console.log(`${t.outcome.padEnd(9)}${t.id}  ${t.reason}`);
  if (s.unknown.length) { console.error(`No such case: ${s.unknown.join(', ')}`); process.exitCode = 1; }
} else if (mode === '--check') {
  if (readFileSync(FILE, 'utf8') !== text()) { console.error('contracts/evaluation/regression-set.json differs from the cases. Raise DATASET_VERSION, then run with --write.'); process.exitCode = 1; }
  else console.log(`${regressionCases().length} cases match the committed manifest.`);
} else { console.error('Use --check, --write, --prompts or --score FILE.'); process.exitCode = 2; }
