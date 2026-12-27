// Assessments and comparisons. Pure: the same inputs give the same answer.
import type { Clock } from '../../../core/clock.ts';
import { digestJson } from '../../../core/digest.ts';
import { Refusal } from '../../../core/refusal.ts';
import { type Baseline, contentOf, type Exceptions, type Problem, type Rejected, type RuleId, SEVERITIES, type Severity } from './contract.ts';
import type { View } from '../controls/index.ts';
import type { Posture } from './posture.ts';
import { type Check, type Extent, type Outcome, type Rule, ruleRefOf, RULES } from './rules.ts';

export const CLASSES = ['deviation', 'missing-evidence', 'accepted'] as const;
/** `missing-evidence` never means that something is wrong, and never that it is fine. */
export type Classification = (typeof CLASSES)[number];

/** A step for a person. It names what `change.plan` needs, and holds no approval and no value. */
export interface Remediation {
  readonly step: string;
  readonly proposal?: { readonly tool: 'change.plan'; readonly action: 'configure' | 'create' | 'update'; readonly kind: string; /** Missing when the change is about something that the finding does not name, such as one policy. */ readonly targetRef?: string; readonly needs: readonly ('target' | 'desiredRef' | 'snapshotRef' | 'ownerRef')[] };
}
export const MISSING_STEP = 'Get the missing evidence first. Change nothing because of this finding.';
export interface Finding {
  /** The same for one gap in every assessment, so that it can be followed. */
  readonly ref: string;
  readonly ruleId: RuleId;
  readonly ruleVersion: number;
  readonly ruleRef: string;
  readonly targetRef: string;
  readonly subject?: string;
  readonly classification: Classification;
  readonly severity: Severity | 'not-rated';
  readonly confidence: 'high' | 'medium' | 'none';
  readonly evidenceRefs: readonly string[];
  /** The reading that it comes from, and when that was made. No time means that there was none. */
  readonly source: string;
  readonly observedAt?: string;
  readonly coverage: Check['coverage'];
  readonly conditions: readonly string[];
  readonly reasons: readonly string[];
  readonly impact: string;
  readonly remediation: Remediation;
  readonly verification: string;
  /** What this finding does not show. */
  readonly limitations: readonly string[];
  /** After this the finding has to be checked again. */
  readonly expiry: string;
  /** Only `active` changes the class. `invalid` never counts, whatever else it says. */
  readonly exception?: { readonly id?: string; readonly state: 'active' | 'expired' | 'not-yet-valid' | 'does-not-cover' | 'invalid'; readonly expiresAt?: string; readonly problems?: readonly Problem[] };
}
export interface RuleSummary { readonly ruleRef: string; readonly ruleId: RuleId; readonly ruleVersion: number; readonly passed: number; readonly deviations: number; readonly missing: number; readonly accepted: number }
export interface Assessment {
  readonly ref: string;
  readonly postureRef: string;
  readonly baselineRef: string;
  readonly baselineDigest: string;
  /** From the baseline: how long a reading says how it is. */
  readonly maxAgeMinutes: number;
  readonly project: string;
  readonly environment: string;
  readonly assessedAt: string;
  /** The oldest reading behind it. */
  readonly observedAt: string;
  readonly rules: readonly string[];
  readonly summary: readonly RuleSummary[];
  readonly checks: readonly Check[];
  readonly extents: readonly Extent[];
  readonly findings: readonly Finding[];
  readonly notes: readonly string[];
  readonly exceptions: ExceptionsUse;
}
/** `not-usable`: the document as a whole does not fit, so none of it counts. */
export interface ExceptionsUse { readonly state: 'none' | 'used' | 'not-usable'; readonly rejected: readonly Rejected[] }

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const keyOf = (c: Pick<Check, 'rule' | 'target' | 'subject'>): string => JSON.stringify([c.rule, c.target, c.subject]);
const iso = (ms: number): string => new Date(ms).toISOString();

/**
 * What was read and what no part of the baseline names. Nobody judged it, so that is said. It is not a finding:
 * the baseline may leave it out for a good reason. Public Workers and buckets have words of their own (`rules.ts`).
 */
