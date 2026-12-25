/**
 * Who refers to a declaration. The TypeScript checker binds names over pinned
 * blobs, so shadowed names, aliases, re-exports and namespace imports are told
 * apart by binding and not by spelling. No library or package types are
 * loaded, so some member calls cannot be bound; they are returned as
 * unresolved and never guessed.
 */
import ts from "typescript";
import { languageOf, Refusal, resolveLocal, type GitObjectReader } from "../product/index.ts";

export type ReferenceKind = "call" | "construct" | "render" | "type" | "value" | "re-export";
export interface RawReference { readonly path: string; readonly line: number; readonly kind: ReferenceKind }
export interface RawUnresolved { readonly path: string; readonly line: number; readonly reason: string; readonly detail: string }
export interface Target { readonly path: string; readonly name: string; readonly lines: readonly number[] }

const ROOT = "/pinned/";
const inside = (file: string) => file.startsWith(ROOT) ? file.slice(ROOT.length) : null;

/** `await import("./x")`, with or without parentheses. */
function awaitedImport(node: ts.Node | undefined): ts.StringLiteral | null {
  let at = node;
  while (at && ts.isParenthesizedExpression(at)) at = at.expression;
  if (at && ts.isAwaitExpression(at)) at = at.expression;
  else return null;
  return ts.isCallExpression(at) && at.expression.kind === ts.SyntaxKind.ImportKeyword && at.arguments[0] && ts.isStringLiteral(at.arguments[0]) ? at.arguments[0] : null;
}

export class ReferenceFinder {
  readonly #reader: GitObjectReader;
  readonly #program: ts.Program;
  readonly #checker: ts.TypeChecker;
  readonly #files: readonly { path: string; sf: ts.SourceFile }[];

  constructor(reader: GitObjectReader, paths: readonly string[]) {
    this.#reader = reader;
    const usable = paths.filter((p) => languageOf(p) === "ts");
    reader.prefetch(usable);
    const options: ts.CompilerOptions = {
      target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
      jsx: ts.JsxEmit.Preserve, allowJs: true, noLib: true, types: [], noEmit: true, strict: true,
    };
    const known = new Set(usable);
    const host: ts.CompilerHost = {
      getSourceFile: (name, version) => {
        const path = inside(name);
        return path && known.has(path) ? ts.createSourceFile(name, reader.text(path), version, true) : undefined;
      },
      getDefaultLibFileName: () => "lib.d.ts", writeFile: () => { throw new Refusal("read-only", "the index never writes"); },
      getCurrentDirectory: () => ROOT, getCanonicalFileName: (f) => f, useCaseSensitiveFileNames: () => true, getNewLine: () => "\n",
      fileExists: (name) => known.has(inside(name) ?? ""), readFile: () => undefined,
      resolveModuleNameLiterals: (names, containing) => names.map(({ text }) => {
        const from = inside(containing);
        const hit = from ? resolveLocal(from, text, reader) : null;
        return { resolvedModule: hit && known.has(hit) ? { resolvedFileName: ROOT + hit, extension: hit.slice(hit.lastIndexOf(".")), isExternalLibraryImport: false } : undefined };
      }),
    };
    this.#program = ts.createProgram({ rootNames: usable.map((p) => ROOT + p), options, host });
    this.#checker = this.#program.getTypeChecker();
    this.#files = usable.map((path) => ({ path, sf: this.#program.getSourceFile(ROOT + path)! }));
  }

  has(path: string): boolean {
    return this.#files.some((f) => f.path === path);
  }

