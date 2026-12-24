/**
 * Facts about one file, computed only from its path and bytes, so they can be
 * reused for as long as the blob is unchanged. Which declarations count is the
 * product graph's decision: TypeScript comes from its own `tsExtract`, and the
 * inventory drops any Python or SQL row the graph does not list. This module
 * adds the end line, signature and schema flag of each one.
 */
import { spawnSync } from "node:child_process";
import ts from "typescript";
import { compare, sha256 } from "./canonical.ts";
import { Refusal } from "./errors.ts";

export type Language = "ts" | "python" | "sql" | "json-schema" | "none";
export interface Declaration {
  readonly name: string;
  /** function, class, interface, type, enum, variable, schema, method, namespace, default, table, index, view, trigger or column. */
  readonly kind: string;
  readonly exported: boolean;
  readonly line: number;
  readonly endLine: number;
  /** The declaration up to its body, on one line. */
  readonly signature: string;
  /** SHA-256 of the declaration's exact source text. */
  readonly digest: string;
}
export interface RouteFact { readonly receiver: string; readonly method: string; readonly path: string; readonly line: number }
export interface UnknownFact { readonly reason: string; readonly detail: string }
export interface FileFacts {
  readonly declarations: readonly Declaration[];
  readonly routes: readonly RouteFact[];
  readonly specifiers: readonly string[];
  readonly unknowns: readonly UnknownFact[];
}
export interface TsExtract {
  (path: string, text: string, unknowns: { path: string; reason: string; detail: string }[]): {
    symbols: { name: string; kind: string; exported: boolean; line: number }[];
    declarations: { name: string; kind: string; line: number; start: number; end: number }[];
    specifiers: string[];
    routes: { receiver: string; method: string; path: string; line: number }[];
  };
}

export function languageOf(path: string): Language {
  if (/\.d\.[mc]?ts$/.test(path)) return "none";
  if (/\.([mc]?ts|tsx|[mc]?js|jsx)$/.test(path)) return "ts";
  if (path.endsWith(".py")) return "python";
  if (path.endsWith(".sql")) return "sql";
  if (path.endsWith(".schema.json")) return "json-schema";
  return "none";
}

const oneLine = (text: string) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > 400 ? `${flat.slice(0, 397)}...` : flat;
};
const byPosition = (a: Declaration, b: Declaration) => a.line - b.line || compare(a.name, b.name) || compare(a.kind, b.kind);

/** `z.object(...)`, `otherSchema.extend(...)`: a runtime schema and not an ordinary value. */
function isSchema(node: ts.Expression | undefined): boolean {
  let at: ts.Node | undefined = node;
  while (at && (ts.isCallExpression(at) || ts.isPropertyAccessExpression(at) || ts.isSatisfiesExpression(at) || ts.isAsExpression(at))) at = at.expression;
  let value: ts.Node | undefined = node;
  while (value && (ts.isSatisfiesExpression(value) || ts.isAsExpression(value) || ts.isParenthesizedExpression(value))) value = value.expression;
  return !!value && ts.isCallExpression(value) && !!at && ts.isIdentifier(at) && (at.text === "z" || /Schema$/.test(at.text));
}

