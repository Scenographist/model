import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { digest } from '../../src/evaluation/contracts/check.ts';
import { buildPortfolio, type PortfolioInput } from '../../src/reporting/portfolio.ts';
import { portfolioPage } from '../../src/reporting/portfolio-page.ts';

const read = (file: string): unknown => JSON.parse(readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8'));
const nativeManifest = read('benchmarks/native/manifest.v4.json');
const cases = read('contracts/experience/qualification/portfolio/cases.v1.json') as { cases: { role: string; expected: string | number }[] };
const plan = read('contracts/evaluation/specialist-qualification/plan.v1.json');
const productSha = '0c3769060f444938eb1e9a7a3e7d8a85b444665f';
const rankerFixture = read('contracts/ml/review/sample-reports.v1.json');
const productThresholds = {
  schema: 'scenographist.ranker-thresholds/v1', version: '1', recordedOn: '2026-12-11', task: 'rank-editable-operations/1',
  mustBeat: { coverageGain: 0.05, editSurvival: 0.95, meanCueResidualSecondsMax: 0.1 },
  hardFailuresMax: 0, costUsdPerBriefMax: 0.002, blindReview: { minReviews: 30, minAcceptRate: 0.6 },
};

function roleReport(sourceSha: string) {
  const body = {
    schema: 'sceno.model.specialist-portfolio/v1', sourceSha, productSha, fixturesDigest: digest(cases),
    runtimes: ['llama.cpp@cpu', 'llama.cpp@metal', 'llama.cpp@cuda:0', 'mlx-lm@metal', 'vllm@cuda:0'].map((id) => ({ id, state: 'blocked' })),
    roles: cases.cases.map((task) => ({
      id: task.role, decision: { eligibleServing: false },
      comparison: {
        caseDigest: digest(task),
        deterministic: { state: 'synthetic', choice: typeof task.expected === 'number' ? 0 : task.expected,
          passed: task.expected !== 1 },
        retrievalAssisted: typeof task.expected === 'number'
          ? { state: 'synthetic', choice: task.expected, passed: true } : { state: 'not-applicable' },
        localModel: { state: 'blocked', samples: 0, metrics: null },
      },
    })),
  };
  return { ...body, digest: digest(body) };
}

const input = (sourceSha = 'b'.repeat(40)): PortfolioInput =>
  ({ sourceSha, plan, cases, roleReport: roleReport(sourceSha), nativeManifest, nativeReceipt: null, productThresholds, rankerFixture });

function changed(report: ReturnType<typeof roleReport>, change: () => void) {
  change();
  const { digest: _, ...body } = report;
  return { ...body, digest: digest(body) };
}

test('recounts the same public role probes and keeps unavailable capabilities unqualified', () => {
  const data = input(), report = buildPortfolio(data);
  const expectedDomains = ['software-engineering', 'architectural-reasoning', 'geometry', 'spatial-reasoning',
    'multimodal-understanding', 'creative-direction', 'audiovisual-planning', 'technical-documentation'];
  assert.deepEqual(report.domains.map((x) => x.id), expectedDomains);
  const [engineering, architecture] = report.domains;
  assert.equal(engineering?.deterministic.passes, 0);
  assert.equal(engineering?.deterministic.wrongSelections, 1);
  assert.equal(engineering?.retrieval.passes, 1);
  assert.equal(engineering?.paired?.onlyB, 1);
  assert.equal(engineering?.paired?.difference, -1);
  assert.ok(Math.abs((engineering?.retrieval.wilson?.lower ?? 0) - 0.20654) < 0.0001);
  assert.equal(architecture?.deterministic.wilson, null);
  assert.equal(architecture?.native[0]?.result, null);
  assert.equal(report.qualification, 'blocked');
  assert.equal(report.runtimes.length, 5);
  assert.deepEqual(report.retrievalControls.map((r) => r.role), ['embedding', 'reranking']);
  assert.equal(report.blindReview.verifiedProfessionalReviews, null);
  assert.equal(report.blindReview.thresholds.blindReview.minReviews, 30);
  assert.equal(report.fineTuningDecision, 'not-assessed');
  assert.deepEqual(report, buildPortfolio(data));
  assert.match(portfolioPage(report), /Content-Security-Policy.*default-src 'none'/);
  assert.match(portfolioPage(report), /Native workloads/);
  assert.doesNotMatch(portfolioPage(report), /<script|camera travel after blackout/);
});

test('refuses Product and frozen-manifest drift and a stale model revision', () => {
  const data = input();
  assert.throws(() => buildPortfolio({ ...data, productThresholds: { ...productThresholds, hardFailuresMax: 1 } }), /product-ranker-policy-drift/);
  assert.throws(() => buildPortfolio({ ...data, plan: {} }), /plan-digest/);
  assert.throws(() => buildPortfolio({ ...data, sourceSha: 'a'.repeat(40) }), /portfolio-revision/);
  assert.throws(() => buildPortfolio({ ...data, rankerFixture: {} }), /ranker-fixture-digest/);
  assert.throws(() => buildPortfolio({ ...data, cases: {} }), /portfolio-cases-digest/);
});

test('recomputed self-digests do not bypass the no-model, no-serving and oracle checks', () => {
  const data = input();
  for (const [needle, corrupt] of [
    [/unsupported-model-evidence/, (r: ReturnType<typeof roleReport>) => { r.roles[0]!.comparison.localModel.samples = 1; }],
    [/portfolio-coverage/, (r: ReturnType<typeof roleReport>) => { r.roles[0]!.decision.eligibleServing = true; }],
    [/probe-score-mismatch/, (r: ReturnType<typeof roleReport>) => { r.roles[0]!.comparison.deterministic.passed = true; }],
    [/unsupported-runtime-evidence/, (r: ReturnType<typeof roleReport>) => { r.runtimes[0]!.state = 'ready'; }],
    [/probe-input-mismatch/, (r: ReturnType<typeof roleReport>) => { r.roles[0]!.comparison.caseDigest = 'a'.repeat(64); }],
  ] as const) {
    const report = roleReport(data.sourceSha);
    assert.throws(() => buildPortfolio({ ...data, roleReport: changed(report, () => corrupt(report)) }), needle);
  }
  const report = roleReport(data.sourceSha);
  const bad = changed(report, () => {
    report.roles[0]!.comparison.deterministic = { state: 'synthetic', choice: 'abstain', passed: false };
    report.roles[4]!.comparison.deterministic = { state: 'synthetic', choice: 1, passed: false };
  });
  const result = buildPortfolio({ ...data, roleReport: bad });
  assert.equal(result.domains[0]?.deterministic.unnecessaryRefusals, 1);
  assert.equal(result.domains[2]?.deterministic.falseAcceptances, 1);
});

test('interprets native attempts through the benchmark validator without copying private labels', () => {
  const receipt = read('benchmarks/native/receipts/2026-12-28-all-branches.json') as {
    commit: string; clean: boolean; results: { workload: string; evidence?: string; status: string; missing?: string[] }[];
  };
  const data = input(receipt.commit), result = buildPortfolio({ ...data, nativeReceipt: receipt });
  const measured = result.domains[2]?.native[0]?.result;
  assert.equal(measured?.attempts, 20);
  assert.equal(measured?.device, 'cpu');
  assert.equal(measured?.evidence, 'computed');
  assert.ok(measured.p95Ms && measured.p95Ms >= measured.p50Ms!);
  assert.equal(result.qualification, 'blocked');

  const withPrivate = structuredClone(receipt);
  withPrivate.results.push({ workload: 'raw-private-name', status: 'blocked', missing: ['<img private-infrastructure>'] });
  const safe = buildPortfolio({ ...data, nativeReceipt: withPrivate });
  assert.equal(safe.domains[2]?.native[0]?.result?.verdict, 'invalid');
  assert.doesNotMatch(JSON.stringify(safe) + portfolioPage(safe), /img private-infrastructure|raw-private-name/);

  assert.throws(() => buildPortfolio({ ...data, nativeReceipt: { ...receipt, clean: false } }), /native-revision/);
  const mislabeled = structuredClone(receipt);
  mislabeled.results.find((x) => x.workload === 'mesh-topology-10k')!.evidence = 'model';
  assert.throws(() => buildPortfolio({ ...data, nativeReceipt: mislabeled }), /unsupported-model-evidence/);
});
