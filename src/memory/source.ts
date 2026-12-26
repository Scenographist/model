// Lets the memory check a quote against Git itself (`GitObjectReader` of src/product).
import type { ReaderOptions } from "./reader.ts";

interface Tree { readonly commit: string; entry(path: string): { readonly blob: string } | undefined; text(path: string): string }
/** Answers only for the commit of `tree`. A record about another commit needs a reader of that one. */
export const quotesFrom = (tree: Tree): NonNullable<ReaderOptions["source"]> => ({ sha, path, blob, startLine, endLine }) => {
  if (sha !== tree.commit || tree.entry(path)?.blob !== blob) return null;
  const lines = tree.text(path).split(/\r?\n/);
  return endLine <= lines.length ? lines.slice(startLine - 1, endLine).join("\n") : null;
};
