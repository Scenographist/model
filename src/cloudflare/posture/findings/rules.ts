// The rules. Each one compares what was read with the baseline and gives one
// check for every expectation: pass, deviation or unknown.
//
// "Pass" needs evidence. Whatever was not read, or not readable, is unknown.
// Any change of what a rule decides needs a new version, because a fix counts
// only when the same version saw the problem and saw it gone.
import type { Control, ControlSnapshot, View } from '../controls/index.ts';
import type { Baseline, RuleId, Severity } from './contract.ts';
import type { Posture } from './posture.ts';

export type Outcome = 'pass' | 'deviation' | 'unknown';
export interface Check {
  readonly rule: RuleId;
  readonly target: string;
  readonly subject: string | null;
  readonly outcome: Outcome;
  /** For a deviation: exactly what was seen. An exception has to name each. */
  readonly conditions: readonly string[];
  /** For unknown: what was missing. */
  readonly reasons: readonly string[];
  readonly severity: Severity | null;
  readonly coverage: 'complete' | 'partial' | 'none';
  readonly evidence: readonly string[];
  readonly observedAt: string | null;
}
/** A target whose subjects were all looked at. Without a check for it there, a subject does not exist. */
export interface Extent { readonly rule: RuleId; readonly target: string; readonly complete: boolean; readonly observedAt: string }
export interface Judged { readonly checks: readonly Check[]; readonly extents: readonly Extent[]; readonly notes: readonly string[] }

export interface Proposal { readonly action: 'configure' | 'create' | 'update'; readonly kind: string; /** False when the change is about something inside or below the target, which a person has to name. */ readonly onTarget: boolean }
export interface Rule {
  readonly id: RuleId;
  readonly version: number;
  readonly title: string;
  readonly impact: string;
  /** What a person does about it. */
  readonly step: string;
  /** What `change.plan` (#89) can prepare for these conditions. Null when only a person can act, such as where the parent of the resource is missing. */
  readonly plan: (conditions: readonly string[]) => Proposal | null;
  /** How to look again. */
  readonly verify: string;
  readonly judge: (p: Posture, b: Baseline) => Judged;
}
export const ruleRefOf = (r: Pick<Rule, 'id' | 'version'>): string => `ref_rule-${r.id}-v${r.version}`.padEnd(20, '-');

type Seen = Pick<Check, 'evidence' | 'observedAt'>;
const base = { subject: null, conditions: [], reasons: [], severity: null } as const;
const pass = (rule: RuleId, target: string, seen: Seen, subject: string | null = null): Check => ({ ...base, rule, target, subject, outcome: 'pass', coverage: 'complete', ...seen });
const unknown = (rule: RuleId, target: string, reasons: readonly string[], seen: Seen, subject: string | null = null): Check =>
  ({ ...base, rule, target, subject, outcome: 'unknown', reasons: [...new Set(reasons)].sort(), coverage: 'none', ...seen });
const deviation = (rule: RuleId, target: string, severity: Severity, conditions: readonly string[], seen: Seen, { subject = null, whole = true }: { readonly subject?: string | null; readonly whole?: boolean } = {}): Check =>
  ({ ...base, rule, target, subject, outcome: 'deviation', severity, conditions: [...new Set(conditions)].sort(), coverage: whole ? 'complete' : 'partial', ...seen });
const nowhere: Seen = { evidence: [], observedAt: null };
const notCaptured = (rule: RuleId, target: string, subject: string | null = null): Check => unknown(rule, target, ['not-captured'], nowhere, subject);
const only = (checks: readonly Check[]): Judged => ({ checks, extents: [], notes: [] });
const word = (value: unknown): string => String(value).toLowerCase().replaceAll(/[^a-z0-9]+/g, '-');

