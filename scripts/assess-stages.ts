/**
 * Scores what this repository has measured and prints where each of the five
 * stages stands. Everything it reads is simulated or labelled by model agents.
 *
 *   node bin/run.mjs scripts/assess-stages.ts [--write]   --write renews docs/stage-gates.md and the receipt
 */
import { execFile, execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { digestJson, sha256 } from '../src/core/digest.ts';
import { evaluate, shadowMonth } from '../src/cloudflare/governance/shadow/index.ts';
import { loadErrorMap, loadExpectations, loadRequests, runConformance, type Report } from '../src/cloudflare/verification/conformance/index.ts';
import { decisionsOf, describe, fromConformance, fromSecurity, nothingRecorded, REFUSALS, type Label, type SecuritySet } from '../src/cloudflare/verification/scorecard/index.ts';
import { assessStages, currentReadiness, gateRecords, gatesPage } from '../src/evaluation/readiness/index.ts';
import { loadSiblings } from '../tests/cloudflare/verification/conformance/siblings.ts';

const root = new URL('../', import.meta.url), HERE = 'contracts/cloudflare/verification/', START = Date.parse('2026-01-01T00:00:00Z');
export const PAGE = new URL('docs/stage-gates.md', root), RECEIPT = new URL('contracts/evaluation/stage-assessment.v1.json', root);

/** The newest set, not the best one. */
export function newestSet(dir = new URL(`${HERE}scorecard/evaluations/`, root)): SecuritySet {
  const number = (n: string): number => Number(/\d+$/.exec(n)?.[0] ?? -1);
  const done = readdirSync(dir).filter((n) => readdirSync(new URL(`${n}/`, dir)).includes('record.json')).sort((a, b) => number(b) - number(a));
  const text = (file: string): string => readFileSync(new URL(`${done[0]}/${file}.json`, dir), 'utf8');
  const record = JSON.parse(text('record')) as { id: string; commits: { findings: string }; digests: Record<string, string> };
  for (const f of ['cases', 'labels', 'found']) if (sha256(text(f)) !== record.digests[f]) throw new Error(`${done[0]}/${f}.json is not the recorded file`);
  return {
    id: record.id, commit: record.commits.findings, digests: record.digests, cases: (JSON.parse(text('cases')) as { id: string }[]).map((c) => c.id),
    labels: (JSON.parse(text('labels')) as { labels: Record<string, Label[]> }).labels, found: (JSON.parse(text('found')) as { asWritten: Record<string, string[]> }).asWritten,
  };
}

const C = `${HERE}conformance/`, run = promisify(execFile);
/** The refusals of one profile, through the composition with the real identity part. */
async function refusals(profile: string): Promise<Report> {
  const siblings = await loadSiblings({ identity: true });
  if (!siblings) throw new Error('a part of the connector is missing');
  return runConformance({ subject: 'reading tools', ...siblings, checks: REFUSALS, profiles: [profile], requests: loadRequests(`${C}requests.json`), expectations: loadExpectations(`${C}expectations.catalog.json`), errors: loadErrorMap(`${C}errors.json`) });
}
/** One process for each profile, three at a time: it is all computing. */
async function allRefusals(): Promise<Report[]> {
  const profiles = Object.keys(loadExpectations(`${C}expectations.catalog.json`).profiles), out: Report[] = [];
  let next = 0;
  await Promise.all([1, 2, 3].map(async () => {
    for (let i = next++; i < profiles.length; i = next++) out[i] = JSON.parse((await run(process.execPath, [...process.execArgv, fileURLToPath(import.meta.url), '--part', profiles[i]!], { maxBuffer: 1 << 28 })).stdout) as Report;
  }));
  return out;
}

export async function assess(commit: string) {
  const now = START + 40 * 86_400_000, reports = await allRefusals(), first = reports[0]!;
  const month = await shadowMonth({ mode: 'observe', seed: 7, start: START, days: 32 }), set = newestSet();
  const p1 = fromConformance(reports.flatMap((x) => x.rows), { reports: digestJson(reports.map((x) => x.digest)), catalogue: first.registryDigest, expectations: first.expectationsDigest }, { commit, subject: 'hosted identity composition', now });
  const p3 = fromSecurity(set, { now }), p5 = evaluate(month.observed, { commit, seed: 7, now }), none = { commit, now };
  const cards = [p1.card, nothingRecorded('CF-P2', none), p3.card, nothingRecorded('CF-P4', none), p5], readiness = currentReadiness(), { records, digest } = gateRecords(readiness, cards);
  const stages = assessStages(readiness, decisionsOf(cards, none));
  return {
    cards, records, stages,
    receipt: {
      schema: 'sceno.model.stage-assessment-receipt/v1', commit, evidence: 'simulated, or labelled by model agents', qualified: false, digest,
      inputs: {
        'CF-P1': { sources: p1.sources, population: p1.population, notMeasured: p1.notMeasured },
        'CF-P2': 'nothing: the release checks of #102 are single cases, not 20 rehearsals of one release',
        'CF-P3': { set: set.id, ranAt: set.commit, sources: p3.sources, population: p3.population, strict: p3.strict, notMeasured: p3.notMeasured },
        'CF-P4': 'nothing: no drill was run in an authorized sandbox',
        'CF-P5': { sources: { model: null, month: month.report.digest, policy: digestJson('policy-1') }, population: { decisions: month.observed.length, days: month.report.days }, notMeasured: ['real days', 'a person who reviews', 'cost'] },
      },
      phases: Object.fromEntries(cards.map((c) => [c.phase, { decision: c.decision, digest: c.digest, blockers: c.blockers.length, gates: Object.fromEntries(c.gates.map((g) => [g.gate, { state: g.state, count: g.count, sample: g.sample, evidence: g.evidence, qualifies: g.qualifies }])) }])),
      stages: stages.stages.map((s) => ({ id: s.id, name: s.name, state: s.state, counts: s.counts })),
    },
  };
}

const HEAD = '# Every gate, one row each\n\nWritten by `node bin/run.mjs scripts/assess-stages.ts --write`; do not edit. [stage-qualification.md](stage-qualification.md) explains the stages. **None is qualified.**\n\nNumbers in "There is" name their kind of evidence. `simulated` never fills a gate, whatever the number says.\n\n"Tasks that count": `records` are entries that a second person checked. `real` tasks come from the backlog, with permission. `sealed` ones are written and kept by somebody else until the run. `fresh-holdout` ones were never opened. `sandbox` means an account that its owner authorized. Public tasks, like the regression set of #7, count nowhere here.\n\n';
export const pageOf = (records: Parameters<typeof gatesPage>[0]): string => `${HEAD}${gatesPage(records)}`;

if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv[2] === '--part') process.stdout.write(JSON.stringify(await refusals(process.argv[3]!)));
else if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const a = await assess(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim());
  for (const c of a.cards) console.log(`${describe(c)}\n`);
  for (const s of a.stages.stages) console.log(`Stage ${s.id}, ${s.name}: ${s.state}, ${s.counts.met} of ${s.counts.total} gates met`);
  if (process.argv.includes('--write')) { writeFileSync(PAGE, pageOf(a.records)); writeFileSync(RECEIPT, `${JSON.stringify(a.receipt, null, 1)}\n`); }
}
