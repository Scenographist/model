// Finds network code, shared tokens and product imports in connector code. A
// development check: it needs the TypeScript compiler, and nothing at run time
// imports it. It catches mistakes. Code that hides on purpose needs a reviewer.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';
import { isPlainObject } from '../../../core/json-schema.ts';

export type Rule = 'network-module' | 'network-global' | 'process-module' | 'dynamic-code' | 'dynamic-import' | 'package' | 'provider-package' | 'product-import' | 'outside-import' | 'environment' | 'shared-token';
export interface Finding { readonly file: string; readonly line: number; readonly rule: Rule; readonly what: string }
/** A finding that was looked at. It stops counting only for that file and rule. */
export interface Exception { readonly file: string; readonly rule: Rule; readonly reason: string }

/** Node modules that connector code may use. Everything else is refused. */
const NODE_ALLOWED = ['assert', 'assert/strict', 'async_hooks', 'buffer', 'crypto', 'events', 'fs', 'fs/promises', 'os', 'path', 'path/posix', 'perf_hooks', 'readline', 'readline/promises', 'sqlite', 'stream', 'stream/promises', 'stream/web', 'string_decoder', 'timers', 'timers/promises', 'url', 'util', 'util/types', 'zlib'];
const NODE_NETWORK = /^(net|tls|http|https|http2|dgram|dns|dns\/promises|quic|inspector|inspector\/promises|_\w+)$/;
const PROVIDER = /^(cloudflare|cf|wrangler|miniflare|workerd|cloudflare:.*|@cloudflare\/.*|@pulumi\/.*|cdktf.*)(\/|$)/;
const NETWORK_GLOBALS = ['fetch', 'WebSocket', 'WebSocketStream', 'EventSource', 'XMLHttpRequest', 'navigator'];
const CODE_GLOBALS = ['eval', 'Function', 'globalThis', 'global', 'require', 'module', 'WebAssembly'];
/** The parts of `process` that hold no state of the machine and load no code. */
const PROCESS_ALLOWED = ['argv', 'exitCode', 'stdin', 'stdout', 'stderr', 'hrtime', 'exit', 'cwd', 'pid', 'platform', 'arch', 'uptime', 'nextTick', 'memoryUsage', 'cpuUsage', 'versions', 'version', 'on', 'once', 'off'];
const GLOBALS = [...NETWORK_GLOBALS, ...CODE_GLOBALS, 'process'];
const NATIVE = /^(load|enableLoad|allow)Extension$/;
const TOKEN = /(^|[^A-Za-z0-9_])(CLOUDFLARE|CF)_(API_TOKEN|TOKEN|API_KEY|GLOBAL_API_KEY|API_USER|EMAIL|ACCOUNT_ID|ACCESS_CLIENT_ID|ACCESS_CLIENT_SECRET)(?![A-Za-z0-9_])/;
const TOKEN_FILE = /(^|\/)\.(wrangler|dev\.vars|env)(\/|\.|$)/;

/** What this scan reads. */
const SCANNED = /\.([cm]?[jt]s|tsx|jsx)$/;

const slashes = (p: string): string => p.replaceAll('\\', '/');

/** What Node resolves a relative name to, with its dots, percent signs and backslashes read as Node reads them. */
function target(root: string, file: string, name: string): string | null {
  try { return slashes(relative(root, fileURLToPath(new URL(name, pathToFileURL(join(root, file)))))); } catch { return null; }
}

