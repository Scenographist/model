// Finds network code, shared tokens and product imports in connector code. A
// development check: it needs the TypeScript compiler, and nothing at run time
// imports it. It catches mistakes. Code that hides on purpose needs a reviewer.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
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
const TOKEN = /(^|[^A-Za-z0-9_])(CLOUDFLARE|CF)_(API_TOKEN|TOKEN|API_KEY|GLOBAL_API_KEY|API_USER|EMAIL|ACCOUNT_ID|ACCESS_CLIENT_ID|ACCESS_CLIENT_SECRET)(?![A-Za-z0-9_])/;
const TOKEN_FILE = /(^|\/)\.(wrangler|dev\.vars|env)(\/|\.|$)/;

const slashes = (p: string): string => p.replaceAll('\\', '/');

function moduleRule(root: string, file: string, name: string): Rule | null {
  if (name.startsWith('.') || name.startsWith('/')) {
    const target = slashes(relative(root, resolve(root, dirname(file), name)));
    if (target.startsWith('..') || !target.startsWith('src/')) return 'outside-import';
    if (target.startsWith('src/product/')) return 'product-import';
    return target.startsWith('src/cloudflare/') || target.startsWith('src/core/') ? null : 'outside-import';
  }
  if (PROVIDER.test(name)) return 'provider-package';
  if (/^(@?scenographist\/|file:|https?:|data:|#)/.test(name)) return 'product-import';
  if (name.startsWith('node:')) {
    const bare = name.slice(5);
    return NODE_ALLOWED.includes(bare) ? null : NODE_NETWORK.test(bare) ? 'network-module' : 'process-module';
  }
  return 'package';
}

/** Whether an identifier is a use of a value, and not a name in a member, a type or a declaration. */
function isValueUse(node: ts.Identifier): boolean {
  const p = node.parent;
  if (ts.isBindingElement(p) ? p.propertyName === node || p.name === node : (ts.isParameter(p) || ts.isVariableDeclaration(p) || ts.isFunctionDeclaration(p) || ts.isFunctionExpression(p) || ts.isClassDeclaration(p) || ts.isAccessor(p) || ts.isImportClause(p) || ts.isNamespaceImport(p)) && p.name === node) return false;
  if (ts.isPropertyAccessExpression(p)) return p.expression === node;
  if (ts.isQualifiedName(p) || ts.isTypeReferenceNode(p) || ts.isImportSpecifier(p) || ts.isExportSpecifier(p) || ts.isLabeledStatement(p)) return false;
  if ((ts.isPropertyAssignment(p) || ts.isPropertyDeclaration(p) || ts.isPropertySignature(p) || ts.isMethodDeclaration(p) || ts.isMethodSignature(p) || ts.isEnumMember(p)) && p.name === node) return false;
  return !(ts.isTypeQueryNode(p) || ts.isLiteralTypeNode(p));
}

/** Everything in one file of the connector that crosses the boundary. */
export function scanSource(root: string, file: string, text: string): Finding[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.ESNext, true);
  const out: Finding[] = [];
  const add = (node: ts.Node, rule: Rule | null, what: string): void => { if (rule) out.push({ file, line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1, rule, what }); };
  const load = (node: ts.Node, name: ts.Node | undefined): void => {
    if (name && ts.isStringLiteralLike(name)) add(node, moduleRule(root, file, name.text), name.text);
    else add(node, 'dynamic-import', 'an import whose name is computed');
  };
  // A name that the file declares itself is not the global one. This holds only for names that are also ordinary words.
  const local = new Set<string>();
  const declare = (node: ts.Node): void => {
    if ((ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isBindingElement(node) || ts.isFunctionDeclaration(node)) && node.name && ts.isIdentifier(node.name) && ['module', 'global'].includes(node.name.text)) local.add(node.name.text);
    ts.forEachChild(node, declare);
  };
  declare(source);
  for (const r of source.typeReferenceDirectives) add(source, moduleRule(root, file, r.fileName), r.fileName);
  for (const r of source.referencedFiles) add(source, moduleRule(root, file, r.fileName.startsWith('.') || r.fileName.startsWith('/') ? r.fileName : `./${r.fileName}`), r.fileName);
  const visit = (node: ts.Node): void => {
    // `import type` counts too: the package would have to be installed.
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) load(node, node.moduleSpecifier);
    else if (ts.isImportTypeNode(node)) load(node, ts.isLiteralTypeNode(node.argument) ? node.argument.literal : undefined);
    else if (ts.isImportEqualsDeclaration(node)) load(node, ts.isExternalModuleReference(node.moduleReference) ? node.moduleReference.expression : undefined);
    else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) load(node, node.arguments[0]);
    else if (ts.isIdentifier(node) && isValueUse(node)) {
      if (NETWORK_GLOBALS.includes(node.text)) add(node, 'network-global', node.text);
      else if (CODE_GLOBALS.includes(node.text) && !local.has(node.text)) add(node, 'dynamic-code', node.text);
      else if (node.text === 'process') {
        const p = node.parent;
        if (!(ts.isPropertyAccessExpression(p) && PROCESS_ALLOWED.includes(p.name.text))) add(node, 'environment', 'process');
      }
    }
    const word = ts.isIdentifier(node) || ts.isPrivateIdentifier(node) || ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node) ? node.text : '';
    if (TOKEN.test(word) || (!ts.isIdentifier(node) && TOKEN_FILE.test(word))) add(node, 'shared-token', 'the name of an ambient credential');
    ts.forEachChild(node, visit);
  };
  visit(source);
  return out;
}

