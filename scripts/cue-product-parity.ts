// Lets the product's own code do what the reports of cue proposals say (#342), at any commit of a clone.
//   node bin/run.mjs scripts/cue-product-parity.ts <clone> [commit ...]      the pin when no commit is named
// It reads Git objects, so nothing that lies in the checkout runs, and it prints a record for capability.v1.json.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { GitObjectReader, productModules, SCENE_PACKAGES } from '../src/product/index.ts';
import { PRODUCT_SHA } from '../src/product/pin.ts';

interface Score { version: number; frameRate: { num: number; den: number }; durationTicks: number; cues: { id: string }[] }
type Edit = { ok: true; score: Score } | { ok: false; error: string };
interface Authoring { retime(s: Score, cue: string, at: number): Edit; orderedCues(s: Score): { id: string }[]; formatTimecode(tick: number, rate: Score['frameRate']): string; parseTimecode(text: string, rate: Score['frameRate']): { ok: boolean; tick?: number } }
interface Reader { readScore(raw: unknown): { status: string; score?: Score; issues?: string[] } }
interface Port { score48ToLegacy(raw: unknown): Score; legacyToScore48(raw: unknown): Score }
interface Persist { scoreBatch(draft: { source: { sceneId: string; revision: number; takeId: string | null }; base: Score | null; score: Score }, live: string): { ok: boolean; batch?: { baseRevision: number; ops: { type: string; key: string; value: Score }[] } } }
interface Scenes { batchSchema: { safeParse(v: unknown): { success: boolean } }; operationSchema: { safeParse(v: unknown): { success: boolean } } }
interface Player { tick: number; playing: boolean; events: { type: string; cueId?: string }[]; advance(ticks: number): number; apply(input: { kind: string; to?: number; zoneIds?: string[] }): void }
interface Engine { Playback: new (s: Score) => Player }
export interface Vectors {
  commands: [number, string, number][]; until: number; scores: Record<string, Score>;
  rows: { case: string; version: number; retime: [string, number][]; order: string[]; timecodes: [number, string, boolean][]; fired: [number, string][] | null }[];
}
const FLICKS = 705_600_000;
export const vectors = (): Vectors => JSON.parse(readFileSync(new URL('../contracts/evaluation/cue-proposals/vectors.v1.json', import.meta.url), 'utf8')) as Vectors;

/** Plays in single steps from cue to cue, so that every firing gets its own time on the wall. */
function play(engine: Engine, score: Score, v: Vectors): [number, string][] {
  const p = new engine.Playback(score), out: [number, string][] = [], stops = (score as unknown as { cues: { trigger: { at?: number; after?: number } }[] }).cues.map((c) => c.trigger.at ?? c.trigger.after ?? 0);
  let wall = 0;
  for (const [at, kind, to] of [...v.commands, [v.until, 'end', 0] as const]) {
    while (wall < at * FLICKS) {
      // The product fires what lies in [from, to), so a step ends one tick after a cue at the latest.
      const next = stops.filter((s) => s >= p.tick).map((s) => s + 1 - p.tick), step = Math.min(at * FLICKS - wall, ...(p.playing ? next : []));
      const seen = p.events.length, from = p.tick;
      p.advance(step);
      for (const e of p.events.slice(seen)) if (e.type === 'cue') out.push([wall + stops[(score.cues as { id: string }[]).findIndex((c) => c.id === e.cueId)]! - from, e.cueId!]);
      wall += step;
    }
    if (kind !== 'end') p.apply(kind === 'seek' ? { kind, to: to * FLICKS } : { kind });
  }
  return out;
}

