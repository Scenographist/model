import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { assessStages, currentReadiness, LEVELS, PHASES, STAGES, type PhaseDecisions, type Readiness } from '../../../src/evaluation/readiness/index.ts';

const now = currentReadiness();
/** Every gate met. No real input can give this today. */
const ideal: Readiness = { ...now, gates: now.gates.map((g) => ({ ...g, state: 'met', needs: '' })), levels: LEVELS.map((level) => ({ level, state: 'ready-for-review' })) };
const eligible: PhaseDecisions = Object.fromEntries(PHASES.map((p) => [p, 'eligible' as const]));
const states = (r: Readiness, p: PhaseDecisions) => assessStages(r, p).stages.map((s) => s.state === 'ready-for-review');

test('no stage is qualified today, and nothing is even synthetic', () => {
  const a = assessStages(now);
  assert.deepEqual(a.stages.map((s) => [s.state, s.counts.met, s.counts.blocked === s.counts.total]), Array(5).fill(['not-qualified', 0, true]));
  assert.equal(a.qualified, false);
  assert.ok(a.stages.every((s) => s.missing.every((m) => m.needs)));
});

test('the five stages use every level and phase exactly once and state every rule', () => {
  assert.deepEqual(STAGES.flatMap((s) => s.levels), [...LEVELS]);
  assert.deepEqual(STAGES.flatMap((s) => s.phases).sort(), [...PHASES]);
  for (const s of STAGES) assert.ok(s.capabilities.length && s.critical.length && s.population && s.authorization && s.rollback && s.review, s.name);
});

test('one missing gate or phase stops its stage and all later ones', () => {
  assert.deepEqual(states(ideal, eligible), [true, true, true, true, true]);
  assert.deepEqual(states(ideal, { ...eligible, 'CF-P3': 'blocked' }), [true, false, false, false, false]);
  const { 'CF-P5': _, ...rest } = eligible;
  assert.deepEqual(states(ideal, rest), [true, true, true, true, false]);
  const synthetic: Readiness = { ...ideal, gates: ideal.gates.map((g) => (g.id === 'L3.classes' ? { ...g, state: 'synthetic' } : g)) };
  assert.deepEqual(states(synthetic, eligible), [true, true, false, false, false]);
  // Even then a person decides.
  assert.equal(assessStages(ideal, eligible).qualified, false);
});

test('a gate the input leaves out counts as missing', () => {
  for (const g of ideal.gates) {
    const a = assessStages({ ...ideal, gates: ideal.gates.filter((x) => x.id !== g.id) }, eligible), s = a.stages.find((x) => STAGES[x.id - 1]!.levels.includes(g.level))!;
    assert.equal(s.state, 'not-qualified', g.id);
    assert.deepEqual([s.missing.map((m) => m.id), s.counts.total], [[g.id], assessStages(now).stages[s.id - 1]!.counts.total]);
  }
});

test('a level that is not ready cannot be covered by its gates', () => {
  assert.deepEqual(states({ ...ideal, levels: ideal.levels.map((l) => (l.level === 'L0' ? { ...l, state: 'not-ready' } : l)) }, eligible), Array(5).fill(false));
});

test('the page names each stage with the gates it waits for', () => {
  const page = readFileSync(new URL('../../../docs/stage-qualification.md', import.meta.url), 'utf8');
  for (const s of assessStages(now).stages) assert.ok(page.includes(`| ${s.id} | ${s.name} | ${s.counts.met} of ${s.counts.total} |`), s.name);
});
