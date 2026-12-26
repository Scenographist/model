// posture.assess and posture.compare (#95) as catalogue operations. Both are
// class L: they compare what is already known and send nothing.
import { sha256 } from '../../../core/digest.ts';
import type { JsonObject, Schema } from '../../../core/json-schema.ts';
import { CODE, type Evidence, type Fragment, FRAGMENT_SCHEMA, int, list, object, oneOf, operation, type OperationSpec, pair, REF, request, UTC } from '../../architecture/catalog/index.ts';
import { CLASSES, MISSING_STEP, VERDICTS } from './assess.ts';
import { PROBLEMS, RULE_IDS, SEVERITIES, SUBJECT } from './contract.ts';
import { ruleRefOf, RULES } from './rules.ts';

const LOCAL: Evidence = { kind: 'synthetic', source: 'Scenographist/model issue 95', readOn: '2026-12-24', sha256: sha256('L posture.assess; L posture.compare') };
/** A local tool has no pages. The worst come first, and the counts always cover everything. */
export const MAX_SHOWN = 500;
const CODES = list(CODE, 60, { uniqueItems: true });
const WHY = list(oneOf(...PROBLEMS), PROBLEMS.length, { minItems: 1, uniqueItems: true });
export const USE = object({ state: oneOf('none', 'used', 'not-usable'), rejected: list(object({ position: int(1, 200), id: CODE, problems: WHY }, ['id']), 200) });
const words = (pick: (r: (typeof RULES)[number]) => string): Schema => oneOf(...new Set(RULES.map(pick)));
const PROPOSAL = object({ tool: { const: 'change.plan' }, action: oneOf('configure', 'create', 'update'), kind: oneOf('access.policy', 'dns.record', 'waf.rule', 'worker.settings', 'zone.setting'), targetRef: REF, needs: list(oneOf('target', 'desiredRef', 'snapshotRef', 'ownerRef'), 4, { uniqueItems: true }) }, ['targetRef']);
/** All text in a finding is one of the rules' own sentences, so nothing from a provider can appear in it. */
export const FINDING: Schema = object({
  ref: REF, ruleId: oneOf(...RULE_IDS), ruleVersion: int(1, 1000), ruleRef: REF, targetRef: REF, subject: SUBJECT, classification: oneOf(...CLASSES), severity: oneOf(...SEVERITIES, 'not-rated'), confidence: oneOf('high', 'medium', 'none'),
  evidenceRefs: list(REF, 50, { uniqueItems: true }), source: words((r) => r.source), observedAt: UTC, coverage: oneOf('complete', 'partial', 'none'), conditions: CODES, reasons: CODES, impact: words((r) => r.impact),
  remediation: object({ step: oneOf(MISSING_STEP, ...RULES.map((r) => r.step)), proposal: PROPOSAL }, ['proposal']), verification: words((r) => r.verify), limitations: list(oneOf(...new Set(RULES.flatMap((r) => r.limits))), 5, { minItems: 1, uniqueItems: true }), expiry: UTC,
  exception: object({ id: CODE, state: oneOf('active', 'expired', 'not-yet-valid', 'does-not-cover', 'invalid'), expiresAt: UTC, problems: WHY }, ['id', 'expiresAt', 'problems']),
}, ['subject', 'observedAt', 'exception']);
const COUNT = int(0, 100_000);
export const SUMMARY: Schema = object({ ruleRef: REF, ruleId: oneOf(...RULE_IDS), ruleVersion: int(1, 1000), passed: COUNT, deviations: COUNT, missing: COUNT, accepted: COUNT });
const OUTCOME = oneOf('pass', 'deviation', 'unknown', 'not-there');
export const CHANGE: Schema = object({ targetRef: REF, subject: SUBJECT, verdict: oneOf(...VERDICTS), reasons: CODES, before: OUTCOME, after: OUTCOME }, ['subject']);

const refTo = (name: string): string => request(name)['target'] as string;
const tls = RULES[0]!;
const finding: JsonObject = {
  ref: refTo('finding'), ruleId: tls.id, ruleVersion: tls.version, ruleRef: ruleRefOf(tls), targetRef: refTo('zone'), classification: 'deviation', severity: 'critical', confidence: 'high', evidenceRefs: [refTo('snapshot')], source: tls.source, observedAt: '2026-01-01T00:00:00.000Z', coverage: 'complete',
  conditions: ['mode-flexible'], reasons: [], impact: tls.impact, remediation: { step: tls.step, proposal: { tool: 'change.plan', action: 'configure', kind: 'zone.setting', targetRef: refTo('zone'), needs: ['desiredRef', 'snapshotRef', 'ownerRef'] } },
  verification: tls.verify, limitations: [...tls.limits], expiry: '2026-01-01T01:00:00.000Z',
};
const shared = {
  variant: 'default', discriminator: null, provider: { kind: 'local' }, permissions: { auth: 'none', candidates: [], evidence: null }, scope: { boundary: 'project', targets: ['project'] }, effect: 'none',
  errors: ['DENIED', 'INVALID', 'PARTIAL', 'STALE'], paging: null, budget: { rateClass: 'local-posture', deadlineMs: 5_000, calls: 0, responseBytes: 0 }, feature: { state: 'offline', reason: null }, source: LOCAL,
} as const;

const ASSESS: OperationSpec = operation({
  ...shared, tool: 'posture.assess', description: 'Compare one captured posture with a reviewed baseline. Gives findings with their evidence, and changes nothing.',
  input: { properties: { snapshotRef: REF, baselineRef: REF, exceptionsRef: REF }, optional: ['exceptionsRef'] },
  data: object({ assessmentRef: REF, snapshotRef: REF, baselineRef: REF, summary: list(SUMMARY, 20), findings: list(FINDING, MAX_SHOWN), exceptions: USE }),
  projection: { collection: null, fields: [], supplied: ['assessmentRef', 'snapshotRef', 'baselineRef', 'summary', 'findings', 'exceptions'] },
  examples: pair(request('project', { snapshotRef: refTo('posture'), baselineRef: refTo('baseline') }), {
    assessmentRef: refTo('assessment'), snapshotRef: refTo('posture'), baselineRef: refTo('baseline'), summary: [{ ruleRef: ruleRefOf(tls), ruleId: tls.id, ruleVersion: tls.version, passed: 0, deviations: 1, missing: 0, accepted: 0 }], findings: [finding], exceptions: { state: 'none', rejected: [] },
  }),
});
const COMPARE: OperationSpec = operation({
  ...shared, tool: 'posture.compare', description: 'Say what became of the deviations of one rule between two assessments. Missing evidence never counts as a fix.',
  input: { properties: { beforeRef: REF, afterRef: REF, ruleRef: REF } },
  data: object({ verdict: oneOf(...VERDICTS), why: CODES, ruleRef: REF, passed: COUNT, changes: list(CHANGE, MAX_SHOWN) }),
  projection: { collection: null, fields: [], supplied: ['verdict', 'why', 'ruleRef', 'passed', 'changes'] },
  examples: pair(request('project', { beforeRef: refTo('assessment-a'), afterRef: refTo('assessment-b'), ruleRef: ruleRefOf(tls) }), {
    verdict: 'fixed', why: [], ruleRef: ruleRefOf(tls), passed: 1, changes: [{ targetRef: refTo('zone'), verdict: 'fixed', reasons: [], before: 'deviation', after: 'pass' }],
  }),
});
export const FINDINGS_FRAGMENT: Fragment = { schema: FRAGMENT_SCHEMA, domain: 'posture', issue: 95, seed: false, extends: [], operations: [ASSESS, COMPARE] };
