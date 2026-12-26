/**
 * Runs the pinned product's own schema, scene validation, plan evaluation and
 * camera optics on the fixtures. SCENO_PRODUCT_PATH names a checkout that holds
 * the pin and has its dependencies installed. Otherwise it skips.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { FIXTURES } from '../../../src/scene/fixtures/index.ts';
import { productSkip, productTree } from '../../evaluation/product-tree.ts';

const skip = productSkip(true);

const HARNESS = `
import { readFileSync } from 'node:fs';
import { sceneSchema, validateScene } from './shared/scene.ts';
import './shared/lens/stage/schema.ts';
import './shared/lens/games/schema.ts';
import './shared/lens/film/schema.ts';
import { cameraOptics } from './shared/lens/film/optics.ts';
import { openingWidths, planDigest, connectivity } from './shared/spatial-eval/evaluate.ts';
import { heldOutSpatial, HAND } from './evals/spatial/doorway-fixture.ts';
(async () => {
  const cases = JSON.parse(readFileSync(0, 'utf8')), out = {};
  for (const { caseId, input } of cases) {
    if (input.kind === 'scene') {
      const p = sceneSchema.safeParse(input.scene);
      const cam = input.scene.objects.find((o) => o.kind === 'camera');
      out[caseId] = { parsed: p.success, issues: p.success ? [] : p.error.issues, violations: p.success ? validateScene(p.data).map((v) => v.code) : [], optics: cam ? cameraOptics(cam.params) : null };
    } else out[caseId] = { digest: await planDigest(input.plan), widths: openingWidths(input.plan), undersized: connectivity(input.plan).undersized };
  }
  console.log(JSON.stringify({ out, hand: HAND, expected: heldOutSpatial.map((x) => x.expected) }));
})();`;

test('the pinned product accepts the canonical scenes and reproduces the plan answers', { skip }, (t) => {
  const product = productTree();
  t.after(product.dispose);
  const raw = execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', HARNESS], { cwd: product.dir, encoding: 'utf8', input: JSON.stringify(FIXTURES.map((c) => ({ caseId: c.manifest.caseId, input: c.input }))) });
  const r = JSON.parse(raw.trim().split('\n').at(-1)!);
  const near = (a: number, b: number) => assert.ok(Math.abs(a - b) <= 0.001, `${a} is not ${b}`);
  const value = (caseId: string, id: string) => FIXTURES.find((c) => c.manifest.caseId === caseId)!.manifest.invariants.find((i) => i.id === id)!.value;
  for (const c of FIXTURES) {
    const id = c.manifest.caseId, p = r.out[id];
    if (c.input.kind === 'scene') {
      assert.deepEqual(p.issues, [], id);
      // The product has a rule for stairs only. The other failing cases break requirements it does not check itself.
      assert.deepEqual(p.violations, id === 'stage-stair-too-short' ? ['stair-geometry'] : [], id);
      if (p.optics) { near(p.optics.horizontal, value(id, 'fov')); near((p.optics.gate.height / 50) * 4, value(id, 'frame-height')); }
    } else {
      const e = r.expected.find((x: { planDigest: string }) => x.planDigest === c.manifest.inputDigest);
      assert.equal(p.digest, c.manifest.inputDigest);
      for (const [k, w] of Object.entries(e.widthsM as Record<string, number>)) { near(value(id, `width-${k}`), w); near(p.widths[k], w); }
      if (id === 'exhibition-plan-three-room') { near(r.hand.intendedM, value(id, 'intended-route')); near(r.hand.rerouteM, value(id, 'reroute')); assert.deepEqual(p.undersized, ['op-ac']); }
      if (c.manifest.expected.refusal) assert.deepEqual([e.refusal.reason, e.refusal.cites], [c.manifest.expected.refusal.reason, c.manifest.expected.refusal.cites]);
    }
  }
});
