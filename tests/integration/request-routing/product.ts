// The product's own entry for written requests, run from Git objects of one commit. Its two readers, its plan and its
// rules are its own code. The list of what can be made here is made up, and the environment refuses every use.
import { z } from 'zod';
import { git } from '../../../src/product/git.ts';
import { GitObjectReader, productModules } from '../../../src/product/index.ts';
import type { Case, Op, World } from './observe.ts';

export const ROUTER = 'worker/services/requestRouter.ts', PLAN = 'shared/generation-plan.ts', SCENE = 'shared/scene.ts', INVENTORY = 'worker/services/capabilities.ts';
export const FILES = [ROUTER, 'worker/services/requestRouting.ts', 'worker/services/requestGrammar.ts', PLAN, SCENE, 'shared/spatial-meaning.ts'] as const;
export interface PlanStep { readonly id: string; readonly family: string; readonly dependsOn: readonly string[]; readonly slots: readonly { readonly name: string; readonly value: string | number | null; readonly source: 'supplied' | 'suggested' | 'assumed' | 'unresolved' }[]; readonly seed: number; readonly inputs: readonly unknown[] }
export interface Plan { readonly contract: string; readonly requestDigest: string; readonly scene: { readonly id: string; readonly revision: number } | null; readonly style: unknown; readonly masterSeed: number; readonly steps: readonly PlanStep[] }
interface Ready { readonly step: string; readonly available: boolean; readonly capability: string | null; readonly reason: string; readonly missing: readonly string[]; readonly quotable: boolean }
export type ProductResult = { readonly contract: string } & (
  | { readonly kind: 'answer'; readonly answer: Record<string, unknown> & { code: string } }
  | { readonly kind: 'edit'; readonly sceneId: string; readonly baseRevision: number; readonly call: { readonly tool: string; readonly input: { readonly id: string } & Omit<Op, 'type' | 'id'> } }
  | { readonly kind: 'unavailable'; readonly outputs: readonly string[]; readonly steps: readonly Ready[] }
  | { readonly kind: 'clarification' | 'layout-plan' | 'generation-plan'; readonly questions: readonly { readonly code: string; readonly choices: readonly string[] }[]; readonly outputs: readonly string[]; readonly excluded: readonly string[]; readonly plan: Plan | null; readonly steps: readonly Ready[] }
);
export interface ProductAnswer { readonly id: string; readonly result: ProductResult; readonly planDigest: string | null; readonly ms: readonly number[] }
/** Everything that a request must not reach. All of it has to stay at 0. */
export interface Touched { provider: number; environment: number }
export interface Product {
  readonly commit: string; readonly blobs: Readonly<Record<string, string>>; readonly touched: Touched;
  ask(c: Case, world: World | null, times: number): Promise<ProductAnswer>;
  /** Null if the product's own rule for a plan takes it. */ planProblem(plan: unknown): string | null;
  planDigest(plan: unknown): Promise<string>;
  /** Applies the edit to a copy with the product's own rules, and takes it back. Null if both work. */ tried(world: World, ops: readonly Op[], back: readonly Op[]): string | null;
}

const xyz = (v: readonly number[]) => ({ x: v[0]!, y: v[1]!, z: v[2]! });
/** The scene as the product stores it. A position is the middle of a body on both sides. */
export const sceneOf = (w: World) => ({
  id: w.id, projectId: 'routing-check', title: w.id, discipline: w.discipline, bounds: { width: w.bounds[0], depth: w.bounds[1], height: w.bounds[2] }, revision: w.revision, settings: {},
  objects: w.objects.map((o) => ({ id: o.id, parentId: null, name: o.name, group: 'set', role: '', kind: 'box', params: {}, position: xyz(o.at), size: { width: o.size[0], depth: o.size[1], height: o.size[2] }, rotation: { x: 0, y: o.yaw, z: 0 }, status: 'blockout', asset: null, material: null, notes: null, visible: true, locked: o.locked, provenance: 'exact' })),
});

