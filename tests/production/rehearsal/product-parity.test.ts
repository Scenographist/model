/**
 * Compares the clocks and the transport with the pinned product's own playback
 * code on generated scores. SCENO_PRODUCT_PATH names a checkout that holds the
 * pin and has its dependencies installed.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { frameToTick, MAX_V2_TICK, replay, v1ToV2, v2ToV1, type Rounding, type TraceCue } from '../../../src/production/rehearsal/index.ts';
import { productSkip, productTree } from '../../evaluation/product-tree.ts';
import { begin, cmd, S, trace } from './helpers.ts';

const HARNESS = `
import { readFileSync } from 'node:fs';
import { frameToTick48, MAX_TICK48, Playback48, score48ToLegacy, legacyToScore48, emptyScore48 } from './shared/playback/score48.ts';
import { TICKS_PER_SECOND } from './shared/playback/ticks.ts';
const q = JSON.parse(readFileSync(0, 'utf8'));
const frames = q.frames.map(([f, num, den, r]) => frameToTick48(f, { num, den }, r));
const runs = q.runs.map(({ cues, steps, end }) => {
  const pb = new Playback48({ ...emptyScore48(), durationTicks: q.duration, cues: cues.map((c) => ({ id: c.id, order: c.order, trigger: { type: 'time', at: c.at }, changes: [] })) });
  let wall = 0; const out = [];
  let read = 0, projectAt = 0;
  const go = (to) => { const w = wall, p = pb.tick; pb.advance(to - wall); for (const e of pb.eventsSince(read)) if (e.type === 'cue') out.push([e.cueId, w + e.tick - p]); read = pb.eventsSince(0).length; wall = to; };
  for (const s of steps) { go(s.wall); if (s.kind === 'seek') pb.apply({ kind: 'pause' }); pb.apply(s.kind === 'seek' ? { kind: 'seek', to: s.to } : { kind: s.kind }); }
  go(end);
  return { out, tick: pb.tick };
});
const legacy = score48ToLegacy({ ...emptyScore48(), durationTicks: 12345 });
let inexact = false; try { legacyToScore48({ ...legacy, durationTicks: legacy.durationTicks + 1 }); } catch { inexact = true; }
console.log(JSON.stringify({ frames, runs, max: MAX_TICK48, v1: TICKS_PER_SECOND, legacy: legacy.durationTicks, back: legacyToScore48(legacy).durationTicks, inexact }));`;

/** Small seeded generator, so a failure can be repeated. */
const random = (seed: number) => () => { seed = (seed + 0x6d2b79f5) >>> 0; let t = Math.imul(seed ^ (seed >>> 15), seed | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32; };

test('clocks and transport agree with the product on 300 generated rehearsals', { skip: productSkip(true) }, (t) => {
  const product = productTree(), r = random(30), int = (n: number) => Math.floor(r() * n), DURATION = 10 * S;
  t.after(product.dispose);
  const rates = [[24, 1], [25, 1], [30_000, 1_001], [24_000, 1_001], [60_000, 1_001], [7, 3]] as const;
  const frames = Array.from({ length: 2_000 }, () => { const [num, den] = rates[int(rates.length)]!; return [int(1_000_000), num, den, (['floor', 'ceil', 'nearest'] as const)[int(3)]!] as [number, number, number, Rounding]; });
  const runs = Array.from({ length: 300 }, () => {
    // Coarse times make ties and exact boundary hits common.
    const cues = Array.from({ length: 1 + int(8) }, (_, i) => ({ id: `c${i}`, order: int(2), at: int(20) * (S / 2) })), steps: { wall: number; kind: 'play' | 'pause' | 'seek'; to?: number }[] = [{ wall: 0, kind: 'play' }];
    let wall = 0;
    for (let i = int(8); i > 0; i--) { wall += int(8) * (S / 4); const kind = (['play', 'pause', 'seek'] as const)[int(3)]!; steps.push(kind === 'seek' ? { wall, kind, to: int(20) * (S / 2) } : { wall, kind }); }
    return { cues, steps, end: wall + 3 * S };
  });
  const out = JSON.parse(execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', HARNESS], { cwd: product.dir, encoding: 'utf8', input: JSON.stringify({ frames, runs, duration: DURATION }), maxBuffer: 64 * 1024 * 1024 }).trim().split('\n').at(-1)!);
  assert.deepEqual(frames.map(([f, num, den, rounding]) => frameToTick(f, { num, den }, rounding)), out.frames);
  assert.deepEqual([MAX_V2_TICK, v2ToV1(S), v2ToV1(12_345), v1ToV2(out.legacy), out.inexact], [out.max, out.v1, out.legacy, out.back, true]);
  let fired = 0;
  runs.forEach((x, i) => {
    const cues = x.cues.map((c): TraceCue => ({ id: c.id, order: c.order, trigger: { type: 'time', at: c.at }, branch: null, target: 'lamp', effect: 'on' }));
    const list = [...begin(), ...x.steps.slice(1).map((s) => cmd(s.wall, s.kind === 'seek' ? { kind: 'seek', to: s.to! } : { kind: s.kind }))];
    const mine = replay(trace(list, { cues, durationTicks: DURATION }), { through: x.end });
    const got = mine.state.log.flatMap((e) => (e.layer === 'decision' && e.status === 'scheduled' ? [[e.cue, e.wallTick]] : []));
    assert.deepEqual([got, mine.state.project], [out.runs[i].out, out.runs[i].tick], JSON.stringify(x));
    fired += got.length;
  });
  t.diagnostic(`${frames.length} frame conversions and ${fired} cue firings compared`);
});
