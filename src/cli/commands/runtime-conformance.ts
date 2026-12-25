// Drives the gateway with the product's own runner and scorer, taken from the
// pinned commit, and compares the endpoint rules of the two repositories.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { ManualClock } from '../../core/clock.ts';
import { digestJson } from '../../core/digest.ts';
import { ok, refused } from '../../core/result.ts';
import { installNetworkGuard } from '../../net/guard.ts';
import { materialize } from '../../product/materialize.ts';
import { PRODUCT_SHA } from '../../product/pin.ts';
import { parseEndpoint } from '../../runtime/endpoint.ts';
import { Gateway } from '../../runtime/gateway.ts';
import { productAdapter, type ProductAdapter, type ProductModel } from '../../runtime/product-adapter.ts';
import { fixtureBackend, fixtureGrant, fixtureProfile } from '../../testing/fixture-backend.ts';
import type { Command } from '../command.ts';
import { productPath } from '../local-config.ts';

const DIR = 'scripts/intelligence';
const EVAL = `${DIR}/fixtures/sealed-eval`;
const FILES = [`${DIR}/local-runtime.mjs`, `${DIR}/sealed-eval.mjs`, `${DIR}/fixtures/local-runtime/registry.json`, `${EVAL}/suite.json`, `${EVAL}/plan.json`, `${EVAL}/oracle.json`];

interface Plan { model: { id: string; digest: string }; runtime: { name: string; version: string }; seed: number; budgets: { maxOutputTokens: number; maxWallMs: number } }
interface Suite { tasks: { id: string; prompt: string }[] }
interface Oracle { answers: Record<string, string | string[]> }
interface Runner {
  runPlan(o: { adapter: ProductAdapter; registry: unknown; plan: unknown; suite: unknown; producedBy: string; clock: ManualClock }): Promise<unknown>;
  endpointProblem(endpoint: string): string | null;
}
interface Scorer { score(o: { suite: unknown; oracle: unknown; plan: unknown; run: unknown; scorer: string }): { passed: number; total: number } }

const ENDPOINTS = ['inproc:fixture', 'unix:/run/llm.sock', 'http://127.0.0.1:8080', 'http://[::1]:8080', 'http://localhost:8080', 'http://10.0.0.5:80', 'https://127.0.0.1:443', 'http://127.0.0.1', 'unix:relative', 'http://127.1:80'];

const conformance: Command = {
  summary: 'Run the gateway under the pinned product runner: runtime-conformance --offline [--product <path>]',
  async run(args, context) {
    const { values } = parseArgs({ args: [...args], strict: true, allowPositionals: false, options: { offline: { type: 'boolean' }, product: { type: 'string' } } });
    if (!values.offline) return refused('OFFLINE_REQUIRED', 'only offline operation is supported; pass --offline');
    const path = productPath(values.product, context);
    if (path === null) return refused('PRODUCT_CHECKOUT_MISSING', 'no product repository is configured; pass --product');
    installNetworkGuard('deny-all');

    const product = materialize(path, PRODUCT_SHA, FILES);
    try {
      const load = async <T>(file: string): Promise<T> => (await import(pathToFileURL(join(product.dir, file)).href)) as T;
      const json = <T>(file: string): T => JSON.parse(readFileSync(join(product.dir, file), 'utf8')) as T;
      const runner = await load<Runner>(`${DIR}/local-runtime.mjs`);
      const scorer = await load<Scorer>(`${DIR}/sealed-eval.mjs`);
      const registry = json<{ models: ProductModel[] }>(`${DIR}/fixtures/local-runtime/registry.json`);
      const suite = json<Suite>(`${EVAL}/suite.json`);
      const plan = json<Plan>(`${EVAL}/plan.json`);
      const oracle = json<Oracle>(`${EVAL}/oracle.json`);

      const clock = new ManualClock();
      const base = fixtureProfile();
      const profile = fixtureProfile({
        runtime: { ...base.runtime, ...plan.runtime },
        identity: { ...base.identity, modelId: plan.model.id, modelDigest: plan.model.digest, contextTokens: 1024 },
        limits: { ...base.limits, maxOutputTokens: plan.budgets.maxOutputTokens, maxWallMs: plan.budgets.maxWallMs },
        sampling: { ...base.sampling, seed: plan.seed },
      });
      const answers = new Map(suite.tasks.map((t) => {
        const expected = oracle.answers[t.id] ?? '';
        return [t.prompt, Array.isArray(expected) ? expected.join('\n') : expected];
      }));
      const backend = fixtureBackend(profile, { clock, respond: ({ prompt }) => [{ work: 5 }, { text: answers.get(prompt) ?? '' }] });
      const gateway = new Gateway({ profile, backend, grant: fixtureGrant(digestJson(profile), clock.now()), epoch: () => 1, deviceBytes: 8192, clock });

      const run = await runner.runPlan({ adapter: productAdapter(gateway), registry, plan, suite, producedBy: 'model-conformance', clock });
      const { passed, total } = scorer.score({ suite, oracle, plan, run, scorer: 'conformance-scorer' });
      const endpoints = ENDPOINTS.map((endpoint) => {
        let here = true;
        try { parseEndpoint(endpoint); } catch { here = false; }
        return { endpoint, product: runner.endpointProblem(endpoint) === null, here };
      });
      // This side may be stricter. It must never accept what the product refuses.
      const looser = endpoints.filter((e) => e.here && !e.product);
      if (passed !== total || gateway.state !== 'closed' || looser.length) {
        return refused('PRODUCT_CONTRACT_MISMATCH', 'the gateway does not satisfy the pinned product runner', { productSha: PRODUCT_SHA, data: { passed, total, state: gateway.state, looser } });
      }
      return ok({
        productSha: PRODUCT_SHA, fixture: true, fixtureStatus: 'synthetic',
        warnings: ['SYNTHETIC: scripted answers were taken from the fixture oracle, so the score shows that the contracts fit and nothing about a model'],
        data: { passed, total, history: gateway.history.map((h) => h.state), endpoints, inputDigests: product.digests },
      });
    } finally {
      product.dispose();
    }
  },
};

export default conformance;
