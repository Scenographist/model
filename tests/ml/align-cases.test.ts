// The frames and cameras of src/multimodal give the hand-made answers that ml/ gives too.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { toSource, type Frame, type Point } from '../../src/multimodal/frame.ts';
import type { Observation } from '../../src/multimodal/observe.ts';
import { checkCameras, project, type Camera, type SpacePoint } from '../../src/multimodal/perspective.ts';

interface Sight extends SpacePoint { px: number; py: number }
interface Cases {
  frames: { frame: Frame; crops: { x: number; y: number; width: number; height: number }[]; point: Point; upright: Point }[];
  cameras: Camera[];
  projections: { camera: string; point: SpacePoint; pixel: Point | null }[];
  claims: { name: string; cameras: string[]; sights: Sight[]; sigma: number; reason: string | null; camera: string | null }[];
}
const cases = JSON.parse(readFileSync(new URL('../../contracts/ml/vision/align-cases.v1.json', import.meta.url), 'utf8')) as Cases;
const camera = (id: string): Camera => cases.cameras.find((c) => c.id === id) as Camera;
const near = (a: Point | null, b: Point | null): void => {
  if (!a || !b) { assert.equal(a, b); return; }
  assert.ok(Math.hypot(a.x - b.x, a.y - b.y) < 1e-9, JSON.stringify([a, b]));
};

test('points come back to the upright image', () => { for (const c of cases.frames) near(toSource(c.point, c.frame, c.crops), c.upright); });
test('cameras project', () => { for (const c of cases.projections) near(project(camera(c.camera), c.point), c.pixel); });
for (const c of cases.claims) {
  test(c.name, () => {
    const seen = c.sights.map((s) => ({ kind: 'landmark', occluded: false, label: { text: s.name }, points: [{ x: s.px, y: s.py }], sigmaPx: c.sigma }) as unknown as Observation);
    const got = checkCameras(c.cameras.map(camera), seen, c.sights);
    assert.equal(got.status === 'consistent' ? null : got.reason, c.reason);
    assert.equal(got.status === 'consistent' ? got.fit.camera : null, c.camera);
  });
}
