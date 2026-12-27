/** One static page: no script, no request, no outside file. Every value is escaped, including ones that were already checked. */
import type { Quantile, Share, CostPerAccepted, CostRow, Group, Latency, NotAvailable, Summary } from './summary.ts';

export const escape = (v: unknown): string => String(v).replace(/[&<>"'`]/g, (c) => `&#${c.charCodeAt(0)};`);
const NA = '<span class="na">N/A</span>';
const na = (why: string): string => `${NA} <small>${escape(why)}</small>`;
const pct = (x: number | null): string => (x === null ? 'N/A' : `${(Math.floor(x * 1000) / 10).toFixed(1)}%`);
const share = (s: Share): string => (s.of ? `${s.met} of ${s.of} <small>${pct(s.rate)}</small>` : na('not measured'));
const num = (n: number): string => (Number.isInteger(n) ? n : Number(n.toPrecision(4))).toLocaleString('en-US');
const ms = (n: number): string => (n >= 1000 ? `${num(n / 1000)} s` : `${num(n)} ms`);
export function money(micros: number, currency: string): string {
  const v = micros / 1e6;
  // A small cost is not zero.
  return `${v !== 0 && v < 0.01 ? v.toPrecision(2) : v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: v < 1 ? 4 : 2 })} ${currency}`;
}

const WHY: Record<NotAvailable, string> = { 'nothing-accepted': 'nothing accepted', 'cost-not-metered': 'some costs not metered', 'receipts-missing': 'receipts missing', 'mixed-currency': 'more than one currency' };
export const perAccepted = (c: CostPerAccepted): string => ('notAvailable' in c ? na(c.notAvailable.map((x) => WHY[x]).join(', ')) : escape(money(c.micros, c.currency)));

export type Tone = 'good' | 'warning' | 'critical' | 'neutral';
const ICON: Record<Tone, string> = { good: '✓', warning: '!', critical: '✕', neutral: '–' };
export const badge = (tone: Tone, text: string): string => `<span class="badge ${tone}"><b aria-hidden="true">${ICON[tone]}</b>${escape(text)}</span>`;
export const table = (head: readonly string[], rows: readonly (readonly string[])[], empty: string): string => (rows.length ? `<div class="scroll"><table><thead><tr>${head.map((h) => `<th scope="col">${h}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c, i) => (i ? `<td>${c}</td>` : `<th scope="row">${c}</th>`)).join('')}</tr>`).join('')}</tbody></table></div>` : `<p class="empty">${escape(empty)}</p>`);

/** Rate, 95% interval and bar on a 0 to 100% axis. The numbers are also written beside it. */
function strip(g: Group): string {
  const x = (v: number): string => (6 + v * 148).toFixed(1), r = g.firstPass.rate, lo = g.interval.lower, hi = g.interval.upper;
  const text = `${pct(r)} passed, 95% interval ${pct(lo)} to ${pct(hi)}, bar ${pct(g.bar)}`;
  return `<svg class="strip" viewBox="0 0 160 24" width="160" height="24" role="img" aria-label="${text}"><title>${text}</title><rect width="160" height="24" fill="transparent"/><line class="axis" x1="6" x2="154" y1="12" y2="12"/><line class="range" x1="${x(lo)}" x2="${x(hi)}" y1="12" y2="12"/><line class="bar" x1="${x(g.bar)}" x2="${x(g.bar)}" y1="3" y2="21"/>${r === null ? '' : `<circle class="dot" cx="${x(r)}" cy="12" r="5"/>`}</svg>`;
}

const quantile = (q: Quantile | null): string => (q ? `${q.atLeast ? 'at least ' : ''}${ms(q.ms)}` : 'N/A');
const latency = (l: Latency, attempts: number): string => (l.runs ? `median ${quantile(l.p50)}, 95th percentile ${quantile(l.p95)} <small>${l.runs} of ${attempts} attempts, ${l.censored} cut off at the limit</small>` : na('not measured'));
const costTable = (rows: readonly CostRow[]): string => table(['Price source', 'Priced on', 'Amount', 'Of it on invalid runs', 'Attempts'], rows.map((c) => [escape(c.priceSource), escape(c.day), escape(money(c.micros, c.currency)), escape(money(c.invalidMicros, c.currency)), String(c.receipts)]), 'No cost was metered.');
const evidence = (e: string): string => (e === 'synthetic' ? badge('warning', 'synthetic') : badge('neutral', 'measured'));

