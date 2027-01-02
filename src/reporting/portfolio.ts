/** Offline portfolio view. Only frozen public probes and local computed benchmark evidence enter this report. */
import { checkManifest } from '../bench/native/manifest.ts';
import { readReceipt, type Receipt } from '../bench/native/receipt.ts';
import { digest, EvaluationRefused, isRecord, matches, problem, SHA40 } from '../evaluation/contracts/check.ts';
import { PRODUCT_POLICY } from '../evaluation/trials/campaign.ts';
import { paired, wilson } from '../evaluation/trials/stats.ts';
import { PRODUCT_SHA } from '../product/pin.ts';

export const PLAN_SHA256 = '50ae9560acb96932db72e52adb5fe40b3f1e47de12a78eb715a65b0be062e35b';

interface Plan {
  readonly productSha: string;
  readonly engineeringPolicySha256: string;
  readonly productRankerThresholdsSha256: string;
  readonly rankerFixtureSha256: string;
  readonly portfolioCasesSha256: string;
  readonly nativeManifestSha256: string;
  readonly domains: readonly { readonly id: string; readonly title: string; readonly roles: readonly string[]; readonly workloads: readonly string[] }[];
}
interface Case { role: string; expected: number | 'native-check-required' | 'abstain'; choices: string[] }
interface Thresholds {
  mustBeat: { coverageGain: number; editSurvival: number; meanCueResidualSecondsMax: number };
  hardFailuresMax: number;
  costUsdPerBriefMax: number;
  blindReview: { minReviews: number; minAcceptRate: number };
}
interface Probe {
  role: string;
  deterministic: Outcome;
  retrieval: Outcome | null;
}
type Outcome = 'pass' | 'wrong-selection' | 'false-acceptance' | 'unnecessary-refusal';

export interface PortfolioInput {
  sourceSha: string;
  plan: unknown;
  cases: unknown;
  roleReport: unknown;
  nativeManifest: unknown;
  nativeReceipt: unknown;
  productThresholds: unknown;
  rankerFixture: unknown;
}

function must(ok: unknown, code: string, at: string): asserts ok {
  if (!ok) throw new EvaluationRefused([problem(code, at)]);
}

function score(arm: unknown, task: Case, at: string): Outcome {
  must(isRecord(arm) && arm['state'] === 'synthetic', 'probe-evidence-class', at);
  const choice = arm['choice'], aNumber = typeof choice === 'number';
  must((aNumber && Number.isInteger(choice) && choice >= 0 && choice < task.choices.length)
    || choice === 'abstain' || choice === 'native-check-required', 'probe-choice', at);
  const passed = choice === task.expected;
  must(arm['passed'] === passed, 'probe-score-mismatch', at);
  if (passed) return 'pass';
  if (!aNumber && typeof task.expected === 'number') return 'unnecessary-refusal';
  if (aNumber && typeof task.expected !== 'number') return 'false-acceptance';
  return 'wrong-selection';
}

const RUNTIMES = ['llama.cpp@cpu', 'llama.cpp@metal', 'llama.cpp@cuda:0', 'mlx-lm@metal', 'vllm@cuda:0'] as const;

function portfolioEvidence(value: unknown, cases: readonly Case[], sourceSha: string, plan: Plan) {
  must(isRecord(value), 'portfolio-shape', 'roleReport');
  const { digest: receiptDigest, ...body } = value;
  must(value['schema'] === 'sceno.model.specialist-portfolio/v1' && receiptDigest === digest(body), 'portfolio-digest', 'roleReport');
  must(value['sourceSha'] === sourceSha && value['productSha'] === plan.productSha
    && value['fixturesDigest'] === plan.portfolioCasesSha256, 'portfolio-revision', 'roleReport');
  const rows = value['roles'];
  must(Array.isArray(rows) && rows.length === cases.length, 'portfolio-coverage', 'roleReport.roles');
  const observations = value['runtimes'];
  must(Array.isArray(observations) && observations.length === RUNTIMES.length, 'runtime-evidence-coverage', 'roleReport');
  const runtimes = RUNTIMES.map((id) => {
    const matches = observations.filter((row: unknown) => isRecord(row) && row['id'] === id);
    const state: unknown = matches[0]?.state;
    must(matches.length === 1 && (state === 'blocked' || state === 'unsupported'), 'unsupported-runtime-evidence', 'roleReport');
    return { id, state };
  });
  const probes = cases.map((task, i): Probe => {
    const row: unknown = rows[i], at = `roleReport.roles[${i}]`;
    must(isRecord(row) && row['id'] === task.role && isRecord(row['decision'])
      && row['decision']['eligibleServing'] === false && isRecord(row['comparison']), 'portfolio-coverage', at);
    const comparison = row['comparison'], local = comparison['localModel'], retrieval = comparison['retrievalAssisted'];
    must(comparison['caseDigest'] === digest(task), 'probe-input-mismatch', at);
    must(isRecord(local) && local['state'] === 'blocked' && local['samples'] === 0 && local['metrics'] === null, 'unsupported-model-evidence', at);
    must(isRecord(retrieval), 'probe-evidence-class', at);
    must((retrieval['state'] === 'not-applicable') === (typeof task.expected !== 'number'), 'probe-arm-coverage', at);
    return {
      role: task.role,
      deterministic: score(comparison['deterministic'], task, at),
      retrieval: retrieval['state'] === 'not-applicable' ? null : score(retrieval, task, at),
    };
  });
  return { probes, runtimes };
}

