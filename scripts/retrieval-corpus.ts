// The corpus of the measurements of the native search: every declaration outside tests, in all languages.
import { mergeRecords, NativeIndex, NativeIndexProcess } from "../src/index/native.ts";
import { openIndex, retrievalSymbols } from "../src/index/index.ts";
import { buildInventory, openProduct, readLock } from "../src/product/index.ts";
import { symbolChunks, type Chunk } from "../src/retrieval/corpus.ts";

/** Where the Rust programs are. `SCENO_NATIVE_BIN` names another folder. */
export const built = (name: string): string => process.env["SCENO_NATIVE_BIN"] ? `${process.env["SCENO_NATIVE_BIN"]}/${name}` : new URL(`../native/target/release/${name}`, import.meta.url).pathname;
export const inScope = (p: string): boolean => /^(shared|worker|gpu|scripts|migrations)\//.test(p) && !/^worker\/test\/|\.test\.tsx?$|(^|\/)tests?\/|(^|\/)test_[^/]*\.py$/.test(p);

export async function productChunks(repo: string): Promise<{ chunks: Chunk[]; commit: string }> {
  const reader = openProduct(repo, readLock(new URL("../contracts/product-lock.json", import.meta.url)));
  const compiler = await openIndex(reader, (await buildInventory(reader)).inventory);
  const indexer = await NativeIndexProcess.start(built("sceno-index"));
  try {
    const other = await (await NativeIndex.open(indexer, reader, { project: "p", principal: "measure", epoch: () => 1, allowed: () => true })).records(inScope);
    return { commit: reader.commit, chunks: symbolChunks(mergeRecords(retrievalSymbols(compiler, inScope).records, other.records), { project: "p", license: null, classification: ["public"], context: true }) };
  } finally { indexer.close(); }
}
