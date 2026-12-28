import { digestJson, HEX64 } from '../../../core/digest.ts';
import { Refusal } from '../../../core/refusal.ts';
import { CHANGES, METRICS, SYMPTOMS, type Alert, type Cause, type Change, type EvidencePort, type Hypothesis, type Incident, type LeftOut, type LogLine, type Observation, type Service, type State, type TimelineEntry } from './contract.ts';

const HOUR = 3_600_000, DAY = 24 * HOUR;
/** An alert older than this opens nothing. */
export const MAX_ALERT_AGE = DAY;
/** A window that ended longer ago, or values that stop longer ago, say nothing about now. */
export const MAX_EVIDENCE_AGE = 2 * HOUR;
const REF = /^[a-z][a-z0-9]*(?:[-.][a-z0-9]+)*$/;
const named = (r: string | null): boolean => r === null || (r.length <= 80 && REF.test(r));
/** Environment, release and symptom. Without a release the resource takes its place, or unrelated faults would become one. */
export const incidentId = (a: Pick<Alert, 'environment' | 'releaseRef' | 'symptom' | 'resourceRef'>): string => `incident-${digestJson([a.environment, a.releaseRef ?? { resource: a.resourceRef }, a.symptom]).slice(0, 16)}`;

/** The only things that a log line can become. The order decides when several fit. */
const CODES: readonly (readonly [RegExp, string])[] = [
  [/no such (column|table)/i, 'd1-schema'], [/exceeded .*(cpu|memory) limit/i, 'worker-limit'], [/too many requests|\b429\b/i, 'throttled'], [/consumer .*(failed|threw)|max retries/i, 'queue-consumer'], [/uncaught|exception|error/i, 'worker-exception'],
];
export const classify = (line: Pick<LogLine, 'text'>): string => CODES.find(([re]) => re.test(line.text.slice(0, 2000)))?.[1] ?? 'other';

export interface Evidence { readonly alert: Alert; readonly from: number; readonly to: number; readonly observations: readonly Observation[]; readonly logCodes: readonly { ref: string; resourceRef: string; at: number; code: string }[]; readonly changes: readonly Change[]; readonly services: readonly Service[]; readonly unavailable: readonly string[]; readonly leftOut: LeftOut }

