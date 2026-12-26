"""A second list of the product's declarations, with other parsers than enumerate-reference.py.

Its author had not read the index, the first list or the product's graph builder.
usage: python3 -I enumerate.py <git-dir> <commit> <unpacked git archive> <out.json> <tmp-dir>
BABEL_PARSER names the folder of the npm package @babel/parser (8.1.9), installed outside this repository.
"""
import ast, collections, hashlib, json, os, re, sqlite3, subprocess, sys

repo, commit, root, out, tmp = sys.argv[1:6]
HERE = os.path.dirname(os.path.abspath(__file__))
LANG = {'.ts': 'typescript', '.mts': 'typescript', '.cts': 'typescript', '.tsx': 'tsx', '.js': 'javascript', '.mjs': 'javascript',
        '.cjs': 'javascript', '.jsx': 'javascript', '.py': 'python', '.sql': 'sql'}

files = []
for rec in subprocess.run(['git', '-C', repo, 'ls-tree', '-rz', commit], capture_output=True, check=True).stdout.decode().split('\0'):
    if not rec:
        continue
    meta, p = rec.split('\t', 1)
    mode, _, blob = meta.split()
    lang = LANG.get(os.path.splitext(p)[1])
    if lang:
        assert mode in ('100644', '100755'), (p, mode)
        files.append({'path': p, 'language': lang, 'blob': blob})
data = {}
for f in files:
    b = data[f['path']] = open(os.path.join(root, f['path']), 'rb').read()
    assert hashlib.sha1(b'blob %d\0' % len(b) + b).hexdigest() == f['blob'], f['path']
result = {}

# ---- JavaScript / TypeScript
js = [f for f in files if f['language'] in ('typescript', 'tsx', 'javascript')]
lst, jout = os.path.join(tmp, 'list.json'), os.path.join(tmp, 'js.json')
json.dump(js, open(lst, 'w'))
subprocess.run(['node', os.path.join(HERE, 'enumerate-js.mjs'), root, lst, jout], check=True)
for r in json.load(open(jout)):
    result[r['path']] = r

# ---- Python
def targets(t):
    if isinstance(t, ast.Name): return [t]
    if isinstance(t, ast.Starred): return targets(t.value)
    if isinstance(t, (ast.Tuple, ast.List)): return [n for e in t.elts for n in targets(e)]
    return []  # attribute / subscript bind no name

def walrus(node):
    """names bound by := in the enclosing scope (comprehensions leak them, lambdas and nested scopes do not)"""
    if isinstance(node, ast.Lambda):
        node_children = node.args.defaults + [d for d in node.args.kw_defaults if d]
    else:
        node_children = ast.iter_child_nodes(node)
    if isinstance(node, ast.NamedExpr): yield node.target
    for c in node_children: yield from walrus(c)

