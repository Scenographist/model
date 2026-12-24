import { digestJson } from '../../../core/digest.ts';
import { Refusal } from '../../../core/refusal.ts';
import type { Action, Cause, Incident, Packet, Plan, Reproduction } from './contract.ts';
import type { Evidence } from './investigate.ts';

const HOUR = 3_600_000;
const VERIFY = ['A person other than the author has approved the exact plan', 'The receipt names this plan and has state digests from before and after', 'Three values in a row are within the limit, all after the receipt', 'The metric source was available the whole time', 'No new incident has the same marker'];
/** What each cause allows. No entry means that only a person can find the way out. */
const REPAIR: Partial<Record<Cause, Action>> = { 'bad-release': 'return-to-previous-release', 'configuration-change': 'restore-configuration', 'stale-publication': 'publish-current-version' };
const ESCALATE: Record<Cause, readonly [NonNullable<Plan['escalation']>['to'], string]> = {
  'bad-release': ['service-owner', 'there is no earlier release that is safe to return to'], 'schema-mismatch': ['database-owner', 'an earlier release may not fit the current schema'], 'configuration-change': ['service-owner', 'the earlier configuration is not known'], 'stale-publication': ['service-owner', 'the version to publish is not known'],
  'failed-rollback': ['service-owner', 'the return to an earlier release did not help'], 'provider-outage': ['provider-support', 'the provider reports a fault, and a change here would not fix it'], 'traffic-surge': ['budget-owner', 'more capacity can cost money'], 'false-alarm': ['service-owner', 'the limit of the alert may need a review'], 'unknown-cause': ['service-owner', 'the evidence does not show a cause'],
};

const p0 = (b: { reversible: boolean; escalation: unknown }) => b.reversible === (b.escalation !== null);
/** A proposal. It names one reversible step with its evidence, or the person who has to decide. */
export function plan(i: Incident, e: Evidence, now: number): Plan {
  if (digestJson(e) !== i.evidenceDigest) throw new Refusal('STALE', 'the evidence is not the one that the incident was made from');
  if (i.state === 'false-alarm') throw new Refusal('NOTHING_TO_REPAIR', 'the evidence shows a false alarm');
  const best = i.hypotheses[0]!, change = e.changes.find((c) => c.ref === best.changeRef) ?? null, target = change ? e.services.find((s) => s.ref === change.resourceRef) ?? null : null, since = e.changes.filter((c) => c.kind === 'release' && c.releaseRef !== null && c.releaseRef === change?.previousRef).at(-1)?.at ?? -Infinity, migrated = change !== null && e.changes.some((c) => c.kind === 'migration' && c.at >= since);
  const known = best.confidence !== 'low' && !e.unavailable.includes('changes');
  // The earlier release may not fit a schema that changed since it went out. When that was is often outside the window, and then every migration in it counts.
  const action = known && change && target && (best.cause === 'stale-publication' ? change.releaseRef : change.previousRef) && !(best.cause === 'bad-release' && migrated) ? REPAIR[best.cause] ?? 'none' : 'none', cause = known ? best.cause : 'unknown-cause';
  const body = {
    incidentId: i.id, action, targetRef: action === 'none' ? null : target!.ref, toRef: action === 'none' ? null : action === 'publish-current-version' ? change!.releaseRef : change!.previousRef, evidenceRefs: best.supporting, stateDigest: action === 'none' ? null : target!.stateDigest, reversible: action !== 'none',
    escalation: action === 'none' ? { to: ESCALATE[cause][0], reason: ESCALATE[cause][1] } : null, risk: i.risk, needs: 'person' as const, verification: VERIFY, createdAt: now, expiresAt: now + HOUR,
  };
  if (p0(body)) throw new Refusal('INVALID', 'a plan needs a reversible step or an escalation');
  return { ref: `plan-${digestJson(body).slice(0, 16)}`, ...body };
}

