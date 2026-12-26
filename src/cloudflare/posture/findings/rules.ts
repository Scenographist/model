// The rules. Each one compares what was read with the baseline and gives one
// check for every expectation: pass, deviation or unknown.
//
// "Pass" needs evidence. Whatever was not read, or not readable, is unknown.
// Any change of what a rule decides needs a new version, because a fix counts
// only when the same version saw the problem and saw it gone.
import { digestJson } from '../../../core/digest.ts';
import type { Json } from '../../../core/json-schema.ts';
import type { Control, ControlSnapshot, View } from '../controls/index.ts';
import { type Baseline, isBefore, type RuleId, type Severity, versionNumbers } from './contract.ts';
import type { Posture } from './posture.ts';

export type Outcome = 'pass' | 'deviation' | 'unknown';
export interface Check {
  readonly rule: RuleId;
  readonly target: string;
  readonly subject: string | null;
  readonly outcome: Outcome;
  /** For a deviation: exactly what was seen, with the value where a change of it matters. An exception has to name each. */
  readonly conditions: readonly string[];
  /** For unknown: what was missing. */
  readonly reasons: readonly string[];
  readonly severity: Severity | null;
  readonly coverage: 'complete' | 'partial' | 'none';
  readonly evidence: readonly string[];
  readonly observedAt: string | null;
}
/** A target whose subjects were all looked at. Without a check for it there, a subject does not exist. */
export interface Extent { readonly rule: RuleId; readonly target: string; readonly complete: boolean; readonly evidence: string; readonly observedAt: string }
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
  /** The reading that it judges. */
  readonly source: string;
  /** What a finding of this rule does not show. */
  readonly limits: readonly string[];
  /** How to look again. */
  readonly verify: string;
  readonly judge: (p: Posture, b: Baseline) => Judged;
}
export const ruleRefOf = (r: Pick<Rule, 'id' | 'version'>): string => `ref_rule-${r.id}-v${r.version}`.padEnd(20, '-');

type Seen = Pick<Check, 'evidence' | 'observedAt'>;
const base = { subject: null, conditions: [], reasons: [], severity: null } as const;
const pass = (rule: RuleId, target: string, seen: Seen, subject: string | null = null, whole = true): Check => ({ ...base, rule, target, subject, outcome: 'pass', coverage: whole ? 'complete' : 'partial', ...seen });
const unknown = (rule: RuleId, target: string, reasons: readonly string[], seen: Seen, subject: string | null = null): Check =>
  ({ ...base, rule, target, subject, outcome: 'unknown', reasons: [...new Set(reasons)].sort(), coverage: 'none', ...seen });
const deviation = (rule: RuleId, target: string, severity: Severity, conditions: readonly string[], seen: Seen, { subject = null, whole = true }: { readonly subject?: string | null; readonly whole?: boolean } = {}): Check =>
  ({ ...base, rule, target, subject, outcome: 'deviation', severity, conditions: [...new Set(conditions)].sort(), coverage: whole ? 'complete' : 'partial', ...seen });
const nowhere: Seen = { evidence: [], observedAt: null };
const notCaptured = (rule: RuleId, target: string, subject: string | null = null): Check => unknown(rule, target, ['not-captured'], nowhere, subject);
const only = (checks: readonly Check[]): Judged => ({ checks, extents: [], notes: [] });
const word = (value: unknown): string => String(value).toLowerCase().replaceAll(/[^a-z0-9]+/g, '-');

