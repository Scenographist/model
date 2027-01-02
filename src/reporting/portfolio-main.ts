/** Render the portfolio view from offline receipts. */
import { execFileSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EvaluationRefused, problem } from '../evaluation/contracts/check.ts';
import { insideGit } from '../evaluation/contracts/oracle.ts';
import { git, requireCommit } from '../product/git.ts';
import { PRODUCT_SHA } from '../product/pin.ts';
import { buildPortfolio } from './portfolio.ts';
import { portfolioPage } from './portfolio-page.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));
const MAX_BYTES = 2 * 1024 * 1024;
function read(path: string): unknown {
  const file = openSync(path, 'r');
  try {
    const buffer = Buffer.alloc(MAX_BYTES + 1);
    let at = 0;
    while (at < buffer.length) {
      const count = readSync(file, buffer, at, buffer.length - at, null);
      if (!count) return JSON.parse(buffer.toString('utf8', 0, at)) as unknown;
      at += count;
    }
    throw new EvaluationRefused([problem('input-too-large', 'receipt')]);
  } finally { closeSync(file); }
}

export function main(args: readonly string[]): number {
  const [product, roles, output, native] = args;
  if (!product || !roles || !output || args.length > 4) {
    console.error('usage: node bin/run.mjs src/reporting/portfolio-main.ts <product Git directory> <role report> <output directory> [native receipt]');
    return 2;
  }
  try {
    const files = ['index.html', 'portfolio.json'];
    if (insideGit(output) || files.some((f) => existsSync(join(output, f)))) {
      throw new EvaluationRefused([problem('private-empty-output-required', 'output')]);
    }
    requireCommit(product, PRODUCT_SHA);
    const thresholds = git(product, ['show', `${PRODUCT_SHA}:evals/ranker/thresholds.v1.json`], { maxBytes: 32 * 1024 });
    if (thresholds.status) throw new EvaluationRefused([problem('product-ranker-policy-unavailable', 'product')]);
    const report = buildPortfolio({
      sourceSha: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
      plan: read(join(root, 'contracts/evaluation/specialist-qualification/plan.v1.json')),
      cases: read(join(root, 'contracts/experience/qualification/portfolio/cases.v1.json')),
      roleReport: read(roles),
      nativeManifest: read(join(root, 'benchmarks/native/manifest.v4.json')),
      nativeReceipt: native ? read(native) : null,
      productThresholds: JSON.parse(thresholds.stdout.toString('utf8')) as unknown,
      rankerFixture: read(join(root, 'contracts/ml/review/sample-reports.v1.json')),
    });
    mkdirSync(output, { recursive: true, mode: 0o700 });
    writeFileSync(join(output, 'index.html'), portfolioPage(report), { mode: 0o600, flag: 'wx' });
    writeFileSync(join(output, 'portfolio.json'), `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
    console.log(join(output, 'index.html'));
    return 0;
  } catch (error) {
    console.error(error instanceof EvaluationRefused ? error.message : 'Portfolio inputs or output unavailable');
    return 1;
  }
}
if (import.meta.main ?? process.argv[1]?.endsWith('src/reporting/portfolio-main.ts')) process.exitCode = main(process.argv.slice(2));