function tally(outcomes: readonly Outcome[]) {
  const count = (outcome: Outcome) => outcomes.filter((x) => x === outcome).length;
  const passes = count('pass'), n = outcomes.length;
  return { n, passes, wilson: n ? wilson(passes, n) : null, falseAcceptances: count('false-acceptance'),
    unnecessaryRefusals: count('unnecessary-refusal'), wrongSelections: count('wrong-selection') };
}

function native(manifest: unknown, value: unknown, sourceSha: string) {
  if (value === null) return { digest: null, rows: [] };
  must(isRecord(value) && value['commit'] === sourceSha && value['clean'] === true && Array.isArray(value['results'])
    && value['results'].length <= 128, 'native-revision', 'nativeReceipt');
  const results: readonly unknown[] = value['results'];
  for (const [i, row] of results.entries()) {
    const at = `nativeReceipt.results[${i}]`;
    must(isRecord(row) && typeof row['workload'] === 'string', 'native-shape', at);
    if (row['status'] === 'ran') must(row['evidence'] === 'computed' || row['evidence'] === 'fixture', 'unsupported-model-evidence', at);
    else must((row['status'] === 'blocked' || row['status'] === 'unsupported') && Array.isArray(row['missing']), 'native-shape', at);
  }
  const receipt = value as unknown as Receipt;
  const rows = readReceipt(manifest, receipt).map((r) => {
    const raw = receipt.results.find((x) => x.workload === r.workload);
    const measured = r.verdict !== 'invalid' && raw?.status === 'ran' ? raw : null;
    return {
      workload: r.workload, verdict: r.verdict, evidence: measured?.evidence ?? null, device: measured?.device.kind ?? null,
      attempts: r.attempts, failures: r.failures, p50Ms: r.time.p50.state === 'available' ? r.time.p50.value : null,
      p95Ms: r.time.p95.state === 'available' ? r.time.p95.value : null,
      peakBytes: r.peakBytes.state === 'available' ? r.peakBytes.value : null,
      failureTypes: [...new Set(measured?.runs.flatMap((run) => run.failure ?? []) ?? [])],
    };
  });
  return { digest: digest(receipt), rows };
}

export function buildPortfolio(input: PortfolioInput) {
  must(matches(input.sourceSha, SHA40) && digest(input.plan) === PLAN_SHA256, 'plan-digest', 'plan');
  const plan = input.plan as Plan;
  must(plan.productSha === PRODUCT_SHA && digest(PRODUCT_POLICY) === plan.engineeringPolicySha256, 'engineering-policy-drift', 'plan');
  must(digest(input.productThresholds) === plan.productRankerThresholdsSha256, 'product-ranker-policy-drift', 'productThresholds');
  must(digest(input.rankerFixture) === plan.rankerFixtureSha256, 'ranker-fixture-digest', 'rankerFixture');
  must(digest(input.cases) === plan.portfolioCasesSha256, 'portfolio-cases-digest', 'cases');
  const manifest = checkManifest(input.nativeManifest);
  must(manifest.digest === plan.nativeManifestSha256, 'native-manifest-digest', 'nativeManifest');

  const { probes, runtimes } = portfolioEvidence(input.roleReport, (input.cases as { cases: Case[] }).cases, input.sourceSha, plan);
  const timed = native(manifest.manifest, input.nativeReceipt, input.sourceSha);
  const thresholds = input.productThresholds as Thresholds;
  const domains = plan.domains.map((domain) => {
    const results = probes.filter((r) => domain.roles.includes(r.role));
    const matched = results.flatMap((r) => r.retrieval === null ? [] : [[r.deterministic === 'pass', r.retrieval === 'pass']]);
    const cell = (a: boolean, b: boolean) => matched.filter(([x, y]) => a === x && b === y).length;
    return {
      id: domain.id, title: domain.title, status: 'blocked' as const, probes: results,
      deterministic: tally(results.map((r) => r.deterministic)),
      retrieval: tally(results.flatMap((r) => r.retrieval ?? [])),
      paired: matched.length ? paired(cell(true, true), cell(true, false), cell(false, true), cell(false, false)) : null,
      native: domain.workloads.map((id) => {
        const entry = manifest.manifest.workloads.find((w) => w.id === id);
        must(entry, 'unknown-workload', 'plan');
        return { workload: id, needs: entry.needs, limits: entry.limits, result: timed.rows.find((row) => row.workload === id) ?? null };
      }),
    };
  });
  const result = {
    schema: 'sceno.model.specialist-qualification-report/v1',
    sourceSha: input.sourceSha, productSha: plan.productSha, planSha256: PLAN_SHA256, evidence: 'offline-diagnostic' as const,
    qualification: 'blocked' as const, fineTuningDecision: 'not-assessed' as const,
    modelArms: { foundation: { status: 'blocked', reason: 'No admitted foundation model and independently held task set' },
      specialist: { status: 'blocked', reason: 'No qualified checkpoint and independently held task set' } },
    engineeringPolicy: PRODUCT_POLICY, runtimes,
    retrievalControls: probes.filter((r) => !plan.domains.some((d) => d.roles.includes(r.role))),
    blindReview: { evidence: 'synthetic-fixture', state: 'blocked', verifiedProfessionalReviews: null, thresholds,
      fixtureSha256: plan.rankerFixtureSha256, thresholdSha256: plan.productRankerThresholdsSha256 },
    receiptDigests: { portfolio: digest(input.roleReport), native: timed.digest },
    domains,
  };
  return { ...result, sha256: digest(result) };
}
export type Portfolio = ReturnType<typeof buildPortfolio>;
