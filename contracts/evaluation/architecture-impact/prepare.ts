/** Read the reviewed example sources from Git objects and prepare the Python fixture. */
import { GitObjectReader } from '../../../src/product/index.ts';
import { PRODUCT_SHA } from '../../../src/product/pin.ts';

const [modelRepo, productRepo, modelSha, productSha] = process.argv.slice(2);
if (!modelRepo || !productRepo || !modelSha || !productSha) throw new Error('pass model repository, product repository and both full commit IDs');
const reader = { model: new GitObjectReader(modelRepo, modelSha), product: new GitObjectReader(productRepo, productSha) };
type Repo = keyof typeof reader;
interface Anchor { readonly repo: Repo; readonly path: string; readonly match: string }
const model = (path: string, match: string): Anchor => ({ repo: 'model', path, match });
const product = (path: string, match: string): Anchor => ({ repo: 'product', path, match });

function read({ repo, path, match }: Anchor) {
  const { commit } = reader[repo], file = reader[repo].entry(path);
  if (!file) return null;
  const lines = reader[repo].text(path).split(/\r?\n/), found = lines.flatMap((line, at) => line.includes(match) ? [at] : []);
  if (found.length !== 1) return null;
  const at = found[0]!;
  return { locator: { repo, commit, blob: file.blob, path, start: at + 1, end: at + 1 }, quote: lines[at]! };
}

type Relation = readonly [id: string, start: string, end: string, kind: string, proof?: 'bound' | 'inferred'];
function example(requirement: string, expected: readonly string[], anchors: Record<string, Anchor>, relations: readonly Relation[]) {
  const nodes = Object.entries(anchors).flatMap(([id, anchor]) => { const source = read(anchor); return source ? [{ id, source }] : []; });
  const present = new Map(nodes.map(({ id, source }) => [id, source]));
  const edges = relations.flatMap(([id, start, end, kind, proof = 'bound']) => {
    const witness = present.get(start);
    return witness && present.has(end) ? [{ id, start, end, kind, proof, witness }] : [];
  });
  return { requirement, expected, nodes, edges };
}

const wire = 'contracts/model-service/contract.v1.json', mirror = 'docs/contracts/model-service.v1.json';
const modelBlob = reader.model.entry(wire)?.blob, productBlob = reader.product.entry(mirror)?.blob;
const sameContract = modelBlob !== undefined && modelBlob === productBlob;
const suites = {
  'contract-category': example('Change a signed model-service task category', ['requirement-contract', 'validator-contract', 'contract-mirror', 'product-reader', 'worker-client', 'product-runtime-test', 'model-contract-test', 'model-test-workflow'], {
    requirement: model('docs/model-service.md', 'holds three closed schemas'),
    wire: model(wire, '"scene.command"'), validator: model('src/service/contract.ts', 'readRequest(text:'),
    mirror: product(mirror, '"scene.command"'),
    productReader: product('worker/services/modelContract.ts', 'export async function readModelRequest('),
    workerClient: product('worker/services/modelService.ts', 'if (await readModelRequest(request))'),
    productTest: product('worker/test/model-service.test.ts', 'the contract shared with the model repository'),
    modelTest: model('tests/service/contract.test.ts', 'the contract and its cases are the ones both repositories pinned'),
    workflow: model('.github/workflows/check.yml', '- run: npm test'),
  }, [
    ['requirement-contract', 'requirement', 'wire', 'requirement'],
    ['contract-validator', 'wire', 'validator', 'contract'],
    ['validator-contract', 'validator', 'wire', 'contract'],
    ['contract-mirror', 'wire', 'mirror', 'contract', sameContract ? 'bound' : 'inferred'],
    ['product-reader', 'mirror', 'productReader', 'contract'],
    ['worker-client', 'productReader', 'workerClient', 'consumer'],
    ['product-runtime-test', 'workerClient', 'productTest', 'test'],
    ['model-contract-test', 'validator', 'modelTest', 'test'],
    ['model-test-workflow', 'modelTest', 'workflow', 'workflow'],
  ]),
  'scene-coordinate': example('Change the world position used by a partition edit', ['requirement-coordinate', 'scene-consumer', 'product-coordinate', 'projection-reader'], {
    requirement: model('docs/experience-graph.md', '**Units, frame, author, grant**'),
    coordinates: model('src/scene/graph/types.ts', 'positions are world box centres'),
    service: model('src/service/scene-tools.ts', 'export function readScene('),
    productScene: product('shared/scene.ts', 'all transforms remain in scene/world coordinates'),
    projection: model('ml/src/scenographist_ml/dimensions/projection/frames.py', 'One step for each frame'),
  }, [
    ['requirement-coordinate', 'requirement', 'coordinates', 'requirement'],
    ['scene-consumer', 'coordinates', 'service', 'consumer', 'inferred'],
    ['product-coordinate', 'coordinates', 'productScene', 'contract', 'inferred'],
    ['projection-reader', 'coordinates', 'projection', 'consumer', 'inferred'],
  ]),
  'renderer-resolution': example('Change the accepted raster width or height', ['requirement-render', 'dimension-test', 'product-renderer'], {
    requirement: model('tests/production/render/dimensions.test.ts', 'Each side of an image is checked by itself'),
    dimensions: model('src/production/render/manifest.ts', 'export const MAX_PIXELS'),
    renderTest: model('tests/production/render/dimensions.test.ts', "import { MAX_PIXELS }"),
    productView: product('tests/e2e/renderer-info.ts', 'Scene viewport'),
  }, [
    ['requirement-render', 'requirement', 'dimensions', 'requirement'],
    ['dimension-test', 'dimensions', 'renderTest', 'test'],
    ['product-renderer', 'dimensions', 'productView', 'consumer', 'inferred'],
  ]),
  'cue-clock': example('Change rehearsal tick conversion without moving an arrival cue', ['requirement-clock', 'cue-regression', 'product-clock'], {
    requirement: model('src/production/rehearsal/clock.ts', 'One v2 tick is 14,700 v1 ticks'),
    clock: model('src/production/rehearsal/clock.ts', 'export const V2_TICKS_PER_SECOND'),
    cueTest: model('tests/production/rehearsal/cues.test.ts', 'import { MAX_V2_TICK, replay'),
    productArrival: product('worker/test/native-frozen-take.test.ts', "cueId: 'arrival', tick: 8_008"),
  }, [
    ['requirement-clock', 'requirement', 'clock', 'requirement'],
    ['cue-regression', 'clock', 'cueTest', 'test'],
    ['product-clock', 'clock', 'productArrival', 'consumer', 'inferred'],
  ]),
};
console.log(JSON.stringify({ schema: 'sceno.model.architecture-impact-source-fixture/v1', revisions: { model: modelSha, product: productSha }, productEvidence: productSha === PRODUCT_SHA ? 'supported pin' : 'candidate revision', contractMirror: sameContract, suites }));
