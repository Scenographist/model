// Compare the v1 service files at explicit local Git revisions (#214).
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { sha256 } from '../src/core/digest.ts';
import { installNetworkGuard } from '../src/net/guard.ts';
import { GitObjectReader, runGit } from '../src/product/git-objects.ts';
import { openProduct, parseLock } from '../src/product/lock.ts';
import { PRODUCT_SHA } from '../src/product/pin.ts';

const PAIRS = [
  ['contracts/model-service/contract.v1.json', 'docs/contracts/model-service.v1.json'],
  ['contracts/model-service/cases.v1.json', 'docs/contracts/model-service-cases.v1.json'],
] as const;
const TRANSPORT = ['worker/services/modelService.ts', 'worker/services/modelContract.ts'] as const;

const file = (reader: GitObjectReader, path: string) => {
  const contents = reader.read(path);
  return { path, blob: reader.entry(path)!.blob, sha256: sha256(contents) };
};
const optionalFile = (reader: GitObjectReader, path: string) => reader.has(path) ? file(reader, path) : null;

export function compareServiceFiles(model: GitObjectReader, product: GitObjectReader, supported: string) {
  const pairs = PAIRS.map(([modelPath, productPath]) => {
    const ours = file(model, modelPath), theirs = optionalFile(product, productPath);
    return {
      model: ours, product: theirs, productPath,
      status: theirs === null ? 'missing' : ours.sha256 === theirs.sha256 ? 'matching' : 'drift',
    };
  });
  const transport = TRANSPORT.map((path) => ({ path, file: optionalFile(product, path) }));
  const noSurface = pairs.every((pair) => pair.product === null) && transport.every((entry) => entry.file === null);
  const missing = pairs.some((pair) => pair.product === null) || transport.some((entry) => entry.file === null);
  const status = noSurface && product.commit === supported ? 'unsupported-legacy'
    : missing ? 'missing' : pairs.some((pair) => pair.status === 'drift') ? 'drift' : 'matching';
  return { commit: product.commit, tree: product.tree, status, pairs, transport, packageLock: optionalFile(product, 'package-lock.json') };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  installNetworkGuard('deny-all');
  const { values } = parseArgs({ options: {
    clone: { type: 'string' },
    candidate: { type: 'string', multiple: true },
  } });
  if (!values.clone || !values.candidate?.length) throw new Error('use --clone <local bare product repo> --candidate <full SHA> [--candidate <full SHA>]');
  const root = fileURLToPath(new URL('../', import.meta.url));
  const model = new GitObjectReader(root, runGit(root, ['rev-parse', 'HEAD']).toString().trim());
  const lock = parseLock(JSON.parse(model.text('contracts/product-lock.json')));
  if (lock.commit !== PRODUCT_SHA) throw new Error('the supported product lock and runtime pin disagree');
  const pinned = compareServiceFiles(model, openProduct(values.clone, lock), lock.commit);
  const candidates = values.candidate.map((commit) => compareServiceFiles(model, new GitObjectReader(values.clone!, commit), lock.commit));
  const report = { schema: 'sceno.model.service-file-parity/v1', model: { commit: model.commit, tree: model.tree }, pinned, candidates };
  console.log(JSON.stringify(report, null, 2));
  if (!['matching', 'unsupported-legacy'].includes(pinned.status) || candidates.some((candidate) => candidate.status !== 'matching')) process.exitCode = 1;
}