export function tsFacts(path: string, text: string, extract: TsExtract): FileFacts {
  const raised: { path: string; reason: string; detail: string }[] = [];
  const base = extract(path, text, raised);
  const sf = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const lineOf = (position: number) => sf.getLineAndCharacterOfPosition(position).line + 1;
  const nodes = new Map<string, ts.Node>();
  /** A destructured name is described by the whole declarator. */
  const holders = new Map<ts.Node, ts.Node>();
  const key = (start: number, end: number) => `${start}:${end}`;
  for (const st of sf.statements) {
    nodes.set(key(st.getStart(sf), st.getEnd()), st);
    if (ts.isVariableStatement(st)) for (const d of st.declarationList.declarations) {
      nodes.set(key(d.getStart(sf), d.getEnd()), d);
      const names = (n: ts.Node): void => {
        if (ts.isIdentifier(n)) { nodes.set(key(n.getStart(sf), n.getEnd()), n); holders.set(n, d); }
        else if (ts.isObjectBindingPattern(n) || ts.isArrayBindingPattern(n)) for (const e of n.elements) if (ts.isBindingElement(e)) names(e.name);
      };
      if (!ts.isIdentifier(d.name)) names(d.name);
    }
  }
  const make = (at: ts.Node, name: string, kind: string, exported: boolean): Declaration => {
    const node = holders.get(at) ?? at;
    const body = (node as { body?: ts.Node }).body ?? (ts.isClassDeclaration(node) ? node.members[0] : undefined);
    const variable = ts.isVariableDeclaration(node) ? node : null;
    const inner = variable?.initializer && (ts.isArrowFunction(variable.initializer) || ts.isFunctionExpression(variable.initializer)) ? variable.initializer.body : undefined;
    const stop = body ?? inner;
    const start = node.getStart(sf);
    return {
      name, kind, exported, line: lineOf(at.getStart(sf)), endLine: lineOf(node.getEnd()),
      signature: oneLine(text.slice(start, stop ? stop.getStart(sf) : node.getEnd())),
      digest: sha256(text.slice(start, node.getEnd())),
    };
  };
  const declarations: Declaration[] = [];
  base.declarations.forEach((d, i) => {
    const node = nodes.get(key(d.start, d.end));
    if (!node) throw new Refusal("extractor-mismatch", `${path}: no declaration at ${d.start}-${d.end}`);
    const schema = ts.isVariableDeclaration(node) && isSchema(node.initializer);
    declarations.push(make(node, d.name, schema ? "schema" : d.kind, base.symbols[i]!.exported));
    if (ts.isClassDeclaration(node))
      for (const m of node.members)
        if ((ts.isMethodDeclaration(m) || ts.isConstructorDeclaration(m) || ts.isAccessor(m)) && m.body)
          declarations.push(make(m, `${d.name}.${ts.isConstructorDeclaration(m) ? "constructor" : m.name.getText(sf)}`, "method", false));
  });
  return {
    declarations: declarations.sort(byPosition),
    routes: base.routes.map((r) => ({ ...r })).sort((a, b) => a.line - b.line || compare(a.path, b.path)),
    specifiers: [...new Set(base.specifiers)].sort(compare),
    unknowns: raised.map(({ reason, detail }) => ({ reason, detail })),
  };
}

const PYTHON = String.raw`
import ast, json, sys, hashlib
out = []
for item in json.load(sys.stdin):
    text = item["text"]
    try: tree = ast.parse(text)
    except SyntaxError as e:
        out.append({"path": item["path"], "error": "line %s: %s" % (e.lineno, e.msg)}); continue
    lines = text.splitlines(keepends=True)
    found, imports = [], []
    def add(node, name, kind, line=None):
        body = getattr(node, "body", None)
        first = body[0].lineno if isinstance(body, list) and body else node.end_lineno + 1
        head = "".join(lines[node.lineno - 1:max(node.lineno, first - 1)])
        source = "".join(lines[node.lineno - 1:node.end_lineno])
        found.append([name, kind, line or node.lineno, node.end_lineno, head, hashlib.sha256(source.encode()).hexdigest()])
    def bind(st, target):
        if isinstance(target, ast.Name): add(st, target.id, "variable", target.lineno)
        elif isinstance(target, (ast.Tuple, ast.List)):
            for t in target.elts: bind(st, t)
        elif isinstance(target, ast.Starred): bind(st, target.value)
    def scan(body):
        for st in body:
            if isinstance(st, (ast.FunctionDef, ast.AsyncFunctionDef)): add(st, st.name, "function"); continue
            if isinstance(st, ast.ClassDef):
                add(st, st.name, "class")
                for m in st.body:
                    if isinstance(m, (ast.FunctionDef, ast.AsyncFunctionDef)): add(m, st.name + "." + m.name, "method")
                continue
            if isinstance(st, ast.Assign):
                for t in st.targets: bind(st, t)
            elif isinstance(st, (ast.AnnAssign, ast.For, ast.AsyncFor)): bind(st, st.target)
            elif isinstance(st, (ast.With, ast.AsyncWith)):
                for i in st.items: bind(st, i.optional_vars)
            for field in ("body", "orelse", "finalbody"): scan(getattr(st, field, []))
            for h in getattr(st, "handlers", []):
                if h.name: add(h, h.name, "variable")
                scan(h.body)
            for c in getattr(st, "cases", []): scan(c.body)
    scan(tree.body)
    for n in ast.walk(tree):
        if isinstance(n, ast.Import): imports += [a.name for a in n.names]
        elif isinstance(n, ast.ImportFrom): imports.append("." * n.level + (n.module or ""))
    out.append({"path": item["path"], "found": found, "imports": sorted(set(imports))})
print(json.dumps(out))
`;
export function pythonFacts(files: readonly { path: string; text: string }[]): Map<string, FileFacts> {
  const result = new Map<string, FileFacts>();
  if (!files.length) return result;
  const run = spawnSync("python3", ["-I", "-c", PYTHON], { input: JSON.stringify(files), encoding: "utf8", maxBuffer: 1 << 28 });
  if (run.status !== 0) {
    for (const f of files) result.set(f.path, { declarations: [], routes: [], specifiers: [], unknowns: [{ reason: "python-unavailable", detail: "python3 did not run" }] });
    return result;
  }
  for (const item of JSON.parse(run.stdout) as { path: string; error?: string; found?: [string, string, number, number, string, string][]; imports?: string[] }[])
    result.set(item.path, {
      declarations: (item.found ?? []).map(([name, kind, line, endLine, head, digest]) => ({ name, kind, exported: !name.split(".").at(-1)!.startsWith("_"), line, endLine, signature: oneLine(head), digest })).sort(byPosition),
      routes: [], specifiers: item.imports ?? [], unknowns: item.error ? [{ reason: "parse-error", detail: item.error }] : [],
    });
  return result;
}