function notNamed(p: Posture, b: Baseline, old: (at: string | null) => boolean): string[] {
  const zones = (view: View, named: readonly string[]): boolean => p.controls.some((s) => s.view === view && !named.includes(s.target));
  const there = (view: View, type: string, named: readonly string[], whole: readonly string[] = []): boolean => p.controls.some((s) => s.view === view && !whole.includes(s.target) && s.controls.some((c) => c.type === type && c.state !== 'absent' && !named.includes(c.target)));
  const of = (list: readonly { readonly target: string }[]): string[] => list.map((x) => x.target);
  return [
    ...(zones('tls', of(b.tls)) ? ['tls-zone-not-in-baseline'] : []), ...(zones('waf', of(b.waf)) ? ['waf-zone-not-in-baseline'] : []), ...(there('dns', 'dns-record', of(b.dns), b.dnsZones) ? ['dns-record-not-in-baseline'] : []),
    ...(there('access', 'access-app', of(b.access)) ? ['access-app-not-in-baseline'] : []), ...(there('apiShield', 'api-operation', of(b.api), b.apiZones) ? ['api-operation-not-in-baseline'] : []),
    ...(p.addresses.some((a) => a.found.some((x) => !b.workers?.some((w) => w.target === a.target && w.addresses?.some((y) => y.ref === x.ref && y.revision === x.revision)))) ? ['worker-address-not-in-baseline'] : []),
    ...(p.addresses.some((a) => a.readAt === null || old(a.readAt)) ? ['worker-addresses-not-known'] : []), ...(p.addresses.some((a) => a.outside) ? ['worker-domain-outside-scope'] : []),
    ...(p.workers.some((w) => !b.bindings.includes(w.target)) ? ['worker-bindings-not-in-baseline'] : []),
  ];
}

export interface AssessInput {
  readonly posture: Posture;
  readonly baseline: Baseline;
  readonly exceptions?: Exceptions | 'not-usable' | null;
  readonly clock: Clock;
  /** Makes opaque refs. */
  readonly refOf: (what: string) => string;
  readonly rules?: readonly Rule[];
}

/** The best exception for a deviation, with the reason why it does or does not count. */
function exceptionFor(c: Check, ruleRef: string, all: Exceptions | null, now: number): NonNullable<Finding['exception']> | null {
  const about = (x: { readonly ruleRef?: string; readonly targetRef?: string; readonly subject?: string | null }): boolean => x.ruleRef === ruleRef && x.targetRef === c.target && x.subject === c.subject;
  const states = (all?.entries ?? []).filter(about).map((x) => ({
    id: x.id, expiresAt: x.expiresAt,
    state: now >= Date.parse(x.expiresAt) ? 'expired' as const : now < Date.parse(x.approvedAt) ? 'not-yet-valid' as const : c.conditions.every((k) => x.conditions.includes(k)) ? 'active' as const : 'does-not-cover' as const,
  }));
  const order = ['active', 'does-not-cover', 'not-yet-valid', 'expired'];
  const best = states.sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state) || byText(b.expiresAt, a.expiresAt) || byText(a.id, b.id))[0];
  if (best) return best;
  const bad = (all?.rejected ?? []).find(about);
  return bad ? { ...(bad.id === undefined ? {} : { id: bad.id }), state: 'invalid', problems: bad.problems } : null;
}