function moduleRule(root: string, file: string, name: string): Rule | null {
  if (/^[./\\]/.test(name)) {
    const to = target(root, file, name);
    if (to === null || to.startsWith('..') || !to.startsWith('src/')) return 'outside-import';
    if (to.startsWith('src/product/')) return 'product-import';
    // Node also runs a file without an extension, and loads native code. This scan would not see either.
    return /^src\/(cloudflare|core)\//.test(to) && (SCANNED.test(to) || to.endsWith('.json')) ? null : 'outside-import';
  }
  if (PROVIDER.test(name)) return 'provider-package';
  if (/^(@?scenographist\/|file:|https?:|data:|#)/.test(name)) return 'product-import';
  if (name.startsWith('node:')) {
    const bare = name.slice(5);
    return NODE_ALLOWED.includes(bare) ? null : NODE_NETWORK.test(bare) ? 'network-module' : 'process-module';
  }
  return 'package';
}

/** Whether an identifier stands for a value here, and is not the name of a member, a type or a label. */
function isValueUse(node: ts.Identifier): boolean {
  const p = node.parent;
  if (ts.isPropertyAccessExpression(p)) return p.expression === node;
  if (ts.isQualifiedName(p) || ts.isTypeReferenceNode(p) || ts.isTypeQueryNode(p) || ts.isLiteralTypeNode(p) || ts.isImportSpecifier(p) || ts.isExportSpecifier(p) || ts.isLabeledStatement(p) || ts.isBreakOrContinueStatement(p) || ts.isMetaProperty(p)) return false;
  if (ts.isBindingElement(p) && p.propertyName === node) return false;
  if ((ts.isVariableDeclaration(p) || ts.isFunctionDeclaration(p) || ts.isClassDeclaration(p) || ts.isInterfaceDeclaration(p) || ts.isTypeAliasDeclaration(p) || ts.isTypeParameterDeclaration(p) || ts.isParameter(p)) && p.name === node) return false;
  if ((ts.isPropertyAssignment(p) || ts.isPropertyDeclaration(p) || ts.isPropertySignature(p) || ts.isMethodDeclaration(p) || ts.isMethodSignature(p) || ts.isEnumMember(p) || ts.isAccessor(p) || ts.isNamedTupleMember(p) || ts.isTypePredicateNode(p) || ts.isNamespaceExport(p)) && (p as { name?: ts.Node }).name === node) return false;
  if (ts.isExpressionWithTypeArguments(p) && ts.isHeritageClause(p.parent)) return p.parent.token === ts.SyntaxKind.ExtendsKeyword && ts.isClassLike(p.parent.parent);
  // Asking whether something exists, or what made a value, gives nobody the thing itself.
  return !(ts.isTypeOfExpression(p) || (ts.isBinaryExpression(p) && p.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword && p.right === node));
}

/** One file with its names resolved. Nothing else is read, so a name without a declaration here is a global one. */
function resolved(file: string, text: string): { readonly source: ts.SourceFile; readonly isLocal: (node: ts.Identifier) => boolean } {
  // JavaScript is read as TypeScript too, which gives `require` and `module` no meaning of their own.
  const kind = /\.[jt]sx$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const name = '/scanned.ts', source = ts.createSourceFile(name, text, ts.ScriptTarget.ESNext, true, kind);
  const checker = ts.createProgram({
    rootNames: [name], options: { noLib: true, noResolve: true, types: [], target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, allowJs: true },
    host: {
      getSourceFile: (f) => (f === name ? source : undefined), getDefaultLibFileName: () => '/lib.d.ts', writeFile: () => {}, getCurrentDirectory: () => '/', getCanonicalFileName: (f) => f,
      useCaseSensitiveFileNames: () => true, getNewLine: () => '\n', fileExists: (f) => f === name, readFile: () => undefined,
    },
  }).getTypeChecker();
  // `declare` only gives a type to a name that has to exist already, so it does not make one.
  const makes = (d: ts.Declaration): boolean => !(ts.getCombinedModifierFlags(d) & ts.ModifierFlags.Ambient) && !ts.isInterfaceDeclaration(d) && !ts.isTypeAliasDeclaration(d);
  return {
    source,
    isLocal: (node) => {
      const symbol = ts.isShorthandPropertyAssignment(node.parent) ? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(node);
      return Boolean(symbol?.declarations?.some(makes));
    },
  };
}

/** Everything in one file of the connector that crosses the boundary. */
export function scanSource(root: string, file: string, text: string): Finding[] {
  const { source, isLocal } = resolved(file, text);
  const out: Finding[] = [];
  const add = (node: ts.Node, rule: Rule | null, what: string): void => { if (rule) out.push({ file, line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1, rule, what }); };
  const load = (node: ts.Node, name: ts.Node | undefined): void => {
    if (name && ts.isStringLiteralLike(name)) add(node, moduleRule(root, file, name.text), name.text);
    else add(node, 'dynamic-import', 'an import whose name is computed');
  };
  for (const r of source.typeReferenceDirectives) add(source, moduleRule(root, file, r.fileName), r.fileName);
  for (const r of source.referencedFiles) add(source, moduleRule(root, file, r.fileName.startsWith('.') || r.fileName.startsWith('/') ? r.fileName : `./${r.fileName}`), r.fileName);
  const visit = (node: ts.Node): void => {
    // `import type` counts too: the package would have to be installed.
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) load(node, node.moduleSpecifier);
    else if (ts.isImportTypeNode(node)) load(node, ts.isLiteralTypeNode(node.argument) ? node.argument.literal : undefined);
    else if (ts.isImportEqualsDeclaration(node)) load(node, ts.isExternalModuleReference(node.moduleReference) ? node.moduleReference.expression : undefined);
    else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) load(node, node.arguments[0]);
    else if (ts.isIdentifier(node) && GLOBALS.includes(node.text) && isValueUse(node) && !isLocal(node)) {
      const p = node.parent;
      if (NETWORK_GLOBALS.includes(node.text)) add(node, 'network-global', node.text);
      else if (CODE_GLOBALS.includes(node.text)) add(node, 'dynamic-code', node.text);
      else if (!(ts.isPropertyAccessExpression(p) && PROCESS_ALLOWED.includes(p.name.text))) add(node, 'environment', 'process');
    }
    const word = ts.isIdentifier(node) || ts.isPrivateIdentifier(node) || ts.isStringLiteralLike(node) || ts.isRegularExpressionLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node) ? node.text : '';
    // A database can load native code by itself.
    if (NATIVE.test(word)) add(node, 'dynamic-code', word);
    if (TOKEN.test(word) || (!ts.isIdentifier(node) && !ts.isRegularExpressionLiteral(node) && TOKEN_FILE.test(word))) add(node, 'shared-token', 'the name of an ambient credential');
    ts.forEachChild(node, visit);
  };
  visit(source);
  return out;
}