const snapshotsOf = (p: Posture, view: View): readonly ControlSnapshot[] => p.controls.filter((s) => s.view === view);
const seenIn = (s: ControlSnapshot): Seen => ({ evidence: [s.ref], observedAt: s.observedAt });
/** The control of one assigned resource, wherever it was captured. */
const controlOf = (p: Posture, view: View, target: string, type: string): { readonly s: ControlSnapshot; readonly c: Control } | null => {
  for (const s of snapshotsOf(p, view)) { const c = s.controls.find((x) => x.type === type && x.target === target); if (c) return { s, c }; }
  return null;
};
const why = (c: Control): readonly string[] => (c.reasons.length ? c.reasons : ['not-seen']);

const tlsMode: Rule['judge'] = (p, b) => only(b.tls.map(({ target, modes }) => {
  const f = controlOf(p, 'tls', target, 'tls-mode');
  if (!f) return notCaptured('tls-mode', target);
  if (f.c.state !== 'observed') return unknown('tls-mode', target, why(f.c), seenIn(f.s));
  const value = f.c['value'] as string;
  // Off and flexible leave traffic readable on the way. The other modes only differ in how the origin is checked.
  return modes.includes(value) ? pass('tls-mode', target, seenIn(f.s)) : deviation('tls-mode', target, value === 'off' || value === 'flexible' ? 'critical' : 'high', [`mode-${word(value)}`], seenIn(f.s));
}));

const tlsMinimum: Rule['judge'] = (p, b) => only(b.tls.map(({ target, minimum }) => {
  const f = controlOf(p, 'tls', target, 'tls-minimum');
  if (!f) return notCaptured('tls-minimum', target);
  if (f.c.state !== 'observed') return unknown('tls-minimum', target, why(f.c), seenIn(f.s));
  const value = f.c['value'] as string;
  if (Number(value) < Number(minimum)) return deviation('tls-minimum', target, 'high', [`minimum-${word(value)}`], seenIn(f.s));
  // A good number next to "TLS off" proves nothing.
  return f.c.reasons.length ? unknown('tls-minimum', target, f.c.reasons, seenIn(f.s)) : pass('tls-minimum', target, seenIn(f.s));
}));

/** Records that lead a browser somewhere. */
const ADDRESSES: ReadonlySet<string> = new Set(['A', 'AAAA', 'CNAME', 'HTTPS', 'SVCB']);
const dnsExposure: Rule['judge'] = (p, b) => {
  const approved = new Map(b.dns.map((x) => [x.target, x]));
  const checks: Check[] = [], done = new Set<string>();
  for (const s of snapshotsOf(p, 'dns')) for (const c of s.controls) {
    const want = approved.get(c.target), seen = seenIn(s), type = c['recordType'] as string | undefined, proxied = c['proxied'] as boolean | undefined;
    if (!want && !b.dnsZones.includes(s.target)) continue;
    done.add(c.target);
    if (c.state === 'unknown') checks.push(unknown('dns-exposure', c.target, why(c), seen));
    else if (c.state === 'absent') checks.push(want ? deviation('dns-exposure', c.target, 'medium', ['record-absent'], seen) : pass('dns-exposure', c.target, seen));
    else {
      const exposed = ADDRESSES.has(type!) && proxied === false && want?.proxied !== false;
      const found = [...(want ? [] : ['record-not-approved']), ...(want && !want.recordTypes.includes(type!) ? ['record-type-changed'] : []), ...(exposed ? ['not-proxied'] : [])];
      checks.push(found.length ? deviation('dns-exposure', c.target, exposed ? 'high' : want || ADDRESSES.has(type!) ? 'medium' : 'low', found, seen) : pass('dns-exposure', c.target, seen));
    }
  }
  for (const zone of b.dnsZones) if (!snapshotsOf(p, 'dns').some((s) => s.target === zone)) checks.push(notCaptured('dns-exposure', zone));
  for (const { target } of b.dns) if (!done.has(target)) checks.push(notCaptured('dns-exposure', target));
  return only(checks);
};