function detail(g: Group): string {
  const eligible = g.attempts - g.invalidRuns, geo = g.geometry, part = (n: number): string => `<small>${n} of ${eligible} valid attempts</small>`;
  const rows: [string, string][] = [
    ['Commit', `<code>${escape(g.commit.slice(0, 12))}</code>`], ['Model file', `${g.model.digest ? `<code>${escape(g.model.digest.slice(0, 12))}</code>, ` : ''}${escape(g.model.quantization)}`], ['Runtime', escape(`${g.runtime.name} ${g.runtime.version}`)], ['Hardware', escape(`${g.device.name} (${g.device.kind})`)],
    ['Outcomes', Object.entries(g.outcomes).filter(([, n]) => n).map(([k, n]) => `${escape(k)} ${n}`).join(', ') || na('no receipts')],
    ['Valid output format', share(g.schemaValid)],
    ['Geometry checks', geo.runs ? `TP ${geo.tp}, FP ${geo.fp}, TN ${geo.tn}, FN ${geo.fn}; precision ${pct(geo.precision)}, recall ${pct(geo.recall)} ${part(geo.runs)}` : na('not measured')],
    ['Kept by the receiver', Object.entries(g.receiver).map(([k, s]) => `${escape(k)} ${share(s)}`).join('<br>') || na('not measured')],
    ['Largest timing error', g.temporalErrorMs.worst === null ? na('not measured') : `${ms(g.temporalErrorMs.worst)} ${part(g.temporalErrorMs.runs)}`],
    ['Tests', g.tests.runs ? `${g.tests.passed} passed, ${g.tests.failed} failed, ${g.tests.skipped} skipped ${part(g.tests.runs)}` : na('not measured')],
    ['Supported citations', share(g.citations)], ['Reruns that agreed', share(g.reruns)],
    ['Review time', g.reviewMinutes.reviews > g.reviewMinutes.unmeasured ? `${num(g.reviewMinutes.total)} min over ${g.reviewMinutes.reviews - g.reviewMinutes.unmeasured} reviews <small>${g.reviewMinutes.unmeasured} not timed</small>` : na('not measured')],
    ['Cold start', latency(g.cold, eligible)], ['Warm', latency(g.warm, eligible)],
    ['Tokens', g.tokens.runs ? `${num(g.tokens.input)} in, ${num(g.tokens.output)} out ${part(g.tokens.runs)}` : na('not measured')],
    ['Peak memory', g.peakMemoryBytes.worst === null ? na('not measured') : `${num(g.peakMemoryBytes.worst / 2 ** 30)} GiB ${part(g.peakMemoryBytes.runs)}`],
    ['Energy', g.energyJoules.total === null ? na('not measured') : `${num(g.energyJoules.total)} J ${part(g.energyJoules.runs)}`],
  ];
  return `<details><summary>${escape(g.taskClass)} · ${escape(g.model.id)} · ${escape(g.purpose)}</summary><dl>${rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl><h4>Cost</h4>${costTable(g.costs)}${g.tasks.length ? `<h4>Tasks</h4>${table(['Task', 'Attempts in order', 'Accepted', 'Approval'], [...g.tasks].sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true })).map((t) => [escape(t.id), t.outcomes.map(escape).join(', ') || badge('critical', 'no receipt'), t.accepted ? 'yes' : 'no', t.approval === 'current' ? 'current' : badge('warning', t.approval)]), '')}` : ''}</details>`;
}

