import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { NativeAdmission } from '../../src/admission/native-grant.ts';
import { decideTraining, readTrainingRequest, REVIEWED_TRAINING_AUTHORITY, TRAINING_GRANT_SCHEMA, TRAINING_REQUEST_SCHEMA, type TrainingContext, trainingDenials, type TrainingGrant, trainingPermit, type TrainingRequest } from '../../src/admission/training-grant.ts';
import { FIXTURE_EPOCH, ManualClock } from '../../src/core/clock.ts';
import { sha256 } from '../../src/core/digest.ts';
import { PRODUCT_SHA } from '../../src/product/pin.ts';
import { sealProfile } from '../../src/runtime/profile.ts';
import { fixtureProfile } from '../../src/testing/fixture-backend.ts';
import { MACHINE, nativeGrant, SCOPE, syntheticAuthority } from '../../src/testing/synthetic-authority.ts';

const REQUEST: TrainingRequest = { schema: TRAINING_REQUEST_SCHEMA, recipeSha256: sha256('recipe'), manifestSha256: sha256('data'), codeRevision: 'a'.repeat(40), codeSha256: sha256('code'), resumeSha256: null, purpose: 'training' };
const GRANT: TrainingGrant = {
  schema: TRAINING_GRANT_SCHEMA, subject: 'training-run', productSha: PRODUCT_SHA, request: REQUEST, data: { termsDigest: sha256('terms'), reviewedBy: 'reviewer', permits: ['training'] }, scope: SCOPE, machine: MACHINE,
  runs: 1, egress: 'none', requestedBy: 'agent', approvedBy: 'owner', epoch: 1, notBefore: FIXTURE_EPOCH, expiresAt: FIXTURE_EPOCH + 86_400_000,
};
function setup({ registered = false } = {}) {
  const authority = syntheticAuthority({ registered }), clock = new ManualClock(FIXTURE_EPOCH), context: TrainingContext = { authority, scope: SCOPE, machine: MACHINE, clock }, reviewed = { productSha: PRODUCT_SHA, keyIds: [authority.keyId] };
  const codes = (signed: unknown = authority.issueTraining(GRANT), request = REQUEST, c = context, r: typeof reviewed | null = reviewed): string[] => trainingDenials(signed, request, c, r).map((d) => d.code);
  return { authority, clock, context, reviewed, codes };
}

test('nobody can permit training today, whatever is signed', () => {
  assert.equal(REVIEWED_TRAINING_AUTHORITY, null);
  for (const [registered, code] of [[true, 'TRAINING_DISABLED'], [false, 'AUTHORITY_UNREVIEWED']] as const) {
    const s = setup({ registered }), answer = trainingPermit(s.authority.issueTraining(GRANT), REQUEST, s.context, 'begin');
    assert.deepEqual([answer.permit, answer.denials.map((d) => d.code)], [null, [code]]);
  }
  // Not even with a review that somebody makes up in a test: a trained weight stays.
  const s = setup({ registered: true });
  assert.deepEqual(s.codes(), ['TRAINING_DISABLED']);
});

test('a review would open exactly the run that was signed', () => {
  const s = setup(), { authority } = s;
  assert.deepEqual(s.codes(), []);
  for (const key of ['recipeSha256', 'manifestSha256', 'codeSha256', 'resumeSha256'] as const) assert.deepEqual(s.codes(undefined, { ...REQUEST, [key]: sha256('other') }), ['ADMISSION_MISMATCH'], key);
  assert.deepEqual(s.codes(undefined, { ...REQUEST, codeRevision: 'b'.repeat(40) }), ['ADMISSION_MISMATCH']);
  const g = (over: Partial<TrainingGrant>): string[] => s.codes(authority.issueTraining({ ...GRANT, ...over }));
  assert.deepEqual(g({ data: { ...GRANT.data, permits: ['retrieval', 'evaluation'] } }), ['LICENSE_REFUSED']);
  assert.deepEqual(g({ data: { ...GRANT.data, reviewedBy: 'Agent' } }), ['SELF_APPROVAL']);
  assert.deepEqual(g({ approvedBy: 'AGENT' }), ['SELF_APPROVAL']);
  assert.deepEqual(g({ scope: { ...SCOPE, project: 'other' } }), ['SCOPE_MISMATCH']);
  assert.deepEqual(g({ machine: { ...MACHINE, device: 'cuda:0' } }), ['MACHINE_MISMATCH']);
  assert.deepEqual(g({ productSha: 'c'.repeat(40) }), ['ADMISSION_STALE']);
  assert.deepEqual(g({ expiresAt: FIXTURE_EPOCH + 91 * 86_400_000 }), ['ADMISSION_INVALID']);
  assert.deepEqual(g({ egress: 'any' as never }), ['ADMISSION_INVALID']);
  assert.deepEqual(s.codes(null), ['ADMISSION_MISSING']);
  assert.deepEqual(s.codes(undefined, REQUEST, s.context, { ...s.reviewed, keyIds: [] }), ['AUTHORITY_UNREVIEWED']);
  assert.deepEqual(s.codes(undefined, REQUEST, { ...s.context, authority: null }), ['AUTHORITY_UNREVIEWED']);
  const signed = authority.issueTraining(GRANT), forged = { ...signed, grant: { ...GRANT, runs: 2 } };
  assert.deepEqual(s.codes(forged), ['SIGNATURE_INVALID']);
});

