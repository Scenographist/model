// usage: node enumerate-js.mjs <root> <pathlist.json> <out.json>, with BABEL_PARSER = the folder of the package @babel/parser
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const { parse } = await import(pathToFileURL(path.join(process.env.BABEL_PARSER, 'lib/index.js')).href);
const [root, listFile, out] = process.argv.slice(2);
const res = [];
const pkgType = (p) => { // nearest package.json "type"
  for (let d = path.dirname(p); ; d = path.dirname(d)) {
    const f = path.join(root, d, 'package.json');
    if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, 'utf8')).type ?? 'commonjs';
    if (d === '.') return 'commonjs';
  }
};
for (const { path: p, language } of JSON.parse(fs.readFileSync(listFile, 'utf8'))) {
  const src = fs.readFileSync(path.join(root, p), 'utf8');
  const dts = /\.d\.[mc]?ts$/.test(p);
  const plugins = ['decorators'];
  if (language !== 'javascript') plugins.push(['typescript', { dts }]);
  if (/\.(tsx|jsx|js)$/.test(p)) plugins.push('jsx');
  const types = p.endsWith('.js') ? (pkgType(p) === 'module' ? ['module', 'script'] : ['script', 'module'])
    : /\.c[jt]s$/.test(p) ? ['commonjs'] : ['module'];
  let ast, error, sourceType;
  for (sourceType of types) {
    try { ast = parse(src, { sourceType, plugins }); error = undefined; break; } catch (e) { error ??= String(e.message); }
  }
  const r = { path: p, declarations: [], members: [], side: [] };
  res.push(r);
  if (!ast) { r.status = 'parse-error'; r.error = error; continue; }
  const prog = ast.program;
  r.status = prog.body.length + prog.directives.length === 0 ? 'empty' : 'parsed';
  if (types.length > 1) r.sourceType = sourceType;
  const sloppy = sourceType !== 'module' && !prog.directives.some((d) => d.value.value === 'use strict');
  const L = (n) => n.loc.start.line;

  const patNames = (n) => {
    if (!n) return [];
    switch (n.type) {
      case 'Identifier': return [n];
      case 'ObjectPattern': return n.properties.flatMap((q) => patNames(q.type === 'RestElement' ? q.argument : q.value));
      case 'ArrayPattern': return n.elements.flatMap(patNames);
      case 'AssignmentPattern': return patNames(n.left);
      case 'RestElement': return patNames(n.argument);
      case 'VoidPattern': return [];
      default: throw new Error(`${p}: pattern ${n.type}`);
    }
  };
  const keyName = (k, computed) => {
    if (k.type === 'PrivateName') return '#' + k.id.name;
    if (k.type === 'StringLiteral' || k.type === 'NumericLiteral') return String(k.value);
    if (!computed && k.type === 'Identifier') return k.name;
    return `[${src.slice(k.start, k.end)}]`;
  };
  const classMembers = (c, name) => {
    for (const m of c.body.body) {
      switch (m.type) {
        case 'StaticBlock': case 'TSIndexSignature': break;
        case 'ClassMethod': case 'ClassPrivateMethod': case 'TSDeclareMethod': case 'TSAbstractMethod':
        case 'ClassProperty': case 'ClassPrivateProperty': case 'ClassAccessorProperty': case 'TSAbstractClassProperty':
        case 'TSAbstractMethodDefinition': case 'TSAbstractPropertyDefinition': case 'TSAbstractAccessorProperty': {
          const kind = /Method/.test(m.type) ? (m.kind ?? 'method') : 'property';
          r.members.push({ path: p, class: name, name: keyName(m.key, m.computed), kind, line: L(m), nameLine: L(m.key), ...(m.static ? { static: true } : {}) });
          for (const q of m.params ?? []) if (q.type === 'TSParameterProperty')
            for (const i of patNames(q.parameter)) r.members.push({ path: p, class: name, name: i.name, kind: 'parameter-property', line: L(q), nameLine: L(i) });
          break;
        }
        default: throw new Error(`${p}: class member ${m.type}`);
      }
    }
  };
  // sink: where names go; ambient bodies go to the side list
  const visit = (s, { top, stmt = s, exported = false, ambient }) => {
    const emit = (name, kind, nameNode, extra = {}) => {
      const d = { path: p, name, kind, line: L(stmt), nameLine: nameNode ? L(nameNode) : L(stmt), ...(exported ? { exported: true } : {}), ...extra };
      if (ambient) r.side.push({ ...d, reason: 'inside ' + ambient }); else r.declarations.push(d);
    };
    const rec = (n) => n && visit(n, { top: false, ambient });
    switch (s.type) {
      case 'FunctionDeclaration': case 'TSDeclareFunction':
        if (top || sloppy) emit(s.id.name, 'function', s.id, s.type === 'TSDeclareFunction' ? { bodiless: true } : {});
        return;
      case 'ClassDeclaration':
        if (top) { emit(s.id.name, 'class', s.id); if (!ambient) classMembers(s, s.id.name); } return;
      case 'VariableDeclaration':
        if (!top && s.kind !== 'var') return;
        for (const d of s.declarations) {
          const destructured = d.id.type !== 'Identifier';
          for (const i of patNames(d.id)) emit(i.name, s.kind, i, destructured ? { destructured: true } : {});
          let init = d.init; while (init && /^(TSAsExpression|TSSatisfiesExpression|TSNonNullExpression|ParenthesizedExpression)$/.test(init.type)) init = init.expression;
          if (init?.type === 'ClassExpression' && !destructured && !ambient) classMembers(init, d.id.name);
        }
        return;
      case 'TSInterfaceDeclaration': if (top) emit(s.id.name, 'interface', s.id); return;
      case 'TSTypeAliasDeclaration': if (top) emit(s.id.name, 'type', s.id); return;
      case 'TSEnumDeclaration': if (top) emit(s.id.name, 'enum', s.id); return;
      case 'TSModuleDeclaration': {
        let label;
        if (s.kind === 'global') { label = 'declare global'; r.side.push({ path: p, name: 'global', kind: 'global-augmentation', line: L(stmt), reason: 'binds no module name' }); }
        else if (s.id.type === 'StringLiteral') { label = `declare module '${s.id.value}'`; r.side.push({ path: p, name: s.id.value, kind: 'ambient-module', line: L(stmt), reason: 'string-named, binds no identifier' }); }
        else { let id = s.id; while (id.type === 'TSQualifiedName') id = id.left; emit(id.name, 'namespace', id); label = `namespace ${id.name}`; }
        for (const b of s.body?.body ?? []) visit(b, { top: true, ambient: ambient ? `${ambient} > ${label}` : label });
        return;
      }
      case 'ExportNamedDeclaration':
        if (s.declaration) visit(s.declaration, { top: true, stmt: s, exported: true, ambient }); return;
      case 'ExportDefaultDeclaration': {
        const d = s.declaration;
        if (d.type === 'Identifier') { r.side.push({ path: p, name: d.name, kind: 'default-export-of-name', line: L(s), reason: ambient ? 'inside ' + ambient : 'exports an existing name' }); return; }
        if (d.id && /Declaration$|^TSDeclareFunction$/.test(d.type)) { exported = true; visit(d, { top: true, stmt: s, exported, ambient }); return; }
        exported = true; emit('default', 'default', null, { value: d.type });
        if (/^Class/.test(d.type) && !ambient) classMembers(d, 'default');
        return;
      }
      case 'ExportAllDeclaration': case 'ImportDeclaration': case 'TSImportEqualsDeclaration': case 'TSExportAssignment':
      case 'TSNamespaceExportDeclaration': case 'ExpressionStatement': case 'EmptyStatement': case 'ThrowStatement': case 'DebuggerStatement':
      case 'BreakStatement': case 'ContinueStatement': case 'ReturnStatement': return;
      case 'BlockStatement': s.body.forEach(rec); return;
      case 'IfStatement': rec(s.consequent); rec(s.alternate); return;
      case 'ForStatement': if (s.init?.type === 'VariableDeclaration') rec(s.init); rec(s.body); return;
      case 'ForInStatement': case 'ForOfStatement': if (s.left.type === 'VariableDeclaration') rec(s.left); rec(s.body); return;
      case 'WhileStatement': case 'DoWhileStatement': case 'LabeledStatement': case 'WithStatement': rec(s.body); return;
      case 'TryStatement': rec(s.block); rec(s.handler?.body); rec(s.finalizer); return;
      case 'SwitchStatement': s.cases.forEach((c) => c.consequent.forEach(rec)); return;
      default: throw new Error(`${p}:${L(s)}: statement ${s.type}`);
    }
  };
  for (const s of prog.body) visit(s, { top: true });
  // overloads: several function declarations of one name; one entry per line
  const groups = Map.groupBy(r.declarations.filter((d) => d.kind === 'function'), (d) => d.name);
  for (const g of groups.values()) if (g.length > 1 && g.some((d) => d.bodiless)) g.forEach((d) => { d.overload = true; });
  const seen = new Set();
  r.declarations = r.declarations.filter((d) => { const k = `${d.kind} ${d.name} ${d.line}`; if (d.kind !== 'function' || !seen.has(k)) { seen.add(k); return true; } return false; });
}
fs.writeFileSync(out, JSON.stringify(res));
