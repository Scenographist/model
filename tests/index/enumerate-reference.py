"""Reference symbol list for measuring the index. It shares no code with it.

  python3 tests/index/enumerate-reference.py --repo PRODUCT --commit SHA > reference.json

Tools: tree-sitter grammars for TypeScript, TSX and Python; SQLite itself for
the migrations, which are executed in order in an in-memory database.
Needs tree-sitter 0.25.2, tree-sitter-typescript 0.23.2, tree-sitter-python 0.25.0.

Denominator: every name bound at module level in a .ts, .tsx, .mts, .js, .jsx,
.mjs or .py file under the product graph's engineering roots, one entry per
declaration, and every table, index, view, trigger and added column in
migrations/. Not counted: class members, nested functions, imports,
re-exports, .d.ts files, files over 1 MiB, and files a grammar cannot parse.
"""
import argparse, json, re, sqlite3, subprocess, sys
from collections import Counter
import tree_sitter, tree_sitter_python, tree_sitter_typescript
from importlib.metadata import version

ROOTS = ("client/", "worker/", "native/", "gpu/", "shared/", "migrations/", "scripts/", "intelligence-worker/", "tests/")
LANGUAGE = {
    "ts": tree_sitter.Language(tree_sitter_typescript.language_typescript()),
    "tsx": tree_sitter.Language(tree_sitter_typescript.language_tsx()),
    "python": tree_sitter.Language(tree_sitter_python.language()),
}
LANGUAGE["js"] = LANGUAGE["tsx"]
args = argparse.ArgumentParser()
args.add_argument("--repo", required=True)
args.add_argument("--commit", required=True)
args = args.parse_args()
if not re.fullmatch(r"[0-9a-f]{40}", args.commit): sys.exit("give a full commit id")
git = lambda *a, **k: subprocess.run(["git", "-C", args.repo, "--no-replace-objects", *a], check=True, capture_output=True, **k).stdout

def kind(path):
    if re.search(r"\.d\.[mc]?ts$", path): return None
    if re.search(r"\.[mc]?ts$", path): return "ts"
    if path.endswith(".tsx"): return "tsx"
    if re.search(r"\.([mc]?js|jsx)$", path): return "js"
    if path.endswith(".py"): return "python"
    if path.endswith(".sql"): return "sql"

text = lambda n: n.text.decode()
line = lambda n: n.start_point[0] + 1

def patterns(node):
    """Identifiers bound by a declarator name or an assignment target."""
    t = node.type
    if t in ("identifier", "shorthand_property_identifier_pattern"): yield node
    elif t == "pair_pattern": yield from patterns(node.child_by_field_name("value"))
    elif t in ("assignment_pattern", "object_assignment_pattern"): yield from patterns(node.child_by_field_name("left"))
    elif t in ("object_pattern", "array_pattern", "rest_pattern", "pattern_list", "tuple_pattern", "list_pattern", "list_splat_pattern", "tuple", "list"):
        for c in node.named_children: yield from patterns(c)

def ts_symbols(root):
    for st in root.named_children:
        node = st
        while node.type in ("export_statement", "ambient_declaration"):
            inner = node.child_by_field_name("declaration") or next((c for c in node.named_children if c.type.endswith("_declaration") or c.type in ("function_signature", "internal_module", "module")), None)
            if inner is None: break
            node = inner
        if node.type == "expression_statement" and node.named_children and node.named_children[0].type == "internal_module": node = node.named_children[0]
        if node.type in ("lexical_declaration", "variable_declaration"):
            for d in node.named_children:
                if d.type == "variable_declarator":
                    name = d.child_by_field_name("name")
                    for n in patterns(name): yield text(n), line(n)
        elif node.type in ("function_declaration", "generator_function_declaration", "function_signature", "class_declaration", "abstract_class_declaration",
                           "interface_declaration", "type_alias_declaration", "enum_declaration", "internal_module", "module"):
            name = node.child_by_field_name("name")
            if name is not None:
                # A declaration starts at its `export` keyword, or at its first decorator.
                yield text(name), line(st)
        elif node.type == "export_statement" and node.child_by_field_name("value") is not None and node.child_by_field_name("value").type != "identifier":
            yield "default", line(st)

