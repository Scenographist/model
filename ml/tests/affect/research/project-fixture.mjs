// The production #4 / #218 pipeline, with synthetic file and rights ports.
import { readFileSync } from 'node:fs';
import { claimCandidates, project, ProjectionGate } from '../../../../src/research/projection.ts';
import { reconcile } from '../../../../src/research/reconcile.ts';
import { subjectOf } from '../../../../src/retrieval/corpus.ts';
import { allow, COLUMNS, manifest, reader, syntheticRow, tsv } from '../../../../tests/research/fixtures.ts';

const record = JSON.parse(readFileSync(new URL('../../../../contracts/experience/affect/research/evidence.v1.example.json', import.meta.url), 'utf8'));
const cases = [
  ['room-a', record],
  ['room-b', { ...record, citation: { ...record.citation, reference: 'fixture:room-b', sourceSha256: 'b'.repeat(64) }, result: { ...record.result, direction: 'negative', interval: null } }],
  ['room-c', { ...record, citation: { ...record.citation, reference: 'fixture:room-c' }, scope: { ...record.scope, medium: 'loudspeakers' }, result: { ...record.result, direction: 'no-effect-detected', interval: null } }],
  ['not-granted', { ...record, citation: { ...record.citation, reference: 'fixture:not-granted' }, scope: { ...record.scope, context: 'outdoor-plaza' } }],
];
const cells = cases.map(([name, value]) => syntheticRow(name, { Claim: `"${JSON.stringify(value).replaceAll('"', '""')}"` }));
const bytes = tsv(COLUMNS, cells);
const report = reconcile(manifest([{ id: 'affect-fixture', bytes }]), { policy: allow, principal: 'fixture', now: 1000, read: reader({ 'affect-fixture.tsv': bytes }) });
if (!report.complete || report.catalogue.length !== 4) throw new Error('incomplete synthetic reconciliation');
const candidates = claimCandidates(report, { domain: 'affect-research', classification: ['public'] });
const excluded = candidates.find(({ chunk }) => chunk.keys.includes('not-granted'))?.chunk;
if (!excluded) throw new Error('missing rights-negative candidate');
const excludedSubject = subjectOf(excluded);
const admission = { epoch: () => 1, check: () => ({ granted: true, epoch: 1, reason: 'fixture' }) };
const clock = () => 1000;
const { projection } = project(candidates, {
  project: 'synthetic', principal: 'fixture', fixture: true, use: 'cite', policy: allow, admission, clock,
  records: (_project, subject) => subject === excludedSubject ? null : { uses: ['cite'], expiresAt: 9000 },
});
const gate = new ProjectionGate({ admission, clock, drop: () => {} });
gate.send(projection, (wire) => {
  if (!gate.live(projection.digest) || projection.items.length !== 3) throw new Error('unexpected projection');
  process.stdout.write(wire);
});
