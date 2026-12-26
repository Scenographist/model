/** The assistant on the real retrieval engine (#10) and gateway (#11). Blocked until both are in this checkout. */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { ask, type InferencePort, type RetrievalPort } from "../../src/assistant/index.ts";
import { recallAt, scoreSuite, scriptedResponder, SUITE, type Row } from "../../src/assistant/suite.ts";
import { ManualClock } from "../../src/core/clock.ts";
import { digestJson } from "../../src/core/digest.ts";
import { openIndex, retrievalSymbols } from "../../src/index/index.ts";
import { buildInventory } from "../../src/product/index.ts";
import { lock, needsProduct, product } from "../product/support.ts";

const at = (path: string) => new URL(`../../src/${path}`, import.meta.url);
const absent = ["retrieval/engine.ts", "retrieval/corpus.ts", "runtime/gateway.ts", "testing/fixture-backend.ts"].filter((p) => !existsSync(at(p)));
const ready = absent.length ? { skip: `blocked: not in this checkout: ${absent.join(", ")}` } : needsProduct;
const load = async <T>(path: string) => (await import(at(path).href)) as T;

interface Profile { identity: Record<string, unknown>; limits: Record<string, number> }
interface Gateway extends InferencePort { load(): Promise<unknown>; unload(): Promise<void>; readonly state: string }

test("the public suite through the authorised engine and the bounded gateway", ready, async (t) => {
  const { RetrievalEngine } = await load<{ RetrievalEngine: new (options: unknown) => RetrievalPort }>("retrieval/engine.ts");
  const { symbolChunks } = await load<{ symbolChunks(records: unknown, scope: unknown): unknown[] }>("retrieval/corpus.ts");
  const { Gateway } = await load<{ Gateway: new (options: unknown) => Gateway }>("runtime/gateway.ts");
  const { fixtureBackend, fixtureGrant, fixtureProfile } = await load<{ fixtureBackend(p: Profile, o: unknown): unknown; fixtureGrant(digest: string, now: number): unknown; fixtureProfile(o?: unknown): Profile }>("testing/fixture-backend.ts");

  const index = await openIndex(product(), (await buildInventory(product())).inventory);
  // Test files repeat the words of what they test and push it down.
  const approved = (p: string) => /^(shared|worker)\//.test(p) && !/^worker\/test\/|\.test\.tsx?$/.test(p), scope = { principal: "reader", project: "scenographist-public" };
  const chunks = symbolChunks(retrievalSymbols(index, approved).records, { project: scope.project, license: null, classification: ["public"], context: true });
  const state = { epoch: 1, granted: true };
  const retrieval = new RetrievalEngine({
    chunks, arms: ["exact", "code"], now: () => 0, policy: { decide: (r: { principal: string }) => ({ allow: r.principal === scope.principal, reason: "test" }) },
    admission: { epoch: () => state.epoch, check: () => ({ granted: state.granted, epoch: state.epoch, reason: "test" }) },
  });
  const base = fixtureProfile(), clock = new ManualClock();
  const gatewayWith = (contextTokens: number) => {
    const profile = { ...base, identity: { ...base.identity, contextTokens }, limits: { ...base.limits, maxOutputTokens: 1024, maxWallMs: 60_000, maxResponseBytes: 65_536 } };
    return new Gateway({ profile, backend: fixtureBackend(profile, { clock, respond: (r: { prompt: string }) => scriptedResponder(r.prompt) }), grant: fixtureGrant(digestJson(profile), clock.now()), epoch: () => 1, deviceBytes: 8192, clock });
  };
  const inference = gatewayWith(65_536);
  await inference.load();
  // The engine checks every chunk again for each query, so the default 24 steps would take most of a test's minute.
  const request = { ...scope, productSha: lock.commit, budget: { steps: 8 } };
  const rows: Row[] = [];
  for (const question of SUITE) {
    const started = performance.now();
    rows.push({ question, answer: await ask({ index, retrieval, inference }, { ...request, question: question.question }), latencyMs: Math.round(performance.now() - started) });
  }
  const score = scoreSuite(rows), recall = recallAt(5, retrieval, { ...scope, commit: lock.commit });
  t.diagnostic(JSON.stringify({ score, recall, chunks: chunks.length }));
  assert.deepEqual([score.answeredButShouldRefuse, score.refusedButShouldAnswer, score.wrongReason], [[], [], []]);
  assert.equal(score.citationPrecision.right, score.citationPrecision.of);

  const q = SUITE[0]!.question;
  const small = gatewayWith(1_100);
  await small.load();
  const over = await ask({ index, retrieval, inference: small }, { ...request, question: q });
  assert.ok(over.status === "refused" && over.reason === "budget-exhausted" && over.detail === "CONTEXT_EXCEEDED", JSON.stringify(over).slice(0, 300));
  await small.unload();
  state.epoch = 2; state.granted = false;
  const withdrawn = await ask({ index, retrieval, inference }, { ...request, question: q });
  assert.ok(withdrawn.status === "refused" && withdrawn.reason === "no-authorised-source");
  await inference.unload();
  assert.equal(inference.state, "closed");
});