COMPOUND = {"if_statement", "elif_clause", "else_clause", "for_statement", "while_statement", "with_statement", "try_statement", "except_clause", "except_group_clause", "finally_clause", "block", "match_statement", "case_clause"}
def py_symbols(node):
    for st in node.named_children:
        if st.type == "decorated_definition": st = st.child_by_field_name("definition")
        if st.type in ("function_definition", "class_definition"): yield text(st.child_by_field_name("name")), line(st)
        elif st.type == "expression_statement":
            for e in st.named_children:
                while e is not None and e.type == "assignment":
                    for n in patterns(e.child_by_field_name("left")): yield text(n), line(n)
                    e = e.child_by_field_name("right")
        elif st.type in COMPOUND:
            if st.type == "for_statement":
                for n in patterns(st.child_by_field_name("left")): yield text(n), line(n)
            if st.type in ("with_statement", "except_clause"):
                todo = [c for c in st.named_children if c.type != "block"]
                while todo:
                    c = todo.pop()
                    if c.type == "as_pattern_target":
                        for t in c.named_children or [c]:
                            for n in patterns(t): yield text(n), line(n)
                    else: todo += c.named_children
            yield from py_symbols(st)

files, excluded = [], Counter()
sql = []
for row in git("ls-tree", "-r", "-l", "-z", "--full-tree", args.commit).decode().split("\0"):
    if not row: continue
    meta, path = row.split("\t", 1)
    mode, what, blob, size = meta.split()
    language = kind(path)
    if language is None or what != "blob": continue
    if not path.startswith(ROOTS): excluded["outside the product graph's roots"] += 1; continue
    if mode == "120000": excluded["symbolic link"] += 1; continue
    if int(size) > 1 << 20: excluded["over 1 MiB"] += 1; continue
    if language == "sql" and not path.startswith("migrations/"): excluded["SQL outside migrations/"] += 1; continue
    source = git("cat-file", "blob", blob)
    if language == "sql": sql.append((path, blob, source.decode())); continue
    tree = tree_sitter.Parser(LANGUAGE[language]).parse(source)
    if tree.root_node.has_error: excluded["grammar error: " + path] += 1; continue
    found = ts_symbols(tree.root_node) if language != "python" else py_symbols(tree.root_node)
    files.append({"path": path, "blob": blob, "language": language, "symbols": sorted(found, key=lambda s: (s[1], s[0]))})

# SQLite decides what each statement created: the schema is compared before and after it.
db = sqlite3.connect(":memory:", isolation_level=None)
def schema():
    objects = {(t, n) for t, n in db.execute("SELECT type, name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'")}
    columns = {("column", f"{t}.{c[1]}") for k, t in objects if k == "table" for c in db.execute(f'PRAGMA table_info("{t}")')}
    return objects, columns
before = schema()
for path, blob, source in sorted(sql):
    symbols, statement, start = [], "", 1
    for number, content in enumerate(source.splitlines(keepends=True), 1):
        if not statement.strip(): statement, start = "", number
        statement += content
        if not sqlite3.complete_statement(statement): continue
        # First line of the statement that is neither blank nor a comment.
        bare = re.sub(r"--[^\n]*|/\*.*?\*/", lambda m: re.sub(r"[^\n]", " ", m[0]), statement, flags=re.S)
        at = start + len(bare[: len(bare) - len(bare.lstrip())].split("\n")) - 1
        db.executescript(statement)
        after = schema()
        created = {n for _, n in after[0] - before[0]}
        fresh = {t for k, t in after[0] - before[0] if k == "table"}
        created |= {c for _, c in after[1] - before[1] if c.split(".")[0] not in fresh}
        symbols += [(n, at) for n in created]
        before, statement = after, ""
    if statement.strip() and re.sub(r"--[^\n]*|\s", "", statement): sys.exit(f"{path}: unfinished statement")
    files.append({"path": path, "blob": blob, "language": "sql", "symbols": sorted(symbols, key=lambda s: (s[1], s[0]))})

json.dump({
    "contract": "scenographist-model.symbol-reference/v1", "commit": args.commit,
    "tools": [f"{p} {version(p)}" for p in ("tree-sitter", "tree-sitter-typescript", "tree-sitter-python")] + [f"sqlite {sqlite3.sqlite_version}"],
    "reviewedBy": None, "files": sorted(files, key=lambda f: f["path"]),
    "excluded": [{"reason": r, "files": n} for r, n in sorted(excluded.items())],
}, sys.stdout, separators=(",", ":"))
