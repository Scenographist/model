/**
 * Declared deployment configuration. A binding here is a line in a committed
 * file. It says nothing about whether the resource exists or is live.
 */
import { compare } from "./canonical.ts";
import type { GitObjectReader } from "./git-objects.ts";

export interface Binding {
  readonly file: string;
  readonly environment: string;
  /** The TOML table, without its environment prefix. */
  readonly kind: string;
  readonly name: string;
  readonly fields: Readonly<Record<string, string>>;
  readonly line: number;
  /** "example" for *.example.* files and test fixtures. Never "observed". */
  readonly status: "declared" | "example";
}
export interface Workflow { readonly file: string; readonly commands: readonly { line: number; run: string }[] }

const TABLES = ["d1_databases", "r2_buckets", "ai", "queues.producers", "queues.consumers", "durable_objects.bindings", "migrations", "unsafe.bindings", "kv_namespaces", "services", "triggers", "vars", "assets", "analytics_engine_datasets", "version_metadata", "workflows", "observability"];

/** Reads the table and string/array subset of TOML that wrangler files use. Anything else is reported, not guessed. */
export function parseBindings(file: string, text: string): { bindings: Binding[]; unread: { line: number; text: string }[] } {
  const status = /\.example\.|(^|\/)fixtures?\//.test(file) ? "example" as const : "declared" as const;
  const bindings: Binding[] = [];
  const unread: { line: number; text: string }[] = [];
  let table: { environment: string; kind: string; line: number; fields: Record<string, string> } = { environment: "top-level", kind: "worker", line: 1, fields: {} };
  const flush = () => {
    if (!Object.keys(table.fields).length) return;
    if (table.kind !== "worker" && !TABLES.includes(table.kind)) return void unread.push({ line: table.line, text: `[${table.kind}]` });
    const f = table.fields;
    bindings.push({ file, environment: table.environment, kind: table.kind, name: f.binding ?? f.name ?? f.queue ?? f.tag ?? table.kind, fields: { ...f }, line: table.line, status });
  };
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith("#")) return;
    const head = /^\[\[?\s*([^\]]+?)\s*\]\]?\s*(#.*)?$/.exec(line);
    if (head) {
      flush();
      const env = /^env\.([^.]+)(?:\.(.+))?$/.exec(head[1]!);
      table = { environment: env ? env[1]! : "top-level", kind: env ? env[2] ?? "worker" : head[1]!, line: i + 1, fields: {} };
      return;
    }
    const pair = /^([\w.-]+)\s*=\s*(.+)$/.exec(line);
    if (!pair) return void unread.push({ line: i + 1, text: line });
    const string = /^"((?:[^"\\]|\\.)*)"/.exec(pair[2]!);
    table.fields[pair[1]!] = string ? string[1]! : pair[2]!.replace(/\s+#.*$/, "");
  });
  flush();
  return { bindings, unread };
}

export function readDeployment(reader: GitObjectReader) {
  const configs = reader.entries.filter((e) => e.type === "blob" && /(^|\/)wrangler[^/]*\.toml$/.test(e.path)).map((e) => e.path);
  const flows = reader.entries.filter((e) => e.type === "blob" && /^\.github\/workflows\/[^/]+\.ya?ml$/.test(e.path)).map((e) => e.path);
  reader.prefetch([...configs, ...flows]);
  const bindings: Binding[] = [];
  const unread: { file: string; line: number; text: string }[] = [];
  for (const file of configs) {
    const parsed = parseBindings(file, reader.text(file));
    bindings.push(...parsed.bindings);
    unread.push(...parsed.unread.map((u) => ({ file, ...u })));
  }
  const workflows: Workflow[] = flows.map((file) => ({
    file,
    commands: reader.text(file).split(/\r?\n/).flatMap((text, i) => {
      const run = /^\s*(?:-\s*)?run:\s*(.*)$/.exec(text);
      return run ? [{ line: i + 1, run: /^[|>]/.test(run[1]!) ? "(block)" : run[1]! }] : [];
    }),
  }));
  bindings.sort((a, b) => compare(a.file, b.file) || a.line - b.line);
  return { bindings, workflows, unread };
}
