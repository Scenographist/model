import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const product = (n) => `https://github.com/Scenographist/scenographist/issues/${n}`;
const model = (n) => `https://github.com/Scenographist/model/issues/${n}`;
const profileNames = ['manual', 'paid', 'assisted'];
const states = new Set(['passed', 'failed', 'skipped', 'blocked']);
const sha = /^[0-9a-f]{40}$/;
const digest = /^[0-9a-f]{64}$/;

// Product's platform-staging-qualification checklist supplies this order.
const stage = [
  ['isolation', 'platform owner', 544, 'Isolated staging and a clean read-only preflight'],
  ['paired-release', 'release owner', 354, 'Matching frontend and API build IDs, old-tab check and paired rollback'],
  ['queues', 'queue owner', 131, 'Redelivery and dead-letter recovery without replay'],
  ['empty-restore', 'recovery owner', 131, 'Empty-target restore with per-store time, loss and matching files'],
  ['protected-restore', 'recovery owner', 548, 'Withdrawal, access and held-credit reconciliation before reopening'],
  ['incident', 'incident lead', 580, 'Missing-operator incident drill and containment time'],
  ['stripe-test', 'billing owner', 132, 'Test-mode duplicate webhook applies the plan once'],
  ['recovery-email', 'identity owner', 844, 'Authorized recovery mail with a single-use link'],
  ['connector', 'connector owner', 142, 'Initialization, one scoped read and revocation'],
  ['drive-picker', 'connector owner', 146, 'Selected file allowed and unselected file refused'],
].map(([id, owner, issue, proof], index) => ({ id, owner, url: product(issue), proof, type: 'staging', order: index + 1 }));
const core = [
  ['access', 'access owner', model(426), 'observed', 'Revocation at enqueue, dispatch, delivery and cached access'],
  ['claims', 'product owner', product(1351), 'owner', 'Approved launch scope, UI/API agreement and truthful claims'],
  ['manual-journey', 'research lead', model(424), 'human-trial', 'Unaided customer completion and equivalent reopened artifacts'],
  ['support', 'support lead', model(429), 'observed', 'Authorized trace with no cross-project disclosure'],
  ['cohort-exit', 'operations owner', product(1330), 'owner', 'Named responder, cohort size, observation window, failure budget and support targets'],
  ['checkout', 'billing owner', model(420), 'observed', 'Authorized checkout with an exact Product offer'],
  ['tariff', 'billing owner', product(1507), 'owner', 'Approved exact tariff at the stated version'],
  ['settlement', 'billing owner', model(423), 'observed', 'Idempotent ledger, refund and dispute reconciliation'],
  ['tax-terms', 'commercial owner', product(1329), 'owner', 'Approved tax, terms and refund handling'],
  ['model-admission', 'runtime owner', model(227), 'admitted', 'Approved checkpoint and measured target host'],
  ['rights', 'rights owner', model(218), 'observed', 'Active rights for the exact inputs'],
  ['quality', 'evaluation lead', model(471), 'admitted', 'Independent blind comparison with genuine model evidence'],
  ['capacity', 'runtime owner', model(402), 'observed', 'Measured operating budgets and safe interruption'],
  ['usage', 'billing owner', model(422), 'observed', 'Signed usage settles once under the approved tariff'],
  ['ai-rollback', 'runtime owner', model(248), 'observed', 'Rehearsed rollback with holds reconciled'],
  ['affect-claims', 'research and privacy owners', model(551), 'owner', 'Study consent, privacy review and predictive qualification for included claims'],
  ['forward-recovery', 'release owner', product(1643), 'staging', 'Measured forward recovery past the Durable Object v3 rollback boundary'],
  ['release', 'release owner', product(1330), 'owner', 'Human approval of this exact release and profile'],
].map(([id, owner, url, type, proof]) => ({ id, owner, url, type, proof }));
const specs = [...stage, ...core];
const mandatoryCommon = new Set(['access', 'claims', 'manual-journey', 'support', 'cohort-exit', 'release']);
const paid = new Set(['checkout', 'tariff', 'settlement', 'tax-terms']);
const assisted = new Set(['model-admission', 'rights', 'quality', 'capacity', 'usage', 'ai-rollback']);

const isDate = (value) => typeof value === 'string' && Number.isFinite(Date.parse(value));
const isName = (value) => typeof value === 'string' && value.trim().length > 0;
const bindingValid = (b) => b && sha.test(b.product) && sha.test(b.model) &&
  digest.test(b.config) && digest.test(b.migration) && b.environment === 'isolated-staging';
const bindingMatches = (a, b) => bindingValid(a) && ['product', 'model', 'config', 'migration', 'environment']
  .every((key) => a[key] === b[key]);

