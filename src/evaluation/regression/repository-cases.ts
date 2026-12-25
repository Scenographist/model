/** Cases about the product repository. Answers were read by hand from the pinned commit. */
import { all, cases, exact, lineOf, number, pick, set, type RegressionCase } from './case.ts';

const TIMING = 'shared/sound/timing.ts', SCENE = 'shared/scene.ts', WRANGLER = 'wrangler.toml', SPECIALISTS = 'scripts/intelligence/specialists.mjs', LEVELS = 'docs/intelligence/qualification-levels.md';
/** The configuration before the first named environment. */
const production = (toml: string): string => toml.split('\n').filter((l) => !l.trim().startsWith('#')).join('\n').split(/^\[env\./m)[0]!;
const block = (text: string, start: string, end: string): string => { const at = text.indexOf(start); if (at < 0) throw new Error(`no ${start}`); return text.slice(at, text.indexOf(end, at + start.length)); };

export const repositoryCases = (): RegressionCase[] => [
  ...cases('repository-understanding', [
    { risk: 'low', family: 'repository-navigation', taskClass: 'routine', evidence: ['shared/playback/ticks.ts', 'shared/corpus/evaluate.ts'], provenance: 'Two files under shared/ export this name. The playback clock is the original; the corpus evaluator holds a copy.',
      ask: 'Give the repository-relative path of the file that defines TICKS_PER_SECOND for playback scores, not a copy kept by an evaluator.', expected: exact('shared/playback/ticks.ts'), wrong: 'shared/corpus/evaluate.ts',
      reference: { kind: 'product', solve: (read) => ['shared/corpus/evaluate.ts', 'shared/playback/ticks.ts'].find((p) => read(p).includes('export function framesToTicks') && read(p).includes('export const TICKS_PER_SECOND'))! } },
    { risk: 'medium', family: 'repository-navigation', taskClass: 'routine', evidence: ['migrations'], provenance: 'File names in migrations/.',
      ask: 'Database migrations are numbered 0001 to 0035. Which number in between has no file? Answer with four digits.', expected: exact('0033'), wrong: '0004',
      reference: { kind: 'product', solve: (_read, list) => { const have = new Set(list('migrations').map((f) => f.slice(0, 4))); return Array.from({ length: 35 }, (_, i) => String(i + 1).padStart(4, '0')).filter((n) => !have.has(n)).join('\n'); } } },
    { risk: 'low', family: 'repository-navigation', taskClass: 'routine', evidence: ['shared/spatial-eval'], provenance: 'File names in shared/spatial-eval/.',
      ask: 'List, one per line, the file names inside the directory that holds the spatial evaluation contract, its runner and its generator.', expected: set('contract.ts', 'evaluate.ts', 'generate.ts', 'runner.ts', 'saved-alternatives.ts'), wrong: 'contract.ts\nrunner.ts\ngenerate.ts',
      reference: { kind: 'product', solve: (_read, list) => list('shared/spatial-eval').join('\n') } },
    { risk: 'low', family: 'repository-navigation', taskClass: 'routine', evidence: [WRANGLER], provenance: 'wrangler.toml, key main.',
      ask: 'Which source file is the entry point of the deployed Worker? Give its path.', expected: exact('worker/index.ts'), wrong: 'server/index.ts',
      reference: { kind: 'product', solve: (read) => pick(read(WRANGLER), /^main = "([^"]+)"/m) } },
  ]),
  ...cases('symbol-retrieval', [
    { risk: 'low', family: 'repository-navigation', taskClass: 'routine', evidence: ['worker/durable/SceneGraph.ts', 'scripts/deployment/durable-object-upgrade.test.ts'], provenance: 'Two classes carry this name. One is a test double.',
      ask: 'Give the path of the file that declares the class SceneGraph as used in production.', expected: exact('worker/durable/SceneGraph.ts'), wrong: 'scripts/deployment/durable-object-upgrade.test.ts',
      reference: { kind: 'product', solve: (read) => ['scripts/deployment/durable-object-upgrade.test.ts', 'worker/durable/SceneGraph.ts'].find((p) => /export class SceneGraph implements DurableObject/.test(read(p)))! } },
    { risk: 'medium', family: 'scene-identity', taskClass: 'routine', evidence: [SCENE], provenance: 'shared/scene.ts, constant blockoutKinds.',
      ask: 'List, one per line, every kind of blockout primitive that a scene can hold.', expected: set('wall', 'platform', 'stair', 'ramp', 'opening', 'column', 'volume', 'figure'), wrong: 'wall\nplatform\nstair\nramp\ndoor\ncolumn\nvolume\nfigure',
      reference: { kind: 'product', solve: (read) => all(block(read(SCENE), 'export const blockoutKinds = [', ']'), /"([a-z]+)"/g).join('\n') } },
    { risk: 'medium', family: 'scene-identity', taskClass: 'routine', evidence: [SCENE], provenance: 'shared/scene.ts, constant MAX_SCENE_OBJECTS.',
      ask: 'What is the largest number of objects that a valid scene document may hold? Answer as a number and the unit objects.', expected: number(500, 0, 'objects'), wrong: '1000 objects',
      reference: { kind: 'product', solve: (read) => `${pick(read(SCENE), /MAX_SCENE_OBJECTS = (\d+);/)} objects` } },
    { risk: 'low', family: 'audio', taskClass: 'routine', evidence: [TIMING], provenance: 'shared/sound/timing.ts, exported functions. The class and the interfaces are not functions.',
      ask: 'List, one per line, the names of the functions exported by the sound timing module. Leave out classes and types.', expected: set('checkTimeBase', 'tickToSample', 'sampleToTick', 'tickToFrame', 'bufferOffset', 'lateDecodeStart', 'zoneEntries'), wrong: 'checkTimeBase\ntickToSample\nsampleToTick\ntickToFrame\nCueTransport\nbufferOffset\nlateDecodeStart\nzoneEntries',
      reference: { kind: 'product', solve: (read) => all(read(TIMING), /^export function (\w+)/gm).join('\n') } },
  ]),
  ...cases('architecture', [
    { risk: 'medium', family: 'software-engineering', taskClass: 'cross-file', difficulty: 'moderate', evidence: ['worker/services/export/dispatch.ts', 'worker/services/jobs.ts', 'worker/queue.ts'], provenance: 'Three files write to the generation queue. Only one sends export messages in batches.',
      ask: 'Which file puts export messages on the generation queue in batches? Give its path.', expected: exact('worker/services/export/dispatch.ts'), wrong: 'worker/services/jobs.ts',
      reference: { kind: 'product', solve: (read) => ['worker/queue.ts', 'worker/services/jobs.ts', 'worker/services/export/dispatch.ts'].filter((p) => read(p).includes('GENERATION_QUEUE.sendBatch(')).join('\n') } },
    { risk: 'medium', family: 'software-engineering', taskClass: 'cross-file', evidence: [WRANGLER], provenance: 'wrangler.toml, production section.',
      ask: 'List, one per line, the Durable Object classes that the production Worker binds.', expected: set('GenerationJob', 'SceneGraph'), wrong: 'GENERATION_JOB\nSCENE_GRAPH',
      reference: { kind: 'product', solve: (read) => all(production(read(WRANGLER)), /^class_name = "(\w+)"/gm).join('\n') } },
    { risk: 'high', family: 'software-engineering', taskClass: 'cross-file', evidence: [WRANGLER], provenance: 'wrangler.toml, production queue consumer.',
      ask: 'In production, to which queue does Cloudflare move a generation message once its retries are used up?', expected: exact('scenographist-generation-dlq'), wrong: 'scenographist-preview-generation-dlq',
      reference: { kind: 'product', solve: (read) => pick(production(read(WRANGLER)), /^dead_letter_queue = "([^"]+)"/m) } },
    { risk: 'high', family: 'software-engineering', taskClass: 'cross-file', difficulty: 'moderate', evidence: [WRANGLER], provenance: 'wrangler.toml sets max_retries = 3. A retry comes after the first delivery, so 1 + 3 = 4.',
      ask: 'By its consumer settings alone, how often can the production generation queue deliver one message that fails every time, the first delivery included? Answer as a number and the unit deliveries.', expected: number(4, 0, 'deliveries'), wrong: '3 deliveries',
      reference: { kind: 'product', solve: (read) => `${1 + Number(pick(production(read(WRANGLER)), /^max_retries = (\d+)/m))} deliveries` } },
  ]),
  ...cases('grounded-citation', [
    { risk: 'medium', family: 'repository-navigation', taskClass: 'cross-file', evidence: [SCENE], provenance: 'Line number at the pinned commit.',
      ask: 'Cite the place that limits how many objects a scene may hold. Answer as path:line of the declaration.', expected: exact('shared/scene.ts:13'), wrong: 'shared/scene.ts:820',
      reference: { kind: 'product', solve: (read) => lineOf(SCENE, read(SCENE), 'export const MAX_SCENE_OBJECTS') } },
    { risk: 'high', family: 'repository-navigation', taskClass: 'cross-file', evidence: [SPECIALISTS], provenance: 'Line number at the pinned commit.',
      ask: 'Cite the declaration that lists what no specialist may do, whatever its role says. Answer as path:line.', expected: exact('scripts/intelligence/specialists.mjs:39'), wrong: 'scripts/intelligence/specialists.mjs:1',
      reference: { kind: 'product', solve: (read) => lineOf(SPECIALISTS, read(SPECIALISTS), 'export const FORBIDDEN_ACTIONS') } },
    { risk: 'high', family: 'repository-navigation', taskClass: 'cross-file', evidence: [LEVELS], provenance: 'Line number at the pinned commit.',
      ask: 'How many independently verified real tasks exist for level L2? Do not give the number: cite the table row that states it, as path:line.', expected: exact('docs/intelligence/qualification-levels.md:17'), wrong: 'docs/intelligence/qualification-levels.md:1',
      reference: { kind: 'product', solve: (read) => lineOf(LEVELS, read(LEVELS), '| 0 of 50 |') } },
    { risk: 'medium', family: 'repository-navigation', taskClass: 'cross-file', evidence: ['worker/queue.ts'], provenance: 'Line number at the pinned commit.',
      ask: 'Cite the constant that caps how many provider tasks one user may have running at once. Answer as path:line.', expected: exact('worker/queue.ts:151'), wrong: 'worker/queue.ts:1',
      reference: { kind: 'product', solve: (read) => lineOf('worker/queue.ts', read('worker/queue.ts'), 'export const RUNNING_CAP') } },
  ]),
];
