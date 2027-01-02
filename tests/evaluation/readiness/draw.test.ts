// The draw of a pilot (#36), and the command that prepares it. All tasks are made up.
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { pilot } from '../../../scripts/pilot.ts';
import { sha256 } from '../../../src/evaluation/contracts/index.ts';
import { drawnFrom, drawPilot, FRAME_SCHEMA, pilotDigest, rehearsalPlan, rehearsalPrompts, validatePilot, type Frame, type PilotPlan, type Settings } from '../../../src/evaluation/readiness/index.ts';
import { codes, refusedWith } from '../contracts/helpers.ts';

const all = rehearsalPlan(75), frame: Frame = { schema: FRAME_SCHEMA, candidates: all.tasks }, prompts = rehearsalPrompts(all);
const { id, evidenceClass, startSha, producer, limits, rollback } = all;
const settings: Settings = { id, evidenceClass, startSha, producer, limits, rollback, seed: 7, quota: { 'repository-navigation': 10, 'software-engineering': 10, debugging: 10, geometry: 10, timing: 10 } };
const ids = (p: PilotPlan): string[] => p.tasks.map((t) => t.task.id);

test('the same list and seed give the same fifty tasks, and another seed gives others', () => {
  const plan = drawPilot(frame, settings, prompts);
  assert.deepEqual(validatePilot(plan), []);
  assert.equal(plan.tasks.length, 50);
  assert.deepEqual(ids(drawPilot({ ...frame, candidates: [...frame.candidates].reverse() }, settings, prompts)), ids(plan), 'the order of the list decides nothing');
  assert.notDeepEqual(ids(drawPilot(frame, { ...settings, seed: 8 }, prompts)), ids(plan));
  // Worked out here again, without the code under test: the ten smallest digests of a family.
  const timing = all.tasks.map((t) => t.task).filter((t) => t.family === 'timing').map((t) => t.id).sort((a, b) => (sha256(`7:${a}`) < sha256(`7:${b}`) ? -1 : 1)).slice(0, 10);
  assert.deepEqual(plan.tasks.filter((t) => t.task.family === 'timing').map((t) => t.task.id), timing);
  assert.deepEqual(drawnFrom(plan, frame, prompts), []);
});

test('of a task and its variant only one is drawn, and a family that is too small is refused', () => {
  const twins: Frame = { ...frame, candidates: frame.candidates.map((c) => (c.task.id === 'rehearsal-006' ? { ...c, task: { ...c.task, lineage: { ...c.task.lineage, variantOf: 'rehearsal-001' } } } : c)) };
  const quota = { ...settings.quota, 'repository-navigation': 14 }, plan = drawPilot(twins, { ...settings, quota });
  assert.equal(ids(plan).filter((i) => ['rehearsal-001', 'rehearsal-006'].includes(i)).length, 1);
  assert.throws(() => drawPilot(twins, { ...settings, quota: { ...quota, 'repository-navigation': 15 } }), refusedWith('too-few-candidates'));
  assert.throws(() => drawPilot(frame, { ...settings, quota: { ...quota, cad: 1 } }), refusedWith('too-few-candidates'));
});

test('a plan that was changed after the draw is found', () => {
  const plan = drawPilot(frame, settings, prompts), spare = all.tasks.find((t) => t.task.family === 'timing' && !ids(plan).includes(t.task.id))!;
  const swap = { ...plan, tasks: plan.tasks.map((t, i) => (i === 49 ? spare : t)) };
  assert.deepEqual(validatePilot(swap), [], 'by itself it looks like a good plan');
  assert.deepEqual(codes(drawnFrom(swap, frame, prompts)), ['not-as-drawn']);
  assert.deepEqual(codes(drawnFrom({ ...plan, tasks: plan.tasks.map((t, i) => (i ? t : { ...t, reviewer: 'somebody-else' })) }, frame, prompts)), ['not-as-drawn']);
  assert.deepEqual(codes(drawnFrom(plan, { ...frame, candidates: frame.candidates.slice(1) }, prompts)), ['another-frame']);
});