/** The order in which the provider runs the phases. */
const ORDER: readonly string[] = ['http_request_firewall_custom', 'http_ratelimit', 'http_request_firewall_managed'];
const ACTIVE: ReadonlySet<string> = new Set(['block', 'challenge', 'js_challenge', 'managed_challenge']);
const wafPhase: Rule['judge'] = (p, b) => only(b.waf.map(({ target, phase, reach }) => {
  const s = snapshotsOf(p, 'waf').find((x) => x.target === target);
  const entry = s?.controls.find((c) => c.type === 'waf-phase' && c['phase'] === phase);
  if (!s || !entry) return notCaptured('waf-phase', target, phase);
  // What the account applies to all its zones is not read today, so this is partial.
  const seen = seenIn(s), whole = s.parts.every((x) => x.coverage === 'complete');
  if (entry.state === 'absent') return deviation('waf-phase', target, 'high', ['phase-absent'], seen, { subject: phase, whole });
  if (entry.state !== 'observed') return unknown('waf-phase', target, why(entry), seen, phase);
  // A rule of an earlier phase can skip this one. Only a readable one that is not for everything rules that out.
  const doubts = new Set<string>(), weak = new Set<string>(), earlier = ORDER.slice(0, ORDER.indexOf(phase));
  const above = new Set<string>(s.controls.flatMap((c) => (!earlier.includes(c['phase'] as string) ? [] : c.type === 'waf-phase' ? (c.state === 'unknown' ? ['earlier-phase-not-visible'] : [])
    : ['skip', 'unknown', 'other'].includes(c['action'] as string) && c['enabled'] !== 'no' && c['matches'] !== 'some' ? ['earlier-phase-may-skip'] : [])));
  for (const r of s.controls.filter((c) => c.type === 'waf-rule' && c['phase'] === phase)) {
    const action = r['action'] as string, enabled = r['enabled'] as string, matches = r['matches'] as string;
    if (enabled === 'no') continue;
    const sure = enabled === 'yes' && matches !== 'unknown';
    if (action === 'skip') {
      // Whatever comes after a skip for everything does not run.
      if (sure && matches === 'all') return doubts.size ? unknown('waf-phase', target, [...doubts], seen, phase) : deviation('waf-phase', target, 'high', ['everything-skipped', ...weak], seen, { subject: phase, whole });
      if (!sure) doubts.add('rule-not-readable');
      continue;
    }
    if (action === 'log') { weak.add('only-logging'); continue; }
    if (action === 'rewrite' || action === 'score') continue;
    if (action === 'execute' ? r['parent'] === 'unknown' : !ACTIVE.has(action)) { doubts.add(action === 'execute' ? 'parent-policy-not-visible' : 'rule-not-readable'); continue; }
    if (!sure) { doubts.add('rule-not-readable'); continue; }
    if (reach === 'all' && matches !== 'all') { weak.add('protection-not-general'); continue; }
    // An earlier rule that could not be read may have switched this one off. A parent that is not visible cannot.
    return doubts.has('rule-not-readable') || above.size ? unknown('waf-phase', target, [...doubts, ...above], seen, phase) : pass('waf-phase', target, seen, phase);
  }
  return doubts.size ? unknown('waf-phase', target, [...doubts], seen, phase) : deviation('waf-phase', target, 'high', ['no-active-rule', ...weak], seen, { subject: phase, whole });
}));