export async function parity(product: GitObjectReader, v: Vectors = vectors()) {
  const code = productModules(product, SCENE_PACKAGES), text = (path: string): string => product.read(path).toString('utf8');
  const [authoring, reader, port, engine, persist, scenes] = await Promise.all([code.load<Authoring>('shared/playback/authoring.ts'), code.load<Reader>('shared/playback/score.ts'), code.load<Port>('shared/playback/score48.ts'), code.load<Engine>('shared/playback/engine.ts'), code.load<Persist>('shared/playback/persist.ts'), code.load<Scenes>('shared/scene.ts')]);
  const wrong: string[] = [];
  let retimed = 0, played = 0;
  for (const row of v.rows) {
    const about = `${row.case} on clock ${row.version}`, raw = structuredClone(v.scores[row.version]!), up = row.version === 2 ? FLICKS / 48_000 : 1;
    const read = reader.readScore(row.version === 2 ? port.score48ToLegacy(raw) : raw);
    if (read.status !== 'ok') { wrong.push(`${about}: ${read.status} ${read.issues?.join('; ')}`); continue; }
    let score = read.score!;
    for (const [cue, tick] of row.retime) {
      const edit = authoring.retime(score, cue, tick * up);
      if (edit.ok) { score = edit.score; retimed++; } else wrong.push(`${about}: ${edit.error}`);
    }
    const order = authoring.orderedCues(score).map((c) => c.id);
    if (String(order) !== String(row.order)) wrong.push(`${about}: order ${order}`);
    // The one way in which the product stores it: the whole score at once, on one revision, and nothing else in it changed.
    const saved = persist.scoreBatch({ source: { sceneId: 'gallery-reveal', revision: 7, takeId: null }, base: read.score!, score }, 'gallery-reveal'), op = saved.batch?.ops[0];
    if (!saved.ok || saved.batch!.ops.length !== 1 || saved.batch!.baseRevision !== 7 || op!.type !== 'set scene setting' || op!.key !== 'playback-score' || !scenes.batchSchema.safeParse(saved.batch).success) wrong.push(`${about}: no batch`);
    const times = new Map(row.retime), rest = (s: Score): string => JSON.stringify({ ...s, cues: s.cues.filter((c) => !times.has(c.id)) });
    if (rest(score) !== rest(read.score!)) wrong.push(`${about}: something else changed`);
    if (row.version === 2 && port.legacyToScore48(score).version !== 2) wrong.push(`${about}: does not go back to 48 kHz`);
    for (const [tick, want, onFrame] of row.timecodes) {
      const got = authoring.formatTimecode(tick * up, score.frameRate), back = authoring.parseTimecode(want, score.frameRate);
      if (got !== want || !back.ok || (back.tick === tick * up) !== onFrame) wrong.push(`${about}: timecode ${got}, typed ${back.tick}`);
    }
    if (row.fired) {
      const got = play(engine, score, v), want = row.fired.map(([t, c]) => [t * up, c]);
      if (JSON.stringify(got) !== JSON.stringify(want)) wrong.push(`${about}: fires ${JSON.stringify(got)}`);
      played++;
    }
  }
  // A cue that waits for a visitor fires for one who comes in on its tick or later, and never for one who is in already.
  const base = reader.readScore(structuredClone(v.scores[1]!)).score!, zone = (base.cues as { id: string; trigger: { type: string; zoneId?: string; after?: number } }[]).find((c) => c.trigger.type === 'zone-entry')!;
  for (const [early, fires] of [[1, 0], [0, 1], [-1, 1]] as const) {
    const p = new engine.Playback(base), seen = (): number => p.events.filter((e) => e.type === 'cue' && e.cueId === zone.id).length;
    p.apply({ kind: 'play' }); p.advance(zone.trigger.after! - early); p.apply({ kind: 'presence', zoneIds: [zone.trigger.zoneId!] }); p.advance(FLICKS);
    if (seen() !== fires) wrong.push(`a visitor ${early} ticks early: ${seen()} firings`);
  }
  if (scenes.operationSchema.safeParse({ type: 'set cue', id: 'flash', at: 1 }).success) wrong.push('the product now has an operation for a cue');
  const scene = text('shared/scene.ts'), from = scene.indexOf('export const operationSchema'), names = [...new Set([...scene.slice(from).matchAll(/type: z\.literal\("([a-z ]+)"\)/g)].map((m) => m[1]!))].sort();
  return {
    commit: product.commit, wrong, compared: { reports: v.rows.length, retimed, played },
    sceneOperations: names, cueOperation: names.find((n) => /cue|time|score/.test(n)) ?? null,
    wholeScore: { operation: 'set scene setting', key: 'playback-score', file: 'shared/playback/persist.ts', call: 'scoreBatch', note: 'replaces every cue at once and names none' },
    scoreEditor: { file: 'shared/playback/authoring.ts', call: 'retime', usedBy: 'the rehearsal panel, by a person', scoreVersions: [1], note: 'a 48 kHz score goes through score48ToLegacy and back' },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [clone, ...commits] = process.argv.slice(2);
  if (!clone) throw new Error('give a clone of the product');
  const products = [];
  for (const c of commits.length ? commits : [PRODUCT_SHA]) products.push({ role: c === PRODUCT_SHA ? 'supported pin' : 'candidate', ...await parity(new GitObjectReader(clone, c)) });
  console.log(JSON.stringify({ schema: 'sceno.model.cue-capability/v1', products }, null, 1));
  if (products.some((p) => p.wrong.length)) process.exitCode = 1;
}
