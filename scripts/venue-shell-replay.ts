/** Rehearse a surveyed wall proposal on a disposable revision with the pinned Product functions. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { object, size, v3, type Scene } from '../src/scene/fixtures/index.ts';
import { productFromEnvironment } from '../src/spatial/geometry/product-modules.ts';

type Flat = [number, number];
type Point = [number, number, number];
interface Mark { readonly id: string; readonly drawing: Flat; readonly site: Flat }
interface Fixture {
  readonly schema: string;
  readonly revision: number;
  readonly proposalSha256: string;
  readonly source: { id: string; revision: number; sha256: string; surveyedOn: string };
  readonly controls: readonly [Mark, Mark];
  readonly holdout: Mark;
  readonly planRing: readonly Flat[];
  readonly doorPlanSpan: readonly [Flat, Flat];
  readonly doorMetres: number;
  readonly target: { readonly wallId: string; readonly before: Point; readonly after: Point };
  readonly pending: readonly string[];
}

const file = process.argv[2] ?? new URL('../contracts/experience/design/venue/product-fixture.v1.json', import.meta.url);
const fixture = JSON.parse(readFileSync(file, 'utf8')) as Fixture;
assert.equal(fixture.schema, 'scenographist-model.venue-product-fixture/v1');
assert.deepEqual(fixture.pending, ['OPENING_OCCLUDED', 'SECTION_CONFLICT']);
const product = productFromEnvironment();
assert.ok(!('unavailable' in product), 'the pinned Product checkout and modules are required');

const { validateScene } = await product.load('shared/scene.ts');
const { candidateId, normalizeOps } = await product.load('shared/ranker/spec.ts');
const { acceptProposal, checkCandidate, decide, previewPlan, proposalDiff, reviewFlags, targetsOf } = await product.load('shared/ranker/proposal.ts');
const { calibrateVenue, measureCalibratedVenue } = await product.load('shared/lens/experience/venue-calibration.ts');
const { openingFit, FIT_INSIDE } = await product.load('shared/lens/arch/openings.ts');

const point = ([x, z]: Flat) => ({ x, z });
const mark = (m: Mark) => ({ id: m.id, plan: point(m.drawing), site: point(m.site) });
const purpose = 'venue-reconstruction';
const calibration = calibrateVenue!({
  source: fixture.source, purpose, visuallyAccepted: true, toleranceM: 0.02, siteUnit: 'm',
  controls: fixture.controls.map(mark), holdout: mark(fixture.holdout),
  regions: [{
    id: 'hall', confidence: 'measured', outline: fixture.planRing.slice(0, -1).map(point),
    observationIds: [...fixture.controls.map(m => m.id), fixture.holdout.id],
  }],
});
assert.equal(calibration.registration, 'within-tolerance');
assert.ok(calibration.checkpoint.errorM < 1e-12);
const [from, to] = fixture.doorPlanSpan.map(point);
const reading = measureCalibratedVenue!(calibration, fixture.source, { purpose, from, to });
assert.ok(reading.eligible);
assert.ok(Math.abs(reading.metres - fixture.doorMetres) < 1e-12);
assert.equal(measureCalibratedVenue!(
  calibration, { ...fixture.source, revision: fixture.source.revision + 1 }, { purpose, from, to },
).reason, 'source-changed');
assert.equal(measureCalibratedVenue!(
  calibration, fixture.source, { purpose, from: { x: 25, z: 50 }, to },
).reason, 'unmeasured-region');

const target = fixture.target;
const wall = object(target.wallId, 'wall', v3(...target.before), size(4, 3.25, 0.2), { notes: 'Surveyed wall under review' });
const door = object('main-door', 'opening', v3(3.5, 1, 4), size(fixture.doorMetres, 2, 0.2), {
  parentId: wall.id, name: 'Door', notes: 'Existing authored opening height',
});
const locked = object('existing-raised-platform', 'box', v3(8, 0.3, 5), size(2, 0.6, 2), { locked: true });
const scene: Scene = {
  id: 'venue-shell-rehearsal', projectId: 'venue-synthetic', title: 'Two-level rehearsal', discipline: 'interior',
  bounds: size(24, 5, 12), revision: fixture.revision, settings: {}, objects: [wall, door, locked],
};
assert.deepEqual(validateScene!(scene), []);
const original = structuredClone(scene);
const moved = v3(...target.after);
const ops = normalizeOps!([{ type: 'move', id: wall.id, position: moved }]);
const id = await candidateId!(ops), baseRevision = scene.revision;
const candidate = { id, ops, baseRevision, targets: targetsOf!(scene, ops) };
assert.ok(checkCandidate!(scene, candidate).ok);
assert.equal(checkCandidate!({ ...scene, revision: baseRevision + 1 }, candidate).ok, false);
assert.deepEqual(
  previewPlan!(scene, [{ id, ops, score: 0, hardFailures: 0, source: null }], baseRevision, [])
    .previewable.map((row: { candidate: { id: string } }) => row.candidate.id),
  [id],
);
assert.deepEqual(proposalDiff!(scene, ops), [{ id: wall.id, field: 'position', before: wall.position, after: moved }]);
assert.deepEqual(decide!(scene, ops, 'cancel'), { scene: original, undo: null });
const flags = reviewFlags!({ constraints: [], measurements: [] }, ops);
assert.equal(acceptProposal!(scene, { ops, flags }, null).accepted, false);
const accepted = acceptProposal!(scene, { ops, flags }, { status: 'completed', by: 'synthetic review fixture', reviewed: flags });
assert.ok(accepted.accepted && accepted.undo);
const acceptedWall = { ...wall, position: moved };
assert.deepEqual(accepted.scene, { ...original, revision: baseRevision + 1, objects: [acceptedWall, door, locked] });
assert.equal(openingFit!(door, acceptedWall), FIT_INSIDE);
assert.deepEqual(scene, original);
const undone = decide!(accepted.scene, accepted.undo, 'accept').scene;
assert.deepEqual(undone, { ...original, revision: baseRevision + 2 });
console.log(JSON.stringify({
  schema: 'scenographist-model.venue-product-replay/v1', product: product.sha, evidence: 'synthetic Product functions',
  proposalSha256: fixture.proposalSha256, checkoutRevision: baseRevision, candidate: id,
  doorMetres: reading.metres, checkpointErrorM: calibration.checkpoint.errorM, previewed: true,
  cancelled: true, exactUndo: true, authoredOpeningFits: true, lockedPlatformPreserved: true,
  refused: ['stale-revision', 'unmeasured-region', 'missing-review'],
}, null, 2));
