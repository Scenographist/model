// The product's own comparison, release rule and sums, on the cases that the
// Python bridge in ml/ was tested with. Where the two differ, the product is right.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { productSkip, productTree } from '../evaluation/product-tree.ts';

const WHERE = new URL('../../contracts/ml/review/', import.meta.url);
const skip = productSkip(true);

/** Runs inside a private copy of the product. The runners are made up: their answers, costs and gaps are not evidence. */
const PROBE = `
import { readFileSync } from "node:fs";
import { evaluate, loadHeldOut, rulesPredict, rulesRunner, type Runner } from "./shared/corpus/evaluate";
import { compareToBaselines, releaseGate } from "./shared/ranker/spec";
import { heldOutBriefs } from "./evals/corpus/heldout";
const { limits, cases, reports } = JSON.parse(readFileSync(process.argv[2]!, "utf8"));
const real = JSON.parse(readFileSync("evals/ranker/thresholds.v1.json", "utf8"));
const answers = cases.map((c: any) => { const comparison = compareToBaselines(c.candidate, c.rules, c.second, limits); return { name: c.name, comparison, release: releaseGate({ reviews: c.reviews, comparison }, limits), withoutComparison: releaseGate({ reviews: c.reviews, comparison: null }, limits) }; });
const samples = reports.map((r: any) => { const comparison = compareToBaselines(r.candidate, r.rules, r.second, real); return { comparison, release: releaseGate({ reviews: [], comparison }, real) }; });
const made = (id: string, cost: (i: number) => number | null, gap: number, late: number): Runner => { let i = 0; return { id, run: (brief) => { const n = i++; return n === gap ? { status: "missing", reason: "made up" } : { status: "predicted", evidence: n % 2 ? "synthetic" : "model-recording", prediction: { ...rulesPredict(brief), cues: rulesPredict(brief).cues.map((c) => ({ ...c, ticks: c.ticks + late * (n + 1) })) }, costUsd: cost(n), latencyMs: 0.1 * (n + 1) }; } }; };
const briefs = loadHeldOut(heldOutBriefs, []);
const broken: Runner = { id: "made-up/broken", run: () => ({ status: "predicted", evidence: "synthetic", prediction: { recipe: {} as never, cues: [] }, costUsd: 0, latencyMs: 0 }) };
const scored = evaluate([rulesRunner, made("made-up/full", (n) => 0.1 * (n + 1), -1, 70_560_001), made("made-up/gap", () => 0.0007, 1, 0), made("made-up/cost-unknown", (n) => (n ? 0.001 : null), -1, 3), broken], briefs);
process.stdout.write(JSON.stringify({ answers, samples, scored: { scores: scored.scores.map(({ failures, ...s }) => s), summaries: scored.summaries } }));
`;

interface Verdict { comparison: { verdict: string; reasons: string[] }; release: object }
const read = (name: string): unknown => JSON.parse(readFileSync(new URL(name, WHERE), 'utf8'));

test('the product gives every case the verdict and the reasons that the Python bridge gives', { skip }, () => {
  const { limits, cases } = read('release-cases.v1.json') as { limits: object; cases: (Verdict & { name: string; withoutComparison: object })[] };
  const reports = read('sample-reports.v1.json') as Record<string, Verdict & { thresholds: { sha256: string } }>;
  const names = ['complete', 'incomplete', 'mismatched'];
  const { dir, dispose } = productTree();
  try {
    writeFileSync(join(dir, 'probe.ts'), PROBE);
    writeFileSync(join(dir, 'cases.json'), JSON.stringify({ limits, cases, reports: names.map((n) => reports[n]) }));
    const run = spawnSync(process.execPath, [join(dir, 'node_modules/tsx/dist/cli.mjs'), 'probe.ts', 'cases.json'], { cwd: dir, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    assert.equal(run.status, 0, run.stderr.slice(0, 2000));
    const out = JSON.parse(run.stdout) as { answers: object[]; samples: Verdict[]; scored: { summaries: object[] } };
    assert.ok(cases.length >= 30);
    assert.deepEqual(out.answers, cases.map(({ name, comparison, release, withoutComparison }) => ({ name, comparison, release, withoutComparison })));
    for (const [i, name] of names.entries()) {
      assert.deepEqual(out.samples[i]!.comparison, reports[name]!.comparison, name);
      assert.deepEqual(out.samples[i]!.release, reports[name]!.release, name);
    }
    // The product's sums, kept so that ml/ can repeat them without the product.
    const kept = new URL('product-scores.v1.json', WHERE);
    if (process.env['SCENO_RECORD']) writeFileSync(kept, JSON.stringify(out.scored, null, 1) + '\n');
    assert.deepEqual(out.scored, read('product-scores.v1.json'));
  } finally { dispose(); }
});
