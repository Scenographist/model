// Text sources to rows. Every parser is bounded, deterministic and keeps the raw
// cells. A bad row is returned as malformed with its line, never repaired and
// never dropped; only an unreadable table refuses the whole source.
import { Refusal } from "../core/refusal.ts";
import { requireThat } from "./ports.ts";

export const FORMATS = ["tsv", "csv", "json", "markdown", "text"] as const;
export type Format = (typeof FORMATS)[number];
export const TABLE_LIMITS = { bytes: 4 * 1024 ** 2, rows: 5_000, columns: 128, cell: 64 * 1024 } as const;

export interface Row {
  /** 1-based line for text formats, 1-based element for JSON. */
  line: number;
  cells: readonly string[];
  malformed: string | null;
}
export interface Table { header: readonly string[]; rows: readonly Row[] }

export function decodeText(bytes: Uint8Array): string {
  requireThat(bytes.length <= TABLE_LIMITS.bytes, "source-too-large");
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Refusal("not-utf8", "the source is not UTF-8 text");
  }
  requireThat(!text.includes("\0"), "binary-content");
  return text;
}

/** A formula was exported instead of its value. The value is unknown and is never computed here. */
const isFormula = (cell: string): boolean => cell.startsWith("=");

function checkRow(line: number, cells: readonly string[], width: number): Row {
  const malformed = cells.length !== width ? "column-count"
    : cells.some((cell) => cell.length > TABLE_LIMITS.cell) ? "cell-too-long"
      : cells.some(isFormula) ? "formula-cell" : null;
  return { line, cells, malformed };
}

function checkHeader(header: readonly string[]): void {
  requireThat(header.length > 0 && header.length <= TABLE_LIMITS.columns && header.every((name) => name.trim() !== "") &&
    new Set(header).size === header.length, "ambiguous-header");
}

/** RFC 4180 quoting for either separator. A quote in an unquoted cell or after a closing quote marks the row, not the table. */
function delimited(text: string, separator: "," | "\t"): Table {
  const records: { line: number; cells: string[]; bad: boolean }[] = [];
  let line = 1, start = 1, cells: string[] = [], cell = "", quoted = false, closed = false, bad = false, touched = false;
  const endCell = () => { cells.push(cell); cell = ""; closed = false; };
  const endRow = () => {
    if (touched) { endCell(); records.push({ line: start, cells, bad }); }
    requireThat(records.length <= TABLE_LIMITS.rows + 1, "too-many-rows");
    cells = []; cell = ""; bad = false; touched = false; closed = false;
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i] as string;
    if (quoted) {
      if (c === "\n") line++;
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') { cell += '"'; i++; }
      else { quoted = false; closed = true; }
      continue;
    }
    if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      endRow();
      start = ++line;
      continue;
    }
    touched = true;
    if (c === separator) endCell();
    else if (c === '"' && cell === "" && !closed) quoted = true;
    else {
      if (c === '"' || closed) bad = true;
      cell += c;
    }
  }
  requireThat(!quoted, "unterminated-quote", `line ${start}`);
  endRow();
  const [first, ...rest] = records;
  requireThat(first && !first.bad, "ambiguous-header");
  checkHeader(first.cells);
  return { header: first.cells, rows: rest.map((r) => {
    const row = checkRow(r.line, r.cells, first.cells.length);
    return r.bad && row.malformed === null ? { ...row, malformed: "stray-quote" } : row;
  }) };
}

/** An array of flat objects. The header is the union of keys in order of first appearance; a missing key makes the row malformed. */
function json(text: string): Table {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Refusal("json-syntax", "the source is not valid JSON");
  }
  requireThat(Array.isArray(value), "json-not-a-list");
  requireThat(value.length <= TABLE_LIMITS.rows, "too-many-rows");
  const names = new Set<string>();
  for (const item of value) if (item !== null && typeof item === "object" && !Array.isArray(item)) for (const key of Object.keys(item as object)) names.add(key);
  const header = [...names];
  checkHeader(header);
  return { header, rows: value.map((item: unknown, i): Row => {
    if (item === null || typeof item !== "object" || Array.isArray(item)) return { line: i + 1, cells: [JSON.stringify(item)], malformed: "not-an-object" };
    const object = item as Record<string, unknown>;
    const flat = header.map((key) => (Object.hasOwn(object, key) ? object[key] : undefined));
    const cells = flat.map((v) => (typeof v === "string" ? v : v === undefined ? "" : JSON.stringify(v)));
    if (flat.some((v) => v === undefined)) return { line: i + 1, cells, malformed: "missing-field" };
    if (flat.some((v) => v !== null && typeof v === "object")) return { line: i + 1, cells, malformed: "nested-value" };
    return checkRow(i + 1, cells, header.length);
  }) };
}

const bar = (line: string): string[] => {
  const cells: string[] = [];
  let cell = "";
  const body = line.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "");
  for (let i = 0; i < body.length; i++) {
    if (body[i] === "\\" && body[i + 1] === "|") { cell += "|"; i++; }
    else if (body[i] === "|") { cells.push(cell.trim()); cell = ""; }
    else cell += body[i];
  }
  return [...cells, cell.trim()];
};

/** Exactly one pipe table per Markdown source: with two, a row locator would not say which it belongs to. */
function markdown(text: string): Table {
  const lines = text.split(/\r?\n/);
  const starts: number[] = [];
  let fenced = false;
  lines.forEach((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    if (!fenced && i > 0 && /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(line) && line.includes("|") && (lines[i - 1] as string).includes("|")) starts.push(i);
  });
  requireThat(starts.length > 0, "no-table");
  requireThat(starts.length === 1, "ambiguous-table");
  const rule = starts[0] as number;
  const header = bar(lines[rule - 1] as string);
  checkHeader(header);
  const rows: Row[] = [];
  for (let i = rule + 1; i < lines.length && (lines[i] as string).includes("|"); i++) rows.push(checkRow(i + 1, bar(lines[i] as string), header.length));
  requireThat(rows.length <= TABLE_LIMITS.rows, "too-many-rows");
  return { header, rows };
}

/** Document text: one row per paragraph. It is evidence of what a document says and carries no identifiers of its own. */
function paragraphs(text: string): Table {
  const rows: Row[] = [];
  let line = 1, start = 1, block: string[] = [];
  const flush = () => {
    // Prose may start with "=", so only the length is checked.
    const text = block.join("\n");
    if (block.length) rows.push({ line: start, cells: [text], malformed: text.length > TABLE_LIMITS.cell ? "cell-too-long" : null });
    block = [];
  };
  for (const item of text.split(/\r?\n/)) {
    if (item.trim() === "") flush();
    else { if (!block.length) start = line; block.push(item); }
    line++;
  }
  flush();
  requireThat(rows.length <= TABLE_LIMITS.rows, "too-many-rows");
  return { header: ["text"], rows };
}

export function parseTable(format: Format, bytes: Uint8Array): Table {
  const text = decodeText(bytes);
  switch (format) {
    case "tsv": return delimited(text, "\t");
    case "csv": return delimited(text, ",");
    case "json": return json(text);
    case "markdown": return markdown(text);
    case "text": return paragraphs(text);
  }
}
