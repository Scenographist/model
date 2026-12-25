/** Declarations in the shape the retrieval corpus takes (`SymbolRecord` in src/retrieval/corpus.ts, #10). */
import type { SymbolIndex } from "./index.ts";

export interface RetrievalSymbol {
  readonly symbol: string; readonly kind: string; readonly signature: string; readonly path: string; readonly startLine: number; readonly endLine: number;
  readonly blob: string; readonly commit: string; readonly text: string; readonly stale: boolean;
}
/** The corpus refuses longer text, and cutting it would break the match between a chunk and its lines. */
export const MAX_RECORD_TEXT = 32 * 1024;

/** One record per declaration, in index order. `omitted` names what was left out and why. */
export function retrievalSymbols(index: SymbolIndex, include: (path: string) => boolean = () => true): { records: RetrievalSymbol[]; omitted: { key: string; reason: string }[] } {
  const records: RetrievalSymbol[] = [], omitted: { key: string; reason: string }[] = [];
  for (const s of index.symbols()) {
    if (!include(s.path)) continue;
    for (const d of s.declarations) {
      const text = index.resolveSpan(d.span);
      if (!text.trim() || text.length > MAX_RECORD_TEXT) { omitted.push({ key: s.key, reason: text.trim() ? `longer than ${MAX_RECORD_TEXT} characters` : "empty" }); continue; }
      const { path, blob, commit, startLine, endLine } = d.span;
      // Read from the commit's own objects, so it cannot be stale against that commit.
      records.push({ symbol: s.name, kind: d.kind, signature: d.signature, path, startLine, endLine, blob, commit, text, stale: false });
    }
  }
  return { records, omitted };
}
