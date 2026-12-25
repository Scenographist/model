import { parseArgs } from "node:util";
import { ok, refused } from "../../core/result.ts";
import { openIndex, type SymbolRecord } from "../../index/index.ts";
import { buildInventory, openProduct, readLock } from "../../product/index.ts";
import type { Command } from "../command.ts";
import { PRODUCT_PATH_VARIABLE, productPath } from "../local-config.ts";

const ACTIONS = ["lookup", "references", "callers", "uses", "tests", "impact"] as const;
const symbols: Command = {
  summary: `Ask the symbol index: symbols <${ACTIONS.join("|")}> <name> [--path <file>] [--depth N] [--product <path>]`,
  async run(args, context) {
    const { values, positionals } = parseArgs({ args: [...args], strict: true, allowPositionals: true, options: { product: { type: "string" }, path: { type: "string" }, depth: { type: "string" } } });
    const [action, name, ...extra] = positionals;
    const wanted = ACTIONS.find((a) => a === action);
    if (!wanted || !name || extra.length || (values.depth !== undefined && wanted !== "impact")) return refused("BAD_ARGUMENTS", `name one of ${ACTIONS.join(", ")} and a symbol; --depth goes with impact`);
    const path = productPath(values.product, context);
    if (path === null) return refused("PRODUCT_CHECKOUT_MISSING", `pass --product or set ${PRODUCT_PATH_VARIABLE}`);
    const lock = readLock(new URL("../../../contracts/product-lock.json", import.meta.url));
    const reader = openProduct(path, lock);
    const index = await openIndex(reader, (await buildInventory(reader)).inventory);
    const found = index.lookup({ name, ...(values.path === undefined ? {} : { path: values.path }) });
    const at = { productSha: lock.commit };
    const brief = (s: SymbolRecord) => ({ key: s.key, kinds: s.declarations.map((d) => d.kind), line: s.declarations[0]!.span.startLine });
    if (found.status === "missing") return refused("MISSING_SYMBOL", found.reason, at);
    if (found.status === "ambiguous") return refused("AMBIGUOUS_SYMBOL", `${found.total} files declare ${name}; pass --path`, { ...at, data: { candidates: found.candidates.map(brief) } });
    const { key } = found.symbol;
    const data = wanted === "lookup" ? found.symbol
      : wanted === "uses" ? (({ uses, unresolved }) => ({ symbol: key, uses: uses.map(brief), unresolved }))(index.uses(key))
      : wanted === "impact" ? index.impact(key, values.depth === undefined ? {} : { depth: Number(values.depth) })
      : index[wanted](key);
    return ok({ ...at, warnings: ["static source evidence only: nothing here shows what ran or what is deployed"], data });
  },
};
export default symbols;
