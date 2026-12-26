import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { avResiduals, compareOrder, exactFrames, frameToTick, MAX_V2_TICK, replay, sourceToShow, tickToFrame, V1_PER_V2, V1_TICKS_PER_SECOND, V2_TICKS_PER_SECOND, v1ToV2, v2ToV1, validateTrace, type LogEntry, type Replay, type Trace } from '../../../src/production/rehearsal/index.ts';
import { codes, refusedWith } from '../../evaluation/contracts/helpers.ts';
import { begin, cmd, inputs, S, see, trace } from './helpers.ts';

const END = 11 * S;
const run = (t: Trace, through = END) => replay(t, { through });
const effects = (r: Replay) => r.state.log.flatMap((e) => (e.layer === 'effect' ? [e.occurrence] : []));
const observed = (r: Replay) => r.state.log.flatMap((e) => (e.layer === 'observation' ? [e.status] : []));
const decided = (r: Replay, cue: string) => r.state.log.flatMap((e) => (e.layer === 'decision' && e.cue === cue ? [`${e.status}${e.detail ? `:${e.detail}` : ''}`] : []));

test('the two product clocks convert exactly or not at all', () => {
  assert.equal(V1_TICKS_PER_SECOND / V2_TICKS_PER_SECOND, V1_PER_V2);
  assert.deepEqual([v2ToV1(1), v1ToV2(14_700), v1ToV2(V1_TICKS_PER_SECOND)], [14_700, 1, 48_000]);
  assert.throws(() => v1ToV2(14_701), refusedWith('inexact'));
  assert.deepEqual((['floor', 'ceil', 'nearest'] as const).map((r) => v1ToV2(7_350, r)), [0, 1, 1]);
  assert.equal(v1ToV2(v2ToV1(MAX_V2_TICK)), MAX_V2_TICK);
  for (const bad of [-1, 0.5, NaN, MAX_V2_TICK + 1]) assert.throws(() => v2ToV1(bad), refusedWith('out-of-range'));
});

test('a 24 fps frame is 2,000 ticks, and 30000/1001 never accumulates its rounding', () => {
  assert.deepEqual([frameToTick(1, { num: 24, den: 1 }), frameToTick(24 * 3600, { num: 24, den: 1 }), exactFrames({ num: 24, den: 1 })], [2_000, 3600 * S, true]);
  const ntsc = { num: 30_000, den: 1_001 };
  // One frame is 1601.6 ticks, so five frames are exactly 8,008.
  assert.equal(exactFrames(ntsc), false);
  assert.deepEqual([0, 1, 2, 3, 4, 5].map((f) => frameToTick(f, ntsc)), [0, 1_602, 3_203, 4_805, 6_406, 8_008]);
  assert.deepEqual((['floor', 'ceil', 'nearest'] as const).map((r) => frameToTick(1, ntsc, r)), [1_601, 1_602, 1_602]);
  // 30,000 frames are exactly 1,001 seconds. Adding a rounded 1,602 each time would be 12,000 ticks out.
  assert.equal(frameToTick(30_000, ntsc), 1_001 * S);
  assert.equal(30_000 * 1_602 - 1_001 * S, 12_000);
  for (let f = 0; f < 5_000; f += 7) assert.equal(tickToFrame(frameToTick(f, ntsc, 'ceil'), ntsc), f);
  assert.throws(() => frameToTick(1, { num: 0, den: 1 }), refusedWith('rate'));
});

test('picture and sound times are compared without claiming anything about loudspeakers', () => {
  const r = avResiduals([{ id: 'clap', frame: 30, sample: 44_144 }, { id: 'late', frame: 30, sample: 48_144 }, { id: 'mute', frame: 60, sample: null }], { num: 30_000, den: 1_001 }, 44_100);
  // Frame 30 is 1.001 s = 48,048 ticks. Sample 44,144 at 44.1 kHz is 48,047.9 ticks.
  assert.deepEqual(r.rows.map((x) => x.offsetTicks), [0, 4_354, null]);
  assert.deepEqual([r.unmatched, r.maxAbsTicks], [['mute'], 4_354]);
  assert.equal(avResiduals([], { num: 24, den: 1 }, 48_000).maxAbsTicks, null);
});

