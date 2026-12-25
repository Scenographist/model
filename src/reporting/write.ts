/** Writes the private report and the copy to share, outside every Git checkout. */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EvaluationRefused, problem } from '../evaluation/contracts/check.ts';
import { insideGit } from '../evaluation/contracts/oracle.ts';
import { render } from './render.ts';
import { redact, type Summary } from './summary.ts';

export const FILES = { 'report.html': 'private', 'summary.json': 'private', 'shared-report.html': 'redacted', 'shared-summary.json': 'redacted' } as const;

export function writeReport(dir: string, s: Summary, allow: ReadonlySet<string> = new Set()): string[] {
  const refuse = (code: string, detail: string): never => { throw new EvaluationRefused([problem(code, 'output', detail)]); };
  if (insideGit(dir)) refuse('output-in-repository', 'the private report must stay outside every Git checkout');
  for (const f of Object.keys(FILES)) if (existsSync(join(dir, f))) refuse('output-exists', 'choose an empty directory, so an earlier report is kept');
  const shared = redact(s, allow), body = { 'report.html': render(s), 'summary.json': `${JSON.stringify(s, null, 2)}\n`, 'shared-report.html': render(shared), 'shared-summary.json': `${JSON.stringify(shared, null, 2)}\n` };
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return Object.entries(body).map(([f, text]) => { writeFileSync(join(dir, f), text, { mode: 0o600, flag: 'wx' }); return join(dir, f); });
}
