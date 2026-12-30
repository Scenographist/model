/** One synthetic scene, asked by both sides (#224). Needs a release build and SCENO_PRODUCT_PATH. `node bin/run.mjs scripts/native-scene-benchmark.ts [objects]` */
import { spawnSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { askedOf, nativeScene, readAnswers, type SceneQuestion } from '../src/scene/query/native.ts';
import { readChanges, sceneChanges } from '../src/scene/query/changes.ts';
import { compareGraphs } from '../src/scene/graph/history.ts';
import { openView } from '../src/scene/query/view.ts';
import { frame, readFrames } from './native-client.ts';
import { box, sceneOf } from '../tests/scene/support.ts';
import { project, records } from '../tests/scene/graph/support.ts';
import { assistant, everything } from '../tests/scene/query/support.ts';

const n = Number(process.argv[2] ?? 500), RUNS = 9, side = Math.ceil(Math.sqrt(n)), name = (i: number) => `box-${i}`;
const live = sceneOf(Array.from({ length: n }, (_, i) => box(name(i), i % side, Math.floor(i / side), [0.5, 0.5, 1], { parentId: i % 8 ? name(i - (i % 8)) : null, rotation: { x: 0, y: 90 * (i % 4), z: 0 } })), { bounds: { width: 2 * side + 4, depth: 2 * side + 4, height: 6 } });
const all = records({ live }), graph = await project(all), { query } = await assistant(all), pairs = Array.from({ length: n }, (_, i) => [name(i), name((i * 7919 + 1) % n)] as const).filter(([a, b]) => a !== b);
const questions: SceneQuestion[] = pairs.map(([of, to]) => ({ ask: 'clear-gap', of, to }));
const median = (f: () => void, runs = RUNS) => { const t = Array.from({ length: runs }, () => { const s = performance.now(); f(); return performance.now() - s; }).sort((a, b) => a - b); return { p50: Number(t[runs >> 1]!.toFixed(1)), p95: Number(t[Math.ceil(runs * 0.95) - 1]!.toFixed(1)), runs }; };
const program = fileURLToPath(new URL('../native/target/release/sceno-native', import.meta.url)), view = openView(graph, 'r', everything);
const call = (what: number, sections: ReturnType<typeof nativeScene>) => {
  const request = frame({ what, id: 1, sections });
  const result = spawnSync(program, [], { input: request, maxBuffer: 1 << 28 });
  if (result.status !== 0) throw new Error(result.stderr.toString() || "native process failed");
  const [answer] = readFrames(result.stdout);
  if (!answer || answer.what !== 0) throw new Error(answer?.sections.get(1)?.bytes.toString() ?? "no answer");
  return { sections: answer.sections, bytesIn: request.byteLength, bytesOut: result.stdout.byteLength };
};
const ask = (qs: readonly SceneQuestion[]) => call(5, nativeScene(view, qs));
// The successor moves every tenth object by 25 cm.
const later = structuredClone(live);
later.revision++;
later.objects.forEach((o, i) => { if (i % 10 === 0) (o.position as { x: number }).x += 0.25; });
const next = openView(await project(records({ live: later })), 'r', everything);
const asked = [askedOf(view), askedOf(next)] as const;
const changes = () => {
  const result = call(13, sceneChanges(view, next));
  return { found: readChanges(result.sections, asked).changes.length, bytesIn: result.bytesIn, bytesOut: result.bytesOut };
};
const measure = () => {
  const result = ask(questions);
  return { found: readAnswers(result.sections).length, bytesIn: result.bytesIn, bytesOut: result.bytesOut };
};
const sample = pairs.slice(0, 50);
console.log(JSON.stringify({
  objects: n, questions: questions.length, node: process.version,
  referencePerQuestionMs: { note: `mean over ${sample.length} questions; every question opens the reader's view again`, ...(() => { const t = median(() => sample.forEach(([a, b]) => query({ kind: 'distance', between: [{ id: a }, { id: b }], measure: 'clear-gap' })), 5); return { p50: t.p50 / sample.length, p95: t.p95 / sample.length }; })() },
  openViewMs: median(() => { openView(graph, 'r', everything); }), columnsMs: median(() => { nativeScene(view, questions); }),
  nativeWholeBatchMs: median(measure), nativeOneQuestionMs: median(() => { readAnswers(ask(questions.slice(0, 1)).sections); }),
  batch: measure(),
  changes: { ...changes(), columnsMs: median(() => sceneChanges(view, next)), nativeMs: median(changes, 21), graphComparisonMs: median(() => compareGraphs(graph, next.graph)) },

}, null, 1));