const SOURCES = ['metrics', 'logs', 'changes'];
/** Reads and limits the evidence. Anything of another environment or outside the window stays out. So does an entry with an odd name or word, and then `odd-entries` says so. Only known fields are copied. What is about a resource that is no declared neighbour stays out as well, and is counted. */
export function collect(input: { alertRef: string; windowRef: string; releaseRef: string | null }, port: EvidencePort, now: number): Evidence {
  const given = port.alert(input.alertRef), w = port.window(input.windowRef);
  // The same answer for "does not exist" and "not yours".
  if (!given || !w || given.ref !== input.alertRef) throw new Refusal('NOT_FOUND', 'no such alert or window');
  const alert: Alert = { ref: given.ref, environment: given.environment, symptom: given.symptom, resourceRef: given.resourceRef, releaseRef: given.releaseRef, at: given.at, threshold: given.threshold };
  if (![alert.ref, alert.resourceRef, alert.releaseRef].every(named) || !SYMPTOMS.includes(alert.symptom) || !Number.isFinite(alert.threshold)) throw new Refusal('INVALID', 'the alert has a value that is not valid');
  if (!(w.from < w.to && w.to - w.from <= DAY && alert.at >= w.from && alert.at <= w.to)) throw new Refusal('INVALID', 'the window must be at most 24 hours and contain the alert');
  if (!Number.isFinite(now) || alert.at > now) throw new Refusal('INVALID', 'the alert is from the future');
  // The window may still be open. Nothing in it can be newer than now.
  const to = Math.min(w.to, now);
  if (now - alert.at > MAX_ALERT_AGE || now - to > MAX_EVIDENCE_AGE) throw new Refusal('STALE', 'the alert or its evidence is too old');
  if (input.releaseRef !== alert.releaseRef) throw new Refusal('INVALID', 'the release is not the one in the alert');
  const e = port.evidence(alert.environment, w.from, to), mine = (x: { environment: string; ref: string; resourceRef: string; at: number }) => x.environment === alert.environment && x.at >= w.from && x.at <= to, order = <T extends { at: number; ref: string }>(l: T[]) => l.sort((a, b) => a.at - b.at || (a.ref < b.ref ? -1 : 1));
  const plain = (x: { ref: string; resourceRef: string }) => named(x.ref) && named(x.resourceRef);
  const services = port.services(alert.environment).filter((s) => s.environment === alert.environment && named(s.ref) && named(s.kind) && HEX64.test(s.stateDigest)).map((s) => ({ ref: s.ref, environment: s.environment, kind: s.kind, dependsOn: s.dependsOn.filter(named), stateDigest: s.stateDigest }));
  if (!services.some((s) => s.ref === alert.resourceRef)) throw new Refusal('NOT_FOUND', 'no such alert or window');
  const { below, above } = neighbours(alert.resourceRef, services), near = (r: string) => r === alert.resourceRef || below.has(r) || above.has(r);
  const values = e.observations.filter(mine), changes = e.changes.filter(mine), logs = e.logs.filter(mine);
  const goodValues = values.filter((o) => plain(o) && METRICS.includes(o.metric) && Number.isFinite(o.value) && (o.baseline === null || Number.isFinite(o.baseline))), goodLogs = logs.filter(plain);
  const goodChanges = changes.filter((c) => plain(c) && CHANGES.includes(c.kind) && named(c.releaseRef) && named(c.previousRef) && HEX64.test(c.beforeDigest) && HEX64.test(c.afterDigest)), odd = goodValues.length < values.length || goodChanges.length < changes.length || goodLogs.length < logs.length || e.unavailable.some((u) => !SOURCES.includes(u));
  // A fault of the provider is about everybody. It can speak for a cause, and stands in no table of the resource.
  const ownValues = goodValues.filter((o) => near(o.resourceRef) || o.metric === 'provider-status'), ownLogs = goodLogs.filter((l) => near(l.resourceRef)), ownChanges = goodChanges.filter((c) => near(c.resourceRef));
  return {
    alert, from: w.from, to,
    leftOut: { observations: goodValues.length - ownValues.length, logs: goodLogs.length - ownLogs.length, changes: goodChanges.length - ownChanges.length },
    services, unavailable: [...new Set<string>([...e.unavailable.filter((u) => SOURCES.includes(u)), ...(odd ? ['odd-entries'] : [])])].sort(),
    observations: order(ownValues.map((o) => ({ ref: o.ref, environment: o.environment, resourceRef: o.resourceRef, metric: o.metric, at: o.at, value: o.value, baseline: o.baseline }))),
    changes: order(ownChanges.map((c) => ({ ref: c.ref, environment: c.environment, resourceRef: c.resourceRef, at: c.at, kind: c.kind, releaseRef: c.releaseRef, previousRef: c.previousRef, beforeDigest: c.beforeDigest, afterDigest: c.afterDigest }))),
    logCodes: order(ownLogs.map((l) => ({ ref: l.ref, resourceRef: l.resourceRef, at: l.at, code: classify(l) }))),
  };
}

/** The resource, everything it uses, and everything that uses it, directly or not. */
function neighbours(start: string, services: readonly Service[]): { below: Set<string>; above: Set<string> } {
  const walk = (next: (r: string) => readonly string[]) => { const seen = new Set<string>(), todo = [...next(start)]; while (todo.length) { const r = todo.pop()!; if (r !== start && !seen.has(r)) { seen.add(r); todo.push(...next(r)); } } return seen; };
  return { below: walk((r) => services.find((s) => s.ref === r)?.dependsOn ?? []), above: walk((r) => services.filter((s) => s.dependsOn.includes(r)).map((s) => s.ref)) };
}

/**
 * Tests each known cause against the evidence. Every rule can also find
 * evidence against itself. `unknown-cause` always stays on the list.
 */