  #lineOf(node: ts.Node): number {
    const sf = node.getSourceFile();
    return sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
  }
  #final(symbol: ts.Symbol | undefined): ts.Symbol | undefined {
    return symbol && symbol.flags & ts.SymbolFlags.Alias ? this.#checker.getAliasedSymbol(symbol) : symbol;
  }
  #moduleOf(literal: ts.StringLiteral): ts.Symbol | undefined {
    const from = inside(literal.getSourceFile().fileName)!;
    const hit = resolveLocal(from, literal.text, this.#reader);
    const sf = hit ? this.#program.getSourceFile(ROOT + hit) : undefined;
    return sf && this.#checker.getSymbolAtLocation(sf);
  }
  #exportOf(module: ts.Symbol | undefined, name: string): ts.Symbol | undefined {
    return module && this.#final(this.#checker.tryGetMemberInModuleExports(name, module));
  }

  /** The checker symbols of a declaration. `Class.member` names a class member. */
  #symbols(target: Target): Set<ts.Symbol> {
    const sf = this.#program.getSourceFile(ROOT + target.path);
    if (!sf) throw new Refusal("unsupported-language", `${target.path} is not part of the TypeScript program`, { path: target.path });
    const member = target.name.includes(".") ? target.name.slice(target.name.indexOf(".") + 1) : null;
    const found = new Set<ts.Symbol>();
    const consider = (name: ts.Node | undefined, holder: ts.Node) => {
      if (!name || !target.lines.includes(this.#lineOf(holder))) return;
      const symbol = this.#checker.getSymbolAtLocation(name);
      if (symbol) found.add(symbol);
    };
    for (const st of sf.statements) {
      if (ts.isVariableStatement(st)) {
        for (const d of st.declarationList.declarations) if (ts.isIdentifier(d.name) && d.name.text === target.name) consider(d.name, d);
      } else if (ts.isClassDeclaration(st) && member && st.name?.text === target.name.slice(0, target.name.indexOf("."))) {
        for (const m of st.members) if (m.name?.getText(sf) === member) consider(m.name, m);
      } else {
        const name = (st as { name?: ts.Node }).name;
        if (name && ts.isIdentifier(name) && name.text === target.name) consider(name, st);
      }
    }
    return found;
  }

  references(target: Target): { references: RawReference[]; unresolved: RawUnresolved[] } {
    const targets = this.#symbols(target);
    const member = target.name.includes(".") ? target.name.slice(target.name.indexOf(".") + 1) : null;
    const references = new Map<string, RawReference>();
    const unresolved = new Map<string, RawUnresolved>();
    const names = new Set([member ?? target.name]);
    const self = this.#program.getSourceFile(ROOT + target.path)!;
    const selfModule = this.#checker.getSymbolAtLocation(self);
    const byDefault = !member && !!this.#exportOf(selfModule, "default") && targets.has(this.#exportOf(selfModule, "default")!);
    // A re-export under another name adds that name, and the files are read again until no name is new.
    for (let size = -1; size !== names.size;) {
      size = names.size;
      for (const { path, sf } of this.#files) {
        const local = new Set(names);
        if (byDefault || [...names].some((n) => sf.text.includes(n))) this.#scan(path, sf, targets, target, member, names, local, references, unresolved);
      }
    }
    const order = (a: { path: string; line: number }, b: { path: string; line: number }) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line);
    return { references: [...references.values()].sort(order), unresolved: [...unresolved.values()].sort(order) };
  }

  #scan(path: string, sf: ts.SourceFile, targets: Set<ts.Symbol>, target: Target, member: string | null, names: Set<string>, local: Set<string>, references: Map<string, RawReference>, unresolved: Map<string, RawUnresolved>): void {
    const mine = new Set(targets);
    const hit = (node: ts.Node, kind: ReferenceKind) => { const line = this.#lineOf(node); references.set(`${path}:${line}:${kind}`, { path, line, kind }); };
    const miss = (node: ts.Node, reason: string, detail: string) => { const line = this.#lineOf(node); unresolved.set(`${path}:${line}:${reason}`, { path, line, reason, detail }); };
    // Local names first: aliases and default imports, and names taken from an awaited import.
    const collect = (n: ts.Node) => {
      if (ts.isImportClause(n) && n.name && mine.has(this.#final(this.#checker.getSymbolAtLocation(n.name))!)) local.add(n.name.text);
      if (ts.isImportSpecifier(n) && mine.has(this.#final(this.#checker.getSymbolAtLocation(n.name))!)) local.add(n.name.text);
      if (ts.isExportSpecifier(n) && mine.has(this.#final(this.#checker.getSymbolAtLocation(n.name))!)) {
        names.add(n.name.text);
        hit(n, "re-export");
      }
      if (ts.isVariableDeclaration(n) && ts.isObjectBindingPattern(n.name)) {
        const literal = awaitedImport(n.initializer);
        if (literal) for (const e of n.name.elements) {
          const wanted = (e.propertyName ?? e.name).getText(sf);
          const from = this.#exportOf(this.#moduleOf(literal), wanted);
          if (from && targets.has(from) && ts.isIdentifier(e.name)) {
            const bound = this.#checker.getSymbolAtLocation(e.name);
            if (bound) { mine.add(bound); local.add(e.name.text); }
          }
        }
      }
      ts.forEachChild(n, collect);
    };
    collect(sf);
    const visit = (n: ts.Node) => {
      if (ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword && !member) this.#dynamic(n, target, miss);
      if (ts.isIdentifier(n) && local.has(n.text)) this.#identifier(n, mine, member, hit, miss);
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }

  /** An import() whose result is not destructured or read directly could reach the target in ways that are not followed. */
  #dynamic(call: ts.CallExpression, target: Target, miss: (n: ts.Node, reason: string, detail: string) => void): void {
    const literal = call.arguments[0];
    if (!literal || !ts.isStringLiteral(literal)) return;
    if (resolveLocal(inside(call.getSourceFile().fileName)!, literal.text, this.#reader) !== target.path) return;
    let up: ts.Node = call.parent;
    if (ts.isAwaitExpression(up)) {
      up = up.parent;
      while (ts.isParenthesizedExpression(up)) up = up.parent;
      if (ts.isVariableDeclaration(up) && ts.isObjectBindingPattern(up.name)) return;
      if (ts.isPropertyAccessExpression(up)) return;
    }
    miss(call, "dynamic-import", `the module is imported at run time and its use is not followed`);
  }

  #identifier(id: ts.Identifier, targets: Set<ts.Symbol>, member: string | null, hit: (n: ts.Node, kind: ReferenceKind) => void, miss: (n: ts.Node, reason: string, detail: string) => void): void {
    const parent = id.parent;
    if (ts.isImportSpecifier(parent) || ts.isImportClause(parent) || ts.isNamespaceImport(parent) || ts.isExportSpecifier(parent) || ts.isExportAssignment(parent)) return;
    let symbol = ts.isShorthandPropertyAssignment(parent) ? this.#checker.getShorthandAssignmentValueSymbol(parent) : this.#checker.getSymbolAtLocation(id);
    symbol = this.#final(symbol);
    if ((!symbol || !targets.has(symbol)) && ts.isPropertyAccessExpression(parent) && parent.name === id) {
      const literal = awaitedImport(parent.expression);
      if (literal) symbol = this.#exportOf(this.#moduleOf(literal), id.text);
      else if (!symbol && member) return miss(id, "member-unbound", `the receiver of .${id.text} has no known type here`);
    }
    if (!symbol || !targets.has(symbol)) return;
    // The declaration's own name is not a reference to it.
    if (symbol.declarations?.some((d) => (d as { name?: ts.Node }).name === id) || (ts.isBindingElement(parent) && parent.name === id)) return;
    let expression: ts.Node = id;
    while (ts.isPropertyAccessExpression(expression.parent) && expression.parent.name === expression) expression = expression.parent;
    const holder = expression.parent;
    const kind: ReferenceKind =
      ts.isCallExpression(holder) && holder.expression === expression ? "call"
      : ts.isNewExpression(holder) && holder.expression === expression ? "construct"
      : (ts.isJsxOpeningElement(holder) || ts.isJsxSelfClosingElement(holder)) && holder.tagName === expression ? "render"
      : ts.isJsxClosingElement(holder) ? "render"
      : ts.isPartOfTypeNode(id) || ts.isTypeQueryNode(holder) || ts.isExpressionWithTypeArguments(holder) && ts.isInterfaceDeclaration(holder.parent.parent) ? "type" : "value";
    if (ts.isJsxClosingElement(holder)) return;
    hit(id, kind);
  }

  /** Project declarations named inside one declaration, by binding. */
  uses(target: Target): { path: string; line: number; name: string }[] {
    const sf = this.#program.getSourceFile(ROOT + target.path)!;
    const out = new Map<string, { path: string; line: number; name: string }>();
    const own = this.#symbols(target);
    const visit = (n: ts.Node) => {
      if (ts.isIdentifier(n)) {
        const symbol = this.#final(ts.isShorthandPropertyAssignment(n.parent) ? this.#checker.getShorthandAssignmentValueSymbol(n.parent) : this.#checker.getSymbolAtLocation(n));
        if (symbol && !own.has(symbol)) for (const d of symbol.declarations ?? []) {
          const path = inside(d.getSourceFile().fileName);
          const top = ts.isVariableDeclaration(d) ? d.parent.parent.parent : d.parent;
          if (path && top && (ts.isSourceFile(top) || (ts.isClassDeclaration(top) && ts.isSourceFile(top.parent) && ts.isMethodDeclaration(d)))) {
            const name = ts.isMethodDeclaration(d) ? `${(top as ts.ClassDeclaration).name?.text}.${symbol.name}` : (d as { name?: ts.Node }).name?.getText(d.getSourceFile());
            if (name) out.set(`${path}:${this.#lineOf(d)}:${name}`, { path, line: this.#lineOf(d), name });
          }
        }
      }
      ts.forEachChild(n, visit);
    };
    for (const symbol of own) for (const d of symbol.declarations ?? []) if (d.getSourceFile() === sf) visit(d);
    return [...out.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line));
  }
}