const accessCoverage: Rule['judge'] = (p, b) => only(b.access.map(({ target, public: open }) => {
  const f = controlOf(p, 'access', target, 'access-app');
  if (!f) return notCaptured('access-coverage', target);
  const seen = seenIn(f.s);
  if (open) return pass('access-coverage', target, seen);
  if (f.c.state === 'absent') return deviation('access-coverage', target, 'critical', ['application-absent'], seen);
  if (f.c.state !== 'observed') return unknown('access-coverage', target, why(f.c), seen);
  const whole = f.c['policyCoverage'] === 'complete';
  const policies = f.s.controls.filter((c) => c.type === 'access-policy' && c.target === target).sort((x, y) => (x['position'] as number) - (y['position'] as number));
  const list = (c: Control, key: string): readonly string[] => c[key] as readonly string[];
  const everyone = (c: Control): boolean => list(c, 'admits').includes('everyone') && !list(c, 'requires').length;
  const doubts = new Set<string>(whole ? [] : ['policies-incomplete', ...f.c.reasons]), found = new Set<string>();
  let closed: Control | null = null;
  for (const c of policies) {
    if (c.reasons.includes('policy-not-readable')) { doubts.add('policy-not-readable'); continue; }
    const decision = c['decision'];
    // Bypass is decided before all others, so no earlier policy can stop it.
    if (decision === 'bypass') found.add(everyone(c) ? 'bypass-for-everyone' : 'bypass-for-some');
    else if (decision === 'deny') { if (everyone(c) && !list(c, 'excludes').length) closed ??= c; }
    else if (everyone(c)) {
      if (!closed) found.add('open-to-everyone');
      else if (closed.reasons.includes('order-ambiguous') && c.reasons.includes('order-ambiguous')) doubts.add('order-ambiguous');
    }
  }
  if (found.size) return deviation('access-coverage', target, found.has('bypass-for-everyone') || found.has('open-to-everyone') ? 'critical' : 'high', [...found], seen, { whole: whole && !doubts.size });
  return doubts.size ? unknown('access-coverage', target, [...doubts], seen) : pass('access-coverage', target, seen);
}));

const apiInventory: Rule['judge'] = (p, b) => {
  const approved = new Map(b.api.map((x) => [x.target, x]));
  const checks: Check[] = [], done = new Set<string>();
  for (const s of snapshotsOf(p, 'apiShield')) for (const c of s.controls.filter((x) => x.type === 'api-operation')) {
    const want = approved.get(c.target), seen = seenIn(s);
    if (!want && !b.apiZones.includes(s.target)) continue;
    done.add(c.target);
    if (c.state === 'unknown') checks.push(unknown('api-inventory', c.target, why(c), seen));
    else if (c.state === 'absent') checks.push(want ? deviation('api-inventory', c.target, 'medium', ['operation-absent'], seen) : pass('api-inventory', c.target, seen));
    else if (!want) checks.push(deviation('api-inventory', c.target, 'low', ['operation-not-approved'], seen));
    else checks.push(want.verb === c['verb'] ? pass('api-inventory', c.target, seen) : deviation('api-inventory', c.target, 'medium', ['verb-changed'], seen));
  }
  for (const zone of b.apiZones) if (!snapshotsOf(p, 'apiShield').some((s) => s.target === zone)) checks.push(notCaptured('api-inventory', zone));
  for (const { target } of b.api) if (!done.has(target)) checks.push(notCaptured('api-inventory', target));
  return only(checks);
};

const grantExcess: Rule['judge'] = (p, b) => {
  if (b.grants === null) return only([]);
  const facts = p.identity;
  if (!facts) return only([notCaptured('grant-excess', p.projectRef)]);
  const seen: Seen = { evidence: [facts.evidence], observedAt: facts.observedAt };
  const approved = b.grants;
  const checks = new Map<string, Check>();
  // The broadest first, so that overlapping grants of one group give one finding, at the scope that decides.
  for (const g of [...facts.verified].sort((x, y) => Number(x.within !== null) - Number(y.within !== null))) {
    const same = approved.filter((a) => a.slot === g.slot && a.group === g.group);
    const subject = `${g.slot} ${g.group}`, account = g.within ?? g.scope, key = JSON.stringify([account, subject]);
    if (same.some((a) => a.scopeRef === g.scope || a.scopeRef === g.within)) { if (!checks.has(key)) checks.set(key, pass('grant-excess', account, seen, subject)); continue; }
    if (checks.get(key)?.outcome === 'deviation') continue;
    const writes = !/\bread\b/i.test(g.group), reader = g.slot === 'read' || g.slot === 'sensitive-read';
    checks.set(key, deviation('grant-excess', account, writes && reader ? 'critical' : writes ? 'high' : 'medium', [same.length ? 'scope-too-broad' : 'grant-not-approved', ...(writes && reader ? ['reader-can-write'] : [])], seen, { subject }));
  }
  for (const g of facts.unverified) {
    const account = g.within ?? g.scope, subject = `${g.slot} ${g.group}`, key = JSON.stringify([account, subject]);
    if (!checks.has(key) || checks.get(key)!.outcome === 'pass') checks.set(key, unknown('grant-excess', account, ['grant-not-verified'], seen, subject));
  }
  return { checks: [...checks.values()], extents: facts.accounts.map((target) => ({ rule: 'grant-excess', target, complete: true, observedAt: facts.observedAt })), notes: [] };
};

