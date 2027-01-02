import { parseArgs } from "node:util";
import { ok, refused } from "../../core/result.ts";
import { openIndex, type SymbolRecord } from "../../index/index.ts";
import { NativeIndex, NativeIndexProcess } from "../../index/native.ts";
import { buildInventory, openProduct, readLock } from "../../product/index.ts";
import type { Command } from "../command.ts";
import { PRODUCT_PATH_VARIABLE, productPath } from "../local-config.ts";

const ACTIONS = ["lookup", "references", "callers", "uses", "tests", "impact", "native-callers", "native-callees"] as const;
const symbols: Command = {
  summary: `Ask the symbol index: symbols <${ACTIONS.join("|")}> <name> [--path <file>] [--depth N] [--product <path>]`,
  async run(args, context) {
    const { values, positionals } = parseArgs({ args: [...args], strict: true, allowPositionals: true, options: { product: { type: "string" }, path: { type: "string" }, depth: { type: "string" } } });
    const [action, name, ...extra] = positionals;
    const wanted = ACTIONS.find((a) => a === action);
    const nativeAction = wanted === "native-callers" || wanted === "native-callees";
    if (!wanted || !name || extra.length || (values.depth !== undefined && wanted !== "impact" && !nativeAction)) {
      return refused("BAD_ARGUMENTS", `name one of ${ACTIONS.join(", ")} and a symbol; --depth applies to impact and native call traversal`);
    }
    const path = productPath(values.product, context);
    if (path === null) return refused("PRODUCT_CHECKOUT_MISSING", `pass --product or set ${PRODUCT_PATH_VARIABLE}`);
    const lock = readLock(new URL("../../../contracts/product-lock.json", import.meta.url));
    const reader = openProduct(path, lock);
    if (nativeAction) {
      const binary = context.env["SCENO_INDEX_BIN"] ?? new URL("../../../native/target/release/sceno-index", import.meta.url).pathname;
      const process = await NativeIndexProcess.start(binary);
      try {
        // This is a local operator command against the authorized checkout selected above.
        const index = await NativeIndex.open(process, reader, { project: "product", principal: "local-cli", epoch: () => 1, allowed: () => true });
        const graph = await index.callGraph(name, {
          commit: reader.commit, direction: wanted === "native-callers" ? "callers" : "callees",
          ...(values.path === undefined ? {} : { path: values.path }),
          ...(values.depth === undefined ? {} : { depth: Number(values.depth) }),
        });
        const declaration = index.spanOf(graph.root);
        return ok({ productSha: reader.commit, warnings: ["static Python call evidence is partial"], data: {
          ...graph,
          declaration: { span: declaration, quote: index.quote(declaration) },
          sites: graph.sites.map((site) => ({ ...site, quote: index.quote(site.source) })),
        } });
      } finally { process.close(); }
    }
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