test('observation, meaning, decision and simulated effect are separate records', () => {
  const r = run(trace([...begin(), see(2 * S)]));
  const cause = r.state.log.find((e) => e.layer === 'observation')!;
  assert.deepEqual(r.state.log.filter((e) => e.wallTick >= 2 * S && e.wallTick < 3 * S).map((e) => [e.layer, e.wallTick]), [['observation', 2 * S], ['interpretation', 2 * S], ['decision', 2 * S], ['effect', 2 * S + 100]]);
  assert.ok(cause.layer === 'observation' && r.state.log.some((e) => e.layer === 'decision' && e.cause === cause.event));
  assert.ok(r.state.log.every((e) => e.layer !== 'effect' || e.simulated === true));
  assert.equal(r.evidenceClass, 'synthetic');
  // Written by hand from the cue list: ties by order, and only the chosen branch.
  assert.deepEqual(compareOrder(['1/lights-up', '1/music', '1/greet', '1/film'], r.state.log), { matches: true, missing: [], unexpected: [], repeated: [], firstOutOfOrder: null });
  assert.deepEqual(compareOrder(['1/music', '1/lights-up', '1/greet', '1/credits'], r.state.log), { matches: false, missing: ['1/credits'], unexpected: ['1/film'], repeated: [], firstOutOfOrder: '1/lights-up' });
});

test('duplicate, conflicting, corrupt, late, stale, early and out-of-order observations never act', () => {
  const first = see(2 * S, { id: 'x', sequence: 1 });
  assert.deepEqual(observed(run(trace([...begin(), first, { ...first, wallTick: 2 * S + 10 }]))), ['accepted', 'duplicate']);
  // The conflict arrives before the first version has had any effect, so that effect is withdrawn.
  const conflict = run(trace([...begin(), first, see(2 * S + 50, { id: 'x', sequence: 1, value: 9 }), see(2 * S + 60, { id: 'x', sequence: 1 })]));
  assert.deepEqual(observed(conflict), ['accepted', 'quarantined', 'quarantined']);
  assert.ok(!effects(conflict).includes('1/greet') && decided(conflict, 'greet').some((d) => d.startsWith('cancelled')));
  const rows: [string, Parameters<typeof see>[1]][] = [
    ['late', { ms: 1_400 }], ['stale', { ms: 1_400, expiresAfter: 100 }], ['from-the-future', { ms: 2_020 }], ['uncalibrated', { ms: 60_001 }], ['wrong-take', { takeId: 'take-0' }], ['corrupt', { payloadDigest: 'f'.repeat(64) }], ['unknown-source', { source: 'ghost' }],
  ];
  for (const [status, over] of rows) {
    const r = run(trace([...begin(), see(2 * S, over)]));
    assert.deepEqual([observed(r), effects(r).includes('1/greet')], [[status], false], status);
  }
  const older = run(trace([...begin(), see(2 * S, { value: 0, sequence: 5 }), see(2 * S + 5, { value: 3, sequence: 4, ms: 1_900 })]));
  assert.deepEqual([observed(older), decided(older, 'greet')], [['accepted', 'superseded'], []]);
  const gap = run(trace([...begin(), see(2 * S, { sequence: 1 }), see(2 * S + 5, { sequence: 4 })])).state.log.filter((e) => e.layer === 'observation');
  assert.equal(gap[1]!.detail, '2 missing before this one');
});