const bindingDrift: Rule['judge'] = (p, b) => {
  const checks: Check[] = [], extents: Extent[] = [];
  for (const target of b.bindings) {
    const w = p.workers.find((x) => x.target === target);
    if (!w) { checks.push(notCaptured('binding-drift', target)); continue; }
    const seen: Seen = { evidence: [w.evidence], observedAt: w.observedAt };
    extents.push({ rule: 'binding-drift', target, complete: w.complete, observedAt: w.observedAt });
    if (!w.complete) checks.push(unknown('binding-drift', target, ['bindings-incomplete'], seen));
    for (const { name, state, place } of w.bindings) {
      const outside = place === 'outside';
      const found = [...(state === 'drifted' || state === 'undeclared' || state === 'absent' ? [`binding-${state}`] : []), ...(outside ? ['binds-outside-scope'] : [])];
      if (found.length) checks.push(deviation('binding-drift', target, outside && state !== 'matched' ? 'critical' : state === 'undeclared' && !outside ? 'medium' : 'high', found, seen, { subject: name, whole: w.complete }));
      else checks.push(state === 'unknown' || place === 'unknown' ? unknown('binding-drift', target, [state === 'unknown' ? 'binding-not-readable' : 'target-not-visible'], seen, name) : pass('binding-drift', target, seen, name));
    }
  }
  return { checks, extents, notes: [] };
};

/** Three plain numbers. Anything else, such as a pre-release or a range, cannot be placed. */
const numbers = (v: string): readonly number[] | null => { const m = /^(\d{1,9})\.(\d{1,9})\.(\d{1,9})$/.exec(v); return m ? m.slice(1).map(Number) : null; };
const before = (a: readonly number[], b: readonly number[]): boolean => { for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i]! < b[i]!; return false; };
const dependencyAdvisory: Rule['judge'] = (p, b) => {
  const checks: Check[] = [], extents: Extent[] = [];
  const reviewed = b.advisories.filter((a) => a.reviewedIn !== null);
  const notes = reviewed.length < b.advisories.length ? ['unreviewed-advisory-ignored'] : [];
  if (!p.dependencies.length) return { checks: reviewed.length ? [notCaptured('dependency-advisory', p.projectRef)] : [], extents, notes };
  for (const d of p.dependencies) {
    const seen: Seen = { evidence: [d.evidence], observedAt: d.observedAt };
    for (const a of reviewed) {
      const versions = d.packages.filter((x) => x.name === a.package).map((x) => (x.version === null ? null : numbers(x.version)));
      const hit = versions.some((v) => v !== null && !before(v, numbers(a.introduced)!) && (a.fixed === null || before(v, numbers(a.fixed)!)));
      if (hit) checks.push(deviation('dependency-advisory', d.target, a.severity, ['affected-version'], seen, { subject: a.id, whole: d.complete }));
      else if (versions.includes(null)) checks.push(unknown('dependency-advisory', d.target, ['version-not-known'], seen, a.id));
      else checks.push(d.complete ? pass('dependency-advisory', d.target, seen, a.id) : unknown('dependency-advisory', d.target, ['packages-incomplete'], seen, a.id));
    }
  }
  return { checks, extents, notes };
};