/** What this place can make, in the form of the product's inventory. No setting, price or provider is read. */
const IDS = ['generation.prompt.meshy', 'generation.world.worldlabs', 'render.still', 'render.sequence', 'generation.audio'];
const inventory = `const IDS = ${JSON.stringify(IDS)};
export async function capabilityInventory(env) { return { capabilities: IDS.map((id) => ({ id, state: globalThis.__routingCan === 'all' ? 'available' : 'unavailable', reason: globalThis.__routingCan === 'all' ? 'ok' : 'not_offered', message: id })) }; }
export const publicInventory = (inv) => inv;`;

/** Which of the files are missing at this commit. Not empty means blocked: there is nothing to compare with. */
export function missingAt(repo: string, commit: string): string[] { const r = new GitObjectReader(repo, commit); return FILES.filter((f) => !r.has(f)); }

export async function openProduct(repo: string, commit: string): Promise<Product> {
  const reader = new GitObjectReader(repo, commit), touched: Touched = { provider: 0, environment: 0 };
  const local = new Proxy(reader, { get: (t, k) => { if (k === 'text') return (path: string) => (path === INVENTORY ? inventory : t.text(path)); const v = Reflect.get(t, k, t) as unknown; return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v; } });
  // Only zod may load. A module of the router that wants a provider, a price or a network would stop the check.
  const modules = productModules(local, ['zod']);
  const router = await modules.load<{ routeWrittenRequest(env: unknown, input: object, scene: unknown): Promise<ProductResult> }>(ROUTER);
  const plans = await modules.load<{ planSchema: z.ZodType; planDigest(p: unknown): Promise<string> }>(PLAN);
  const scenes = await modules.load<{ sceneSchema: z.ZodType; applyOps(s: unknown, ops: unknown[]): { objects: unknown[] } }>(SCENE);
  const env = new Proxy({}, { get: (_, k) => { touched.environment++; throw new Error(`the router used env.${String(k)}`); } });
  const quiet = async <T>(act: () => Promise<T>): Promise<T> => { const real = globalThis.fetch; globalThis.fetch = () => { touched.provider++; throw new Error('the router used the network'); }; try { return await act(); } finally { globalThis.fetch = real; } };
  return {
    commit, touched, blobs: Object.fromEntries(FILES.map((f) => [f, git(repo, ['rev-parse', `${commit}:${f}`]).stdout.toString().trim()])),
    async ask(c, world, times) {
      const scene = world && sceneOf(world), input = { text: c.text, selection: c.selection, seed: 41 }, ms: number[] = [];
      let said = '';
      (globalThis as { __routingCan?: string }).__routingCan = c.capabilities;
      for (let i = 0; i < times; i++) {
        const before = performance.now(), result = JSON.stringify(await quiet(() => router.routeWrittenRequest(env, input, scene)));
        ms.push(performance.now() - before);
        if (said && said !== result) throw new Error(`${c.id} was read in two ways`);
        said = result;
      }
      const result = JSON.parse(said) as ProductResult, plan = 'plan' in result ? result.plan : null;
      return { id: c.id, result, planDigest: plan && (await plans.planDigest(plan)), ms: ms.map((v) => Math.round(v * 1e4) / 1e4) };
    },
    planProblem: (plan) => { const r = plans.planSchema.safeParse(plan); return r.success ? null : r.error.issues.map((i) => i.message).join('; '); },
    planDigest: (plan) => plans.planDigest(plan),
    tried(world, ops, back) {
      const scene = scenes.sceneSchema.parse(sceneOf(world));
      try { return JSON.stringify(scenes.applyOps(scenes.applyOps(scene, [...ops]), [...back]).objects) === JSON.stringify((scene as { objects: unknown[] }).objects) ? null : 'taking it back leaves something else'; } catch (e) { return (e as Error).message; }
    },
  };
}