export function hypothesize(e: Omit<Evidence, 'leftOut'>): Hypothesis[] {
  const { alert } = e, { below } = neighbours(alert.resourceRef, e.services), near = (r: string) => r === alert.resourceRef || below.has(r);
  const same = e.observations.filter((o) => o.metric === alert.symptom && o.resourceRef === alert.resourceRef), bad = same.filter((o) => o.value > alert.threshold), start = bad[0]?.at ?? null, code = (c: string) => e.logCodes.filter((l) => l.code === c && near(l.resourceRef)).map((l) => l.ref);
  // One bad value and then good ones, without any repair, speaks against every lasting cause.
  const passed = bad.length <= 1 ? same.filter((o) => o.at > alert.at && o.value <= alert.threshold).slice(0, 3).map((o) => o.ref) : [], went = passed.length >= 3 ? passed : [];
  const out: Hypothesis[] = [], add = (cause: Cause, supporting: string[], contrary: string[], change: Change | null = null) => {
    if (!supporting.length) return;
    // High needs two kinds of evidence and nothing against it.
    const kinds = new Set(supporting.map((r) => (e.changes.some((c) => c.ref === r) ? 'change' : e.logCodes.some((l) => l.ref === r) ? 'log' : 'metric')));
    out.push({ cause, confidence: contrary.length ? 'low' : kinds.size >= 2 && !e.unavailable.length ? 'high' : 'medium', supporting: [...new Set(supporting)].sort(), contrary: [...new Set(contrary)].sort(), changeRef: change?.ref ?? null });
  };
  const firstBad = bad.slice(0, 3).map((o) => o.ref), before = (c: Change) => bad.filter((o) => o.at < c.at).map((o) => o.ref), last = (kind: Change['kind']) => e.changes.filter((c) => c.kind === kind && near(c.resourceRef) && start !== null && c.at <= Math.max(start, alert.at)).at(-1) ?? null;

  // A change that was in place while all went well is a weak explanation. A value that is already half way to the limit is the fault on its way, and no good one.
  const calm = (c: Change): string[] => {
    const between = same.filter((o) => start !== null && o.at > c.at && o.at < start), known = [...same.filter((o) => o.at <= c.at).map((o) => o.value), ...between.flatMap((o) => o.baseline ?? [])].filter((v) => v <= alert.threshold);
    const enough = known.length ? (Math.max(...known) + alert.threshold) / 2 : alert.threshold;
    return between.filter((o) => o.value <= enough).slice(-3).map((o) => o.ref);
  };
  const rollback = last('rollback'), release = last('release'), config = last('configuration'), migration = e.changes.filter((c) => c.kind === 'migration' && near(c.resourceRef)).at(-1) ?? null, schema = code('d1-schema');
  if (rollback) { const after = bad.filter((o) => o.at > rollback.at).map((o) => o.ref); add('failed-rollback', after.length ? [rollback.ref, ...after.slice(0, 3)] : [], same.filter((o) => o.at > rollback.at && o.value <= alert.threshold).map((o) => o.ref), rollback); }
  if (schema.length) add('schema-mismatch', [...schema.slice(0, 5), ...(migration ? [migration.ref] : []), ...(release ? [release.ref] : [])], [], migration ?? release);
  if (release && bad.length) add('bad-release', [release.ref, ...firstBad, ...code('worker-exception').slice(0, 3)], [...before(release), ...calm(release), ...(rollback ? [rollback.ref] : []), ...schema.slice(0, 1), ...went], release);
  if (config && bad.length) add('configuration-change', [config.ref, ...firstBad, ...code('queue-consumer').slice(0, 3)], [...before(config), ...calm(config), ...(release && release.at > config.at ? [release.ref] : []), ...went], config);
  if (alert.symptom === 'stale-version' && bad.length) add('stale-publication', [...firstBad, ...(release ? [release.ref] : [])], [], release);

  const outage = e.observations.filter((o) => o.metric === 'provider-status' && o.value > 0); if (outage.length) add('provider-outage', [...outage.slice(0, 3).map((o) => o.ref), ...firstBad.slice(0, 1)], start !== null && outage[0]!.at > start + HOUR ? [bad[0]!.ref] : []);
  const surge = e.observations.filter((o) => o.metric === 'requests' && near(o.resourceRef) && o.baseline !== null && o.baseline > 0 && o.value >= 3 * o.baseline); if (surge.length) add('traffic-surge', [...surge.slice(0, 3).map((o) => o.ref), ...code('throttled').slice(0, 2), ...code('worker-limit').slice(0, 2)], []);
  // A false alarm has to be shown: enough good values after the alert. Silence is not enough.
  const good = same.filter((o) => o.at > alert.at && o.value <= alert.threshold); if (bad.length <= 1 && good.length >= 3) add('false-alarm', good.slice(0, 3).map((o) => o.ref), code('worker-exception').concat(schema));

  const rank = { high: 0, medium: 1, low: 2 }, specific: Cause[] = ['failed-rollback', 'schema-mismatch', 'provider-outage', 'stale-publication', 'configuration-change', 'bad-release', 'traffic-surge', 'false-alarm'];
  out.sort((a, b) => rank[a.confidence] - rank[b.confidence] || specific.indexOf(a.cause) - specific.indexOf(b.cause));
  return [...out, { cause: 'unknown-cause', confidence: 'low', supporting: [], contrary: out.flatMap((h) => (h.confidence === 'high' ? h.supporting : [])).slice(0, 5), changeRef: null }];
}