/** A mark for something with several parts, so that any change of it is another condition. */
const mark = (name: string, of: Json): string => `${name}-${/([0-9a-f]{12})[0-9a-f]*$/.exec(digestJson(of))![1]}`;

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
      // To go without a proxy was approved for the approved types only. Mail cannot use one, and an address can.
      const direct = want?.proxied === false && want.recordTypes.includes(type!);
      const exposed = ADDRESSES.has(type!) && proxied === false && !direct;
      const found = [...(want ? [] : ['record-not-approved']), ...(want?.recordTypes.includes(type!) ? [] : [`record-type-${word(type)}`]), ...(exposed ? ['not-proxied'] : [])];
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
/** A rule that surely runs for every request. */
const always = (r: Control): boolean => r['enabled'] === 'yes' && r['matches'] === 'all';
/**
 * Whether a rule can take away what the baseline expects. An expression with fields may match any share of the
 * requests, and which is not known. So it counts where all of them should be protected, and not where some are enough.
 */
const mayRun = (r: Control, reach: string): boolean => r['enabled'] !== 'no' && r['matches'] !== 'none' && (r['matches'] !== 'some' || reach === 'all');
const skipsOf = (r: Control): readonly string[] | null => (r['skips'] as readonly string[] | undefined) ?? null;
const rulesOf = (s: ControlSnapshot, phase: string): readonly Control[] => s.controls.filter((c) => c.type === 'waf-rule' && c['phase'] === phase);
/** What rules of earlier phases do to this one: skip it for sure, or leave these doubts. */
function skippedBefore(s: ControlSnapshot, phase: string, reach: string): 'skipped' | readonly string[] {
  const doubts = new Set<string>();
  // Once something could not be read, or an earlier phase may itself be skipped, nothing after it is sure to run.
  let sure = true;
  for (const earlier of ORDER.slice(0, ORDER.indexOf(phase))) {
    if (s.controls.some((c) => c.type === 'waf-phase' && c['phase'] === earlier && c.state === 'unknown')) { doubts.add('earlier-phase-not-visible'); sure = false; }
    for (const r of rulesOf(s, earlier).filter((x) => mayRun(x, reach))) {
      const action = r['action'] as string, skips = skipsOf(r);
      if (action === 'skip' && skips) {
        if (skips.includes(phase) && always(r) && sure) return 'skipped';
        if (skips.includes(phase) || skips.includes('named-rules')) doubts.add('earlier-phase-may-skip');
        if (skips.some((x) => ORDER.includes(x))) sure = false;
        if (skips.includes('rest-of-phase')) { if (always(r)) break; sure = false; }
      } else if (['skip', 'unknown', 'other'].includes(action) || (action === 'execute' && r['parent'] !== 'managed')) { doubts.add('earlier-phase-may-skip'); sure = false; }
    }
  }
  return [...doubts];
}
const wafPhase: Rule['judge'] = (p, b) => only(b.waf.map(({ target, phase, reach }) => {
  const s = snapshotsOf(p, 'waf').find((x) => x.target === target);
  const entry = s?.controls.find((c) => c.type === 'waf-phase' && c['phase'] === phase);
  if (!s || !entry) return notCaptured('waf-phase', target, phase);
  // What the account applies to all its zones is not read today, so this is partial.
  const seen = seenIn(s), whole = s.parts.every((x) => x.coverage === 'complete');
  const gap = (...conditions: readonly string[]): Check => deviation('waf-phase', target, 'high', conditions, seen, { subject: phase, whole });
  if (entry.state === 'absent') return gap('phase-absent');
  if (entry.state !== 'observed') return unknown('waf-phase', target, why(entry), seen, phase);
  const above = skippedBefore(s, phase, reach);
  if (above === 'skipped') return gap('skipped-by-earlier-phase');
  // `hiding` doubts are about rules that may switch off what comes after them. The others are about one rule only.
  const hiding = new Set<string>(), doubts = new Set<string>(), weak = new Set<string>();
  const open = (): Check => unknown('waf-phase', target, [...hiding, ...doubts, ...above], seen, phase);
  for (const r of rulesOf(s, phase)) {
    const action = r['action'] as string, matches = r['matches'] as string, parent = r['parent'];
    if (r['enabled'] === 'no' || matches === 'none') continue;
    if (action === 'skip') {
      const skips = skipsOf(r), rest = !skips || skips.includes('rest-of-phase') || skips.includes(phase);
      if (!mayRun(r, reach) || !(rest || skips.includes('named-rules'))) continue;
      // Whatever comes after a skip for everything does not run.
      if (skips && rest && always(r)) return hiding.size || doubts.size ? open() : gap('everything-skipped', ...weak);
      hiding.add(!rest ? 'rules-may-be-skipped' : skips && matches === 'some' ? 'skipped-for-some-requests' : 'rule-not-readable');
      continue;
    }
    if (action === 'log') { weak.add('only-logging'); continue; }
    if (action === 'rewrite' || action === 'score') continue;
    if (action === 'execute') {
      const overrides = r['overrides'];
      // Which rules another ruleset holds is not read, unless Cloudflare manages it. It may hold none, or one that skips.
      if (parent !== 'managed') { (mayRun(r, reach) ? hiding : doubts).add(parent === 'unknown' ? 'parent-policy-not-visible' : 'parent-rules-not-read'); continue; }
      if (overrides === 'off') { weak.add('parent-switched-off'); continue; }
      if (overrides === 'log-only') { weak.add('only-logging'); continue; }
      if (overrides !== 'none') { doubts.add(overrides === 'changed' ? 'parent-changed-by-overrides' : 'rule-not-readable'); continue; }
    } else if (!ACTIVE.has(action)) { hiding.add('rule-not-readable'); continue; }
    if (r['enabled'] !== 'yes' || matches === 'unknown') { hiding.add('rule-not-readable'); continue; }
    if (reach === 'all' && matches !== 'all') { weak.add('protection-not-general'); continue; }
    return hiding.size || above.length ? open() : pass('waf-phase', target, seen, phase, whole);
  }
  return hiding.size || doubts.size ? open() : gap('no-active-rule', ...weak);
}));