def bindings(body):
    """(name, kind, stmt line, name line, extra) in source order, for one scope"""
    for s in body:
        ln = s.lineno
        blocks = []
        if isinstance(s, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            x = {'decoratorLine': s.decorator_list[0].lineno} if s.decorator_list else {}
            yield s.name, 'class' if isinstance(s, ast.ClassDef) else 'function', ln, ln, x, s
            exprs = list(s.decorator_list)
        elif isinstance(s, (ast.Assign, ast.AnnAssign, ast.AugAssign, ast.For, ast.AsyncFor)):
            tg = s.targets if isinstance(s, ast.Assign) else [s.target]
            form = {'Assign': 'assign', 'AnnAssign': 'annotated', 'AugAssign': 'augmented'}.get(type(s).__name__, 'for')
            if form == 'annotated' and s.value is None: form = 'annotation-only'
            for t in tg:
                for n in targets(t): yield n.id, 'variable', ln, n.lineno, {'form': form}, s
            loop = form == 'for'
            exprs = [s.iter] if loop else [e for e in [s.value] if e is not None]
            blocks = [s.body, s.orelse] if loop else []
        elif isinstance(s, (ast.With, ast.AsyncWith)):
            for i in s.items:
                for n in targets(i.optional_vars) if i.optional_vars else []: yield n.id, 'variable', ln, n.lineno, {'form': 'with'}, s
            exprs, blocks = [i.context_expr for i in s.items], [s.body]
        elif isinstance(s, (ast.If, ast.While)): exprs, blocks = [s.test], [s.body, s.orelse]
        elif isinstance(s, (ast.Try, ast.TryStar)): exprs, blocks = [], [s.body] + [h.body for h in s.handlers] + [s.orelse, s.finalbody]
        elif isinstance(s, ast.Match):
            exprs = [s.subject]
            for c in s.cases:
                for n in ast.walk(c.pattern):
                    nm = getattr(n, 'name', None) or getattr(n, 'rest', None)
                    if isinstance(n, (ast.MatchAs, ast.MatchStar, ast.MatchMapping)) and nm: yield nm, 'variable', c.pattern.lineno, n.lineno, {'form': 'match'}, s
            blocks = [c.body for c in s.cases]
        elif isinstance(s, ast.TypeAlias): yield s.name.id, 'type', ln, s.name.lineno, {}, s; exprs = []
        elif isinstance(s, (ast.Import, ast.ImportFrom, ast.Pass, ast.Global, ast.Nonlocal, ast.Break, ast.Continue)): exprs = []
        elif isinstance(s, (ast.Expr, ast.Assert, ast.Raise, ast.Delete, ast.Return)): exprs = [s]
        else: raise TypeError(type(s))
        for e in exprs:
            for n in walrus(e): yield n.id, 'variable', ln, n.lineno, {'form': 'walrus'}, s
        for b in blocks: yield from bindings(b)

def scope(body, add, again):
    seen = set()
    for name, kind, ln, nl, x, node in bindings(body):
        d = {'name': name, 'kind': kind, 'line': ln, 'nameLine': nl, **x}
        if kind == 'variable' and name in seen: again(d)
        else: add(d, node)
        seen.add(name)

def py_class(r, p, node, qual):
    def add(d, n):
        r['members'].append({'path': p, 'class': qual, **d})
        if isinstance(n, ast.ClassDef): py_class(r, p, n, qual + '.' + n.name)
    scope(node.body, add, lambda d: None)

for f in files:
    if f['language'] != 'python': continue
    p = f['path']
    r = result[p] = {'path': p, 'declarations': [], 'members': [], 'side': []}
    try: tree = ast.parse(data[p], p)
    except (SyntaxError, ValueError) as e:
        r.update(status='parse-error', error=str(e)); continue
    r['status'] = 'parsed' if tree.body else 'empty'
    def add(d, n):
        r['declarations'].append({'path': p, **d})
        if isinstance(n, ast.ClassDef): py_class(r, p, n, n.name)
    scope(tree.body, add, lambda d: r['side'].append({'path': p, **d, 'reason': 'rebinds a name already declared in the file'}))
    names = {d['name'] for d in r['declarations']}
    for n in ast.walk(tree):
        if isinstance(n, ast.Global):
            for g in n.names:
                if g not in names: r['side'].append({'path': p, 'name': g, 'kind': 'global-statement', 'line': n.lineno, 'reason': 'module name bound only inside a function'})

# ---- SQL
TOK = re.compile(r"""--[^\n]*|/\*.*?(?:\*/|\Z)|'(?:[^']|'')*'|"(?:[^"]|"")*"|`[^`]*`|\[[^\]]*\]|\w+|\s+|.""", re.S)
def tokens(text):
    for m in TOK.finditer(text):
        t = m.group()
        if not t.isspace() and not t.startswith(('--', '/*')): yield t, m.start()
def unq(t): return t[1:-1].replace(t[0] * 2, t[0]) if t[0] in '"`' else t[1:-1] if t[0] == '[' else t

def statements(text):
    """(sql, start line, tokens with lines); completeness is SQLite's own sqlite3_complete()"""
    toks, start = list(tokens(text)), None
    acc = []
    for t, pos in toks:
        if start is None: start = pos
        acc.append((t, text.count('\n', 0, pos) + 1))
        if t == ';' and sqlite3.complete_statement(text[start:pos + 1]):
            if len(acc) > 1: yield text[start:pos + 1], acc[0][1], acc
            start, acc = None, []
    if acc: yield text[start:], acc[0][1], acc

def created(sql, toks):
    """(type, name, table) or None from the head of a statement"""
    w = [t.upper() for t, _ in toks]
    if w[0] == 'ALTER':
        i = 3
        if w[i] == '.': raise ValueError('qualified name')
        if w[i] == 'RENAME' and w[i + 1] == 'TO': return 'rename', unq(toks[i + 2][0]), unq(toks[2][0])
        if w[i] == 'RENAME': raise ValueError('rename column unsupported')
        if w[i] == 'ADD':
            j = i + 2 if w[i + 1] == 'COLUMN' else i + 1
            return 'column', unq(toks[j][0]), unq(toks[2][0]), toks[j][1]
        return None
    if w[0] != 'CREATE': return None
    i = 1
    while w[i] in ('TEMP', 'TEMPORARY', 'UNIQUE', 'VIRTUAL'): i += 1
    typ = w[i].lower(); i += 1
    if w[i:i + 3] == ['IF', 'NOT', 'EXISTS']: i += 3
    if w[i + 1] == '.': i += 2
    return typ, unq(toks[i][0]), None, toks[i][1], i, 'TEMP' in w[:3] or 'TEMPORARY' in w[:3]

def column_lines(toks, i):
    """first identifier of each item at depth 1 of the body that starts after token i"""
    res, depth, first = {}, 0, False
    for t, ln in toks[i + 1:]:
        if t == '(':
            depth += 1; first = depth == 1
            if first: continue
        elif t == ')': depth -= 1
        elif t == ',' and depth == 1: first = True; continue
        elif first and depth == 1: res.setdefault(unq(t).lower(), ln)
        if depth == 0 and t == ')': break
        first = False
    return res

def cols(db, table): return [r[1] for r in db.execute('SELECT * FROM pragma_table_xinfo(?)', (table,))]
def snapshot(db):
    s = {(t, n): None for t, n in db.execute("SELECT type, name FROM sqlite_master WHERE name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ")}
    for (t, n) in list(s):
        if t == 'table':
            for c in cols(db, n): s[('column', n + '.' + c)] = None
    return s

sql = [f['path'] for f in files if f['language'] == 'sql']
groups = collections.defaultdict(list)
for p in sql:
    result[p] = {'path': p, 'declarations': [], 'members': [], 'side': [], 'status': 'empty'}
    d = os.path.dirname(p)
    groups[d if os.path.basename(d) == 'migrations' else None].append(p)
migration_info = []
def decl(typ, name, path, line, nl, **x):
    d = {'path': path, 'name': name, 'kind': typ, 'line': line, 'nameLine': nl, **x}
    if typ == 'column': d['table'], d['column'] = name.split('.', 1)
    return d
for g, ps in groups.items():
    if g is None: continue
    db = sqlite3.connect(':memory:', isolation_level=None)
    live, prev = {}, {}
    for p in sorted(ps):
        for text, line, toks in statements(data[p].decode()):
            result[p]['status'] = 'parsed'
            try: db.execute(text)
            except sqlite3.Error as e:
                result[p].update(status='parse-error', error=f'line {line}: {e}'); break
            h, now = created(text, toks), snapshot(db)
            gone = {k: live.pop(k) for k in prev if k not in now}
            new = [k for k in now if k not in prev]
            if h and h[0] == 'rename':
                assert all(k[0] in ('table', 'column') for k in new), new
                for typ, n in new:
                    old = gone.pop((typ, h[2] + n[len(h[1]):]))
                    live[(typ, n)] = decl(typ, n, p, line, line, form='rename', createdAs={k: old[k] for k in ('path', 'name', 'line')}) if typ == 'table' \
                        else {**old, 'name': n, 'table': h[1], 'createdAs': {'name': old['name']}}
            elif new:
                if h[0] == 'table': cl = column_lines(toks, h[4])
                for typ, n in new:
                    if typ == 'column': nl = h[3] if h[0] == 'column' else cl[n.split('.', 1)[1].lower()]
                    else:
                        assert (typ, n) == h[:2], (p, line, typ, n, h); nl = h[3]
                    live[(typ, n)] = decl(typ, n, p, line, nl, **({'form': 'alter-add'} if h[0] == 'column' else {}))
            for d in gone.values(): result[d['path']]['side'].append({**d, 'reason': f'dropped or replaced by {p}:{line}'})
            assert live.keys() == now.keys()
            prev = now
    for d in live.values(): result[d['path']]['declarations'].append(d)
    migration_info.append({'directory': g, 'files': len(ps), 'liveObjects': dict(sorted(collections.Counter(k[0] for k in live).items()))})
for p in groups[None]:
    for text, line, toks in statements(data[p].decode()):
        r = result[p]; r['status'] = 'parsed'
        h = created(text, toks)
        if not h: continue
        if h[0] == 'rename': r['side'].append({'path': p, 'name': h[1], 'kind': 'rename', 'line': line, 'reason': f'renames {h[2]}'}); continue
        if h[0] == 'column': r['declarations'].append(decl('column', h[2] + '.' + h[1], p, line, h[3], form='alter-add')); continue
        r['declarations'].append(decl(h[0], h[1], p, line, h[3], **({'temporary': True} if h[5] else {})))
        if h[0] == 'table':
            db = sqlite3.connect(':memory:')
            try: db.execute(text)
            except sqlite3.Error as e: r.update(status='parse-error', error=f'line {line}: {e}'); continue
            cl = column_lines(toks, h[4])
            for c in cols(db, h[1]): r['declarations'].append(decl('column', h[1] + '.' + c, p, line, cl[c.lower()]))

# ---- output
lang = {f['path']: f['language'] for f in files}
def flat(key): return sorted(({'language': lang[d['path']], **d} for r in result.values() for d in r[key]), key=lambda d: (d['path'], d['line'], d['name'], d['kind'], d.get('nameLine', 0)))
decls, members, side = flat('declarations'), flat('members'), flat('side')
for f in files:
    r = result[f['path']]
    f['status'] = r['status']
    for k in ('error', 'sourceType'):
        if k in r: f[k] = r[k]
files.sort(key=lambda f: f['path'])
counts = {}
for l in sorted(set(lang.values())):
    fs = [f for f in files if f['language'] == l]
    ds = [d for d in decls if d['language'] == l]
    st = collections.Counter(f['status'] for f in fs)
    pn = collections.Counter((d['path'], d['name']) for d in ds)
    counts[l] = {'files': len(fs), 'parsed': st['parsed'], 'empty': st['empty'], 'parseError': st['parse-error'],
                 'parseErrorFiles': [f['path'] for f in fs if f['status'] == 'parse-error'],
                 'filesWithoutDeclarations': len({f['path'] for f in fs} - {d['path'] for d in ds}),
                 'declarations': len(ds), 'kinds': dict(sorted(collections.Counter(d['kind'] for d in ds).items())),
                 'members': sum(m['language'] == l for m in members), 'duplicatePathNamePairs': sum(c > 1 for c in pn.values()),
                 'overloadEntries': sum(d.get('overload', False) for d in ds),
                 'excluded': dict(sorted(collections.Counter(re.sub(r"^(inside ).*|^(dropped).*", r"\1\2", s['reason']) for s in side if s['language'] == l).items()))}
total = {k: sum(c[k] for c in counts.values()) for k in ('files', 'parsed', 'empty', 'parseError', 'filesWithoutDeclarations', 'declarations', 'members', 'duplicatePathNamePairs')}
babel = json.load(open(os.path.join(os.environ['BABEL_PARSER'], 'package.json')))['version']
sha = lambda n: hashlib.sha256(open(os.path.join(HERE, n), 'rb').read()).hexdigest()
json.dump({'commit': commit,
           'generator': {'scripts': {n: sha(n) for n in ('enumerate.py', 'enumerate-js.mjs')}, 'parsers': {'@babel/parser': babel, 'python-ast': sys.version.split()[0], 'sqlite': sqlite3.sqlite_version}},
           'counts': {'total': total, 'byLanguage': counts, 'migrations': migration_info},
           'files': files, 'declarations': decls, 'members': members, 'excluded': side}, open(out, 'w'), indent=1, ensure_ascii=False)
print(json.dumps({'total': total, 'by': counts, 'mig': migration_info}, indent=None).replace('"typescript"', '\n"typescript"').replace('"sql"', '\n"sql"').replace('"tsx"', '\n"tsx"').replace('"python"', '\n"python"'))
