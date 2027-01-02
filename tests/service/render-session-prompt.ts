/** Offline JSONL bridge for the rendered session-context benchmark. */
import { createInterface } from 'node:readline';
import { sha256 } from '../../src/core/digest.ts';
import { casesText, readRequest, type ContextItem } from '../../src/service/contract.ts';
import { callTool, readScene } from '../../src/service/scene-tools.ts';
import { buildPrompt } from '../../src/service/service.ts';

type Documents = readonly Pick<ContextItem, 'ref' | 'kind' | 'mediaType' | 'text'>[];
const base = readRequest((JSON.parse(casesText()) as { request: { text: string } }).request.text);
const sceneItem = base.context.find((item) => item.kind === 'scene');
if (!base.scene || !sceneItem) throw new Error('The service fixture needs a frozen scene');
const { scene } = base;

for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  const { documents, revision } = JSON.parse(line) as { documents: Documents; revision: number };
  const sceneText = JSON.stringify({ ...JSON.parse(sceneItem.text) as object, revision });
  const sceneDigest = sha256(sceneText);
  const context = [
    ...base.context.map((item) => item === sceneItem ? { ...item, text: sceneText, sha256: sceneDigest } : item),
    ...documents.map(({ ref, kind, mediaType, text }) => ({ ref, kind, mediaType, text, sha256: sha256(text) })),
  ];
  const tool = 'scene.summary';
  const request = readRequest(JSON.stringify({
    ...base, context, scene: { ...scene, baseRevision: revision, snapshotSha256: sceneDigest },
    budget: { ...base.budget, maxInputTokens: 8192 }, tools: [tool],
  }));
  const result = callTool(readScene(sceneText), tool, {});
  process.stdout.write(JSON.stringify(buildPrompt(request, [{ tool, input: '{}', result }])) + '\n');
}
