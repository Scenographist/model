import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { digestJson } from '../../../src/core/digest.ts';
import { INDUSTRIES } from '../../../src/production/journey/contract.ts';
import { assessTake } from '../../../src/production/journey/packet.ts';
import { applyChange } from '../../../src/production/journey/takes.ts';
import { change, complete, takeA } from './support.ts';

const ROUTES = [['games', 'glb', 'engine/scene.glb'], ['film', 'usd', 'shot/root.usda'], ['stage', 'mvr', 'stage/rig.mvr'], ['architecture', 'ifc', 'site/plan.ifc']] as const;
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

function fixture() {
  const a = takeA(), b = applyChange(a, change(a), []), request = complete(a, b, { kind: 'observed' });
  const artifacts = ROUTES.map(([, format, path]) => {
    const data = Buffer.from(`synthetic ${path}, revision ${b.scene.revision}`), source = Buffer.from('synthetic parts and materials');
    const entries = [{ path, data }, { path: 'media/Échantillon source.bin', data: source }];
    const manifest = { format, take: b.digest, writer: 'export', files: entries.map(({ path, data }) => ({ path, bytes: data.length, sha256: hash(data) })) };
    const pin = digestJson(manifest);
    return { format, artifact: { manifest, entries, inputs: { file: pin, application: pin, returned: pin } }, pin };
  });
  const artifactPins = Object.fromEntries(artifacts.map(({ format, pin }) => [format, pin]));
  const deliveries = Object.fromEntries(artifacts.map(({ format, artifact }) => [format, { ...request.deliveries[format]!, artifact }]));
  return { request, artifactPins, deliveries, artifacts };
}

test('all four routes verify the frozen manifest and every delivered byte before scoring', () => {
  const f = fixture();
  const packet = assessTake({ ...f.request, artifactPins: f.artifactPins, deliveries: f.deliveries });
  for (const [industry, format] of ROUTES) {
    const receiver = packet.reports[industry].receivers[0]!;
    assert.deepEqual(receiver.artifact, { state: 'PASS', manifest: f.artifactPins[format], reason: null });
    assert.equal(receiver.stages['parsed'], 'PASS');
  }
  assert.equal(packet.reports.architecture.decision, 'hold');
});

test('unverified packages cannot be scored and a retry is independent of the failed attempt', () => {
  const f = fixture(), good = f.artifacts[0]!.artifact;
  const { artifact: _unused, ...delivery } = f.deliveries.glb!;
  const run = (artifact?: typeof good) => assessTake({ ...f.request, artifactPins: f.artifactPins, deliveries: { ...f.deliveries, glb: { ...delivery, ...(artifact && { artifact }) } } });
  const cases = [
    undefined,
    { ...good, manifest: { ...good.manifest, take: f.request.a.digest } },
    { ...good, manifest: { ...good.manifest, format: 'usd' as const } },
    { ...good, entries: good.entries.slice(0, 1) },
    { ...good, entries: [{ path: good.entries[0]!.path, data: Buffer.alloc(good.entries[0]!.data.length) }, good.entries[1]!] },
  ];
  const clean = run(good);
  for (const [i, artifact] of cases.entries()) {
    const packet = run(artifact), report = packet.reports.games, receiver = report.receivers[0]!;
    assert.equal(receiver.artifact?.state, i === 0 ? 'NOT_RUN' : 'FAIL');
    assert.equal(receiver.stages['parsed'], 'NOT_RUN');
    assert.notEqual(report.decision, 'accept');
    for (const route of INDUSTRIES.filter((r) => r !== 'games')) assert.equal(packet.reports[route].digest, clean.reports[route].digest);
  }
  assert.deepEqual(run(good), clean);
});

test('application and return scores require independent input identifiers for the verified package', () => {
  const f = fixture(), good = f.artifacts[0]!.artifact;
  const packet = assessTake({ ...f.request, artifactPins: f.artifactPins, deliveries: { ...f.deliveries, glb: { ...f.deliveries.glb!, artifact: { ...good, inputs: { file: good.inputs.file, application: '0'.repeat(64), returned: '0'.repeat(64) } } } } });
  const r = packet.reports.games.receivers[0]!;
  assert.equal(r.artifact?.state, 'PASS');
  assert.deepEqual([r.stages['parsed'], r.stages['imported'], r.stages['roundTrip']], ['PASS', 'NOT_RUN', 'NOT_RUN']);
  assert.equal(packet.reports.games.decision, 'reject');
});
