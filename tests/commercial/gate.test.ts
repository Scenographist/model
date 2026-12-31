import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { assess } from '../../scripts/commercial-readiness.mjs';

const path = new URL('../../contracts/program/commercial-launch-evidence.v1.json', import.meta.url);
const fixture = JSON.parse(readFileSync(path, 'utf8')) as Record<string, any>;

function syntheticControl() {
  const snapshot = structuredClone(fixture);
  snapshot.binding.config = 'c'.repeat(64);
  snapshot.binding.migration = 'd'.repeat(64);
  snapshot.releaseIdentity = 'fixture-build-1';
  snapshot.tariff = 'fixture-price-1';
  snapshot.profiles.assisted.includedAddOns = ['connector', 'drive-picker', 'affect-claims'];
  const keys = assess(snapshot).profiles;
  snapshot.receipts = keys.flatMap(profile => profile.rows.filter(row => row.status !== 'out-of-scope').map(row => ({
    gate: row.gate, profile: profile.profile, binding: { ...snapshot.binding }, result: 'passed',
    type: row.expectedEvidenceClass, ownerRole: row.owner, operator: 'fixture-producer', reviewer: 'fixture-reviewer',
    run: 'synthetic-counterfactual', at: '2026-12-30T00:00:00Z', expiresAt: '2027-01-03T00:00:00Z',
    available: true, execution: 'admitted-model', approval: true, releaseChecked: true,
    version: snapshot.tariff, frontend: snapshot.releaseIdentity, api: snapshot.releaseIdentity, oldTabChecked: true,
    criticalOpen: 0, responder: 'fixture-response', cohortSize: 2, windowDays: 3, supportTargetMs: 1000, failureBudget: 0,
  })));
  return snapshot;
}

test('the checked-in audit stays no-go without producing an authorization', () => {
  const report = assess(fixture);
  assert.deepEqual(report.profiles.map(p => p.status), ['no-go', 'no-go', 'no-go']);
  assert.equal(report.decisionOwner, 'https://github.com/Scenographist/scenographist/issues/1330');
  for (const profile of report.profiles) {
    assert.deepEqual(profile.rows.filter(row => row.order).map(row => row.order), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    assert.ok(profile.remediation.every(row => row.owner && row.url.startsWith('https://github.com/') && row.requiredProof));
  }
  const bytes = execFileSync(process.execPath, ['scripts/commercial-readiness.mjs', '--offline', '--profile', 'all', '--verify'], { encoding: 'utf8' });
  assert.deepEqual(JSON.parse(bytes), report);
});

test('each required negative produces no-go and a precise remediation', (t) => {
  const cases = [
    ['isolation', { binding: {} }, 'scope-mismatch'],
    ['protected-restore', { result: 'failed' }, 'checks-failed'],
    ['paired-release', { api: 'wrong' }, 'paired-release-mismatch'],
    ['tariff', { approval: false }, 'tariff-unapproved'],
    ['quality', { execution: 'scripted' }, 'scripted-or-unadmitted'],
    ['release', { releaseChecked: false }, 'release-unchecked'],
    ['claims', { expiresAt: fixture.asOf }, 'receipt-expired-or-undated'],
    ['connector', { available: false }, 'included-feature-unavailable'],
    ['cohort-exit', { cohortSize: null }, 'allowlist-exit-criteria-incomplete'],
  ] as const;
  const healthy = syntheticControl();
  assert.ok(assess(healthy).profiles.every(p => p.status === 'ready-for-human-decision'));
  for (const [gate, mutation, reason] of cases) {
    const input = syntheticControl();
    const record = input.receipts.find((row: { profile: string; gate: string }) => row.profile === 'assisted' && row.gate === gate);
    assert.ok(record);
    Object.assign(record, mutation);
    const profile = assess(input, 'assisted').profiles[0]!;
    assert.equal(profile.status, 'no-go', gate);
    assert.equal(profile.remediation.find(row => row.gate === gate)?.reason, reason);
  }
  const skipped = syntheticControl();
  const omitted = skipped.receipts.findIndex((r: { profile: string; gate: string }) => r.profile === 'assisted' && r.gate === 'queues');
  skipped.receipts[omitted].result = 'skipped';
  assert.equal(assess(skipped, 'assisted').profiles[0]!.remediation[0]?.reason, 'skipped');
  skipped.receipts.splice(omitted, 1);
  const missing = assess(skipped, 'assisted').profiles[0]!;
  assert.equal(missing.remediation[0]?.reason, 'unreported');
  assert.equal(missing.remediation[1]?.reason, 'earlier-staging-check');
  t.diagnostic(JSON.stringify({ mutatedProofs: cases.length + 2, acceptedMutations: 0 }));
});

test('no evidence transfers to a different profile or across the v3 recovery boundary', () => {
  const snapshot = syntheticControl();
  snapshot.receipts = snapshot.receipts.filter((r: { profile: string }) => r.profile === 'manual');
  const output = assess(snapshot);
  assert.deepEqual(output.profiles.map(p => p.status), ['ready-for-human-decision', 'no-go', 'no-go']);
  snapshot.phase = 'do-v3';
  const after = assess(snapshot, 'manual').profiles[0]!;
  assert.equal(after.status, 'no-go');
  assert.equal(after.remediation[0]?.gate, 'forward-recovery');
  snapshot.receipts.push(snapshot.receipts[0]);
  assert.throws(() => assess(snapshot), /Duplicate gate receipt/);
});