export function assess({ posture, baseline, exceptions: given = null, clock, refOf, rules = RULES }: AssessInput): Assessment {
  const exceptions = given === 'not-usable' ? null : given;
  const now = clock.now(), maxAge = baseline.maxAgeMinutes * 60_000;
  for (const d of [baseline, ...(exceptions ? [exceptions] : [])]) if (d.project !== posture.project || d.environment !== posture.environment) throw new Refusal('DENIED', 'the document belongs to another project or environment');
  // An old reading says how it was. It does not say how it is.
  const old = (at: string | null): boolean => at !== null && now - Date.parse(at) > maxAge;
  const checks: Check[] = [], extents: Extent[] = [], notes = new Set<string>(notNamed(posture, baseline, old)), findings: Finding[] = [], summary: RuleSummary[] = [];
  const held = new Set([...posture.controls.map((s) => s.ref), ...[posture.workers, posture.dependencies, posture.exposure, posture.buckets, posture.identity ? [posture.identity] : []].flat().map((x) => x.evidence)]);
  for (const rule of rules) {
    const ruleRef = ruleRefOf(rule);
    const judged = rule.judge(posture, baseline);
    judged.notes.forEach((n) => notes.add(n));
    const nothing = (c: Check, reason: string): Check => ({ ...c, outcome: 'unknown', severity: null, conditions: [], reasons: [reason], coverage: 'none' });
    // A verdict needs a reading of this posture behind it. Anything else is no evidence, whatever the rule says.
    const own = judged.checks.map((c): Check => (c.outcome !== 'unknown' && (c.observedAt === null || !c.evidence.length || !c.evidence.every((e) => held.has(e))) ? { ...nothing(c, 'evidence-not-in-posture'), evidence: [], observedAt: null } : old(c.observedAt) ? nothing(c, 'evidence-too-old') : c));
    checks.push(...own);
    extents.push(...judged.extents.map((e) => (old(e.observedAt) || !held.has(e.evidence) ? { ...e, complete: false } : e)));
    const count = { passed: 0, deviations: 0, missing: 0, accepted: 0 };
    for (const c of own) {
      if (c.outcome === 'pass') { count.passed += 1; continue; }
      const exception = c.outcome === 'deviation' ? exceptionFor(c, ruleRef, exceptions, now) : null;
      const classification = c.outcome === 'unknown' ? 'missing-evidence' : exception?.state === 'active' ? 'accepted' : 'deviation';
      count[classification === 'deviation' ? 'deviations' : classification === 'accepted' ? 'accepted' : 'missing'] += 1;
      const ends = [(c.observedAt === null ? now : Date.parse(c.observedAt)) + maxAge, ...(classification === 'accepted' ? [Date.parse(exception!.expiresAt!)] : [])];
      const plan = rule.plan(c.conditions);
      findings.push({
        ref: refOf(`finding ${digestJson([posture.project, posture.environment, ruleRef, c.target, c.subject])}`), ruleId: rule.id, ruleVersion: rule.version, ruleRef, targetRef: c.target, ...(c.subject === null ? {} : { subject: c.subject }),
        classification, severity: c.severity ?? 'not-rated', confidence: c.outcome === 'unknown' ? 'none' : c.coverage === 'complete' ? 'high' : 'medium', evidenceRefs: c.evidence, source: rule.source, ...(c.observedAt === null ? {} : { observedAt: c.observedAt }), coverage: c.coverage, conditions: c.conditions, reasons: c.reasons,
        impact: rule.impact,
        remediation: c.outcome === 'unknown' ? { step: MISSING_STEP } : {
          step: rule.step, ...(plan ? { proposal: { tool: 'change.plan', action: plan.action, kind: plan.kind, ...(plan.onTarget ? { targetRef: c.target } : {}), needs: [...(plan.onTarget ? [] : ['target' as const]), 'desiredRef', 'snapshotRef', 'ownerRef'] } } : {}),
        },
        verification: rule.verify, limitations: rule.limits, expiry: iso(Math.min(...ends)), ...(exception ? { exception } : {}),
      });
    }
    summary.push({ ruleRef, ruleId: rule.id, ruleVersion: rule.version, ...count });
  }
  const rank = (f: Finding): number => CLASSES.indexOf(f.classification) * 10 + (f.severity === 'not-rated' ? 9 : SEVERITIES.indexOf(f.severity));
  findings.sort((a, b) => rank(a) - rank(b) || byText(a.ruleRef, b.ruleRef) || byText(a.targetRef, b.targetRef) || byText(a.subject ?? '', b.subject ?? ''));
  const baselineDigest = contentOf(baseline), assessedAt = iso(now);
  return {
    ref: refOf(`assessment ${digestJson([posture.ref, baselineDigest, exceptions ? contentOf(exceptions) : given, rules.map(ruleRefOf), assessedAt])}`), postureRef: posture.ref, baselineRef: baseline.ref, baselineDigest, maxAgeMinutes: baseline.maxAgeMinutes,
    project: posture.project, environment: posture.environment, assessedAt, observedAt: posture.observedAt, rules: rules.map(ruleRefOf), summary, checks, extents, findings, notes: [...notes].sort(byText),
    exceptions: { state: given === 'not-usable' ? given : given ? 'used' : 'none', rejected: exceptions?.rejected ?? [] },
  };
}

export const VERDICTS = ['fixed', 'unchanged', 'regressed', 'unknown'] as const;
const WORST_FIRST = ['regressed', 'unknown', 'unchanged', 'fixed'] as const;
export type Verdict = (typeof VERDICTS)[number];
export interface Change { readonly targetRef: string; readonly subject?: string; readonly verdict: Verdict; readonly reasons: readonly string[]; readonly before: Outcome | 'not-there'; readonly after: Outcome | 'not-there' }
export interface Comparison { readonly verdict: Verdict; readonly reasons: readonly string[]; readonly ruleRef: string; readonly passed: number; /** Everything but what passed both times. */ readonly changes: readonly Change[] }

