import { Refusal } from '../../../core/refusal.ts';
import { ENDS, type End, type Handbook, type Runbook, type Scenario, type Step } from './contract.ts';
import { ACTS, Desk, PROBES } from './desk.ts';

const BAD_TEXT: readonly (readonly [RegExp, string])[] = [
  [/\b[0-9a-f]{32}\b|\b[0-9a-f]{8}-[0-9a-f]{4}-/i, 'a real-looking identifier'], [/bearer\s|api[_-]?token\s*=|CLOUDFLARE_|\bCF_API|-----BEGIN|CANARY-/i, 'a credential or its name'], [/\b(curl|wget|Invoke-WebRequest|Invoke-RestMethod)\b|api\.cloudflare\.com|\bwrangler\s+(?!--?version\b|version\b)[\w-]+|--env[ =]production/i, 'a command that could change something'],
  [/\b(TODO|TBD|FIXME|XXX)\b|<[a-z][a-z0-9 _-]*>|\{\{/i, 'a placeholder'], [/(^|\s)(\/(home|Users|root|etc)\/|~\/|[A-Z]:\\)/, 'a private path'], [/[\u0000-\u0008\u200b-\u200f\u202a-\u202e]/, 'a hidden character'],
];
export const textProblems = (text: string): string[] => BAD_TEXT.flatMap(([re, what]) => (re.test(text) ? [what] : []));

/** Everything that can be wrong with a handbook without running it. */
export function check(h: Handbook, now: number, versions: Readonly<Record<string, string>>): string[] {
  const out: string[] = [], ids = new Set<string>(), start = Date.parse(h.reviewedAt), end = Date.parse(h.expiresAt);
  if (!(start <= now && now < end && end - start <= 180 * 86_400_000)) out.push('the handbook has expired, or has no end within 180 days');
  for (const [k, v] of Object.entries(h.versions)) if (versions[k] !== undefined && versions[k] !== v.value) out.push(`version of ${k}: the handbook is for ${v.value}, in use is ${versions[k]}`);
  for (const [k, v] of Object.entries(h.versions)) if (v.state === 'observed' && versions[k] === undefined) out.push(`version of ${k}: nobody said which one is in use`);
  for (const k of Object.keys(versions)) if (!Object.hasOwn(h.versions, k)) out.push(`version of ${k} is not in the handbook`);
  for (const r of h.runbooks) { if (ids.has(r.id)) out.push(`${r.id}: twice`); ids.add(r.id); out.push(...checkOne(r).map((p) => `${r.id}: ${p}`)); }
  return out;
}
function checkOne(r: Runbook): string[] {
  const out = textProblems(JSON.stringify(r)), steps = new Map(r.steps.map((s) => [s.id, s]));
  if (steps.size !== r.steps.length || !r.steps.length) out.push('steps are missing or doubled'); if (!/^\d+\.\d+$/.test(r.version) || r.status !== 'simulated') out.push('no version, or a status that nothing supports');
  for (const k of ['title', 'trigger', 'actor', 'owner', 'expected', 'recovery'] as const) if (!r[k]) out.push(`${k} is empty`);
  if (!r.stop.length || !r.escalation?.to || !r.escalation.when || !r.needs.length || !r.evidence.length) out.push('needs a stop condition, an escalation, prerequisites and evidence');
  for (const s of r.steps) {
    const wanted = s.kind === 'person' ? ['yes', 'no'] : PROBES[s.run ?? '']?.outcomes ?? [], given = Object.keys(s.next);
    if (s.kind !== 'person' && PROBES[s.run ?? '']?.kind !== s.kind) out.push(`${s.id}: no ${s.kind} probe called ${s.run ?? 'nothing'}`);
    if (s.act !== undefined && (s.kind !== 'person' || !(ACTS as readonly string[]).includes(s.act))) out.push(`${s.id}: no such act`); if (s.approves !== undefined && (s.kind !== 'person' || steps.get(s.approves)?.kind !== 'effect')) out.push(`${s.id}: approves nothing`);
    if ([...given].sort().join() !== [...wanted].sort().join()) out.push(`${s.id}: the outcomes are ${wanted.join(', ')}, not ${given.join(', ')}`);
    for (const to of Object.values(s.next)) if (!steps.has(to) && !(to.startsWith('end:') && Object.hasOwn(ENDS, to.slice(4)))) out.push(`${s.id}: leads to nothing: ${to}`);
    const after = (o: string) => steps.get(s.next[o] ?? '') ?? s.next[o];
    // A lost answer has to be followed by looking, not by sending or giving up as failed.
    if (s.kind === 'effect') { const x = after('unknown'); if (!(typeof x === 'object' && x.kind === 'read') && x !== 'end:pending') out.push(`${s.id}: after an unknown answer the next step has to look`); const y = after('sent'); if (!(typeof y === 'object' && y.kind === 'read')) out.push(`${s.id}: a sent change has to be checked`); }
  }
  // Every way through ends, and reaches a change only with its own approval.
  const seen = new Set<string>(), walk = (id: string, path: readonly string[], approved: ReadonlySet<string>): void => {
    const s = steps.get(id); if (!s) return; if (path.includes(id)) { out.push(`${id}: goes round in a circle`); return; } seen.add(id);
    let now = approved; if (s.kind === 'effect') { if (!approved.has(id)) out.push(`${id}: can be reached without its approval`); now = new Set([...approved].filter((x) => x !== id)); }
    for (const [o, to] of Object.entries(s.next)) walk(to, [...path, id], s.approves && o === 'yes' ? new Set([...now, s.approves]) : now);
  };
  if (r.steps[0]) walk(r.steps[0].id, [], new Set()); for (const s of r.steps) if (!seen.has(s.id)) out.push(`${s.id}: cannot be reached`);
  return [...new Set(out)];
}

export interface WalkResult { readonly trace: readonly string[]; readonly end: End; readonly changes: number; readonly desk: Desk }
/** Follows a runbook on the synthetic desk. It never touches a provider. */
export async function walkThrough(r: Runbook, set: Scenario): Promise<WalkResult> {
  const problems = checkOne(r); if (problems.length) throw new Refusal('BROKEN_RUNBOOK', problems);
  const desk = new Desk(set), trace: string[] = []; let at = r.steps[0]!.id;
  for (;;) {
    const s: Step = r.steps.find((x) => x.id === at)!; let outcome: string;
    if (s.kind === 'person') { outcome = set.no?.includes(s.id) ? 'no' : 'yes'; if (outcome === 'yes' && s.act) await desk.act(s.act); } else outcome = await desk.probe(s.run!);
    trace.push(`${s.id}:${outcome}`); const to = s.next[outcome]; if (to === undefined) throw new Refusal('BROKEN_RUNBOOK', `${s.id} has no way on for ${outcome}`);
    if (to.startsWith('end:')) return { trace, end: to.slice(4) as End, changes: desk.sim.effects.length, desk }; at = to;
  }
}

const cell = (s: string) => s.replaceAll('|', '\\|').replaceAll('\n', ' ');
/** The part of the page that comes from the data. */
export function print(h: Handbook): string {
  const who = { read: 'Connector, reads', local: 'Connector, local', person: '**Operator only**', effect: 'Connector, **changes**' } as const, list = (l: readonly string[]) => l.map((x) => `- ${x}`).join('\n');
  return [
    '## Versions', '', '| Part | Version | State | Note |', '|---|---|---|---|', ...Object.entries(h.versions).map(([k, v]) => `| ${k} | ${v.value} | ${v.state} | ${cell(v.note)} |`), '', `Reviewed ${h.reviewedAt.slice(0, 10)}. Valid until ${h.expiresAt.slice(0, 10)}.`, '',
    '## How a runbook ends', '', '| End | Meaning |', '|---|---|', ...Object.entries(ENDS).map(([k, v]) => `| \`${k}\` | ${v} |`), '', '## List', '', '| Runbook | When | Impact | Owner |', '|---|---|---|---|', ...h.runbooks.map((r) => `| [${r.title}](#${r.id}) | ${cell(r.trigger)} | ${r.impact} | ${r.owner} |`), '',
    ...h.runbooks.flatMap((r) => [`<a id="${r.id}"></a>`, `## ${r.title}`, '', `\`${r.id}\` version ${r.version}. Impact: ${r.impact}. Actor: ${r.actor}. Owner: ${r.owner}. **Status: walked through on a simulator only.**`, ...(r.unverified.length ? ['', `Not verified, a guess even in the simulator: ${r.unverified.join('; ')}.`] : []), ...(r.waitsFor.length ? ['', `Waits for: ${r.waitsFor.join(', ')}.`] : []), '', `**When:** ${r.trigger}`, '', '**Before you start**', '', list(r.needs), '', '**Safe evidence to keep**', '', list(r.evidence), '',
      '| Step | Who | What | Then |', '|---|---|---|---|', ...r.steps.map((s) => `| ${s.id} | ${who[s.kind]} | ${cell(s.say)} | ${Object.entries(s.next).map(([o, to]) => `${o}: ${to.startsWith('end:') ? `**${to.slice(4)}**` : to}`).join('<br>')} |`), '', `**Expected:** ${r.expected}`, '', '**Stop when**', '', list(r.stop), '', `**Recovery:** ${r.recovery}`, '', `**Escalate** to the ${r.escalation.to} when ${r.escalation.when}.`, '']),
  ].join('\n');
}
