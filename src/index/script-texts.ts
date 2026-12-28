/**
 * What a TypeScript or JavaScript file says to other languages (#228): strings that
 * begin as SQL, and paths written from the file itself or given to something that
 * starts a program. Only the syntax tree of TypeScript's own parser is used. Which
 * table or file is meant is decided on the native side, inside the caller's rights.
 */
import { posix } from "node:path";
import ts from "typescript";

export type FoundText = { as: "text"; parts: readonly (readonly [number, number] | null)[] };
export type FoundPath = { as: "path"; at: number; path: string; from: "folder" | "anywhere"; starts: boolean };
export type Found = FoundText | FoundPath;
/** `partial` when not everything that is there was looked at. */
export interface FoundInScript { readonly found: readonly Found[]; readonly partial: boolean }
export const SCRIPT = /\/?[^/]+\.[cm]?[jt]sx?$/;

const QUERY = /^\s*(?:SELECT|INSERT|REPLACE|UPDATE|DELETE|WITH|CREATE|select|insert|replace|update|delete|with|create)\s/;
/** Cheap signs that a file has any of it, so most files are never parsed. */
const WORTH = /[`'"](?:\s|\\n)*(?:SELECT|INSERT|REPLACE|UPDATE|DELETE|WITH|CREATE|select|insert|replace|update|delete|with|create)\s|import\.meta|__dirname|__filename|\b(?:spawn|spawnSync|execFile|execFileSync|fork|readFile|readFileSync|createReadStream)\s*\(|\?(?:raw|url)["']/;
const STARTS = new Set(["spawn", "spawnSync", "execFile", "execFileSync", "fork"]), READS = new Set(["readFile", "readFileSync", "createReadStream"]);
/** Stands for the name of the file itself. What is found belongs to the bytes, and those can be there under two names. */
const OWN = "\0";
const MAX_DEPTH = 100, MAX_PATH = 1000;
/** Together they keep one request under the 16 MiB at which the program stops for everybody. A real file has a few hundred. */
const MAX_PARTS = 100_000, MAX_PATHS = 5_000;

const isPlus = (n: ts.Node): n is ts.BinaryExpression => ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken;
const isText = (n: ts.Node): n is ts.StringLiteralLike | ts.TemplateExpression => ts.isStringLiteralLike(n) || ts.isTemplateExpression(n);
/** `as const`, `satisfies` and brackets change no value. */
function bare(n: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isSatisfiesExpression(n) || ts.isNonNullExpression(n)) n = n.expression;
  return n;
}
const nameOf = (n: ts.Expression): string => (ts.isIdentifier(n) ? n.text : ts.isPropertyAccessExpression(n) ? n.name.text : "");

export function foundIn(path: string, bytes: Uint8Array): FoundInScript {
  // TypeScript's parser calls itself, so a file nested deep enough ends it. That is one file and not the whole index.
  try { return read(path, bytes); } catch (e) { if (e instanceof RangeError) return { found: [], partial: true }; throw e; }
}
function read(path: string, bytes: Uint8Array): FoundInScript {
  const source = Buffer.from(bytes).toString("utf8");
  if (!WORTH.test(source)) return { found: [], partial: false };
  const kind = /\.[cm]?ts$/.test(path) ? ts.ScriptKind.TS : /\.tsx$/.test(path) ? ts.ScriptKind.TSX : ts.ScriptKind.JSX;
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, kind);
  const texts: { parts: ([number, number] | null)[] }[] = [], paths: FoundPath[] = [];
  let count = 0, partial = false;

  // How often a name is bound in the file, and what a `const` of the module holds.
  const bound = new Map<string, number>(), constants = new Map<string, ts.Expression>();
  const bind = (n: ts.Node): void => {
    const name = (n as { name?: ts.Node }).name;
    if (name && ts.isIdentifier(name) && (ts.isVariableDeclaration(n) || ts.isParameter(n) || ts.isBindingElement(n) || ts.isFunctionLike(n) || ts.isClassLike(n) || ts.isImportClause(n) || ts.isImportSpecifier(n) || ts.isNamespaceImport(n)))
      bound.set(name.text, (bound.get(name.text) ?? 0) + 1);
    if (ts.isVariableDeclaration(n) && n.initializer && ts.isIdentifier(n.name) && n.parent.flags & ts.NodeFlags.Const && n.parent.parent.parent === file) constants.set(n.name.text, n.initializer);
  };
  const plain = (n: ts.Expression): string | null => { n = bare(n); return ts.isStringLiteralLike(n) && n.text !== "" && !n.text.includes("\\") ? n.text : null; };
  /** A path from the folder of this file; `file` until `dirname` takes the name off. Null when any part is computed. */
  const place = (n: ts.Expression, depth = 0): { path: string; file: boolean } | null => {
    n = bare(n);
    if (depth > MAX_DEPTH) return null;
    const own = { path: OWN, file: true }, folder = { path: ".", file: false };
    if (ts.isIdentifier(n)) {
      if (n.text === "__filename" || n.text === "__dirname") return bound.has(n.text) && constants.has(n.text) === false ? null : constants.has(n.text) ? constant(n.text, depth) : n.text === "__filename" ? own : folder;
      return constant(n.text, depth);
    }
    if (ts.isPropertyAccessExpression(n)) {
      if (ts.isMetaProperty(n.expression)) return n.name.text === "dirname" ? folder : n.name.text === "filename" || n.name.text === "url" ? own : null;
      return n.name.text === "pathname" || n.name.text === "href" ? place(n.expression, depth + 1) : null;
    }
    if (ts.isNewExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "URL" && n.arguments?.length === 2) {
      const to = plain(n.arguments[0]!), from = place(n.arguments[1]!, depth + 1);
      // A scheme, a query or an escape is no plain path.
      if (to === null || !from || /^\/|^[a-z][a-z0-9+.-]*:|[?#%]/i.test(to)) return null;
      return { path: posix.join(from.file ? posix.dirname(from.path) : from.path, to), file: !to.endsWith("/") };
    }
    if (ts.isCallExpression(n)) {
      const name = nameOf(n.expression), args = n.arguments;
      if (name === "fileURLToPath" && args.length === 1) return place(args[0]!, depth + 1);
      if (name === "dirname" && args.length === 1) { const p = place(args[0]!, depth + 1); return p && { path: posix.dirname(p.path === "." || p.path.endsWith("..") ? `${p.path}/x/..` : p.path), file: false }; }
      if ((name === "join" || name === "resolve") && args.length > 0) {
        const from = place(args[0]!, depth + 1), rest = args.slice(1).map(plain);
        if (!from || rest.some((r) => r === null || (name === "resolve" && r.startsWith("/")))) return null;
        return { path: posix.join(from.path, ...rest as string[]), file: from.file && rest.length === 0 };
      }
    }
    return null;
  };
  const constant = (name: string, depth: number): { path: string; file: boolean } | null => {
    const value = bound.get(name) === 1 ? constants.get(name) : undefined;
    return value ? place(value, depth + 1) : null;
  };
  // A path from the folder of the file begins with a dot, one from anywhere else never does.
  const add = (n: ts.Node, to: string, from: "folder" | "anywhere", starts: boolean): void => {
    // Half a character can't be sent, and no path in Git has one.
    if (to.includes(OWN) || !to.isWellFormed()) return;
    if (paths.length >= MAX_PATHS) { partial = true; return; }
    to = from === "anywhere" || to.startsWith("../") || to.startsWith("./") ? to : `./${to}`; if (to.length <= MAX_PATH) paths.push({ as: "path", at: n.getStart(file), path: to, from, starts });
  };

  /** The pieces of a string, of a template and of a sum of both. What is computed is a hole. */
  const pieces = (whole: ts.Expression): ([number, number] | null)[] => {
    const out: ([number, number] | null)[] = [], open = [whole];
    for (let next = open.pop(); next; next = open.pop()) {
      const n = bare(next);
      if (ts.isStringLiteralLike(n)) out.push([n.getStart(file) + 1, n.end - 1]);
      else if (ts.isTemplateExpression(n)) {
        out.push([n.head.getStart(file) + 1, n.head.end - 2]);
        for (const s of n.templateSpans) out.push(null, [s.literal.getStart(file) + 1, s.literal.end - (ts.isTemplateTail(s.literal) ? 1 : 2)]);
      } else if (isPlus(n)) open.push(n.right, n.left);
      else out.push(null);
    }
    return out;
  };
  const first = (n: ts.Expression): ts.Expression => { n = bare(n); while (isPlus(n)) n = bare(n.left); return n; };
  const walkAll = (visit: (n: ts.Node) => boolean): void => {
    const open: ts.Node[] = [file];
    for (let n = open.pop(); n; n = open.pop()) if (visit(n)) { const below: ts.Node[] = []; ts.forEachChild(n, (c) => { below.push(c); }); for (let i = below.length - 1; i >= 0; i--) open.push(below[i]!); }
  };
  walkAll((n) => { bind(n); return true; });
  const inSum = (n: ts.Node): boolean => { let p = n.parent; while (ts.isParenthesizedExpression(p)) p = p.parent; return isPlus(p); };
  walkAll((n) => {
    if ((isText(n) || isPlus(n)) && !inSum(n)) {
      const head = first(n as ts.Expression);
      if (isText(head) && QUERY.test(ts.isTemplateExpression(head) ? head.head.text + (/\s$/.test(head.head.text) ? "" : " ") : `${head.text} `)) {
        const parts = pieces(n as ts.Expression);
        // A string that never ends has no last character to take off.
        if (parts.some((p) => p && (p[0] > p[1] || !/^(?:['"`]|\$\{)/.test(source.slice(p[1], p[1] + 2))))) { partial = true; return true; }
        if ((count += parts.length) > MAX_PARTS) partial = true; else texts.push({ parts });
        // A template can hold another string in one of its holes. It is looked at by itself below.
      }
    }
    if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier)) {
      const to = /^(\.{1,2}\/[^?]+)\?(?:raw|url)$/.exec(n.moduleSpecifier.text);
      if (to) add(n.moduleSpecifier, to[1]!, "folder", false);
    }
    if (ts.isNewExpression(n) || ts.isCallExpression(n)) {
      const whole = place(n);
      if (whole) {
        let p = n.parent;
        while (ts.isPropertyAccessExpression(p) && /^(?:pathname|href)$/.test(p.name.text)) p = p.parent;
        const call = ts.isCallExpression(p) ? p : ts.isArrayLiteralExpression(p) && ts.isCallExpression(p.parent) ? p.parent : null;
        // The outermost expression says it; `fileURLToPath(new URL(…))` is one path and not two.
        add(n, whole.path, "folder", call !== null && STARTS.has(nameOf(call.expression)));
        return false;
      }
    }
    if (ts.isCallExpression(n)) {
      const name = nameOf(n.expression), starts = STARTS.has(name);
      if (starts || READS.has(name)) {
        const given = starts ? n.arguments.flatMap((a) => (ts.isArrayLiteralExpression(a) ? [...a.elements] : [a])) : n.arguments.slice(0, 1);
        for (const a of given) {
          const to = plain(a as ts.Expression), whole = to === null && ts.isIdentifier(bare(a as ts.Expression)) ? place(a as ts.Expression) : null;
          // Without a folder it is as likely the name of a program or an option.
          if (to !== null && /^(?:\.\/)?[^/.-][^/]*\/(?:.*\/)?[^/]+\.[a-z]+$|^(?:\.\/)?\.[^/.][^/]*\/(?:.*\/)?[^/]+\.[a-z]+$/.test(to)) add(a, to.replace(/^\.\//, ""), "anywhere", starts);
          else if (whole && starts) add(a, whole.path, "folder", true);
        }
      }
    }
    return true;
  });
  return { found: inBytes(source, texts, paths), partial };
}

/** TypeScript counts UTF-16 units; the other side counts bytes. */
function inBytes(source: string, texts: readonly { parts: readonly ([number, number] | null)[] }[], paths: readonly FoundPath[]): Found[] {
  const wanted = [...new Set([...texts.flatMap((t) => t.parts.flatMap((p) => p ?? [])), ...paths.map((p) => p.at)])].sort((a, b) => a - b), at = new Map<number, number>();
  let from = 0, bytes = 0;
  for (const w of wanted) { bytes += Buffer.byteLength(source.slice(from, w)); from = w; at.set(w, bytes); }
  // In order and without one inside another: a string in a hole of another one is left out.
  let end = -1;
  const apart = texts.map((t) => ({ parts: t.parts.map((p) => (p ? [at.get(p[0])!, at.get(p[1])!] as const : null)) })).sort((a, b) => a.parts.find((p) => p)![0] - b.parts.find((p) => p)![0])
    .filter((t) => { const own = t.parts.filter((p) => p !== null); if (own[0]![0] < end) return false; end = own.at(-1)![1]; return true; });
  return [...apart.map((t) => ({ as: "text", parts: t.parts }) as const), ...paths.map((p) => ({ ...p, at: at.get(p.at)! }))];
}