test('a permission that goes away during a run is gone when the weights would be kept', () => {
  for (const [code, change] of [['ADMISSION_REVOKED', (s) => s.authority.revoke()], ['ADMISSION_UNAPPROVED', (s) => s.authority.withdraw(GRANT)], ['KILL_SWITCH', (s) => s.authority.stop(true)], ['ADMISSION_STALE', (s) => s.clock.advance(86_400_000)]] as [string, (s: ReturnType<typeof setup>) => void][]) {
    const s = setup(), signed = s.authority.issueTraining({ ...GRANT, approvedBy: `owner-${code.toLowerCase().replace('_', '-')}` }), step = (at: 'begin' | 'keep') => decideTraining(signed, REQUEST, s.context, s.reviewed, at);
    assert.equal(step('begin').permit?.request.recipeSha256, REQUEST.recipeSha256);
    assert.ok(step('keep').permit);
    if (code === 'ADMISSION_UNAPPROVED') s.authority.withdraw(signed.grant); else change(s);
    assert.ok(step('keep').denials.some((d) => d.code === code), code);
  }
  // One run was granted, so a second one is not begun.
  const s = setup(), signed = s.authority.issueTraining({ ...GRANT, approvedBy: 'owner-of-one' });
  assert.ok(decideTraining(signed, REQUEST, s.context, s.reviewed, 'begin').permit);
  assert.deepEqual(decideTraining(signed, REQUEST, s.context, s.reviewed, 'begin').denials.map((d) => d.code), ['BUDGET_EXHAUSTED']);
});

test('a grant to answer is none to train, and the other way round', () => {
  const s = setup(), profile = fixtureProfile(), native = s.authority.issue(nativeGrant(profile));
  assert.deepEqual(s.codes(native), ['ADMISSION_INVALID']);
  const admission = new NativeAdmission({ signed: s.authority.issueTraining(GRANT), authority: s.authority, scope: SCOPE, purpose: 'training', machine: MACHINE, clock: s.clock });
  assert.deepEqual(admission.denials(profile, sealProfile(profile).digest).map((d) => d.code), ['ADMISSION_INVALID']);
});

test('the command answers a trainer, and has no option for an authority', () => {
  const run = (input: string, ...args: string[]) => spawnSync(process.execPath, [fileURLToPath(new URL('../../bin/sceno-model.mjs', import.meta.url)), 'training-permit', ...args], { input, encoding: 'utf8' });
  const good = run(JSON.stringify(REQUEST), '--offline', '--step', 'begin'), said = JSON.parse(good.stdout);
  assert.deepEqual([good.status, said.code, said.data.denials[0].code, readTrainingRequest(said.data.request)], [2, 'TRAINING_NOT_AUTHORIZED', 'AUTHORITY_UNREVIEWED', REQUEST]);
  for (const bad of ['', '{}', JSON.stringify({ ...REQUEST, purpose: 'evaluation' }), JSON.stringify({ ...REQUEST, extra: 1 }), ' '.repeat(20_000)]) assert.equal(JSON.parse(run(bad, '--offline', '--step', 'keep').stdout).code, 'INVALID_REQUEST');
  assert.notEqual(run(JSON.stringify(REQUEST), '--offline', '--step', 'begin', '--authority', 'x').status, 0);
});
