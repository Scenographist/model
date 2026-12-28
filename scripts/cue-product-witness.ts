// Asks the product's own playback what it makes of proposed cue times, and whether it has an operation that moves a cue (#342).
//   node scripts/cue-product-witness.ts --clone <a clone of the product> [--product pinned|<commit>]
// Reads Git objects of one commit and runs its modules here. Nothing is played on a device, and nothing is written.
// Exit code 0: the same as the fractions. 1: something differs. 2: the call was wrong. 3: blocked, because the commit is not here.
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { GitObjectReader, productModules } from '../src/product/index.ts';
import { PRODUCT_SHA } from '../src/product/pin.ts';

interface Replay { readonly case: string; readonly clock: number; readonly duration: number; readonly cues: readonly [string, number, number][]; readonly commands: readonly [number, 'play' | 'pause' | 'seek', number][]; readonly until: number; readonly fired: readonly [number, string][] }
export interface Expected { readonly replays: readonly Replay[]; /** Clock, frame, rate as two numbers, and the tick, or null where the clock has none. */ readonly frames: readonly [number, number, number, number, number | null][] }
export const expected = JSON.parse(readFileSync(new URL('../contracts/evaluation/cue-proposals/expected.v1.json', import.meta.url), 'utf8')) as Expected;

interface Player { readonly tick: number; readonly events: readonly { readonly type: string; readonly cueId?: string; readonly tick?: number }[]; advance(ticks: number): number; apply(input: { kind: string; to?: number }): void }
type Make = new (score: unknown) => Player;
interface Rate { readonly num: number; readonly den: number }
interface Operations { readonly operationSchema: { readonly safeParse: (v: unknown) => { success: boolean } } }
export interface Witness { readonly commit: string; readonly replays: number; readonly frames: number; readonly cueOperation: string | null; readonly wrong: readonly string[] }

const TICKS = 705_600_000, scoreOf = (r: Replay, late: number) => ({
  ...(r.clock === TICKS ? { version: 1 } : { version: 2, ticksPerSecond: 48_000 }), frameRate: { num: 25, den: 1 }, durationTicks: r.duration, loop: null, tracks: [],
  cues: r.cues.map(([id, at, order]) => ({ id, order, trigger: { type: 'time', at: at + late }, changes: [] })),
});
/** The playback counts show time. The time on the wall is worked out from the stretch in which a cue fired. */
function play(make: Make, r: Replay, late: number): [number, string][] {
  const p = new make(scoreOf(r, late)), out: [number, string][] = [];
  let wall = 0;
  const go = (to: number): void => { const from = p.tick, seen = p.events.length; p.advance(to - wall); for (const e of p.events.slice(seen)) if (e.type === 'cue') out.push([wall + e.tick! - from, e.cueId!]); wall = to; };
  for (const [at, kind, to] of r.commands) { go(at); p.apply(kind === 'seek' ? { kind, to } : { kind }); }
  go(r.until);
  return out;
}

export async function witness(reader: GitObjectReader, commit: string, want: Expected = expected, late = 0): Promise<Witness> {
  const m = productModules(reader, ['zod', 'polygon-clipping']);
  const [engine, score, score48, ticks, scene] = await Promise.all([
    m.load<{ Playback: Make }>('shared/playback/engine.ts'), m.load<{ scoreSchema: { parse: (v: unknown) => unknown } }>('shared/playback/score.ts'), m.load<{ Playback48: Make; frameToTick48: (f: number, r: Rate, how: string) => number }>('shared/playback/score48.ts'),
    m.load<{ framesToTicks: (f: number, r: Rate, how: string) => number }>('shared/playback/ticks.ts'), m.load<Operations>('shared/scene.ts'),
  ]);
  const wrong: string[] = [];
  for (const r of want.replays) {
    if (r.clock === TICKS) score.scoreSchema.parse(scoreOf(r, late));
    const got = play(r.clock === TICKS ? engine.Playback : score48.Playback48, r, late);
    if (JSON.stringify(got) !== JSON.stringify(r.fired)) wrong.push(`${r.case} on ${r.clock}: ${JSON.stringify(got)}`);
  }
  for (const [clock, frame, num, den, tick] of want.frames) {
    const f = clock === TICKS ? ticks.framesToTicks : score48.frameToTick48, [low, high] = ['floor', 'ceil'].map((how) => f(frame, { num, den }, how));
    if (tick === null ? low === high : low !== tick || high !== tick) wrong.push(`frame ${frame} at ${num}/${den} on ${clock}: ${low} to ${high}`);
  }
  // Every shape that a cue operation could have by its name. A new one has to be looked at by a person, and then the handoff may go.
  const source = reader.text('shared/scene.ts'), names = [...source.matchAll(/type:\s*z\.literal\("([^"]+)"\)/g)].map((x) => x[1]!);
  if (!names.includes('move')) wrong.push('the operations of the product are written in another way');
  const move = { type: 'move', id: 'case', position: { x: 0, y: 0, z: 0 } };
  if (!scene.operationSchema.safeParse(move).success) wrong.push('the operations of the product cannot be asked');
  return { commit, replays: want.replays.length, frames: want.frames.length, cueOperation: names.find((n) => /cue|tick|time|score|playback/i.test(n)) ?? null, wrong };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { values: v } = parseArgs({ options: { clone: { type: 'string', default: process.env['SCENO_PRODUCT_PATH'] }, product: { type: 'string', default: 'pinned' } } });
  const commit = v.product === 'pinned' ? PRODUCT_SHA : v.product;
  if (!v.clone || !/^[0-9a-f]{40}$/.test(commit)) { console.error(`usage: node ${fileURLToPath(import.meta.url)} --clone DIR [--product pinned|<full commit>]`); process.exit(2); }
  let reader: GitObjectReader;
  try { reader = new GitObjectReader(v.clone, commit); } catch (e) { console.error(`blocked: ${(e as Error).message}`); process.exit(3); }
  const said = await witness(reader, commit);
  console.log(JSON.stringify({ ...said, pinned: commit === PRODUCT_SHA, passed: !said.wrong.length }, null, 1));
  process.exit(said.wrong.length ? 1 : 0);
}
