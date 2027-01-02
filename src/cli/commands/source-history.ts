import { parseArgs } from "node:util";
import { ok, refused } from "../../core/result.ts";
import { sourceHistory } from "../../index/history.ts";
import { openProduct, readLock } from "../../product/index.ts";
import type { Command } from "../command.ts";
import { PRODUCT_PATH_VARIABLE, productPath } from "../local-config.ts";

const command: Command = {
  summary: "Trace a file at the Product pin: source-history <file> [--depth N] [--product <path>]",
  async run(args, context) {
    const { values, positionals } = parseArgs({ args: [...args], strict: true, allowPositionals: true, options: { product: { type: "string" }, depth: { type: "string" } } });
    const [path] = positionals;
    if (!path || positionals.length !== 1) return refused("BAD_ARGUMENTS", "give one repository-relative file path");
    const repo = productPath(values.product, context);
    if (repo === null) return refused("PRODUCT_CHECKOUT_MISSING", `pass --product or set ${PRODUCT_PATH_VARIABLE}`);
    const reader = openProduct(repo, readLock(new URL("../../../contracts/product-lock.json", import.meta.url)));
    const data = sourceHistory(reader, { epoch: () => 1, mayRead: () => true }, {
      commit: reader.commit, path, ...(values.depth === undefined ? {} : { depth: Number(values.depth) }),
    });
    return ok({ productSha: reader.commit, data, warnings: ["literal path history follows first parents; changes of path are separate"] });
  },
};
export default command;