export const reproduction = (e: Evidence, expectedCause: Cause): Reproduction => ({ schema: 'sceno.model.cf-reproduction/v1', alert: e.alert, from: e.from, to: e.to, observations: e.observations, logCodes: e.logCodes, changes: e.changes, services: e.services, expectedCause });
const iso = (t: number) => new Date(t).toISOString();
const WORDS: Record<Cause, string> = { 'bad-release': 'A release broke it', 'schema-mismatch': 'The code and the database schema do not fit', 'configuration-change': 'A configuration change broke it', 'stale-publication': 'The published version is old', 'failed-rollback': 'The return to an earlier release did not help', 'provider-outage': 'The provider has a fault', 'traffic-surge': 'Much more traffic than usual', 'false-alarm': 'False alarm', 'unknown-cause': 'Another cause that the evidence does not show' };
const DO: Record<Action, string> = { 'return-to-previous-release': 'Return to the previous release', 'restore-configuration': 'Restore the previous configuration', 'publish-current-version': 'Publish the current version again', none: 'No change is proposed' };

/**
 * Text for GitHub. It is built only from fixed words, checked references and
 * numbers, so nothing from a log can reach it, nor mention, link or instruct.
 */
export function packet(i: Incident, p: Plan, e: Evidence): Packet {
  if (p.incidentId !== i.id || digestJson(e) !== i.evidenceDigest) throw new Refusal('STALE', 'the plan or the evidence belongs to another state of the incident');
  const marker = i.recurrences ? `${i.id}-again-${i.recurrences}` : i.id, code = (s: string) => `\`${s}\``, list = (l: readonly string[]) => (l.length ? l.map(code).join(', ') : 'none'), title = `${i.symptom} on ${i.resourceRef} in ${i.environment}`, best = i.hypotheses[0]!;
  const body = [
    `Incident ${code(marker)}. Made from synthetic or normalized evidence by a program. Nobody has checked it yet.`, `Plan ${code(p.ref)}.${i.recurrences ? ` It came back ${i.recurrences} times. The first report has the marker ${code(i.id)}.` : ''}`, '', '## What happened', ...i.timeline.map((t) => `- ${iso(t.at)} ${t.what} ${code(t.ref)}`), '', `Impacted: ${list(i.impacted)}`, `Log codes: ${Object.entries(i.logCodes).map(([k, n]) => `${code(k)} ${n}`).join(', ') || 'none'}`, `Lasting: ${i.sustained ? 'yes' : 'no'}`, ...Object.entries(i.deltas).map(([m, d]) => `- ${m}: ${d.value}, usually ${d.baseline} (${code(d.ref)})`), ...(i.missing.length ? [`Not available: ${list(i.missing)}`] : []),
    '', '## Possible causes', '| Cause | Confidence | For | Against |', '|---|---|---|---|', ...i.hypotheses.map((h) => `| ${WORDS[h.cause]} | ${h.confidence} | ${list(h.supporting)} | ${list(h.contrary)} |`),
    '', '## Proposal', p.action === 'none' ? `${DO.none}. Decision needed from: ${p.escalation!.to}. Reason: ${p.escalation!.reason}.` : `${DO[p.action]} for ${code(p.targetRef!)}: ${code(p.toRef!)}. It can be undone. Risk: ${p.risk}. Valid until ${iso(p.expiresAt)} and only while the state digest is ${code(p.stateDigest!.slice(0, 16))}.`, `Evidence: ${list(p.evidenceRefs)}`, 'A person has to approve and carry this out.',
    '', '## Resolved when', ...p.verification.map((v) => `- [ ] ${v}`),
  ].join('\n');
  const limit = e.alert.threshold, test = { name: `${marker} does not come back`, given: `the reproduction fixture of ${marker}, expected cause ${best.cause}`, then: `${i.symptom} on ${i.resourceRef} stays at or below ${limit} for three values in a row` };
  const out = {
    incidentId: i.id, planRef: p.ref, marker, search: { query: `${marker} in:title,body` }, issue: { title: `[${marker}] ${title}`, body, labels: ['incident', 'needs-review'] },
    draftPr: p.action === 'none' ? null : { title: `[${marker}] ${DO[p.action]}`, branch: `incident/${marker}`, draft: true as const, body: [`For ${code(marker)}, plan ${code(p.ref)}.`, '', `${DO[p.action]} for ${code(p.targetRef!)}.`, '', `Add a regression test: given ${test.given}, then ${test.then}.`, '', 'This draft holds no code yet and does not deploy anything.'].join('\n') },
    reproduction: reproduction(e, best.cause), regressionTest: test,
  };
  return { ...out, digest: digestJson(out) };
}