/**
 * The imports of one file, with null for each place where code gets at something
 * whose name cannot be read here: a computed import, `eval`, `require`,
 * `process.getBuiltinModule` or the network. For the build graph of a package (#106).
 */
export function importsOf(text: string): (string | null)[] {
  const out: (string | null)[] = scanSource('/', 'src/cloudflare/x.ts', text).filter((f) => ['dynamic-import', 'dynamic-code', 'environment', 'network-global'].includes(f.rule)).map(() => null);
  const visit = (node: ts.Node): void => {
    const name = (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) ? node.moduleSpecifier : ts.isImportTypeNode(node) ? (ts.isLiteralTypeNode(node.argument) ? node.argument.literal : undefined)
      : ts.isExternalModuleReference(node) ? node.expression : ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword ? node.arguments[0] : undefined;
    if (name && ts.isStringLiteralLike(name)) out.push(name.text);
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile('x.ts', text, ts.ScriptTarget.ESNext, true));
  return out;
}

interface Found { readonly files: readonly string[]; readonly links: readonly string[] }
/** Every file under a folder. Installed packages, other checkouts and the data of git are not ours to scan. */
function walk(root: string, dir = ''): Found {
  const files: string[] = [], links: string[] = [];
  for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
    const path = dir ? `${dir}/${e.name}` : e.name;
    if (e.isSymbolicLink()) links.push(path);
    else if (e.isFile()) files.push(path);
    else if (e.isDirectory() && e.name !== 'node_modules' && !(dir === '' && e.name.startsWith('.'))) { const below = walk(root, path); files.push(...below.files); links.push(...below.links); }
  }
  return { files: files.sort(), links: links.sort() };
}
const runsNode = (text: string): boolean => /^#!.*\b(node|bun|deno|tsx)\b/.test(text);

