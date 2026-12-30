// What a report has to hold before it counts, and how the command ends without what it needs. The whole way needs the
// product, Python and the Rust program: the workflow Product tests runs scripts/replay-design-request.mjs there.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { PRODUCT_SHA } from '../../../src/product/pin.ts';
import { fixture, gallery, problemOf } from './gallery.ts';
import { conditions, sameScene } from './outcome.ts';
import { hasRail } from './rail.ts';
import { placesFor, type Report, REPORT, reportProblems } from './replay.ts';

const now = { inputs: { 'a.lock': 'a'.repeat(64), 'sceno-native': 'b'.repeat(64) }, model: { commit: 'c'.repeat(40), clean: true }, boundaries: [{ part: 'the model', kind: 'fixture' as const, about: 'a script' }] };
/** The client of the product runs where the product has one: at a candidate and not at the pin. */
const withRail = hasRail();
/** A report as it looks when everything went well. The numbers are made up. */
function good(): Report {
  const link = { project: 'project-1', scene: 'scene-1', revision: 3, documentSha256: 'd', opsSha256: 'e', witnesses: 'f' };
  const move = { type: 'move' as const, id: 'case', position: { x: 6, y: 0.5, z: 4 } }, { cases: railCases } = fixture.rail;
  const outcome = { edit: { verdict: 'right', layer: null, code: null, conditions: [{ kind: 'gap', value: 1, holds: true }] }, controls: conditions.answers.map(({ id, verdict, code }) => ({ id, verdict, code })) };
  const rail = !withRail ? null : { candidateId: 'cand-1', ops: [move], looked: 1, row: { tool: 'move', credits: 0, changes: [] }, content: { before: '1', applied: '2', undone: '1' }, cases: railCases.map(({ id, status, code }) => ({ id, status, code, previews: 0, cancelled: id === 'gone' })) };
  const run = (n: number) => ({
    run: n, verified: { candidateId: 'cand-1', ops: [move], plan: 'p', context: 'q', link, to: { x: 6, y: 0.5, z: 4 }, gapM: 1, slideM: 0.5, content: { before: '1', cancelled: '1', applied: '2', undone: '1' }, revisions: [3, 3, 4, 5] },
    cases: fixture.cases.map(({ id, at, code }) => ({ id, at, code, previews: 0, asked: 1 })), outcome, rail, again: { asked: 1, sameBytes: true }, trip: { native: 'active native', after: 'native not asked', reason: 'unclean-end', sameEdit: true }, defaults: ['shadow present'], planner: { asked: 20, requests: 20, most: 1 },
  });
  const spread = (samples: number) => ({ samples, p50Ms: 1, p95Ms: 2, mostMs: 3 }), { cold, warm } = fixture.measured;
  return structuredClone({
    schema: REPORT, at: '2026-12-27T12:00:00.000Z', offline: true, qualifies: false, model: now.model, product: { run: PRODUCT_SHA === fixture.product.pinned ? 'pinned' : 'candidate', commit: PRODUCT_SHA }, inputs: now.inputs, machine: { cpu: 'x', cores: 4, node: 'v22', python: '3.13' }, boundaries: now.boundaries,
    runs: [run(1), run(2)], interruptions: { seed: 's', rounds: fixture.interruptions.map((i) => ({ place: i.place, asked: i.asked, then: i.then, askedAfter: 1, newRequest: 'cand-1' })) }, imageRefusedBeforeDispatch: withRail ? true : null,
    measured: { cold: spread(cold), warm: spread(warm), bytes: { request: 9, reply: 9 }, plannerQuestions: { asked: cold + warm, previews: cold + warm }, peakBytes: { service: 1, plan: 1, solver: 1, rank: 1, confirm: 1 }, memorySamples: { service: 1, plan: 1, solver: 1, rank: 1, confirm: 1 } },
  } satisfies Report);
}