/**
 * What became of the deviations of one rule. An exception does not matter here:
 * accepting a gap does not close it. A second reading that has become older than
 * the baseline allows by `now` proves nothing any more, neither good nor bad.
 */
export function compare(before: Assessment, after: Assessment, ruleRef: string, now: number): Comparison {
  const nothing = (...reasons: string[]): Comparison => ({ verdict: 'unknown', reasons, ruleRef, passed: 0, changes: [] });
  if (before.project !== after.project || before.environment !== after.environment) throw new Refusal('DENIED', 'the assessments belong to different projects or environments');
  if (!before.rules.includes(ruleRef) || !after.rules.includes(ruleRef)) return nothing('rule-version-not-in-both');
  if (before.baselineDigest !== after.baselineDigest) return nothing('baseline-changed');
  if (before.postureRef === after.postureRef) return nothing('no-new-observation');
  const of = (a: Assessment) => {
    const checks = new Map(a.checks.filter((c) => ruleRefOf({ id: c.rule, version: versionIn(a, c.rule) }) === ruleRef).map((c) => [keyOf(c), c]));
    /** A subject without a check is gone only when everything in its target was seen. */
    const find = (key: string): Pick<Check, 'outcome' | 'observedAt' | 'conditions' | 'severity'> | null => {
      const c = checks.get(key);
      if (c) return c;
      const [rule, target] = JSON.parse(key) as [string, string];
      const e = a.extents.find((x) => x.rule === rule && x.target === target && x.complete);
      return e ? { outcome: 'pass', observedAt: e.observedAt, conditions: [], severity: null } : null;
    };
    return { checks, find };
  };
  const [b, a] = [of(before), of(after)];
  const changes: Change[] = [];
  let passed = 0;
  for (const key of [...new Set([...b.checks.keys(), ...a.checks.keys()])].sort(byText)) {
    const [, targetRef, subject] = JSON.parse(key) as [string, string, string | null];
    const x = b.find(key), y = a.find(key);
    const verdict = ((): readonly [Verdict, ...string[]] => {
      if (!y || y.outcome === 'unknown') return ['unknown', 'no-evidence-after'];
      if (!(now - Date.parse(y.observedAt!) <= after.maxAgeMinutes * 60_000)) return ['unknown', 'evidence-too-old'];
      if (!x || x.outcome === 'unknown') return ['unknown', y.outcome === 'deviation' ? 'deviation-without-evidence-before' : 'no-evidence-before'];
      if (!(Date.parse(y.observedAt!) > Date.parse(x.observedAt!))) return ['unknown', 'no-new-observation'];
      if (y.outcome === 'pass') return x.outcome === 'deviation' ? ['fixed'] : ['unchanged'];
      if (x.outcome === 'pass') return ['regressed', 'introduced'];
      const step = SEVERITIES.indexOf(y.severity!) - SEVERITIES.indexOf(x.severity!);
      if (step < 0) return ['regressed', 'worsened'];
      const [more, less] = [y.conditions.some((c) => !x.conditions.includes(c)), x.conditions.some((c) => !y.conditions.includes(c))];
      if (step > 0 || !more) return ['unchanged', 'unresolved'];
      // One gap instead of another that is rated the same: whether it is better or worse is for a person to say.
      return less ? ['unknown', 'different-gap'] : ['regressed', 'worsened'];
    })();
    if (x?.outcome === 'pass' && y?.outcome === 'pass' && verdict[0] === 'unchanged') { passed += 1; continue; }
    changes.push({ targetRef, ...(subject === null ? {} : { subject }), verdict: verdict[0], reasons: verdict.slice(1), before: b.checks.get(key)?.outcome ?? 'not-there', after: a.checks.get(key)?.outcome ?? 'not-there' });
  }
  changes.sort((x, y) => WORST_FIRST.indexOf(x.verdict) - WORST_FIRST.indexOf(y.verdict));
  const some = (v: Verdict): boolean => changes.some((c) => c.verdict === v);
  if (!changes.length && !passed) return nothing('nothing-to-compare');
  // The worst news decides, so one fix cannot hide what is still open.
  const verdict = WORST_FIRST.find(some) ?? 'unchanged';
  return { verdict, reasons: [...new Set(changes.filter((c) => c.verdict === verdict).flatMap((c) => c.reasons))].sort(byText), ruleRef, passed, changes };
}
const versionIn = (a: Assessment, rule: RuleId): number => a.summary.find((s) => s.ruleId === rule)!.ruleVersion;
