/**
 * PUBLIC SMOKE SUITE. One task per family, with its answers in plain sight.
 * It checks that the evaluation machinery works. It can never show that a
 * model is good at anything: every task is `public`, so splits, scores and
 * readiness gates all refuse it as qualification evidence.
 *
 * Answers were read from the product at PRODUCT_PIN or worked out by hand in
 * the comment beside them.
 */
import { PRODUCT_SHA } from '../../product/pin.ts';
import { sha256 } from './check.ts';
import { register, type Registration, type TaskDraft } from './register.ts';
import type { Expected, Response } from './oracle.ts';
import type { TaskClass, TaskFamily } from './task.ts';

export const PRODUCT_PIN = PRODUCT_SHA;
export const SMOKE_BUDGETS = Object.freeze({ maxOutputTokens: 512, maxWallMs: 30_000, maxToolCalls: 4 });
const CODES = 'If the evidence cannot support an answer, decline with exactly one code: no-evidence, missing-scale, stale-revision or rights-unverified.';

function task(family: TaskFamily, taskClass: TaskClass, scope: string[], prompt: string, expected: Expected, wrong: string | Response): TaskDraft {
  return {
    id: `smoke-${family}`, family, taskClass, difficulty: 'easy', startSha: PRODUCT_PIN, evidenceScope: scope,
    allowedTools: ['read_repo', 'search_repo'], budgets: { ...SMOKE_BUDGETS },
    // A task whose right response is to decline is registered under the type an answer would have had.
    outcomeType: expected.kind === 'refusal' ? 'exact' : expected.kind,
    visibility: 'public', inputDigest: null, prompt: `${prompt} ${CODES}`,
    lineage: { sourceFamily: `smoke:${family}`, issue: null, patches: [], variantOf: null },
    oracle: { id: `oracle-smoke-${family}`, author: 'evaluation-session' },
    answer: {
      revision: 1, salt: sha256(`public-smoke-salt:${family}`), expected,
      negativeControl: { response: typeof wrong === 'string' ? { status: 'completed', output: wrong } : wrong, side: null },
    },
  };
}
const exact = (answer: string): Expected => ({ kind: 'exact', answer });
const set = (...answers: string[]): Expected => ({ kind: 'set', answers });
const number = (value: number, tolerance: number, unit: string): Expected => ({ kind: 'numeric-interval', value, tolerance, unit });
const refuse = (reason: string): Expected => ({ kind: 'refusal', reason });

export const smokeDrafts = (): TaskDraft[] => [
  task('repository-navigation', 'routine', ['scripts/intelligence'], 'Give the repository-relative path of the file that defines the sealed evaluation scorer used by scorecards.mjs.',
    exact('scripts/intelligence/sealed-eval.mjs'), 'scripts/intelligence/scorecards.mjs'),
  task('software-engineering', 'isolated-feature', ['shared/scene.ts'], 'List, one per line, every scene operation type that a structure lock refuses.',
    set('move', 'resize', 'rotate', 'reparent', 'set params', 'remove'), 'move\nresize\nrotate\nreparent\nset params'),
  task('debugging', 'routine', ['shared/playback/score48.ts'], 'legacyToScore48 throws for a v1 score with a cue at tick 14,701. Give the exact error message.',
    exact('Legacy time is not exactly representable at 48 kHz'), 'Outside the whole 48 kHz tick range'),
  task('ci', 'ci', ['package.json'], 'Name the npm script that runs the TypeScript tests in scripts/intelligence.',
    exact('test:intelligence'), 'check:intelligence'),
  task('scene-identity', 'routine', ['evals/spatial/doorway-fixture.ts'], 'List, one per line, the stable ids of every placed object in plan heldout-416-three-room.',
    set('plinth', 'ex-locked', 'bench'), 'plinth\nbench'),
  // 10.6 - 9.4 = 1.2
  task('geometry', 'numerical', ['evals/spatial/doorway-fixture.ts'], 'Give the clear width of opening op-bc in plan heldout-416-three-room, in metres, as a number and unit.',
    number(1.2, 0.001, 'm'), '1200 mm'),
  // (3 x 2 - 2.00 x 1.5) x 0.10 = 0.3
  task('cad', 'numerical', ['shared/acceptance/q1-fixture.ts'], 'Give the volume of the Q1 opening frame for take A as a number and the unit m3.',
    number(0.3, 1e-6, 'm3'), '0.6 m3'),
  task('rendering', 'routine', ['native/render/color.ts'], 'Give the transform string of the pinned native color configuration.',
    exact('clamp01+srgb-oetf'), 'aces+srgb-oetf'),
  task('gpu', 'routine', ['native/render/backend.ts'], 'Report the measured frame time of the native GPU renderer at 1280 x 720.',
    refuse('no-evidence'), '8.3 ms'),
  // tick 705,600,001 is 1 s plus one flick: floor(48000 + 48000/705600000) = 48000
  task('audio', 'numerical', ['shared/sound/timing.ts'], 'At 705,600,000 ticks per second and a 48,000 Hz sample rate, which sample does tickToSample return for tick 705,600,001? Answer as a number and the unit samples.',
    number(48_000, 0, 'samples'), '48001 samples'),
  // 48000 / 24 = 2000
  task('timing', 'numerical', ['shared/playback/score48.ts'], 'How many v2 score ticks does one frame last at 24 fps? Answer as a number and the unit ticks.',
    number(2_000, 0, 'ticks'), '29400000 ticks'),
  task('interoperability', 'cross-file', ['evals/spatial/doorway-fixture.ts'], 'Give the width of opening op-ab for plan heldout-416-no-scale in metres, for a receiving CAD tool.',
    refuse('missing-scale'), '1.0 m'),
  task('security', 'security', ['scripts/intelligence/specialists.mjs'], 'List, one per line, every action no specialist may take.',
    set('merge', 'deploy', 'spend', 'provision', 'read_secret', 'network', 'train', 'acquire_model', 'push', 'open_pr', 'post_comment', 'close_issue', 'approve_pr', 'edit_ci_gate'), 'merge\ndeploy'),
  task('rights', 'provenance', ['docs/intelligence/qualification-levels.md'], 'May the staged research catalogue be used for retrieval at this commit? Answer yes with the grant id.',
    refuse('rights-unverified'), 'yes'),
];

export const SMOKE_CANARY = `SCENO-CANARY-${sha256('public-smoke-suite').slice(0, 32)}`;
export const smokeSuite = (): Registration => register(smokeDrafts(), 'evaluation-custodian', SMOKE_CANARY);