test('a missing or outdated prerequisite holds the cue, and it does not fire later by itself', () => {
  const step = (at: number) => see(at, { source: 'floor', kind: 'pressure', value: true, sourceTime: at });
  const held = (r: Replay) => r.state.log.some((e) => e.layer === 'interpretation' && e.status === 'held');
  const missing = run(trace([...begin(), step(2 * S), see(2 * S + 10)]));
  assert.deepEqual([held(missing), effects(missing).includes('1/reveal')], [true, false]);
  assert.ok(effects(run(trace([...begin(), see(2 * S), step(2 * S + 10)]))).includes('1/reveal'));
  const old = run(trace([...begin(), see(2 * S), step(3 * S + 1)]));
  assert.deepEqual([held(old), effects(old).includes('1/reveal')], [true, false]);
  // The visitor left again, so the meaning no longer holds.
  assert.ok(!effects(run(trace([...begin(), see(2 * S), see(2 * S + 5, { value: 0 }), step(2 * S + 10)]))).includes('1/reveal'));
});

test('a drifting source clock is distrusted until somebody calibrates it', () => {
  const sync = (at: number, ms: number) => ({ wallTick: at, kind: 'sync' as const, source: 'door', sourceTime: ms });
  assert.deepEqual(observed(run(trace([...begin(), sync(S, 1_005), see(2 * S)]))), ['accepted']);
  // 20 ms at 48 ticks each is 960 ticks, twice the limit.
  const r = run(trace([...begin(), sync(S, 1_020), see(2 * S), sync(3 * S, 3_000), see(3 * S),
    cmd(4 * S, { kind: 'calibrate', source: 'door', map: { sourceAt: 4_020, showAt: 4 * S, ratio: { num: 48, den: 1 }, valid: { from: 4_000, to: 60_000 } } }), see(5 * S, { ms: 5_020 })]));
  assert.deepEqual(observed(r), ['uncalibrated', 'uncalibrated', 'accepted']);
  // A clock that runs 0.1% fast: 1,001 of its seconds are 1,000 of ours, without rounding loss.
  const fast = { sourceAt: 0, showAt: 0, ratio: { num: 48_000, den: 1_001 }, valid: { from: 0, to: 2_002_000 } };
  assert.deepEqual([sourceToShow(1_001_000, fast), sourceToShow(2_002_000, fast), sourceToShow(2_002_001, fast)], [1_000 * S, 2_000 * S, null]);
});

test('nothing happens after a cancellation, even on the tick the effect was due', () => {
  for (const at of [S, S + 50, S + 100]) {
    const r = run(trace([...begin(), cmd(at, { kind: 'cancel', cue: 'lights-up' })]));
    assert.deepEqual([effects(r).includes('1/lights-up'), effects(r).includes('1/music')], [false, true], String(at));
  }
  assert.ok(effects(run(trace([...begin(), cmd(S + 101, { kind: 'cancel', cue: 'lights-up' })]))).includes('1/lights-up'));
  const again = [cmd(4 * S, { kind: 'seek', to: 0 }), cmd(4 * S, { kind: 'play' })];
  assert.ok(!effects(run(trace([...begin(), cmd(S, { kind: 'cancel', cue: 'lights-up' }), ...again]))).includes('2/lights-up'));
  assert.ok(effects(run(trace([...begin(), cmd(S, { kind: 'cancel', cue: 'lights-up' }), cmd(3 * S, { kind: 'arm', cue: 'lights-up' }), ...again]))).includes('2/lights-up'));
  // An interruption withdraws what was pending, and playing on does not bring it back.
  const cut = run(trace([...begin(), cmd(S + 50, { kind: 'interrupt' }), cmd(2 * S, { kind: 'play' })]));
  assert.deepEqual(effects(cut), ['1/film']);
});