test('the measured draw checks even the prompts of candidates left out of the plan', () => {
  const measured = { ...settings, evidenceClass: 'measured' as const };
  const plan = drawPilot(frame, measured, prompts);
  const chosen = new Set(ids(plan)), spare = frame.candidates.find((c) => !chosen.has(c.task.id))!;
  for (const prompt of [undefined, 'different wording']) {
    const texts = new Map(prompts);
    if (prompt === undefined) texts.delete(spare.task.id);
    else texts.set(spare.task.id, prompt);
    assert.throws(() => drawPilot(frame, measured, texts), refusedWith('frame-prompts-not-checked'));
    assert.deepEqual(codes(drawnFrom(plan, frame, texts)), ['frame-prompts-not-checked']);
  }
});

test('the command prepares a rehearsal, never says go for it, and shows no prompt', () => {
  const above = mkdtempSync(join(tmpdir(), 'pilot-')), folder = join(above, 'a'), said: string[] = [];
  const run = (command: string, where = folder): number => { said.length = 0; return pilot(command, where, (l) => { said.push(l); }); };
  try {
    assert.deepEqual([run('rehearse'), run('rehearse')], [0, 1]);
    assert.equal(run('draw'), 0);
    assert.equal(run('draw'), 1);
    assert.match(said.join(), /plan-exists/);
    assert.equal(run('check'), 1);
    assert.deepEqual(said.filter((l) => l.startsWith('missing')).map((l) => l.split(/[ :]/)[1]), ['real-tasks', 'owner-approval', 'answer-custody', 'admitted-model', 'admitted-runtime', 'spending-ceiling']);
    assert.equal(run('assess'), 1);
    assert.ok(said.slice(0, 7).every((l) => l.startsWith('synthetic')) && !said.join().includes('Invented rehearsal question'));

    // Locally edited approvals and task labels are insufficient, even when the draw agrees with the frame.
    const real = join(above, 'b'), json = <T>(name: string): T => JSON.parse(readFileSync(join(real, name), 'utf8')) as T, write = (name: string, v: unknown): void => { writeFileSync(join(real, name), JSON.stringify(v)); };
    cpSync(folder, real, { recursive: true });
    rmSync(join(real, 'plan.json'));
    write('frame.json', { ...json<Frame>('frame.json'), candidates: json<Frame>('frame.json').candidates.map((c) => ({ ...c, origin: 'real' })) });
    write('settings.json', { ...json<Settings>('settings.json'), evidenceClass: 'measured' });
    assert.equal(run('draw', real), 0);
    const plan = json<PilotPlan>('plan.json'), planDigest = pilotDigest(plan);
    write('approvals.json', { owner: { by: 'product-owner', planDigest }, custody: { by: 'custodian', planDigest }, model: 'a'.repeat(64), runtime: 'b'.repeat(64), spend: { amount: 0, currency: 'USD' } });
    assert.equal(run('check', real), 1, said.join('\n'));
    assert.match(said.at(-1)!, /^NO GO\./);
    const drawn = new Set(ids(plan)), spare = json<Frame>('frame.json').candidates.find((c) => c.task.family === plan.tasks[0]!.task.family && !drawn.has(c.task.id))!;
    write('plan.json', { ...plan, tasks: plan.tasks.map((t, i) => (i ? t : spare)) });
    assert.equal(run('check', real), 1);
    assert.match(said.join('\n'), /problem not-as-drawn[\s\S]*missing as-drawn[\s\S]*missing owner-approval/);
  } finally { rmSync(above, { recursive: true }); }
  assert.equal(run('draw', fileURLToPath(new URL('.', import.meta.url))), 1);
  assert.match(said.join(), /inside-git/);
  assert.equal(run('start'), 2);
});