/** What Service Auth can ask for that a stranger does not have. */
const CREDENTIALS: ReadonlySet<string> = new Set(['service_token', 'any_valid_service_token', 'certificate', 'common_name']);
/** What says only where a request comes from. */
const PLACES: ReadonlySet<string> = new Set(['ip', 'ip_list', 'geo']);
const shapeOf = (c: Control): Json => ['decision', 'admits', 'requires', 'excludes'].map((k) => c[k] as Json);
const accessCoverage: Rule['judge'] = (p, b) => only(b.access.map(({ target, public: open }) => {
  const f = controlOf(p, 'access', target, 'access-app');
  if (!f) return notCaptured('access-coverage', target);
  const seen = seenIn(f.s);
  if (open) return f.c.state === 'unknown' ? unknown('access-coverage', target, why(f.c), seen) : pass('access-coverage', target, seen);
  if (f.c.state === 'absent') return deviation('access-coverage', target, 'critical', ['application-absent'], seen);
  const whole = f.c['policyCoverage'] === 'complete';
  // Its policies say who sees the link. They do not protect where it leads.
  if (f.c['appType'] === 'bookmark') return deviation('access-coverage', target, 'critical', ['only-a-bookmark'], seen);
  const policies = f.s.controls.filter((c) => c.type === 'access-policy' && c.target === target).sort((x, y) => (x['position'] as number) - (y['position'] as number));
  const list = (c: Control, key: string): readonly string[] => c[key] as readonly string[];
  const among = (all: readonly string[], ...allowed: readonly string[]): boolean => all.every((k) => allowed.includes(k));
  /** Whether it is for everyone. To require "everyone" too asks for nothing more, and a kind that #90 does not know could be anything. */
  const reach = (c: Control): 'everyone' | 'some' | 'nobody' | 'not-known' => {
    const [admits, requires] = [list(c, 'admits'), list(c, 'requires')];
    if (list(c, 'excludes').includes('everyone')) return 'nobody';
    if (!(admits.includes('everyone') || admits.includes('other')) || !among(requires, 'everyone', 'other')) return 'some';
    return admits.includes('everyone') && !requires.includes('other') ? 'everyone' : 'not-known';
  };
  const doubts = new Set<string>(whole ? [] : ['policies-incomplete', ...f.c.reasons]), found = new Set<string>();
  const readable = policies.filter((c) => { const ok = !c.reasons.includes('policy-not-readable'); if (!ok) doubts.add('policy-not-readable'); return ok; });
  const walls = readable.filter((c) => c['decision'] === 'deny' && reach(c) === 'everyone' && !list(c, 'excludes').length);
  /** Two with the same precedence, or one without any: then nobody knows which one comes first. */
  const tied = (x: Control, y: Control): boolean => [x, y].some((c) => c.reasons.includes('precedence-missing')) || [x, y].every((c) => c.reasons.includes('order-ambiguous'));
  const shapes: Json[] = [];
  for (const c of readable) {
    const decision = c['decision'], to = reach(c);
    if (decision === 'deny' || to === 'nobody') continue;
    if (to === 'not-known') doubts.add('audience-not-known');
    // Bypass and Service Auth are decided before allow and deny, so no policy that denies can stop them.
    if (decision === 'bypass') {
      const kinds = list(c, 'admits').includes('everyone') ? list(c, 'requires') : list(c, 'admits');
      for (const k of to === 'everyone' ? ['everyone'] : kinds.filter((x) => x !== 'everyone')) found.add(`bypass-for-${word(k)}`);
      shapes.push(shapeOf(c));
    } else if (decision === 'non_identity') {
      // Service Auth asks for no login. Without a token or certificate it asks for nothing that a stranger cannot have.
      const [admits, requires] = [list(c, 'admits'), list(c, 'requires')];
      const bare = requires.some((k) => CREDENTIALS.has(k)) ? [] : (admits.includes('everyone') ? requires : admits).filter((k) => PLACES.has(k));
      if (to === 'everyone') found.add('open-without-login');
      else for (const k of bare) found.add(`no-login-for-${word(k)}`);
      if (to === 'everyone' || bare.length) shapes.push(shapeOf(c));
    } else if (to === 'everyone') {
      if (walls.some((w) => !tied(w, c) && (w['position'] as number) < (c['position'] as number))) continue;
      else if (walls.some((w) => tied(w, c))) doubts.add('order-ambiguous');
      else { found.add('open-to-everyone'); shapes.push(shapeOf(c)); }
    }
  }
  if (found.size) return deviation('access-coverage', target, ['bypass-for-everyone', 'open-to-everyone', 'open-without-login'].some((x) => found.has(x)) ? 'critical' : 'high', [...found, mark('policies', shapes.map((x) => digestJson(x)).sort()), ...doubts], seen, { whole: whole && !doubts.size });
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
    else if (!want) checks.push(deviation('api-inventory', c.target, 'low', ['operation-not-approved', `verb-${word(c['verb'])}`], seen));
    else checks.push(want.verb === c['verb'] ? pass('api-inventory', c.target, seen) : deviation('api-inventory', c.target, 'medium', [`verb-${word(c['verb'])}`], seen));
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
  // The target is the account or zone of the grant, so the same group with another reach is another finding, and
  // accepting one does not accept the other.
  for (const g of facts.verified) {
    const same = approved.filter((a) => a.slot === g.slot && a.group === g.group);
    const subject = `${g.slot} ${g.group}`, key = JSON.stringify([g.scope, subject]);
    if (same.some((a) => a.scopeRef === g.scope || a.scopeRef === g.within)) { checks.set(key, pass('grant-excess', g.scope, seen, subject)); continue; }
    const writes = !/\bread\b/i.test(g.group), reader = g.slot === 'read' || g.slot === 'sensitive-read';
    checks.set(key, deviation('grant-excess', g.scope, writes && reader ? 'critical' : writes ? 'high' : 'medium', [same.length ? 'scope-too-broad' : 'grant-not-approved', ...(writes && reader ? ['reader-can-write'] : [])], seen, { subject }));
  }
  for (const g of facts.unverified) {
    const subject = `${g.slot} ${g.group}`, key = JSON.stringify([g.scope, subject]);
    if (!checks.has(key) || checks.get(key)!.outcome === 'pass') checks.set(key, unknown('grant-excess', g.scope, ['grant-not-verified'], seen, subject));
  }
  return { checks: [...checks.values()], extents: facts.scopes.map((target) => ({ rule: 'grant-excess', target, complete: true, evidence: facts.evidence, observedAt: facts.observedAt })), notes: [] };
};

const bindingDrift: Rule['judge'] = (p, b) => {
  const checks: Check[] = [], extents: Extent[] = [];
  for (const target of b.bindings) {
    const w = p.workers.find((x) => x.target === target);
    if (!w) { checks.push(notCaptured('binding-drift', target)); continue; }
    const seen: Seen = { evidence: [w.evidence], observedAt: w.observedAt };
    extents.push({ rule: 'binding-drift', target, complete: w.complete, evidence: w.evidence, observedAt: w.observedAt });
    if (!w.complete) checks.push(unknown('binding-drift', target, ['bindings-incomplete'], seen));
    for (const { name, state, place, to } of w.bindings) {
      const outside = place === 'outside';
      const found = [...(state === 'drifted' || state === 'undeclared' || state === 'absent' ? [`binding-${state}`] : []), ...(outside ? ['binds-outside-scope'] : [])];
      if (found.length && to !== null) found.push(mark('to', to));
      if (found.length) checks.push(deviation('binding-drift', target, outside && state !== 'matched' ? 'critical' : state === 'undeclared' ? 'medium' : 'high', found, seen, { subject: name, whole: w.complete }));
      else checks.push(state === 'unknown' || place === 'unknown' ? unknown('binding-drift', target, [state === 'unknown' ? 'binding-not-readable' : 'target-not-visible'], seen, name) : pass('binding-drift', target, seen, name));
    }
    // Secrets and the like come as a type and a number. Their names are not shown, so this names the type.
    for (const { type, count } of w.others) checks.push(deviation('binding-drift', target, 'medium', ['binding-undeclared', `count-${count}`], seen, { subject: `type ${type}`, whole: w.complete }));
  }
  return { checks, extents, notes: [] };
};

const dependencyAdvisory: Rule['judge'] = (p, b) => {
  const checks: Check[] = [], extents: Extent[] = [];
  const reviewed = b.advisories.filter((a) => a.reviewedIn !== null);
  const notes = reviewed.length < b.advisories.length ? ['unreviewed-advisory-ignored'] : [];
  if (!p.dependencies.length) return { checks: reviewed.length ? [notCaptured('dependency-advisory', p.projectRef)] : [], extents, notes };
  // The baseline expects these Workers, so their packages are missing if nobody handed them over.
  if (reviewed.length) for (const w of b.bindings) if (!p.dependencies.some((d) => d.target === w)) checks.push(notCaptured('dependency-advisory', w));
  for (const d of p.dependencies) {
    const seen: Seen = { evidence: [d.evidence], observedAt: d.observedAt };
    for (const a of reviewed) {
      const versions = d.packages.filter((x) => x.name === a.package).map((x) => (x.version === null ? null : versionNumbers(x.version)));
      const hit = versions.some((v) => v !== null && !isBefore(v, versionNumbers(a.introduced)!) && (a.fixed === null || isBefore(v, versionNumbers(a.fixed)!)));
      if (hit) checks.push(deviation('dependency-advisory', d.target, a.severity, ['affected-version', `severity-${a.severity}`], seen, { subject: a.id, whole: d.complete }));
      else if (versions.includes(null)) checks.push(unknown('dependency-advisory', d.target, ['version-not-known'], seen, a.id));
      else checks.push(d.complete ? pass('dependency-advisory', d.target, seen, a.id) : unknown('dependency-advisory', d.target, ['packages-incomplete'], seen, a.id));
    }
  }
  return { checks, extents, notes };
};

/** Something public that the baseline does not name was judged by nobody. That is said, and it is not a finding. */
const unnamed = (what: 'worker' | 'bucket', facts: readonly { readonly target: string; readonly open: boolean; readonly unclear: boolean }[], named: readonly { readonly target: string }[] = [], unread: readonly string[] = []): string[] => {
  const rest = facts.filter((f) => !named.some((n) => n.target === f.target));
  return [...(rest.some((f) => f.open) ? [`public-${what}-not-in-baseline`] : []), ...(rest.some((f) => f.unclear) || unread.some((u) => !named.some((n) => n.target === u)) ? [`${what}-exposure-not-known`] : [])];
};

const workerExposure: Rule['judge'] = (p, b) => ({ ...only((b.workers ?? []).flatMap((want) => {
  const f = p.exposure.find((x) => x.target === want.target);
  return ([['workers.dev', 'workersDev'], ['version-urls', 'previewUrls']] as const).map(([subject, key]) => {
    if (!f) return notCaptured('worker-exposure', want.target, subject);
    const seen: Seen = { evidence: [f.evidence], observedAt: f.observedAt };
    if (f[key] === 'off' || (f[key] === 'on' && want[key])) return pass('worker-exposure', want.target, seen, subject);
    // Access can stand in front of such an address, and is not read here. So this is partial.
    return f[key] === 'on' ? deviation('worker-exposure', want.target, 'high', ['public-address-not-approved'], seen, { subject, whole: false }) : unknown('worker-exposure', want.target, ['setting-not-readable'], seen, subject);
  });
})), notes: unnamed('worker', p.exposure.map(({ target, workersDev, previewUrls }) => ({ target, open: [workersDev, previewUrls].includes('on'), unclear: [workersDev, previewUrls].includes('unknown') })), b.workers, p.unread.workers) });

const storageExposure: Rule['judge'] = (p, b) => ({ ...only((b.buckets ?? []).flatMap((want) => {
  const f = p.buckets.find((x) => x.target === want.target);
  if (!f) return ['r2.dev', 'custom-domains'].map((subject) => notCaptured('storage-exposure', want.target, subject));
  const seen: Seen = { evidence: [f.evidence], observedAt: f.observedAt };
  const url = f.developmentUrl === 'off' || (f.developmentUrl === 'on' && want.developmentUrl) ? pass('storage-exposure', want.target, seen, 'r2.dev')
    // Neither Access nor the firewall can stand in front of this address.
    : f.developmentUrl === 'on' ? deviation('storage-exposure', want.target, 'critical', ['public-address-not-approved'], seen, { subject: 'r2.dev' }) : unknown('storage-exposure', want.target, ['setting-not-readable'], seen, 'r2.dev');
  const open = f.domains.filter((d) => d.enabled === 'yes'), outside = open.filter((d) => d.zoneState === 'not-assigned').length;
  const found = [...(open.length && !want.customDomains ? ['public-address-not-approved', `count-${open.length}`] : []), ...(outside ? ['domain-outside-scope', `outside-${outside}`] : [])];
  const doubts = [...(f.domainsKnown ? [] : ['domains-incomplete']), ...(f.domains.some((d) => d.enabled === 'unknown' && (!want.customDomains || d.zoneState === 'not-assigned')) ? ['setting-not-readable'] : []), ...(f.domains.some((d) => d.enabled !== 'no' && d.zoneState === 'unknown') ? ['zone-not-known'] : [])];
  // Another domain is another condition, and so is a doubt. An exception for what was seen does not cover what was not.
  if (found.length) found.push(mark('domains', open.map((d) => d.domainRef).sort()), ...doubts);
  const domains = found.length ? deviation('storage-exposure', want.target, 'high', found, seen, { subject: 'custom-domains', whole: !doubts.length })
    : doubts.length ? unknown('storage-exposure', want.target, doubts, seen, 'custom-domains') : pass('storage-exposure', want.target, seen, 'custom-domains');
  return [url, domains];
})), notes: unnamed('bucket', p.buckets.map((f) => ({ target: f.target, open: f.developmentUrl === 'on' || f.domains.some((d) => d.enabled === 'yes'), unclear: f.developmentUrl === 'unknown' || !f.domainsKnown || f.domains.some((d) => d.enabled === 'unknown') })), b.buckets, p.unread.buckets) });

const ZONE_SETTING: Proposal = { action: 'configure', kind: 'zone.setting', onTarget: true };
const inspect = (view: View): string => `Run controls.inspect with the view ${view} again, capture, assess with the same baseline, and compare.`;
export const RULES: readonly Rule[] = Object.freeze([
  {
    id: 'tls-mode', version: 1, title: 'The zone uses an approved TLS mode', impact: 'Traffic can be read or changed between visitors, Cloudflare and the origin.',
    step: 'Plan the approved mode. First check that the origin has a certificate that this mode accepts.', plan: () => ZONE_SETTING, verify: inspect('tls'), source: 'controls.inspect/tls', limits: ['The setting was read. No connection was tried, and the certificate of the origin was not looked at.', 'Rules that change the mode for some requests are not read.'], judge: tlsMode,
  },
  {
    id: 'tls-minimum', version: 1, title: 'The zone refuses TLS versions below the approved one', impact: 'Visitors can connect with an outdated TLS version.',
    step: 'Plan the approved lowest version. First check which clients still use an older one.', plan: () => ZONE_SETTING, verify: inspect('tls'), source: 'controls.inspect/tls', limits: ['The setting was read. No connection was tried.', 'A setting for a single hostname can differ and is not read.'], judge: tlsMinimum,
  },
  {
    id: 'dns-exposure', version: 3, title: 'Every assigned record is approved, and proxied where it should be', impact: 'A name leads past the proxy or to a place that nobody approved, so the zone rules do not apply to it.',
    step: 'Find out who made the record. Then plan the approved state, or have the baseline reviewed.', plan: (seen) => (seen.includes('record-not-approved') ? null : { action: seen.includes('record-absent') ? 'create' : 'update', kind: 'dns.record', onTarget: true }), verify: inspect('dns'), source: 'controls.inspect/dns', limits: ['Only assigned records are looked at.', 'Where a record points is hidden, so a changed address is not noticed.'], judge: dnsExposure,
  },
  {
    id: 'waf-phase', version: 3, title: 'Each expected firewall phase has an active rule that is not skipped', impact: 'Requests that the firewall should stop can reach the application.',
    step: 'Plan the missing rule, or a change of the rule that skips it. If the phase has no ruleset, a person has to create it in the dashboard.', plan: (seen) => (seen.includes('phase-absent') ? null : { action: ['everything-skipped', 'skipped-by-earlier-phase', 'parent-switched-off'].some((x) => seen.includes(x)) ? 'update' : 'create', kind: 'waf.rule', onTarget: false }), verify: inspect('waf'), source: 'controls.inspect/waf', limits: ['Firewall rules of the account are not read.', 'Whether a rule stops a given request was not tried.'], judge: wafPhase,
  },
  {
    id: 'access-coverage', version: 3, title: 'Each protected application exists, and no policy lets everyone in', impact: 'People without a login can reach a protected application.',
    step: 'Plan the approved policy. If the application is missing, a person has to create it in the dashboard.', plan: (seen) => (seen.includes('application-absent') ? null : { action: 'update', kind: 'access.policy', onTarget: false }), verify: inspect('access'), source: 'controls.inspect/access', limits: ['Policies show kinds of condition, not values. A group or login method that admits anyone passes.', 'Whether the origin can be reached without Access is not checked.'], judge: accessCoverage,
  },
  {
    id: 'api-inventory', version: 2, title: 'API Shield lists exactly the approved operations', impact: 'Checks that API Shield makes for each operation miss the ones it does not list.',
    step: 'Compare the list with the API contract of the release, and correct the one that is wrong. A person does this in the dashboard.', plan: () => null, verify: inspect('apiShield'), source: 'controls.inspect/apiShield', limits: ['It shows what API Shield lists, and not what it enforces.'], judge: apiInventory,
  },
  {
    id: 'grant-excess', version: 2, title: 'No credential has more permissions than approved', impact: 'Whoever holds the credential can do more than the project needs.',
    step: 'Issue a credential with the approved groups and scopes, switch to it, and revoke the old one. A person does this.', plan: () => null, verify: 'Verify the grants again, run identity.inspect with the view permissions, capture, assess with the same baseline, and compare.', source: 'identity.inspect/permissions', limits: ['It covers the grants that an operator verified. A grant that nobody recorded is not seen.'], judge: grantExcess,
  },
  {
    id: 'binding-drift', version: 3, title: 'The bindings of a Worker are the ones in its configuration', impact: 'The Worker reads or changes other data than the reviewed release says.',
    step: 'Deploy the reviewed configuration again, or review the change. Plan it as settings of the Worker.', plan: () => ({ action: 'configure', kind: 'worker.settings', onTarget: true }), verify: 'Run worker.inspect with the view settings again, capture, assess with the same baseline, and compare.', source: 'worker.inspect/settings', limits: ['Names of undeclared secrets and variables are hidden, and they are counted only.', 'The settings are those of the latest version. Older versions with traffic are not compared.'], judge: bindingDrift,
  },
  {
    id: 'dependency-advisory', version: 3, title: 'No release holds a package version with a reviewed advisory', impact: 'The release holds a version with a known weakness. Whether it can be reached was not checked.',
    step: 'Update the package in the product repository, review and release it. A person does this.', plan: () => null, verify: 'Read the lockfile of the new release, capture, assess with the same baseline, and compare.', source: 'lockfile', limits: ['It covers reviewed advisories only.', 'Whether the application uses the affected code was not checked.'], judge: dependencyAdvisory,
  },
  {
    id: 'worker-exposure', version: 1, title: 'A Worker is public only where that was approved', impact: 'The Worker answers on an address outside the assigned zones, so their firewall and TLS rules do not apply there.',
    step: 'Set workers_dev and preview_urls to false in the Wrangler file, review it and deploy. A change in the dashboard alone is undone by the next deployment.', plan: () => null, verify: 'Run worker.inspect with the view exposure again, capture, assess with the same baseline, and compare.',
    source: 'worker.inspect/exposure', limits: ['An Access policy can protect such an address, and it is not read here.', 'The address was not called.', 'A custom domain of the Worker in a zone that is not assigned is not reported.'], judge: workerExposure,
  },
  {
    id: 'storage-exposure', version: 2, title: 'A bucket is public only where that was approved', impact: 'Anybody who knows or guesses the name of an object can read it.',
    step: 'Ask the owner whether the bucket is meant to be public. If not, a person switches off the address in the dashboard. If so, have the baseline reviewed.', plan: () => null, verify: 'Run state.inspect with the view publicAccess again, capture, assess with the same baseline, and compare.',
    source: 'state.inspect/publicAccess', limits: ['No object was requested, and what the bucket holds was not looked at.', 'A Worker can give out objects of a closed bucket. That is not checked.', 'Access or firewall rules on a custom domain are not read here.', 'A custom domain can be enabled while its certificate is still pending, and then it does not answer yet.', 'Whether an assigned zone still belongs to the account is known only after inventory.list has read the zones.'], judge: storageExposure,
  },
] satisfies readonly Rule[]);
