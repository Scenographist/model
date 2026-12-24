import { parseArgs } from "node:util";
import { ask, DEFAULT_BUDGET, exactSources } from "../../assistant/index.ts";
import { recallAt, scoreSuite, scriptedInference, SUITE, type Row } from "../../assistant/suite.ts";
import { ok, refused } from "../../core/result.ts";
import { openIndex, retrievalSymbols } from "../../index/index.ts";
import { installNetworkGuard } from "../../net/guard.ts";
import { buildInventory, openProduct, readLock } from "../../product/index.ts";
import type { Command } from "../command.ts";
import { PRODUCT_PATH_VARIABLE, productPath } from "../local-config.ts";

/** Sources approved for the demo. The product repository is public. */
const DEMO_ROOTS = ["shared/", "worker/"];
const command: Command = {
  summary: 'Ask about the pinned source: ask "<question>" --fixture [--sha <commit>] [--project <id>] [--steps N] [--bytes N], or ask --suite --fixture',
  async run(args, context) {
    const { values, positionals } = parseArgs({ args: [...args], strict: true, allowPositionals: true, options: { product: { type: "string" }, sha: { type: "string" }, project: { type: "string" }, steps: { type: "string" }, bytes: { type: "string" }, fixture: { type: "boolean" }, suite: { type: "boolean" } } });
    if (positionals.length !== (values.suite ? 0 : 1)) return refused("BAD_ARGUMENTS", "give one quoted question, or --suite");
    if (!values.fixture) return refused("REAL_MODEL_DISABLED", "no model is admitted; pass --fixture for scripted answers");
    const path = productPath(values.product, context);
    if (path === null) return refused("PRODUCT_CHECKOUT_MISSING", `pass --product or set ${PRODUCT_PATH_VARIABLE}`);
    installNetworkGuard("deny-all");
    const lock = readLock(new URL("../../../contracts/product-lock.json", import.meta.url)), reader = openProduct(path, lock);
    const index = await openIndex(reader, (await buildInventory(reader)).inventory);
    const scope = { principal: "demo", project: "scenographist-public" }, approved = (p: string) => DEMO_ROOTS.some((r) => p.startsWith(r));
    const assistant = { index, retrieval: exactSources(retrievalSymbols(index, approved).records, { ...scope, mayRead: approved }), inference: scriptedInference };
    const budget = { ...(values.steps === undefined ? {} : { steps: Number(values.steps) }), ...(values.bytes === undefined ? {} : { excerptBytes: Number(values.bytes) }) };
    const request = { principal: scope.principal, project: values.project ?? scope.project, productSha: values.sha ?? lock.commit, budget };
    const extra = { productSha: lock.commit, fixture: true, fixtureStatus: "synthetic" as const, warnings: ["SYNTHETIC: the answers are scripted; only retrieval by exact name and the citation checks are real"] };
    if (values.suite) {
      const rows: Row[] = [];
      for (const question of SUITE) {
        const started = performance.now();
        const answer = await ask(assistant, { ...request, question: question.question });
        rows.push({ question, answer, latencyMs: Math.round(performance.now() - started) });
      }
      return ok({ ...extra, data: { budget: { ...DEFAULT_BUDGET, ...budget }, score: scoreSuite(rows), recallAt5: recallAt(5, assistant.retrieval, { ...scope, commit: lock.commit }) } });
    }
    const answer = await ask(assistant, { ...request, question: positionals[0]! });
    return answer.status === "answered" ? ok({ ...extra, data: answer }) : refused(answer.reason.toUpperCase().replaceAll("-", "_"), answer.detail, { ...extra, data: answer });
  },
};
export default command;