export const CSS = `:root{color-scheme:light dark;--page:#f9f9f9;--card:#fff;--ink:#191919;--soft:#666;--line:#e7e7e7;--base:#c2c2c2;--blue:#257de0;--range:#84b9f3;--good:#0aac23;--warning:#fbb315;--critical:#dc3c3d}
@media(prefers-color-scheme:dark){:root{--page:#0b0b0b;--card:#191919;--ink:#efefef;--soft:#9c9c9c;--line:#303030;--base:#474747;--blue:#338ced;--range:#1757ac}}
*{box-sizing:border-box}body{margin:0;background:var(--page);color:var(--ink);font:15px/1.5 system-ui,sans-serif}main{max-width:1180px;margin:0 auto;padding:32px 20px 64px}
h1{font-size:26px;line-height:1.2;margin:0 0 4px}h2{font-size:18px;margin:36px 0 4px}h4{margin:16px 0 4px;font-size:14px}p{margin:4px 0 12px;max-width:75ch}small,.soft,.empty,.na{color:var(--soft)}small{font-size:13px}
.scroll{overflow-x:auto;background:var(--card);border:1px solid var(--line);border-radius:8px}table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}th,td{text-align:left;padding:8px 12px;vertical-align:top;border-top:1px solid var(--line);font-weight:400}thead th{border-top:0;color:var(--soft);font-size:13px;white-space:nowrap}tbody th{font-weight:600}
td .badge{white-space:nowrap}.badge b{display:inline-block;width:18px;height:18px;line-height:18px;border-radius:50%;text-align:center;font-size:12px;margin-right:6px;background:var(--line);color:var(--ink)}.badge.good b{background:var(--good);color:#0b0b0b}.badge.warning b{background:var(--warning);color:#0b0b0b}.badge.critical b{background:var(--critical);color:#fff}
.facts{display:flex;flex-wrap:wrap;gap:12px;margin:20px 0 0;padding:0;list-style:none}.facts li{flex:1 1 150px;background:var(--card);border:1px solid var(--line);border-radius:8px;padding:12px 16px}.facts strong{display:block;font-size:22px;line-height:1.3;font-weight:600}
details{background:var(--card);border:1px solid var(--line);border-radius:8px;margin:8px 0;padding:0 16px}summary{padding:10px 0;cursor:pointer;font-weight:600}details[open]{padding-bottom:16px}dl{margin:0;display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,420px),1fr));gap:0 32px}dl div{display:grid;grid-template-columns:150px 1fr;gap:12px;padding:6px 0;border-top:1px solid var(--line)}dt{color:var(--soft)}dd{margin:0;overflow-wrap:anywhere}
.strip{display:block}.axis{stroke:var(--base)}.range{stroke:var(--range);stroke-width:4;stroke-linecap:round}.bar{stroke:var(--ink);stroke-width:2}.dot{fill:var(--blue);stroke:var(--card);stroke-width:2}@media print{details{break-inside:avoid}}`;

const GATE: Record<string, Tone> = { met: 'good', failed: 'critical', blocked: 'neutral', synthetic: 'warning' };

