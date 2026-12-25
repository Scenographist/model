/** Declarations in the shape the retrieval corpus takes (`SymbolRecord` in src/retrieval/corpus.ts, #10). */
import type { SymbolIndex } from "./index.ts";

export interface RetrievalSymbol {
  readonly symbol: string; readonly kind: string; readonly signature: string; readonly path: string; readonly startLine: number; readonly endLine: number;
  readonly blob: string; readonly commit: string; readonly text: string; readonly stale: boolean;
  /** The comment right above the declaration, and the one at the top of its file. Both may be empty, and neither is on the cited lines. */
  readonly note: string; readonly header: string;
}
/** The corpus refuses longer text, and cutting it would break the match between a chunk and its lines. */
export const MAX_RECORD_TEXT = 32 * 1024;

const MAX_COMMENT = 4 * 1024, HEADER_LINES = 12;
const LINE = /^\s*(?:\/\/|--|#(?!!))/, BLOCK_END = /\*\/\s*$/;
function noteAbove(lines: readonly string[], startLine: number): string {
  const out: string[] = [];
  let i = startLine - 2;
  if (BLOCK_END.test(lines[i] ?? "")) for (; i >= 0; i--) { out.unshift(lines[i] as string); if ((lines[i] as string).includes("/*")) break; }
  else for (; i >= 0 && LINE.test(lines[i] as string); i--) out.unshift(lines[i] as string);
  return out.join("\n").slice(0, MAX_COMMENT);
}
const headerOf = (lines: readonly string[]): string => lines.slice(0, HEADER_LINES).filter((l) => /^\s*(?:\/\/|\/?\*|--)/.test(l)).join("\n").slice(0, MAX_COMMENT);

/** One record per declaration, in index order. `omitted` names what was left out and why. */
export function retrievalSymbols(index: SymbolIndex, include: (path: string) => boolean = () => true): { records: RetrievalSymbol[]; omitted: { key: string; reason: string }[] } {
  const records: RetrievalSymbol[] = [], omitted: { key: string; reason: string }[] = [];
  const files = new Map<string, { lines: readonly string[]; header: string }>();
  for (const s of index.symbols()) {
    if (!include(s.path)) continue;
    let file = files.get(s.path);
    if (!file) { const lines = index.linesOf(s.path); files.set(s.path, file = { lines, header: headerOf(lines) }); }
    for (const d of s.declarations) {
      const text = index.resolveSpan(d.span);
      if (!text.trim() || text.length > MAX_RECORD_TEXT) { omitted.push({ key: s.key, reason: text.trim() ? `longer than ${MAX_RECORD_TEXT} characters` : "empty" }); continue; }
      const { path, blob, commit, startLine, endLine } = d.span;
      // Read from the commit's own objects, so it cannot be stale against that commit.
      records.push({ symbol: s.name, kind: d.kind, signature: d.signature, path, startLine, endLine, blob, commit, text, stale: false, note: noteAbove(file.lines, startLine), header: file.header });
    }
  }
  return { records, omitted };
}
