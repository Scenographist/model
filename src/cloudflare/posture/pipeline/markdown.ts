// The report as a page for people. Everything in it comes from the report, whose
// words are codes, aliases and the fixed texts of the rules.
import type { Report } from './run.ts';

const cell = (v: string | number): string => String(v).replaceAll('|', '\\|').replaceAll('\n', ' ');
const table = (head: readonly string[], rows: readonly (readonly (string | number)[])[]): string => (rows.length ? [head, head.map(() => '---'), ...rows].map((r) => `| ${r.map(cell).join(' | ')} |`).join('\n') : 'None.');
const SAYS: Readonly<Record<Report['outcome'], string>> = {
  'deviations-found': 'Settings differ from the baseline.', 'no-deviation-seen': 'Everything that the baseline names was read, and nothing differed.', 'not-enough-evidence': 'No deviation was seen, but something could not be checked. This is not a pass.',
};

export function markdown(r: Report): string {
  const alias = new Map([[r.projectRef, r.project], ...r.resources.map((x): [string, string] => [x.ref, x.alias])]);
  return `${[
    `# Posture of ${r.project}, ${r.environment}`, `${SAYS[r.outcome]} Read from ${r.startedAt} to ${r.finishedAt}.`, ...(r.open.length ? [`Open: ${r.open.join(', ')}.`] : []),
    '## Findings',
    table(['Rule', 'Resource', 'Class', 'Severity', 'Confidence', 'What', 'Seen', 'Source'], r.assessment.findings.map((f) => [`${f.ruleId} v${f.ruleVersion}`, `${alias.get(f.targetRef) ?? f.targetRef}${f.subject ? ` (${f.subject})` : ''}`, f.classification, f.severity, f.confidence, [...f.conditions, ...f.reasons].join(', '), f.observedAt ?? 'not read', f.source])),
    '## What to do',
    [...new Map(r.assessment.findings.filter((f) => f.classification === 'deviation').map((f) => [f.ruleRef, f])).values()].map((f) => `- **${f.ruleId}**: ${f.remediation.step} Then check: ${f.verification} Not shown: ${f.limitations.join(' ')}`).join('\n') || 'Nothing to propose.',
    '## Rules', table(['Rule', 'Passed', 'Deviations', 'Missing', 'Accepted'], r.assessment.rules.map((x) => [x.ruleId, x.passed, x.deviations, x.missing, x.accepted])),
    '## Exceptions', { none: 'None were given.', 'not-usable': 'The document does not fit, so none of it counts.', used: 'An exception that is not valid accepts nothing.', 'not-assessed': 'Not looked at, because nothing was assessed.' }[r.assessment.exceptions?.state ?? 'not-assessed'],
    ...(r.assessment.exceptions?.state === 'used' ? [table(['Place', 'Name', 'Why it does not count'], r.assessment.exceptions.rejected.map((x) => [x.position, x.id ?? '', x.problems.join(', ')]))] : []),
    '## Readings that are not whole', table(['Tool', 'Variant', 'Resource', 'Status', 'Why'], r.readings.filter((x) => x.status !== 'ok').map((x) => [x.tool, x.variant, x.alias, x.status, x.reasons.join(', ')])),
    '## Reported by the readings', 'No rule judges these. A public address can be an approved one.', table(['Tool', 'Variant', 'Resource', 'What'], r.readings.flatMap((x) => (x.reported ? [[x.tool, x.variant, x.alias, x.reported.join(', ')]] : []))),
    '## Capabilities', table(['Tool', 'Variant', 'About', 'State', 'Why'], r.capabilities.map((c) => [c.tool, c.variant, c.on, c.state, c.reasons.join(', ')])),
    '## Relationships', table(['Kind', 'State', 'Count'], Object.entries(r.relationships.counts).flatMap(([kind, n]) => Object.entries(n).map(([state, count]) => [kind, state, count]))),
    table(['Unresolved', 'From', 'To', 'Name', 'State'], r.relationships.unresolved.map((e) => [e.kind, e.from, e.to, e.label ?? '', e.state])),
    '## Measurements', table(['Series', 'Resource', 'State', 'Value', 'Unit', 'Whole'], r.measurements.map((m) => [m.series, m.alias, m.state, m.value ?? '', m.unit ?? '', m.complete ? 'yes' : 'no'])),
    '## Limits', r.limits.map((l) => `- ${l}`).join('\n'),
  ].join('\n\n')}\n`;
}