export function render(s: Summary): string {
  const t = s.totals, invented = s.groups.filter((g) => g.evidenceClass === 'synthetic').length, only = Object.entries(s.only);
  const lapsed = s.approvals.filter((a) => a.state !== 'current'), m = s.mandatory;
  const facts: [string, string][] = [['Tasks assigned', String(t.assigned)], ['With a receipt', `${t.withReceipt} of ${t.assigned}`], ['Accepted, all classes', s.groups.some((g) => g.evidenceClass === 'measured') ? `${t.accepted.measured} <small>measured, ${t.accepted.synthetic} synthetic</small>` : String(t.accepted.synthetic)], ['Security or provenance failures', String(m.length)]];
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><meta name="referrer" content="no-referrer"><title>Local evaluation report</title><style>${CSS}</style></head><body><main>
<h1>Local evaluation report</h1>
<p class="soft">As of ${escape(s.asOf)}.${only.length ? ` Showing only ${only.map(([k, v]) => `${escape(k)} ${escape(v)}`).join(', ')}.` : ''}${s.inputDigest ? ` Input <code>${escape(s.inputDigest.slice(0, 12))}</code>.` : ''}</p>
${invented ? `<p>${badge('warning', invented === s.groups.length ? 'Every result below is synthetic. None of it describes a real model.' : `${invented} of ${s.groups.length} result groups are synthetic. They describe no real model.`)}</p>` : ''}
<ul class="facts">${facts.map(([k, v]) => `<li><strong>${v}</strong><span class="soft">${k}</span></li>`).join('')}</ul>

<h2>Security and provenance failures</h2>
<p class="soft">Every one in the receipts and trials is listed, whatever is filtered below, and so is every missing attempt. None is offset by other results.</p>
${table(['Task', 'Class', 'Result', 'Attempt', 'Evidence', 'From'], m.map((x) => [escape(x.task), escape(x.taskClass), badge('critical', x.state === 'missing' ? 'no receipt' : x.state), x.attempt === null ? '–' : String(x.attempt), evidence(x.evidenceClass), x.from]), 'None recorded.')}

<h2>Results by class of work</h2>
<p class="soft">Classes are never combined. The dot is the share of assigned tasks passed at the first attempt, the band its 95% interval and the upright line the product's bar.</p>
${table(['Class', 'Model and device', 'Purpose and profile', 'First attempt passed', '0% to 100%', 'Accepted', 'No receipt', 'Cost per accepted', 'Evidence'], s.groups.map((g) => [escape(g.taskClass), `${escape(g.model.id)}<br><small>${escape(g.device.kind)}</small>`, `${escape(g.purpose)}<br><small>${escape(g.profile)}</small>`, `${g.firstPass.met} of ${g.assigned}<br><small>${pct(g.interval.lower)} to ${pct(g.interval.upper)}</small>`, strip(g), `${g.accepted.met} of ${g.assigned}${g.approvalLapsed ? `<br><small>${g.approvalLapsed} more lack a current approval</small>` : ''}`, String(g.assigned - g.withReceipt), perAccepted(g.costPerAccepted), evidence(g.evidenceClass)]), 'No tasks have been assigned.')}
${s.groups.map(detail).join('\n')}

<h2>Cost</h2>
<p class="soft">Currencies are never converted or added together. ${t.unmetered} of ${t.receipts} attempts have no metered cost.${t.repeatedDeliveries ? ` ${t.repeatedDeliveries} receipts were delivered more than once and counted once.` : ''}</p>
${costTable(t.costs)}

<h2>Missing receipts and stale approvals</h2>
${t.missing.length ? `<p>${badge('critical', `${t.missing.length} without a receipt`)} ${t.missing.slice(0, 50).map(escape).join(', ')}${t.missing.length > 50 ? ` and ${t.missing.length - 50} more` : ''}</p>` : `<p class="empty">Every assigned task has a receipt.</p>`}
${table(['Approval', 'State'], lapsed.map((a) => [escape(a.id), badge('warning', a.state)]), s.approvals.length ? 'Every approval in use is current.' : 'No approval is in use.')}

<h2>Product readiness, L0 to L5</h2>
<p class="soft">${escape(s.readiness.decision)}</p>
${table(['Level', 'Requirement', 'State', 'Observed', 'What would change it'], s.readiness.gates.map((g) => [escape(g.level), escape(g.requirement), badge(GATE[g.state] ?? 'neutral', g.state), escape(g.observed), g.needs ? `${escape(g.needs)} <small>${escape(g.change)}</small>` : '–']), 'No gates.')}

<h2>Comparative trials</h2>
${s.trials ? `${s.trials.status === 'refused' ? `<p>${badge('critical', 'The trial report was refused')} ${s.trials.problems.map((p) => escape(p.code)).join(', ')}</p>` : ''}${table(['Candidate and arm', 'Tasks', 'Class', 'Passed', '95% interval', 'Bar', 'State', 'Why'], s.trials.candidates.flatMap((c) => c.classes.map((x) => [`${escape(c.candidateId)}, ${escape(c.arm)}`, escape(c.split), escape(x.taskClass), x.assigned ? `${x.passes} of ${x.assigned}` : NA, x.assigned ? `${pct(x.wilson.lower)} to ${pct(x.wilson.upper)}` : NA, pct(x.bar), badge(x.status === 'thresholds-met' ? 'good' : x.status === 'below-threshold' ? 'critical' : 'neutral', x.status), escape([...new Set(x.reasons.map((p) => p.code))].join(', ')) || '–'])), 'No candidate was scored.')}
<h3>By area and class</h3>
<p class="soft">An area has no total: its classes are never added together.</p>
${table(['Candidate and arm', 'Tasks', 'Area', 'Class', 'Passed', '95% interval'], s.trials.candidates.flatMap((c) => c.areas.map((x) => [`${escape(c.candidateId)}, ${escape(c.arm)}`, escape(c.split), escape(x.area), escape(x.taskClass), `${x.passes} of ${x.assigned}`, `${pct(x.wilson.lower)} to ${pct(x.wilson.upper)}`])), 'No candidate was scored.')}` : '<p class="empty">No trial is included in this report.</p>'}

<h2>Delivery milestones</h2>
<p class="soft">What has been built. This says nothing about whether a model works.</p>
${table(['Milestone', 'Issues closed'], s.milestones.map((x) => [escape(x.id), x.issues ? `${x.issuesClosed} of ${x.issues}` : na('no issues')]), 'No milestone was supplied.')}

<h2>Historical levels</h2>
<p class="empty">Not available. The Drive document that defines them could not be read, and they never count as product levels.</p>
</main></body></html>
`;
}