/** Scans all of src/cloudflare, and src/core, which it may import. Everywhere else, tests included, only provider packages are looked for. */
export function scanBoundary(root: string, exceptions: readonly Exception[] = []): Finding[] {
  const { files, links } = walk(root), ours = /^src\/(cloudflare|core)\//;
  if (!files.some((f) => f.startsWith('src/cloudflare/') && SCANNED.test(f))) throw new Error('there is no connector code under this root');
  // What a link leads to is not scanned under this name.
  const out: Finding[] = links.filter((f) => ours.test(f) || f === 'src').map((file) => ({ file, line: 1, rule: 'outside-import', what: 'a symbolic link' }));
  for (const file of files) {
    const named = SCANNED.test(file);
    if (!named && /\.[^/]*$/.test(file)) continue;
    const text = readFileSync(join(root, file), 'utf8');
    if (!named && !runsNode(text)) continue;
    const found = scanSource(root, file, text);
    out.push(...(ours.test(file) ? found : found.filter((x) => x.rule === 'provider-package')));
  }
  return out.filter((f) => !exceptions.some((e) => e.file === f.file && e.rule === f.rule && e.reason !== ''));
}

/** A place to get a provider package from that does not say so in its key: an address, a repository, an alias. */
const FROM = /(^|[/:@\s"'=;&|(])(@cloudflare\/|(cloudflare|cloudflare-typescript|wrangler|miniflare|workerd)([/@#.\s"';&|)]|-[0-9]|$))/i;

/** What the product's own modules import, at the versions of docs/decisions/0002-runtime-dependencies.md. Connector code may not import them: see the rule `package`. */
const RUNTIME: ReadonlySet<string> = new Set(['polygon-clipping@0.15.7', 'typescript@5.9.3', 'zod@4.6.7']);

/** Provider packages and runtime dependencies without a decision, in a package manifest or lockfile. Provider packages also in its scripts and at any depth. */
export function scanManifest(manifest: unknown): string[] {
  if (!isPlainObject(manifest)) return ['the manifest is not an object'];
  const out = new Set<string>();
  const provider = (name: string): void => { if (PROVIDER.test(name)) out.add(`${name}: provider package`); };
  // A list of packages: the name counts, and so does the place of one that hides its name.
  const group = (g: unknown): void => {
    for (const [name, v] of Object.entries(isPlainObject(g) ? g : {})) {
      provider(name.replace(/(?<=.)@[^/]*$/, ''));
      if (isPlainObject(v)) group(v);
      else if (typeof v === 'string' && !PROVIDER.test(name)) { const alias = /^npm:(@?[^@]+)/.exec(v)?.[1]; if (alias) provider(alias); else if (/[:/]/.test(v) && FROM.test(v)) out.add(`${name}: provider package from another place`); }
    }
  };
  const groups = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies', 'overrides', 'resolutions'];
  const all = (m: Record<string, unknown>): void => { for (const k of groups) group(m[k]); for (const k of ['bundleDependencies', 'bundledDependencies']) if (Array.isArray(m[k])) m[k].map(String).forEach(provider); };
  all(manifest);
  for (const [k, v] of Object.entries(isPlainObject(manifest['packages']) ? manifest['packages'] : {})) {
    const name = k.split('node_modules/').at(-1)!;
    provider(name);
    if (!isPlainObject(v)) continue;
    if (k !== '' && typeof v['name'] === 'string') provider(v['name']);
    if (k !== '' && !PROVIDER.test(name) && !PROVIDER.test(String(v['name'] ?? '')) && typeof v['resolved'] === 'string' && FROM.test(v['resolved'])) out.add(`${name}: provider package from another place`);
    all(v);
  }
  for (const [name, v] of Object.entries(isPlainObject(manifest['scripts']) ? manifest['scripts'] : {})) if (typeof v === 'string' && FROM.test(v)) out.add(`the script ${name}: provider package`);
  for (const [n, v] of Object.entries(isPlainObject(manifest['dependencies']) ? manifest['dependencies'] : {})) if (!RUNTIME.has(`${n}@${String(v)}`)) out.add(`${n}: runtime dependency`);
  return [...out].sort();
}