/** Statement-level facts of a migration. */
export function sqlFacts(text: string): FileFacts {
  const clean = text.replace(/--[^\n]*|\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));
  const patterns: [RegExp, string][] = [
    [/create\s+table\s+(?:if\s+not\s+exists\s+)?[`"[]?([\w.]+)/gi, "table"],
    [/create\s+(?:unique\s+)?index\s+(?:if\s+not\s+exists\s+)?[`"[]?([\w.]+)/gi, "index"],
    [/create\s+(?:temp(?:orary)?\s+)?trigger\s+(?:if\s+not\s+exists\s+)?[`"[]?([\w.]+)/gi, "trigger"],
    [/create\s+(?:temp(?:orary)?\s+)?view\s+(?:if\s+not\s+exists\s+)?[`"[]?([\w.]+)/gi, "view"],
    [/alter\s+table\s+[`"[]?[\w.]+[`"\]]?\s+rename\s+to\s+[`"[]?([\w.]+)/gi, "table"],
    [/alter\s+table\s+[`"[]?([\w.]+)[`"\]]?\s+add\s+(?:column\s+)?[`"[]?(\w+)/gi, "column"],
  ];
  const line = (at: number) => clean.slice(0, at).split("\n").length;
  const declarations: Declaration[] = [];
  for (const [pattern, kind] of patterns)
    for (const m of clean.matchAll(pattern)) {
      const body = kind === "trigger" ? clean.slice(m.index).search(/\bend\s*;/i) : 0;
      const semicolon = clean.indexOf(";", m.index + Math.max(body, 0));
      const end = semicolon < 0 ? clean.trimEnd().length : semicolon + 1;
      const source = text.slice(m.index, end);
      declarations.push({ name: kind === "column" ? `${m[1]}.${m[2]}` : m[1]!, kind, exported: true, line: line(m.index), endLine: line(end), signature: oneLine(source), digest: sha256(source) });
    }
  return { declarations: declarations.sort(byPosition), routes: [], specifiers: [], unknowns: [] };
}

export function jsonSchemaFacts(text: string): FileFacts {
  try {
    const value = JSON.parse(text) as { $id?: unknown; title?: unknown };
    const name = typeof value.$id === "string" ? value.$id : typeof value.title === "string" ? value.title : null;
    if (!name) return { declarations: [], routes: [], specifiers: [], unknowns: [{ reason: "schema-unnamed", detail: "no $id or title" }] };
    return { declarations: [{ name, kind: "schema", exported: true, line: 1, endLine: text.trimEnd().split("\n").length, signature: oneLine(name), digest: sha256(text) }], routes: [], specifiers: [], unknowns: [] };
  } catch {
    return { declarations: [], routes: [], specifiers: [], unknowns: [{ reason: "parse-error", detail: "not JSON" }] };
  }
}