test('a whole report counts, and one that lacks or hides something does not', () => {
  assert.deepEqual(reportProblems(good(), now), []);
  type Open<T> = T extends object ? { -readonly [K in keyof T]: Open<T[K]> } : T;
  const changes: Record<string, (r: Open<Report>) => unknown> = {
    'another commit': (r) => { r.model.commit = '0'.repeat(40); }, 'uncommitted files': (r) => { r.model.clean = false; }, 'another lock': (r) => { r.inputs['a.lock'] = '0'.repeat(64); }, 'an unknown program': (r) => { r.inputs = { 'a.lock': 'a'.repeat(64) }; },
    'another product': (r) => { r.product.commit = '0'.repeat(40); }, 'a candidate that calls itself pinned': (r) => { r.product.run = r.product.run === 'pinned' ? 'candidate' : 'pinned'; }, 'a qualification': (r) => { (r as { qualifies: boolean }).qualifies = true; }, 'an unverified image decision': (r) => { r.imageRefusedBeforeDispatch = false; },
    'one run': (r) => r.runs.pop(), 'a run twice': (r) => { r.runs[1]!.run = 1; }, 'two different edits': (r) => { r.runs[1]!.verified.candidateId = 'cand-2'; },
    'an undo that leaves something': (r) => { for (const x of r.runs) x.verified.content.undone = '3'; }, 'an edit that does nothing': (r) => { for (const x of r.runs) x.verified.content.applied = '1'; },
    'a case that is not there': (r) => r.runs[0]!.cases.pop(), 'another refusal': (r) => { r.runs[0]!.cases[3]!.code = 'OTHER'; }, 'a refusal somewhere else': (r) => { r.runs[1]!.cases[0]!.at = 'preview'; }, 'a preview that should not be': (r) => { r.runs[0]!.cases[5]!.previews = 1; },
    'a route that answers again': (r) => { r.runs[0]!.trip.after = 'active native'; }, 'a native path that never answered': (r) => { r.runs[0]!.trip.native = 'active present'; }, 'stages that stay up': (r) => { r.runs[1]!.defaults = ['active native']; },
    'another answer to the same request': (r) => { r.runs[0]!.again.sameBytes = false; }, 'a planner that was asked twice': (r) => { r.runs[0]!.planner.most = 2; }, 'a place that was left out': (r) => r.interruptions.rounds.shift(), 'work that ran twice': (r) => { r.interruptions.rounds[1]!.askedAfter = 2; }, 'an answer after a loss': (r) => { r.interruptions.rounds[1]!.then = 'answered'; },
    'another edit after a restart': (r) => { r.interruptions.rounds[0]!.newRequest = 'STORE_DOWN'; }, 'fewer samples': (r) => { r.measured.warm.samples--; }, 'no time': (r) => { r.measured.cold.p50Ms = 0; }, 'a question without a preview': (r) => { r.measured.plannerQuestions.previews--; },
    'a scene that is not what was asked for': (r) => { r.runs[0]!.outcome.edit.verdict = 'wrong'; }, 'a condition nobody measured': (r) => { r.runs[0]!.outcome.edit.conditions[0]!.holds = null; }, 'a judge that takes anything': (r) => { r.runs[0]!.outcome.controls[1]!.verdict = 'right'; }, 'a judge without a control': (r) => r.runs[0]!.outcome.controls.pop(),
    'a client that ran or not': (r) => { const x = r.runs[1]!; x.rail = x.rail ? null : { candidateId: 'cand-1', ops: [], looked: 1, row: { tool: 'move', credits: 0, changes: [] }, content: { before: '1', applied: '2', undone: '1' }, cases: [] }; },
    ...(withRail && {
      'another edit through the rail': (r: Open<Report>) => { r.runs[0]!.rail!.candidateId = 'cand-2'; }, 'a rail that shows something it may not': (r: Open<Report>) => { r.runs[0]!.rail!.cases[3]!.previews = 1; }, 'a rail case that is missing': (r: Open<Report>) => r.runs[1]!.rail!.cases.pop(),
      'a person who left without a cancellation': (r: Open<Report>) => { r.runs[0]!.rail!.cases.find((c) => c.id === 'gone')!.cancelled = false; }, 'a look at the scene that nobody checked': (r: Open<Report>) => { r.runs[0]!.rail!.looked = 0; },
    }),
    'a process without a measure': (r) => { r.measured.peakBytes['rank'] = null; }, 'no solver memory observation': (r) => { r.measured.memorySamples['solver'] = 0; }, 'more memory observations than requests': (r) => { r.measured.memorySamples['solver'] = 100; }, 'a fixture that calls itself real': (r) => { r.boundaries[0]!.kind = 'real process'; }, 'no measurements': (r) => { delete (r as Partial<Open<Report>>).measured; },
  };
  const silent = Object.entries(changes).filter(([, change]) => { const r = good() as Open<Report>; change(r); return !reportProblems(r, now).length; }).map(([name]) => name);
  assert.deepEqual(silent, []);
  assert.equal(reportProblems(good(), { ...now, model: { ...now.model, clean: false } }).length, 1);
  for (const x of [null, {}, [], 'report', { schema: REPORT }]) assert.notEqual(reportProblems(x, now).length, 0);
});

test('every seed interrupts at every place, and the same seed does the same', () => {
  const places = fixture.interruptions.map((i) => i.place).sort();
  for (const seed of ['a', 'b', 'c', 'd']) {
    const all = placesFor(seed, 6);
    assert.deepEqual([[...new Set(all)].sort(), all.length, placesFor(seed, 6)], [places, 6, all]);
  }
  assert.notDeepEqual(placesFor('a', 12), placesFor('b', 12));
});

test('the gallery is the one that the expected edit was worked out for', () => {
  const s = gallery(), of = (id: string) => s.objects.find((o) => o.id === id)!, { pillar, case: moved } = fixture.scene;
  assert.deepEqual([of('pillar')['position'], of('pillar')['locked'], of('case')['position'], of('case')['locked']], [{ x: pillar.x, y: 1.5, z: pillar.z }, true, moved, false]);
  assert.equal(s.revision, fixture.scene.revision);
  // By hand: 5.5 - 0.5 - (4 + 0.5) = 0.5 m now, so half a metre is missing.
  assert.equal(fixture.request.metres - (moved.x - 0.5 - (pillar.x + 0.5)), fixture.expected.slideM);
  assert.equal(problemOf(s, 1).limits.length, 1);
  assert.ok(sameScene(s) && !sameScene(gallery(4)));
});

test('the command says what it lacks, and never passes without it', () => {
  const command = (args: string[], env: NodeJS.ProcessEnv = {}) => { const { SCENO_PRODUCT_PATH: _a, SCENO_ML_PYTHON: _b, SCENO_NATIVE: _c, ...rest } = process.env; const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/replay-design-request.mjs', ...args], { cwd: fileURLToPath(new URL('../../../', import.meta.url)), env: { ...rest, ...env }, encoding: 'utf8' }); return [r.status, r.stderr.split(/[:\n]/)[0]]; };
  assert.deepEqual(command([]), [2, 'say --offline']);
  assert.deepEqual(command(['--offline', '--product', 'main']), [2, '--product is "pinned" or a full commit']);
  assert.deepEqual(command(['--offline']), [3, 'blocked']);
  assert.deepEqual(command(['--offline', '--clone', '/nowhere']), [3, 'blocked']);
});
