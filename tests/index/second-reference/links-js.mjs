// Strings and paths of TypeScript and JavaScript, by Babel's parser and Node's own `path` and `URL`.
// usage: node links-js.mjs <root> <pathlist.json> <out.json>, with BABEL_PARSER = the folder of the package @babel/parser
// It evaluates nothing of the files: only the forms that are listed here, with plain strings.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const { parse } = await import(pathToFileURL(path.join(process.env.BABEL_PARSER, 'lib/index.js')).href);
const [root, listFile, out] = process.argv.slice(2), texts = [], paths = [], failed = [];
const strip = (n) => { while (n && /^(TSAsExpression|TSSatisfiesExpression|TSNonNullExpression|ParenthesizedExpression)$/.test(n.type)) n = n.expression; return n; };
const last = (c) => (c?.type === 'Identifier' ? c.name : c?.type === 'MemberExpression' && !c.computed ? c.property.name : '');

for (const p of JSON.parse(fs.readFileSync(listFile, 'utf8'))) {
  const full = path.join(root, p), src = fs.readFileSync(full, 'utf8');
  const plugins = ['decorators', ...(/\.[cm]?tsx?$/.test(p) ? [['typescript', { dts: /\.d\.[cm]?ts$/.test(p) }]] : []), ...(/\.(tsx|jsx|js)$/.test(p) ? ['jsx'] : [])];
  let ast;
  for (const sourceType of ['module', 'script']) try { ast = parse(src, { sourceType, plugins }); break; } catch { /* the next one */ }
  if (!ast) { failed.push(p); continue; }
  const consts = new Map(), times = new Map();
  const names = (n) => { if (!n) return; if (n.type === 'Identifier') times.set(n.name, (times.get(n.name) ?? 0) + 1); else for (const k of ['properties', 'elements', 'value', 'argument', 'left', 'parameter']) [n[k]].flat().forEach((c) => c?.type && names(c)); };
  const each = (n, visit, up = []) => { if (visit(n, up) === false) return; for (const k of Object.keys(n)) if (k !== 'loc' && !/omments$/.test(k)) for (const c of [n[k]].flat()) if (c && typeof c.type === 'string') each(c, visit, [...up.slice(-3), n]); };
  each(ast.program, (n) => {
    if (n.type === 'VariableDeclarator') names(n.id);
    if (n.params) n.params.forEach(names);
    if (/^(FunctionDeclaration|ClassDeclaration|Import.*Specifier)$/.test(n.type)) names(n.id ?? n.local);
    if (n.type === 'CatchClause') names(n.param);
  });
  for (const s of ast.program.body) { const d = s.type === 'ExportNamedDeclaration' ? s.declaration : s; if (d?.type === 'VariableDeclaration' && d.kind === 'const') for (const v of d.declarations) if (v.id.type === 'Identifier') consts.set(v.id.name, v.init); }
  const plain = (n) => { n = strip(n); return n?.type === 'StringLiteral' ? n.value : n?.type === 'TemplateLiteral' && !n.expressions.length ? n.quasis[0].value.cooked : null; };
  const value = (n) => { // an absolute path or a file URL, as the program would have it
    n = strip(n);
    if (!n) return null;
    if (n.type === 'Identifier') { if (!times.has(n.name)) { if (n.name === '__dirname') return path.dirname(full); if (n.name === '__filename') return full; } return times.get(n.name) === 1 && consts.has(n.name) ? value(consts.get(n.name)) : null; }
    if (n.type === 'MemberExpression' && !n.computed) {
      if (n.object.type === 'MetaProperty') return { dirname: path.dirname(full), filename: full, url: pathToFileURL(full) }[n.property.name] ?? null;
      const v = ['pathname', 'href'].includes(n.property.name) ? value(n.object) : null;
      return v instanceof URL ? (n.property.name === 'href' ? v : v.pathname) : null;
    }
    if (n.type === 'NewExpression' && n.callee.name === 'URL' && n.arguments.length === 2) { const to = plain(n.arguments[0]), from = value(n.arguments[1]); if (to === null || !from) return null; try { const u = new URL(to, from); return u.protocol === 'file:' ? u : null; } catch { return null; } }
    if (n.type !== 'CallExpression') return null;
    const f = last(n.callee), a = n.arguments;
    if (f === 'fileURLToPath' && a.length === 1) { const v = value(a[0]); return v instanceof URL ? fileURLToPath(v) : null; }
    if (f === 'dirname' && a.length === 1) { const v = value(a[0]); return typeof v === 'string' ? path.dirname(v) : null; }
    if ((f === 'join' || f === 'resolve') && a.length) { const v = value(a[0]), more = a.slice(1).map(plain); return typeof v === 'string' && more.every((m) => m !== null) ? path[f](v, ...more) : null; }
    return null;
  };
  const sum = (n, parts) => { n = strip(n);
    if (n.type === 'StringLiteral') parts.push(n.value);
    else if (n.type === 'TemplateLiteral') n.quasis.forEach((q, i) => { if (i) parts.push(null); parts.push(q.value.cooked); });
    else if (n.type === 'BinaryExpression' && n.operator === '+') { sum(n.left, parts); sum(n.right, parts); } else parts.push(null); };
  each(ast.program, (n, up) => {
    const above = up.at(-1), added = above?.type === 'BinaryExpression' && above.operator === '+';
    if (!added && (n.type === 'StringLiteral' || n.type === 'TemplateLiteral' || (n.type === 'BinaryExpression' && n.operator === '+'))) {
      const parts = []; sum(n, parts);
      if (typeof parts[0] === 'string') texts.push({ path: p, line: n.loc.start.line, endLine: n.loc.end.line, parts });
    }
    // `./file?raw` gives the text of a file in Vite.
    if (n.type === 'ImportDeclaration' && /^\.{1,2}\/[^?]+\?(raw|url)$/.test(n.source.value))
      paths.push({ path: p, line: n.source.loc.start.line, to: path.relative(root, path.join(path.dirname(full), n.source.value.split('?')[0])) });
    if (n.type === 'CallExpression' && /^(spawn|spawnSync|execFile|execFileSync|fork)$/.test(last(n.callee)))
      for (const a of n.arguments.flatMap((a) => (a.type === 'ArrayExpression' ? a.elements : [a]))) {
        const v = strip(a)?.type === 'Identifier' ? value(a) : null;
        if (v) paths.push({ path: p, line: a.loc.start.line, to: path.relative(root, v instanceof URL ? fileURLToPath(v) : v) });
      }
    if (n.type === 'NewExpression' || n.type === 'CallExpression') {
      const v = value(n);
      if (v) { const to = path.relative(root, v instanceof URL ? fileURLToPath(v) : v); if (!to.startsWith('..')) paths.push({ path: p, line: n.loc.start.line, to }); return false; }
    }
  });
}
// A file that names itself says nothing about another one, so the index leaves it out.
fs.writeFileSync(out, JSON.stringify({ texts, paths: paths.filter((p) => p.to !== p.path), failed }));