function classify(record, spec, input, promised) {
  if (!record) return ['missing', 'unreported'];
  if (/^0+$/.test(input.binding.config) || /^0+$/.test(input.binding.migration)) return ['blocked', 'bindings-unverified'];
  if (!bindingMatches(record.binding, input.binding)) return ['stale', 'scope-mismatch'];
  if (!isDate(record.at) || !isDate(record.expiresAt) || Date.parse(record.at) > Date.parse(input.asOf)
    || Date.parse(record.expiresAt) <= Date.parse(input.asOf)) return ['stale', 'receipt-expired-or-undated'];
  if (record.result === 'failed') return ['failed', 'checks-failed'];
  if (record.result === 'skipped' || record.result === 'blocked') return ['blocked', record.result];
  if (!states.has(record.result) || record.type !== spec.type) return ['blocked', 'evidence-class-mismatch'];
  if (!isName(record.run) || record.ownerRole !== spec.owner || !isName(record.operator)
    || !isName(record.reviewer) || record.operator === record.reviewer) return ['blocked', 'independent-review-missing'];
  if (promised && record.available !== true) return ['blocked', 'included-feature-unavailable'];
  if (spec.type === 'admitted' && record.execution !== 'admitted-model') return ['blocked', 'scripted-or-unadmitted'];
  if (spec.id === 'paired-release' && (!isName(record.frontend) || record.frontend !== record.api ||
    record.frontend !== input.releaseIdentity || record.oldTabChecked !== true)) return ['blocked', 'paired-release-mismatch'];
  if (spec.id === 'tariff' && (!isName(record.version) || record.version !== input.tariff || record.approval !== true))
    return ['blocked', 'tariff-unapproved'];
  if (spec.id === 'cohort-exit' && (record.criticalOpen !== 0 || !isName(record.responder) ||
    !['cohortSize', 'windowDays', 'supportTargetMs'].every((key) => Number.isSafeInteger(record[key]) && record[key] > 0)
    || !Number.isSafeInteger(record.failureBudget) || record.failureBudget < 0))
    return ['blocked', 'allowlist-exit-criteria-incomplete'];
  if (spec.id === 'release' && (record.approval !== true || record.releaseChecked !== true))
    return ['blocked', 'release-unchecked'];
  if (spec.type === 'owner') return record.approval === true ? ['owner-approved', null] : ['blocked', 'owner-approval-missing'];
  return ['evidenced', null];
}

function requirements(profile, features, phase) {
  return specs.filter(({ id, order }) => {
    if (id === 'stripe-test' && profile === 'manual') return false;
    if (id === 'connector' || id === 'drive-picker' || id === 'affect-claims') return features.includes(id);
    if (id === 'forward-recovery') return phase === 'do-v3';
    return order || mandatoryCommon.has(id) || (profile !== 'manual' && paid.has(id))
      || (profile === 'assisted' && assisted.has(id));
  });
}

export function assess(input, profile = 'all') {
  if (input?.schema !== 'scenographist-model.commercial-evidence/v1' || !isDate(input.asOf)
    || !bindingValid(input.binding) || !isName(input.releaseIdentity) || !['first-staging', 'do-v3'].includes(input.phase)
    || !Array.isArray(input.receipts) || !input.profiles || (profile !== 'all' && !profileNames.includes(profile)))
    throw new Error('Invalid offline launch evidence');
  const receipts = new Map();
  for (const record of input.receipts) {
    if (!profileNames.includes(record?.profile) || !specs.some(({ id }) => id === record.gate))
      throw new Error('Unknown evidence gate or profile');
    const key = `${record.profile}/${record.gate}`;
    if (receipts.has(key)) throw new Error('Duplicate gate receipt');
    receipts.set(key, record);
  }
  const profiles = profileNames.filter((name) => profile === 'all' || name === profile).map((name) => {
    const choices = input.profiles[name]?.includedAddOns;
    if (!Array.isArray(choices) || new Set(choices).size !== choices.length ||
      choices.some((id) => !['connector', 'drive-picker', 'affect-claims'].includes(id)))
      throw new Error('Unknown or duplicate included add-on');
    const required = requirements(name, choices, input.phase);
    let stopped = false;
    // The full staging plan is always visible, including exclusions and unavailable records.
    const rows = specs.filter((spec) => spec.order || required.includes(spec)).map((spec) => {
      const expected = required.includes(spec);
      const record = receipts.get(`${name}/${spec.id}`);
      const unverified = classify(record, spec, input, choices.includes(spec.id));
      const [status, reason] = !expected ? ['out-of-scope', 'profile-excludes-feature']
        : spec.order && stopped ? ['blocked', 'earlier-staging-check'] : unverified;
      if (spec.order && spec.order <= 3 && status !== 'evidenced') stopped = true;
      if (expected && !record && reason === 'earlier-staging-check')
        return row(spec, status, 'earlier-staging-check-and-unreported', null);
      return row(spec, status, reason, record);
    });
    const remediation = rows.filter(({ status }) => !['evidenced', 'owner-approved', 'out-of-scope'].includes(status));
    return { profile: name, includedAddOns: choices, status: remediation.length ? 'no-go' : 'ready-for-human-decision', rows, remediation };
  });
  return { schema: 'scenographist-model.commercial-readiness/v1', asOf: input.asOf, phase: input.phase,
    binding: input.binding, source: input.source, decisionOwner: product(1330), profiles };
}

function row(spec, status, reason, receipt) {
  return { gate: spec.id, ...(spec.order && { order: spec.order }), status, reason, owner: spec.owner,
    url: spec.url, requiredProof: spec.proof, expectedEvidenceClass: spec.type,
    observedEvidenceClass: receipt?.type ?? null, reportedOutcome: receipt?.result ?? null, run: receipt?.run ?? null,
    reviewer: receipt?.reviewer ?? null, at: receipt?.at ?? null, expiresAt: receipt?.expiresAt ?? null };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { values } = parseArgs({ options: {
      offline: { type: 'boolean' }, verify: { type: 'boolean' }, profile: { type: 'string', default: 'all' },
    } });
    if (!values.offline || !values.verify) throw new Error('Supply --offline and --verify');
    const fixture = new URL('../contracts/program/commercial-launch-evidence.v1.json', import.meta.url);
    console.log(JSON.stringify(assess(JSON.parse(readFileSync(fixture, 'utf8')), values.profile), null, 2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Readiness verification failed');
    process.exitCode = 2;
  }
}
