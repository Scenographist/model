// Reads the forest scenes and the public plans of #295 with the product's own code, at any commit of a clone.
//   (cd ml && uv run --locked python -m scenographist_ml.evaluation.request_plan --plans) > plans.json
//   node bin/run.mjs scripts/plan-parity.ts <clone> <commit> plans.json > product.json
//   (cd ml && uv run --locked python -m scenographist_ml.evaluation.request_plan --reader ../product.json)
// The code comes from Git objects, so nothing that lies in the checkout runs.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { canonical, GitObjectReader, productModules, SCENE_PACKAGES, sha256 } from '../src/product/index.ts';
import { loadSceneContract } from '../src/scene/contract/index.ts';

const folder = new URL('../contracts/evaluation/request-planner/', import.meta.url);
interface Listed { readonly name: string; readonly file: string; readonly sha256: string; readonly revision: number; readonly expected: { readonly goal: string; readonly clue: string; readonly hiddenBy: string } }
export const listed = (JSON.parse(readFileSync(new URL('scenes.v1.json', folder), 'utf8')) as { scenes: Listed[] }).scenes;
export function frozen(scene: Listed): { projectId: string; sceneId: string; live: unknown } {
  const bytes = readFileSync(new URL(scene.file, folder)), records = JSON.parse(bytes.toString('utf8'));
  if (sha256(bytes) !== scene.sha256 || canonical(records) !== bytes.toString('utf8')) throw new Error(`${scene.name} is not the frozen scene`);
  return records;
}

const PLAN = 'shared/generation-plan.ts';
interface PlanModule { planSchema: { parse(v: unknown): never }; stepSeed(master: number, id: string): Promise<number>; quotable(plan: never, id: string): boolean; planDigest(plan: never): Promise<string> }
type Plans = Record<string, { plan: { masterSeed: number; steps: { id: string; seed: number }[] } }>;

export async function productReader(product: GitObjectReader, plans: Plans) {
  const contract = await loadSceneContract(product), scenes: Record<string, unknown> = {};
  for (const s of listed) {
    const read = contract.readScene(frozen(s).live);
    if (!read.ok) throw new Error(`${s.name}: ${read.refusal.message}`);
    scenes[s.name] = { sha256: s.sha256, revision: read.value.revision, objects: read.value.objects.map((o) => o.id).sort() };
  }
  let checked: Record<string, unknown> | null = null;
  if (product.has(PLAN)) {
    const code = await productModules(product, SCENE_PACKAGES).load<PlanModule>(PLAN);
    checked = {};
    for (const [id, { plan }] of Object.entries(plans)) {
      const parsed = code.planSchema.parse(plan);
      for (const s of plan.steps) if (await code.stepSeed(plan.masterSeed, s.id) !== s.seed) throw new Error(`${id}: ${s.id} has another seed`);
      checked[id] = { sha256: await code.planDigest(parsed), quotable: plan.steps.filter((s) => code.quotable(parsed, s.id)).map((s) => s.id) };
    }
  }
  return { schema: 'sceno.model.request-plan-reader/v1', reader: `Scenographist/scenographist@${product.commit}`, scenes, plans: checked };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [clone, commit, plans] = process.argv.slice(2);
  if (!clone || !commit || !plans) throw new Error('give a clone, a commit and the plans');
  console.log(JSON.stringify(await productReader(new GitObjectReader(clone, commit), JSON.parse(readFileSync(plans, 'utf8')) as Plans), null, 1));
}
