/**
 * Sections of the files that declare nothing: documents, workflows and
 * configuration. A section is a place to read, with the same locator a
 * declaration has. What a document says is a statement about the code and never
 * proof of what the code does, so a section is never handed out as a declaration.
 */
import { compare, Refusal } from "../product/index.ts";
import type { SymbolIndex } from "./index.ts";
import { MAX_RECORD_TEXT } from "./retrieval-records.ts";

export type SectionFormat = "markdown" | "yaml" | "toml" | "json" | "script";
export interface Section { readonly title: string; readonly startLine: number; readonly endLine: number }

const FORMATS: readonly (readonly [RegExp, SectionFormat])[] = [
  [/\.md$/i, "markdown"], [/\.ya?ml$/i, "yaml"], [/\.toml$/i, "toml"], [/\.json$/i, "json"], [/\.(?:sh|bash)$|(?:^|\/)Dockerfile(?:\.\w+)?$/i, "script"],
];
export const formatOf = (path: string): SectionFormat | null => FORMATS.find(([at]) => at.test(path))?.[1] ?? null;

type Start = readonly [line: number, title: string];
function markdown(lines: readonly string[]): Start[] {
  const out: Start[] = [], trail: string[] = [];
  let fence: string | null = null, from = 0;
  if (lines[0] === "---") { const end = lines.indexOf("---", 1); if (end > 0) from = end + 1; }
  lines.forEach((line, i) => {
    if (i < from) return;
    const mark = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (mark) {
      const run = mark[1] as string;
      if (fence === null) { if (run[0] === "~" || !(mark[2] as string).includes("`")) fence = run; }
      else if (run[0] === fence[0] && run.length >= fence.length && !(mark[2] as string).trim()) fence = null;
      return;
    }
    if (fence !== null) return;
    const heading = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/.exec(line);
    if (!heading) return;
    trail.length = Math.min(trail.length, (heading[1] as string).length - 1);
    for (let d = trail.length; d < (heading[1] as string).length - 1; d++) trail[d] = "";
    trail.push((heading[2] ?? "").trim());
    out.push([i, trail.filter(Boolean).join(" > ")]);
  });
  return out;
}
/** Keys at the edge of the file, and one level deeper below `jobs`: a job is what somebody asks about. */
function yaml(lines: readonly string[]): Start[] {
  const out: Start[] = [];
  let top = "", block = -1;
  lines.forEach((line, i) => {
    if (!line.trim()) return;
    const indent = line.length - line.trimStart().length;
    // Text of a block scalar may look like keys.
    if (block >= 0) { if (indent > block) return; block = -1; }
    if (/(?::|-)\s+[|>][-+\d]*\s*(?:#.*)?$/.test(line)) block = indent;
    const key = /^( *)(?:"([^"]+)"|'([^']+)'|([\w.$/-]+))\s*:(?:\s|$)/.exec(line);
    if (!key) return;
    const name = (key[2] ?? key[3] ?? key[4]) as string, depth = (key[1] as string).length;
    if (depth === 0) { top = name; out.push([i, name]); } else if (depth === 2 && top === "jobs") out.push([i, `jobs > ${name}`]);
  });
  return out;
}
const toml = (lines: readonly string[]): Start[] => lines.flatMap((line, i) => { const t = /^\s*\[{1,2}\s*([^[\]]+?)\s*\]{1,2}\s*(?:#.*)?$/.exec(line); return t ? [[i, t[1] as string] as const] : []; });
/** Only for a file written over several lines with two spaces, which is how this repository writes them. Any other is one section. */
const json = (lines: readonly string[]): Start[] => lines[0]?.trim() === "{" ? lines.flatMap((line, i) => { const k = /^ {2}"((?:[^"\\]|\\.)+)"\s*:/.exec(line); return k ? [[i, k[1] as string] as const] : []; }) : [];
const script = (lines: readonly string[]): Start[] => lines.flatMap((line, i) => { const f = /^(?:function\s+)?([\w-]+)\s*\(\)\s*\{/.exec(line) ?? /^FROM\s+.*\sAS\s+(\S+)/i.exec(line); return f ? [[i, f[1] as string] as const] : []; });

const COMMENT: Partial<Record<SectionFormat, RegExp>> = { yaml: /^\s*#/, toml: /^\s*#/, script: /^\s*#(?!!)/ };
/** Sections in order, without gaps between them, so nothing a file says is left out. */
export function sectionsOf(format: SectionFormat, lines: readonly string[]): Section[] {
  if (!lines.some((l) => l.trim())) return [];
  const marker = COMMENT[format];
  const starts = { markdown, yaml, toml, json, script }[format](lines).map(([line, title]): Start => {
    // The comment above belongs to what it stands above.
    let at = line;
    while (marker && at > 0 && marker.test(lines[at - 1] as string)) at--;
    return [at, title];
  });
  if (!starts.length || (starts[0] as Start)[0] > 0) starts.unshift([0, ""]);
  return starts.flatMap(([from, title], i) => {
    let start = from, end = (starts[i + 1]?.[0] ?? lines.length) - 1;
    while (end >= start && !(lines[end] as string).trim()) end--;
    while (start <= end && !(lines[start] as string).trim()) start++;
    return end < start ? [] : [{ title, startLine: start + 1, endLine: end + 1 }];
  });
}

export interface SectionRecord extends Section { readonly path: string; readonly format: SectionFormat; readonly blob: string; readonly commit: string; readonly text: string;
  /** The first lines of the file, where it says what it is about. They help to find a section and aren't on its lines. */
  readonly header: string }
const HEADER_LINES = 8, HEADER_LENGTH = 800;
/** Made by a program or made up for a test. Neither says anything about the product. */
const GENERATED = /(?:^|\/)(?:package-lock|npm-shrinkwrap)\.json$|\.lock$/;
const OTHER_ROLES = new Set(["asset", "fixture", "test"]);
/** One record per section, by path and line. `omitted` names what was left out and why: a gap is told, never passed over. */
export function sectionRecords(index: SymbolIndex, include: (path: string) => boolean = () => true): { records: SectionRecord[]; omitted: { path: string; line: number | null; reason: string }[] } {
  const records: SectionRecord[] = [], omitted: { path: string; line: number | null; reason: string }[] = [];
  for (const f of [...index.inventory.files].sort((a, b) => compare(a.path, b.path))) {
    const format = formatOf(f.path);
    if (!format || !include(f.path) || OTHER_ROLES.has(f.role)) continue;
    const omit = (reason: string, line: number | null = null) => { omitted.push({ path: f.path, line, reason }); };
    if (GENERATED.test(f.path)) { omit("generated"); continue; }
    if (f.mode !== "100644" && f.mode !== "100755") { omit("not a regular file"); continue; }
    let lines: readonly string[];
    try { lines = index.linesOf(f.path); } catch (error) { if (!(error instanceof Refusal)) throw error; omit(error.code); continue; }
    const header = lines.slice(0, HEADER_LINES).join("\n").slice(0, HEADER_LENGTH);
    for (const s of sectionsOf(format, lines)) {
      const text = lines.slice(s.startLine - 1, s.endLine).join("\n");
      if (text.length > MAX_RECORD_TEXT) omit(`longer than ${MAX_RECORD_TEXT} characters`, s.startLine);
      else records.push({ ...s, path: f.path, format, blob: f.blob, commit: index.commit, text, header });
    }
  }
  return { records, omitted };
}

/** Files that a rule of the root `.gitignore` leaves out are made by hand on somebody's machine. Rules with `!`, `?`, `[` or an inner `**` are passed over. */
function ignored(rules: readonly string[]): (path: string) => boolean {
  const tests = rules.map((r) => r.trim()).filter((r) => r && !/^[#!]|[?[\\]|\*\*./.test(r)).map((r) => {
    const rooted = r.replace(/\/$/, "").includes("/"), body = r.replace(/^\/|\/?(?:\*\*)?$/g, "").replace(/[.+^${}()|\]]/g, "\\$&").replace(/\*/g, "[^/]*");
    return new RegExp(`${rooted ? "^" : "(?:^|/)"}${body}(?:/|$)`);
  });
  return (path) => tests.some((t) => t.test(path));
}

export interface DocumentReference { readonly path: string; readonly line: number; readonly names: string; readonly missing: "file" | "symbol" | "line" | "script" }
/**
 * What documents name that isn't there at this commit: files, declarations written
 * as `path#name`, lines and npm scripts. It is a reason to look and no verdict,
 * for a document may speak of the past or of another repository.
 */
export function missingReferences(index: SymbolIndex, records: readonly SectionRecord[]): { checked: number; missing: DocumentReference[] } {
  const files = new Set(index.inventory.files.map((f) => f.path)), folders = new Set<string>(), scripts = new Set<string>();
  for (const p of files) for (let i = p.indexOf("/"); i > 0; i = p.indexOf("/", i + 1)) folders.add(p.slice(0, i));
  for (const p of files) if (/(?:^|\/)package\.json$/.test(p)) try { for (const s of Object.keys((JSON.parse(index.linesOf(p).join("\n")) as { scripts?: object }).scripts ?? {})) scripts.add(s); } catch { /* A broken manifest offers no script. */ }
  const isIgnored = ignored(files.has(".gitignore") ? index.linesOf(".gitignore") : []), missing: DocumentReference[] = [];
  let checked = 0;
  for (const r of records) if (r.format === "markdown") r.text.split("\n").forEach((text, i) => {
    const say = (names: string, what: DocumentReference["missing"] | null) => { checked++; if (what) missing.push({ path: r.path, line: r.startLine + i, names, missing: what }); };
    for (const [, name] of text.matchAll(/\bnpm run (?:--silent |-s )?([\w:.-]*\w)(?![\w:*<{])/g)) say(`npm run ${name}`, scripts.has(name as string) ? null : "script");
    for (const [, quoted] of text.matchAll(/`([^`\s]+)`/g)) {
      const at = /^((?:\.?[\w@-][\w.@-]*\/)+[\w.@[\]-]*)(?:#([A-Za-z_$][\w$.]*)|:(\d+)(?:-\d+)?)?$/.exec(quoted as string);
      if (!at) continue;
      const path = (at[1] as string).replace(/\/$/, ""), [, , symbol, line] = at;
      // Only a path that begins at a folder of the repository is meant to be in it.
      if (!folders.has(path.split("/")[0] as string)) continue;
      const there = files.has(path);
      if (!there && !folders.has(path)) { if (/\.\w+$/.test(path) && !isIgnored(path)) say(quoted as string, "file"); continue; }
      const known = there && symbol ? index.lookup({ name: symbol, path }).status === "found" || index.inventory.files.find((f) => f.path === path)?.content !== "indexed" : true;
      say(quoted as string, !known ? "symbol" : there && line && Number(line) > index.linesOf(path).length ? "line" : null);
    }
  });
  return { checked, missing };
}
