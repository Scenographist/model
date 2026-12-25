import { parseArgs } from "node:util";
import { ok, refused } from "../../core/result.ts";
import { buildInventory, compareInventories, GitObjectReader, openProduct, proposeLock, Refusal, readLock, runGit, summarize } from "../../product/index.ts";
import type { Command } from "../command.ts";
import { PRODUCT_PATH_VARIABLE, productPath } from "../local-config.ts";

const LOCK = new URL("../../../contracts/product-lock.json", import.meta.url);

const product: Command = {
  summary: "Read the locked product revision: product <status|inventory|drift --to SHA> [--product <path>] [--file <path>]",
  async run(args, context) {
    const { values, positionals } = parseArgs({
      args: [...args], strict: true, allowPositionals: true,
      options: { product: { type: "string" }, to: { type: "string" }, file: { type: "string" } },
    });
    const [action, ...extra] = positionals;
    if (extra.length || !["status", "inventory", "drift"].includes(action ?? "")) return refused("BAD_ARGUMENTS", "name one of status, inventory or drift");
    if ((action === "drift") !== (values.to !== undefined) || (values.file !== undefined && action !== "inventory")) return refused("BAD_ARGUMENTS", "--to goes with drift, and --file with inventory");
    const path = productPath(values.product, context);
    if (path === null) return refused("PRODUCT_CHECKOUT_MISSING", `pass --product or set ${PRODUCT_PATH_VARIABLE}`);
    const lock = readLock(LOCK);
    const reader = openProduct(path, lock);
    if (action === "status") {
      // The remote is not contacted: this is what the local clone last fetched.
      let known: string | null = null;
      try { known = runGit(path, ["rev-parse", "--verify", "refs/remotes/origin/main"]).toString().trim(); } catch { /* A clone without that ref. */ }
      return ok({ productSha: lock.commit, warnings: known === null ? ["the clone has no origin/main, so drift is unknown"] : known === lock.commit ? [] : ["origin/main in this clone has moved past the lock"], data: { lock, lastFetchedMain: known } });
    }
    const { inventory } = await buildInventory(reader);
    if (action === "inventory") {
      if (values.file === undefined) return ok({ productSha: lock.commit, data: summarize(inventory) });
      const file = inventory.files.find((f) => f.path === values.file);
      if (!file) throw new Refusal("missing-path", `${values.file} is not tracked at ${lock.commit}`);
      return ok({ productSha: lock.commit, data: file });
    }
    const next = new GitObjectReader(path, values.to!);
    // One graph builder reads both sides, so a change of extractor does not look like a change of source.
    const { inventory: after } = await buildInventory(next, inventory, reader);
    return ok({
      productSha: lock.commit, warnings: ["the lock was not changed; accepting a revision is a reviewed edit"],
      data: { drift: compareInventories(inventory, after), proposedLock: proposeLock(path, next.commit, lock.repository) },
    });
  },
};
export default product;