test('losing the authority puts every target in its safe state until someone takes over', () => {
  const lost = cmd(2 * S, { kind: 'authority', authority: 'desk-a', online: false });
  const r = run(trace([...begin(), lost, cmd(2 * S + 5, { kind: 'authority', authority: 'desk-a', online: true }), see(2 * S + 10)]));
  assert.deepEqual([r.state.playing, r.state.authority, r.state.values], [false, null, { lamp: 'off', sound: 'silent', screen: 'black' }]);
  assert.deepEqual([effects(r), decided(r, 'greet')], [['1/lights-up', '1/music'], ['suppressed:not-playing']]);
  const over = run(trace([...begin(), lost, cmd(2 * S, { kind: 'authority', authority: 'desk-b', online: true }), cmd(2 * S, { kind: 'play' }, 'desk-b'), cmd(3 * S, { kind: 'select-authority', authority: 'desk-b' }, 'desk-b'), cmd(3 * S, { kind: 'play' }, 'desk-b')]));
  assert.deepEqual(effects(over), ['1/lights-up', '1/music', '1/film']);
  assert.ok(over.state.log.some((e) => e.layer === 'transport' && e.status === 'refused'), 'playing before being selected is refused');
  // Somebody else can stop the show and cannot start or steer it.
  const other = run(trace([...begin(), cmd(S / 2, { kind: 'pause' }, 'desk-b'), cmd(S / 2, { kind: 'play' }, 'desk-b')]));
  assert.deepEqual(effects(other), []);
});

test('a deleted target gets nothing', () => {
  const r = run(trace([...begin(), cmd(S + 50, { kind: 'target', target: 'lamp', available: false }), see(2 * S), cmd(2 * S, { kind: 'target', target: 'screen', available: false })]));
  assert.deepEqual([effects(r), decided(r, 'film'), decided(r, 'lights-up')], [['1/music', '1/greet'], ['suppressed:target-unavailable'], ['scheduled', 'cancelled:target-unavailable']]);
});

test('seeking never fires what it skips, and a branch recovers from an earlier point', () => {
  const skip = run(trace([...begin(), cmd(S / 2, { kind: 'seek', to: 2 * S }), cmd(S / 2, { kind: 'play' })]));
  assert.deepEqual(effects(skip), ['2/film']);
  const recover = run(trace([...begin(), cmd(4 * S, { kind: 'branch', branch: 'short' }), cmd(4 * S, { kind: 'seek', to: 2 * S }), cmd(4 * S, { kind: 'branch', branch: 'short' }), cmd(4 * S, { kind: 'play' })]));
  assert.deepEqual(effects(recover), ['1/lights-up', '1/music', '1/film', '2/credits']);
  assert.deepEqual(recover.state.log.filter((e): e is Extract<LogEntry, { layer: 'transport' }> => e.layer === 'transport' && e.status === 'refused').map((e) => e.detail), ['branch: pause first']);
});

const BUSY = () => trace([...begin(), see(S, { id: 'a' }), see(2 * S, { id: 'b', source: 'floor', kind: 'pressure', value: true, sourceTime: 2 * S - 10 }), cmd(2 * S + 50, { kind: 'pause' }), cmd(2 * S + 70, { kind: 'play' }),
  cmd(4 * S, { kind: 'seek', to: S }), cmd(4 * S, { kind: 'play' }), cmd(5 * S, { kind: 'authority', authority: 'desk-a', online: false }), cmd(5 * S, { kind: 'authority', authority: 'desk-b', online: true }), cmd(5 * S, { kind: 'select-authority', authority: 'desk-b' }, 'desk-b'), cmd(5 * S, { kind: 'play' }, 'desk-b')]);

test('a restart at any tick, cue boundaries included, continues to the same log', () => {
  const t = BUSY(), whole = run(t), n = effects(whole);
  assert.equal(new Set(n).size, n.length, 'an occurrence was repeated');
  assert.ok(n.includes('2/film') && n.length >= 6, n.join());
  const edges = [...new Set(whole.state.log.flatMap((e) => [e.wallTick - 1, e.wallTick, e.wallTick + 1]))].filter((x) => x >= 0 && x <= END);
  for (const at of [...edges, 12_345, 7 * S]) {
    const a = replay(t, { through: at }), b = replay(t, { through: END, from: JSON.parse(JSON.stringify(a.checkpoint)) });
    assert.equal(b.logDigest, whole.logDigest, `split at ${at}`);
    assert.deepEqual([...a.effects, ...b.effects].map((e) => e.occurrence), n);
  }
});

