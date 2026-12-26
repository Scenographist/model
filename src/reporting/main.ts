/**
 * node src/reporting/main.ts <bundle.json | --sample> <output directory> [--only name=value]... [--show name]...
 * Exit: 0 written, 1 refused, 2 wrong usage.
 */
import { readFileSync } from 'node:fs';
import { EvaluationRefused, problem } from '../evaluation/contracts/check.ts';
import { currentReadiness } from '../evaluation/readiness/state.ts';
import { systemClock } from '../core/clock.ts';
import type { Bundle } from './receipts.ts';
import { SAMPLE_NOW, sampleBundle } from './sample.ts';
import { summarise, type Only } from './summary.ts';
import { writeReport } from './write.ts';

export function main(args: readonly string[]): number {
  const [source, dir, ...rest] = args, only: Record<string, string> = {}, show = new Set<string>();
  const usage = (): number => { console.error('usage: node src/reporting/main.ts <bundle.json | --sample> <output directory> [--only name=value]... [--show name]...'); return 2; };
  if (!source || !dir || dir.startsWith('--') || rest.length % 2) return usage();
  for (let i = 0; i < rest.length; i += 2) {
    const v = rest[i + 1]!, cut = v.indexOf('=');
    if (rest[i] === '--show') show.add(v);
    else if (rest[i] === '--only' && cut > 0) only[v.slice(0, cut)] = v.slice(cut + 1);
    else return usage();
  }
  try {
    let bundle: Bundle;
    if (source === '--sample') bundle = sampleBundle();
    else try { bundle = JSON.parse(readFileSync(source, 'utf8')) as Bundle; } catch { throw new EvaluationRefused([problem('unreadable', 'bundle')]); }
    const files = writeReport(dir, summarise({ bundle, readiness: currentReadiness(), now: source === '--sample' ? SAMPLE_NOW : systemClock.now(), only: only as Only }), show);
    console.log(files.join('\n'));
    return 0;
  } catch (err) {
    if (!(err instanceof EvaluationRefused)) throw err;
    console.error(err.message);
    return 1;
  }
}
if (import.meta.main ?? process.argv[1]?.endsWith('src/reporting/main.ts')) process.exitCode = main(process.argv.slice(2));