const ZONE_SETTING: Proposal = { action: 'configure', kind: 'zone.setting', onTarget: true };
const inspect = (view: View): string => `Run controls.inspect with the view ${view} again, capture, assess with the same baseline, and compare.`;
export const RULES: readonly Rule[] = Object.freeze([
  {
    id: 'tls-mode', version: 1, title: 'The zone uses an approved TLS mode', impact: 'Traffic can be read or changed between visitors, Cloudflare and the origin.',
    step: 'Plan the approved mode. First check that the origin has a certificate that this mode accepts.', plan: () => ZONE_SETTING, verify: inspect('tls'), judge: tlsMode,
  },
  {
    id: 'tls-minimum', version: 1, title: 'The zone refuses TLS versions below the approved one', impact: 'Visitors can connect with an outdated TLS version.',
    step: 'Plan the approved lowest version. First check which clients still use an older one.', plan: () => ZONE_SETTING, verify: inspect('tls'), judge: tlsMinimum,
  },
  {
    id: 'dns-exposure', version: 1, title: 'Every assigned record is approved, and proxied where it should be', impact: 'A name leads past the proxy or to a place that nobody approved, so the zone rules do not apply to it.',
    step: 'Find out who made the record. Then plan the approved state, or have the baseline reviewed.', plan: (seen) => (seen.includes('record-not-approved') ? null : { action: seen.includes('record-absent') ? 'create' : 'update', kind: 'dns.record', onTarget: true }), verify: inspect('dns'), judge: dnsExposure,
  },
  {
    id: 'waf-phase', version: 1, title: 'Each expected firewall phase has an active rule that is not skipped', impact: 'Requests that the firewall should stop can reach the application.',
    step: 'Plan the missing rule, or a change of the rule that skips it. If the phase has no ruleset, a person has to create it in the dashboard.', plan: (seen) => (seen.includes('phase-absent') ? null : { action: seen.includes('everything-skipped') ? 'update' : 'create', kind: 'waf.rule', onTarget: false }), verify: inspect('waf'), judge: wafPhase,
  },
  {
    id: 'access-coverage', version: 1, title: 'Each protected application exists, and no policy lets everyone in', impact: 'People without a login can reach a protected application.',
    step: 'Plan the approved policy. If the application is missing, a person has to create it in the dashboard.', plan: (seen) => (seen.includes('application-absent') ? null : { action: 'update', kind: 'access.policy', onTarget: false }), verify: inspect('access'), judge: accessCoverage,
  },
  {
    id: 'api-inventory', version: 1, title: 'API Shield lists exactly the approved operations', impact: 'Checks that API Shield makes for each operation miss the ones it does not list.',
    step: 'Compare the list with the API contract of the release, and correct the one that is wrong. A person does this in the dashboard.', plan: () => null, verify: inspect('apiShield'), judge: apiInventory,
  },
  {
    id: 'grant-excess', version: 1, title: 'No credential has more permissions than approved', impact: 'Whoever holds the credential can do more than the project needs.',
    step: 'Issue a credential with the approved groups and scopes, switch to it, and revoke the old one. A person does this.', plan: () => null, verify: 'Verify the grants again, run identity.inspect with the view permissions, capture, assess with the same baseline, and compare.', judge: grantExcess,
  },
  {
    id: 'binding-drift', version: 1, title: 'The bindings of a Worker are the ones in its configuration', impact: 'The Worker reads or changes other data than the reviewed release says.',
    step: 'Deploy the reviewed configuration again, or review the change. Plan it as settings of the Worker.', plan: () => ({ action: 'configure', kind: 'worker.settings', onTarget: true }), verify: 'Run worker.inspect with the view settings again, capture, assess with the same baseline, and compare.', judge: bindingDrift,
  },
  {
    id: 'dependency-advisory', version: 1, title: 'No release holds a package version with a reviewed advisory', impact: 'The release holds a version with a known weakness. Whether it can be reached was not checked.',
    step: 'Update the package in the product repository, review and release it. A person does this.', plan: () => null, verify: 'Read the lockfile of the new release, capture, assess with the same baseline, and compare.', judge: dependencyAdvisory,
  },
] satisfies readonly Rule[]);