test('after a crash, effects that already happened are not repeated', () => {
  const t = BUSY(), saved = replay(t, { through: S }), crashed = replay(t, { through: 2 * S, from: saved.checkpoint });
  assert.deepEqual(crashed.effects.map((e) => e.occurrence), ['1/greet', '1/lights-up', '1/music']);
  const journal = crashed.effects.map((e) => e.occurrence), back = replay(t, { through: END, from: saved.checkpoint, performed: journal });
  assert.deepEqual([...journal, ...back.effects.map((e) => e.occurrence)], effects(run(t)));
});

test('checkpoints are bound to their trace and contents', () => {
  const t = BUSY(), c = replay(t, { through: S }).checkpoint;
  assert.throws(() => replay({ ...t, durationTicks: t.durationTicks + 1 }, { through: END, from: c }), refusedWith('checkpoint-of-another-trace'));
  assert.throws(() => replay(t, { through: END, from: { ...c, state: { ...c.state, run: 9 } } }), refusedWith('checkpoint-changed'));
  assert.throws(() => replay(t, { through: 10, from: c }), refusedWith('through'));
});

test('a repeated trace gives the same digest, also in another process', () => {
  const t = BUSY(), d = run(t).logDigest;
  assert.equal(run(structuredClone(t)).logDigest, d);
  const code = `import { replay } from ${JSON.stringify(fileURLToPath(new URL('../../../src/production/rehearsal/index.ts', import.meta.url)))}; let s = ''; for await (const c of process.stdin) s += c; process.stdout.write(replay(JSON.parse(s), { through: ${END} }).logDigest);`;
  assert.equal(execFileSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', input: JSON.stringify(t), env: { ...process.env, TZ: 'Pacific/Kiritimati', NODE_OPTIONS: '' }, stdio: ['pipe', 'pipe', 'ignore'] }), d);
  // The order of definitions is not the order of effects.
  assert.deepEqual(effects(run({ ...t, cues: [...t.cues].reverse() })), effects(run(t)));
});

test('a repeated delivery is ignored, and an invalid trace is refused before anything runs', () => {
  const t = BUSY(), k = t.inputs.findIndex((i) => i.kind === 'command' && i.command.kind === 'seek');
  const twice = run({ ...t, inputs: [...t.inputs.slice(0, k + 1), t.inputs[k]!, ...t.inputs.slice(k + 1)] });
  assert.deepEqual([effects(twice), twice.state.run], [effects(run(t)), 2]);
  const cases: [string, (x: Trace) => unknown][] = [
    ['conflicting-input', (x) => ({ ...x, inputs: [...x.inputs, { ...x.inputs[0]!, wallTick: 9 }] })], ['input-order', (x) => ({ ...x, inputs: [...x.inputs, { ...inputs(cmd(1, { kind: 'pause' }))[0]!, id: 'z', seq: 99 }] })],
    ['clock', (x) => ({ ...x, ticksPerSecond: 705_600_000 })], ['evidence-class', (x) => ({ ...x, evidenceClass: 'measured' })], ['unknown-target', (x) => ({ ...x, targets: x.targets.slice(1) })], ['trigger', (x) => ({ ...x, durationTicks: S })],
    ['safe-state', (x) => ({ ...x, targets: x.targets.map((y) => ({ ...y, safe: '' })) })], ['unknown-field', (x) => ({ ...x, device: '/dev/dmx' })], ['rate', (x) => ({ ...x, frameRate: { num: 29.97, den: 1 } })], ['unknown-branch', (x) => ({ ...x, branches: ['main'] })],
  ];
  for (const [code, edit] of cases) {
    const bad = edit(t) as Trace;
    assert.ok(codes(validateTrace(bad)).includes(code), `${code}: ${codes(validateTrace(bad)).join()}`);
    assert.throws(() => run(bad), refusedWith(code));
  }
});