const sources = (dir: string): string[] => {
  try { return (readdirSync(dir, { recursive: true }) as string[]).map(slashes).filter((f) => /\.([cm]?[jt]s|tsx|jsx)$/.test(f)).sort(); } catch { return []; }
};

/** Scans all of src/cloudflare, and src/core, which it may import. Everywhere else, tests included, only provider packages are looked for. */
export function scanBoundary(root: string, exceptions: readonly Exception[] = []): Finding[] {
  const out: Finding[] = [];
  if (!sources(join(root, 'src/cloudflare')).length) throw new Error('there is no connector code under this root');
  for (const top of ['src', 'bin', 'scripts', 'tests']) for (const f of sources(join(root, top))) {
    const file = `${top}/${f}`;
    const found = scanSource(root, file, readFileSync(join(root, file), 'utf8'));
    out.push(...(/^src\/(cloudflare|core)\//.test(file) ? found : found.filter((x) => x.rule === 'provider-package')));
  }
  return out.filter((f) => !exceptions.some((e) => e.file === f.file && e.rule === f.rule && e.reason !== ''));
}

/** Provider packages in a package manifest or lockfile. */
export function scanManifest(manifest: unknown): string[] {
  if (!isPlainObject(manifest)) return ['the manifest is not an object'];
  const groups = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies', 'overrides'].map((k) => (isPlainObject(manifest[k]) ? manifest[k] : {}));
  const alias = (v: unknown): string[] => { const m = typeof v === 'string' ? /^npm:(@?[^@]+)/.exec(v) : null; return m ? [m[1]!] : []; };
  const direct = [...groups.flatMap((g) => Object.entries(g).flatMap(([k, v]) => [k, ...alias(v)])), ...['bundleDependencies', 'bundledDependencies'].flatMap((k) => (Array.isArray(manifest[k]) ? manifest[k].map(String) : []))];
  const locked = Object.entries(isPlainObject(manifest['packages']) ? manifest['packages'] : {}).flatMap(([k, v]) => [k.split('node_modules/').at(-1)!, ...(isPlainObject(v) && typeof v['name'] === 'string' && k !== '' ? [v['name']] : [])]);
  const runtime = Object.keys(groups[0]!);
  return [...new Set([...direct, ...locked].filter((n) => PROVIDER.test(n)).map((n) => `${n}: provider package`)), ...runtime.map((n) => `${n}: runtime dependency`)].sort();
}