/** `before`: how often it had come back when its records were dropped, or null when nobody knew it. */
export function describeIncident(e: Evidence, previous: Incident | null, before: number | null = null): Incident {
  const { alert } = e, id = incidentId(alert), { above, below } = neighbours(alert.resourceRef, e.services), near = (r: string) => r === alert.resourceRef || below.has(r) || above.has(r), hypotheses = hypothesize(e), logCodes: Record<string, number> = {};
  for (const l of e.logCodes) logCodes[l.code] = (logCodes[l.code] ?? 0) + 1;
  const deltas: Record<string, { value: number; baseline: number; ref: string }> = {}, bad = e.observations.filter((o) => o.metric === alert.symptom && o.resourceRef === alert.resourceRef && o.value > alert.threshold);
  for (const o of e.observations) if (near(o.resourceRef) && o.baseline !== null && Math.abs(o.value - o.baseline) > Math.abs((deltas[o.metric]?.value ?? 0) - (deltas[o.metric]?.baseline ?? 0))) deltas[o.metric] = { value: o.value, baseline: o.baseline, ref: o.ref };
  const timeline: TimelineEntry[] = [
    ...e.changes.map((c) => ({ at: c.at, what: c.kind, ref: c.ref })), ...bad.slice(0, 1).map((o) => ({ at: o.at, what: 'first bad value', ref: o.ref })), { at: alert.at, what: 'alert', ref: alert.ref },
  ].sort((a, b) => a.at - b.at || (a.ref < b.ref ? -1 : 1));
  const falseAlarm = hypotheses[0]!.cause === 'false-alarm' && hypotheses[0]!.confidence !== 'low' && !e.unavailable.length, reopened = previous !== null && (previous.state === 'resolved' || previous.state === 'false-alarm') && !previous.alertRefs.includes(alert.ref);
  const state: State = previous && !reopened ? previous.state : falseAlarm ? 'false-alarm' : 'open';
  return {
    id, environment: alert.environment, releaseRef: alert.releaseRef, symptom: alert.symptom, resourceRef: alert.resourceRef, state, startedAt: previous && !reopened ? previous.startedAt : alert.at,
    alertRefs: [...new Set([...(previous?.alertRefs ?? []), alert.ref])].sort(), recurrences: previous ? previous.recurrences + (reopened ? 1 : 0) : before === null ? 0 : before + 1, timeline, logCodes, impacted: [alert.resourceRef, ...[...above].sort()], sustained: bad.length >= 3, deltas, hypotheses,
    missing: e.unavailable, risk: alert.environment === 'production' ? 'high' : 'low', owner: null, leftOut: e.leftOut, evidenceDigest: digestJson(e),
  };
}
