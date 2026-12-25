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

const MAX_COMMENT = 4 * 1024, MAX_LINES = 200, HEADER_LINES = 12;
const HASH = /^\s*#(?!!)/, DASHES = /^\s*--/, SLASHES = /^\s*\/\//;
const markerOf = (path: string): RegExp => (/\.(?:py|sh|ya?ml|toml)$/.test(path) ? HASH : path.endsWith(".sql") ? DASHES : SLASHES);
/** The comment that ends right above a line, and nothing else: a neighbour's code may belong to somebody who may not read it here. */
export function noteAbove(lines: readonly string[], startLine: number, path: string): string {
  const out: string[] = [], last = startLine - 2, stop = Math.max(0, last - MAX_LINES), marker = markerOf(path);
  let i = last;
  const above = (lines[last] ?? "").trimEnd();
  if (marker !== HASH && above.endsWith("*/")) {
    // `/* a */ code(); /* b */` is code between two comments.
    if (above.slice(0, -2).includes("*/")) return "";
    for (; ; i--) {
      const line = lines[i];
      if (i < stop || line === undefined || (i < last && line.includes("*/"))) return "";
      out.push(line);
      if (/^\s*\/\*/.test(line)) break;
      // The comment opened behind code on this line.
      if (i === last && line.includes("/*") && !/^\s*\*/.test(line)) return "";
    }
  } else for (; i >= stop && marker.test(lines[i] as string); i--) out.push(lines[i] as string);
  return out.reverse().join("\n").slice(0, MAX_COMMENT);
}
/** The comments that open a file, up to its first line with code, also when a comment stands on that line. */
export function headerOf(lines: readonly string[], path: string): string {
  const out: string[] = [], marker = markerOf(path);
  let open = false;
  for (const line of lines.slice(0, HEADER_LINES)) {
    if (!open && (!line.trim() || line.startsWith("#!"))) continue;
    if (!open && marker.test(line)) { out.push(line); continue; }
    if (!open && (marker === HASH || !/^\s*\/\*/.test(line))) break;
    const end = line.indexOf("*/", open ? 0 : line.indexOf("/*") + 2);
    if (end >= 0 && line.slice(end + 2).trim()) break;
    out.push(line);
    open = end < 0;
  }
  return out.join("\n").slice(0, MAX_COMMENT);
}

/** One record per declaration, in index order. `omitted` names what was left out and why. */
export function retrievalSymbols(index: SymbolIndex, include: (path: string) => boolean = () => true): { records: RetrievalSymbol[]; omitted: { key: string; reason: string }[] } {
  const records: RetrievalSymbol[] = [], omitted: { key: string; reason: string }[] = [];
  const files = new Map<string, { lines: readonly string[]; header: string }>();
  for (const s of index.symbols()) {
    if (!include(s.path)) continue;
    let file = files.get(s.path);
    if (!file) { const lines = index.linesOf(s.path); files.set(s.path, file = { lines, header: headerOf(lines, s.path) }); }
    for (const d of s.declarations) {
      const text = index.resolveSpan(d.span);
      if (!text.trim() || text.length > MAX_RECORD_TEXT) { omitted.push({ key: s.key, reason: text.trim() ? `longer than ${MAX_RECORD_TEXT} characters` : "empty" }); continue; }
      const { path, blob, commit, startLine, endLine } = d.span;
      // Read from the commit's own objects, so it cannot be stale against that commit.
      records.push({ symbol: s.name, kind: d.kind, signature: d.signature, path, startLine, endLine, blob, commit, text, stale: false, note: noteAbove(file.lines, startLine, path), header: file.header });
    }
  }
  return { records, omitted };
}
