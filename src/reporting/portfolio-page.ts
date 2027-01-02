import { badge, CSS, escape, table } from './render.ts';
import type { Portfolio } from './portfolio.ts';

const percent = (n: number): string => `${(n * 100).toFixed(1)}%`;
const interval = (i: { lower: number; upper: number } | null): string =>
  i ? `${percent(i.lower)} to ${percent(i.upper)}` : 'N/A';
const measure = (v: number | null | undefined, units: string, scale = 1): string =>
  v == null ? 'N/A' : `${Number((v / scale).toPrecision(4))} ${units}`;

export function portfolioPage(report: Portfolio): string {
  const compared = report.domains.filter((d) => d.paired !== null).length;
  const blind = report.blindReview, ranker = blind.thresholds;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<meta name="referrer" content="no-referrer"><title>Specialist qualification</title><style>${CSS}
nav {display:flex;flex-wrap:wrap;gap:.5rem 1.15rem;margin:20px 0}a{color:inherit;text-underline-offset:3px}h3{margin:18px 0 6px}code{overflow-wrap:anywhere} .facts strong{font-size:20px}
</style></head><body><main>
<h1>Specialist qualification</h1>
<p class="soft">Model <code>${escape(report.sourceSha)}</code><br>Product <code>${escape(report.productSha)}</code></p>
<ul class="facts">
<li><strong>${report.domains.length}</strong><span>Professional domains</span></li>
<li><strong>${compared}</strong><span>Domains with matched synthetic probes</span></li>
<li><strong>${badge('neutral', 'Blocked')}</strong><span>Model qualification</span></li>
</ul>
<nav aria-label="Report sections"><a href="#domains">Domains</a><a href="#engineering">Engineering gates</a><a href="#blind-review">Blind review</a><a href="#provenance">Provenance</a></nav>
<h2 id="domains">Evidence by domain</h2>
<p>Foundation model: ${escape(report.modelArms.foundation.reason)}.<br>Learned specialist: ${escape(report.modelArms.specialist.reason)}.</p>
<p>The paired probes exercise public fixtures. Native timings concern the declared workload and device. An independent matched comparison is pending, so marginal value from fine-tuning remains unassessed.</p>
${report.domains.map((d) => {
  const probes = table(['Arm', 'Passed / assigned', '95% Wilson interval', 'False accepts', 'Unnecessary refusals', 'Wrong selections'],
    ([['Deterministic', d.deterministic], ['Retrieval-assisted', d.retrieval]] as const).map(([label, t]) => {
      return [escape(label), t.n ? `${t.passes} / ${t.n}` : 'N/A', interval(t.wilson), ...[t.falseAcceptances, t.unnecessaryRefusals, t.wrongSelections].map((n) => t.n ? String(n) : 'N/A')];
    }), '');
  const timings = table(['Workload', 'Timing verdict', 'Evidence and device', 'Successful / attempted', 'p50', 'p95', 'Peak memory', 'Failure types'],
    d.native.map(({ workload, needs, result: n }) => [
      escape(workload), n ? badge(n.verdict === 'failed' || n.verdict === 'not met' || n.verdict === 'invalid' ? 'critical' : n.evidence === 'fixture' ? 'warning' : 'neutral', n.verdict) : badge('neutral', 'No receipt'),
      n?.evidence ? escape(`${n.evidence} · ${n.device}`) : escape(needs.join(', ')), n?.attempts ? `${n.attempts - n.failures} / ${n.attempts}` : 'N/A',
      measure(n?.p50Ms, 'ms'), measure(n?.p95Ms, 'ms'), measure(n?.peakBytes, 'MiB', 1048576), n?.failureTypes.length ? escape(n.failureTypes.join(', ')) : '—',
    ]), 'No native workload is registered in this domain.');
  return `<details open><summary>${escape(d.title)}</summary><h3>Public synthetic probes</h3>${probes}
${d.paired ? `<p>Matched cases: ${d.paired.n}. Retrieval minus deterministic: ${percent(-(d.paired.difference ?? 0))}, 95% interval ${interval(d.paired.interval ? { lower: -d.paired.interval.upper, upper: -d.paired.interval.lower } : null)}.</p>` : ''}
<h3>Native workloads</h3>${timings}</details>`;
}).join('\n')}
<h2>Runtime availability</h2>
${table(['Runtime and processor', 'Observed state'], report.runtimes.map((r) => [escape(r.id), badge('neutral', r.state)]), '')}
<h2>Retrieval controls</h2>
${table(['Public fixture', 'Deterministic', 'Retrieval-assisted'], report.retrievalControls.map((r) => [escape(r.role), escape(r.deterministic), escape(r.retrieval ?? 'N/A')]), '')}
<h2 id="engineering">Engineering gates</h2>
${table(['Work class', 'Minimum pass rate', 'Independent result'], Object.entries(report.engineeringPolicy.classBars).map(([name, value]) => [escape(name), percent(value), 'Pending']), '')}
<h2 id="blind-review">Blind designer review</h2>
<p>${badge('neutral', 'Blocked')} · The Product fixture uses synthetic reviews. Verified professional reviews remain unavailable.</p>
${table(['Gate', 'Product threshold'], [
  ['Blind professional reviews', String(ranker.blindReview.minReviews)],
  ['Minimum accept rate', percent(ranker.blindReview.minAcceptRate)],
  ['Coverage gain', percent(ranker.mustBeat.coverageGain)],
  ['Edit survival', percent(ranker.mustBeat.editSurvival)],
  ['Mean cue residual', measure(ranker.mustBeat.meanCueResidualSecondsMax, 's')],
  ['Hard failures', String(ranker.hardFailuresMax)],
  ['Maximum cost per brief', `USD ${ranker.costUsdPerBriefMax}`],
], '')}
<h2 id="provenance">Provenance</h2>
<dl><div><dt>Frozen plan</dt><dd><code>${escape(report.planSha256)}</code></dd></div>
<div><dt>Role receipt</dt><dd><code>${escape(report.receiptDigests.portfolio)}</code></dd></div>
<div><dt>Native receipt</dt><dd><code>${escape(report.receiptDigests.native ?? 'Unavailable')}</code></dd></div>
<div><dt>Product ranker gates</dt><dd><code>${escape(blind.thresholdSha256)}</code></dd></div>
<div><dt>Dashboard JSON</dt><dd><a href="portfolio.json">Open the report data</a></dd></div></dl>
</main></body></html>\n`;
}
