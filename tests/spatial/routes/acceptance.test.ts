import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assess, type Answer, type Question, type RouteScene } from '../../../src/spatial/routes/index.ts';
import { FROM, TO, body, door, pair, rect, solid } from './support.ts';

const target = solid('label', rect(7.8, 1.5, 7.9, 2.5), { top: 2 });
const screen = solid('screen', rect(5, 1, 5.2, 3));
const route = { id: 'drawn', name: 'Drawn route', points: [FROM, TO] };
const scene = (changes: Partial<RouteScene> = {}) => pair({ portals: [door(2)], routes: [route], solids: [target], ...changes });
const question: Question = {
  revision: 3,
  travel: { routeId: route.id, footprint: body() },
  sight: { eye: [1, 1.6, 2], target: { id: 'label', points: [[7.8, 1.6, 2]] } },
};

const cases: readonly { name: string; scene: RouteScene; question: Question; expected: readonly [Answer, Answer, Answer] }[] = [
  { name: 'measured opening and clear path', scene: scene(), question, expected: ['yes', 'yes', 'yes'] },
  { name: 'missing scale', scene: scene({ units: null }), question, expected: ['unknown', 'unknown', 'unknown'] },
  { name: 'unknown obstruction height', scene: scene({ solids: [target, { ...screen, base: null, top: null }] }), question, expected: ['yes', 'unknown', 'unknown'] },
  { name: 'known base within the body and unknown top', scene: scene({ solids: [target, { ...screen, base: 1, top: null }] }), question, expected: ['yes', 'no', 'unknown'] },
  { name: 'missing observer height', scene: scene(), question: { ...question, sight: { ...question.sight!, eye: [1, null, 2] } }, expected: ['yes', 'yes', 'unknown'] },
  { name: 'unmeasured door', scene: scene({ portals: [door(2, { provenance: 'unknown' })] }), question, expected: ['yes', 'unknown', 'unknown'] },
  { name: 'ray along the top of a physically blocking screen', scene: scene({ solids: [target, { ...screen, top: 1.6 }] }), question, expected: ['yes', 'no', 'unknown'] },
  { name: 'opaque screen beyond an unmeasured door', scene: scene({ solids: [target, screen], portals: [door(2, { provenance: 'unknown' })] }), question, expected: ['yes', 'no', 'no'] },
];

for (const fixture of cases) {
  test(fixture.name, () => {
    const { claims } = assess(fixture.scene, fixture.question);
    assert.deepEqual(claims.map((c) => c.claim), ['connectivity', 'clearance', 'visibility']);
    assert.deepEqual(claims.map((c) => c.answer), fixture.expected);
    if (fixture.question.sight?.eye[1] === null) {
      assert.deepEqual(claims[2]?.unknowns.map(({ code, subject }) => [code, subject]), [['UNKNOWN_HEIGHT', 'observer']]);
    }
    for (const claim of claims) {
      if (claim.answer === 'no') assert.ok(claim.witnesses.some((w) => w.ids.includes('screen')));
      if (claim.answer === 'unknown') assert.ok(claim.unknowns.length);
    }
  });
}

test('missing observer height does not accept a nonfinite horizontal coordinate', () => {
  assert.throws(() => assess(scene(), { revision: 3, sight: { ...question.sight!, eye: [Infinity, null, 2] } }), { code: 'NON_FINITE' });
});
