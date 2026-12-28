"""Checks the relations of the native index against tools that share no code with it.

    BABEL_PARSER=<folder of @babel/parser> python links.py <git repository> <commit> <links.json>

`links.json` is what `scripts/measure-native-index.ts … --links links.json` wrote.
- Schema: SQLite runs the migrations and says what its catalogue holds.
- Views, triggers and queries: SQLite's authorizer names each table while it compiles a statement. Nothing is executed.
- Strings of Python: `ast`. Strings and paths of TypeScript: Babel, and Node's own `URL` and `path` (links-js.mjs).
- Paths of Python: `pathlib` and `os.path` themselves, on the few forms that are listed here.
It runs no code of the repository.
"""

import ast
import collections
import json
import os
import pathlib
import re
import sqlite3
import subprocess
import sys
import tempfile

repo, commit, given = sys.argv[1:]
# How many examples of each kind are printed.
DIFFER = int(os.environ.get("DIFFER", "12"))
data = json.loads(pathlib.Path(given).read_text("utf-8"))
assert data["commit"] == commit, "the relations are of another commit"
READ, WRITES = sqlite3.SQLITE_READ, (sqlite3.SQLITE_INSERT, sqlite3.SQLITE_UPDATE, sqlite3.SQLITE_DELETE)


def git(*args: str) -> bytes:
    return subprocess.run(["git", "-C", repo, *args], capture_output=True, check=True).stdout


files = [line.split("\t")[1] for line in git("ls-tree", "-r", commit).decode().splitlines() if line[:6] != "120000"]
known = set(files)
symbols = {s["id"]: s for s in data["symbols"]}
rows = data["relations"]
now = lambda s: (s["renamedTo"] or s["name"]).lower()  # noqa: E731
report: dict = {"commit": commit, "sqlite": sqlite3.sqlite_version}


def compare(name: str, reference: collections.abc.Iterable, mine: collections.abc.Iterable) -> None:
    reference, mine = set(reference), set(mine)
    report[name] = {
        "reference": len(reference),
        "same": len(reference & mine),
        "missing": len(reference - mine),
        "onlyHere": len(mine - reference),
        "examples": [str(x) for x in sorted(reference ^ mine, key=str)[:DIFFER]],
    }


def used(db: sqlite3.Connection, sql: str, inside: str = "") -> set | None:
    """(kind, table) that the compiler asks about, in the statement itself or in one view or trigger."""
    # SQLite also names a `WITH` and the alias of a subquery as what is around. Those belong to the text itself.
    others = {n.lower() for (n,) in db.execute("SELECT name FROM sqlite_master WHERE type IN ('view', 'trigger')")}
    trigger = db.execute("SELECT 1 FROM sqlite_master WHERE type = 'trigger' AND lower(name) = ?", (inside,)).fetchone()
    seen = set()

    def ask(action, first, _second, _database, around):
        around = (around or "").lower()
        if around == inside if trigger else around == inside or around not in others:
            if action == READ and first:
                seen.add(("reads", first.lower()))
            elif action in WRITES:
                seen.add(("writes", first.lower()))
        return sqlite3.SQLITE_OK

    db.set_authorizer(ask)
    try:
        db.execute("EXPLAIN " + sql)
    except sqlite3.ProgrammingError:  # Parameters are missing, which SQLite only says after it compiled.
        pass
    except (sqlite3.Error, sqlite3.Warning):
        return None
    finally:
        db.set_authorizer(None)
    # A statement that writes a table reads it as well in the eyes of the authorizer.
    return {(k, t) for k, t in seen if k == "writes" or ("writes", t) not in seen}


def statements(text: str) -> list[str]:
    out, start = [], 0
    for i, c in enumerate(text):
        if c == ";" and sqlite3.complete_statement(text[start : i + 1]):
            out.append(text[start : i + 1])
            start = i + 1
    return [s for s in [*out, text[start:]] if s.strip()]


with tempfile.TemporaryDirectory() as folder:
    root = pathlib.Path(folder).resolve()
    archive = subprocess.run(["git", "-C", repo, "archive", commit], capture_output=True, check=True).stdout
    subprocess.run(["tar", "-x", "-C", str(root)], input=archive, check=True)

    # ---- the schema
    groups = collections.defaultdict(list)
    for p in files:
        if p.endswith(".sql") and p.split("/")[-2:-1] == ["migrations"]:
            groups[os.path.dirname(p)].append(p)
    databases, want, mine = {}, collections.defaultdict(set), collections.defaultdict(set)
    for g, paths in groups.items():
        # A cached statement is not compiled again, and then nobody asks the authorizer.
        db = databases[g] = sqlite3.connect(":memory:", isolation_level=None, cached_statements=0)
        for p in sorted(paths):
            db.executescript((root / p).read_text("utf-8"))
        # Else every write also reads the tables that point at its own.
        db.execute("PRAGMA foreign_keys = OFF")
        for kind, name, table in db.execute("SELECT type, name, tbl_name FROM sqlite_master WHERE name NOT LIKE 'sqlite\\_%' ESCAPE '\\'").fetchall():
            n, t = name.lower(), table.lower()
            want["names"].add((g, kind, n))
            if kind == "table":
                columns = [r[1].lower() for r in db.execute("SELECT * FROM pragma_table_xinfo(?)", (name,))]
                want["names"] |= {(g, "column", f"{n}.{c}") for c in columns}
                want["column-of"] |= {(g, f"{n}.{c}", n) for c in columns}
                for _, _, to, own, target, *_ in db.execute("SELECT * FROM pragma_foreign_key_list(?)", (name,)):
                    want["foreign key to table"].add((g, n, to.lower()))
                    if target:
                        want["foreign key to column"].add((g, f"{n}.{own}".lower(), f"{to}.{target}".lower()))
                for r in db.execute("SELECT * FROM pragma_index_list(?)", (name,)).fetchall():
                    if r[3] == "c":
                        want["index on table"].add((g, r[1].lower(), n))
                        for c in db.execute("SELECT name FROM pragma_index_info(?)", (r[1],)):
                            if c[0]:
                                want["index on column"].add((g, r[1].lower(), f"{n}.{c[0]}".lower()))
                writes = [f'INSERT INTO "{name}" DEFAULT VALUES', f'DELETE FROM "{name}"', f'UPDATE "{name}" SET ' + ", ".join(f'"{c}"="{c}"' for c in columns)]
                for trigger in db.execute("SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name=?", (name,)).fetchall():
                    for sql in writes:
                        # `NEW.x` and `OLD.x` count as a read of the trigger's own table there. `trigger on table` says that one.
                        want["view or trigger uses"] |= {(g, trigger[0].lower(), t) for _, t in used(db, sql, trigger[0].lower()) or () if t != n}
            elif kind == "trigger":
                want["trigger on table"].add((g, n, t))
            elif kind == "view":
                want["view or trigger uses"] |= {(g, n, t) for _, t in used(db, f'SELECT * FROM "{name}"', n) or () if t != n}
    for s in symbols.values():
        if os.path.dirname(s["path"]) in groups and s["dropped"] is False:
            mine["names"].add((os.path.dirname(s["path"]), s["kind"], now(s)))
    tables_of = {r["within"]: now(symbols[r["symbol"]]) for r in rows if r["kind"] == "trigger-on" and r["symbol"]}
    for r in rows:
        g, own, to = os.path.dirname(r["path"]), symbols.get(r["within"]), symbols.get(r["symbol"])
        if g not in groups or not own or own["dropped"] is not False:
            continue
        end = now(to) if to and to["dropped"] is False else f"? {r['name']} {r['status']}"
        if r["kind"] == "references":
            if "." in r["name"]:
                mine["foreign key to column"].add((g, now(own), end))
            else:
                mine["foreign key to table"].add((g, now(own).split(".")[0], end))
        elif r["kind"] == "index-on":
            mine["index on column" if "." in r["name"] else "index on table"].add((g, now(own), end))
        elif r["kind"] in ("reads", "writes"):
            if own["kind"] == "view" or (own["kind"] == "trigger" and end != tables_of.get(r["within"])):
                mine["view or trigger uses"].add((g, now(own), end))
        else:
            key = {"trigger-on": "trigger on table", "column-of": "column-of"}.get(r["kind"])
            if key:
                mine[key].add((g, now(own), end))
    # `rowid` is a column for SQLite and no declaration of anybody.
    for key in list(want):
        compare(f"schema: {key}", want[key], mine[key])

    # A file outside of a `migrations` folder is a schema of its own, if it runs alone.
    for p in files:
        if p.endswith(".sql") and os.path.dirname(p) not in groups:
            db = sqlite3.connect(":memory:", isolation_level=None, cached_statements=0)
            try:
                db.executescript((root / p).read_text("utf-8"))
            except sqlite3.Error:
                continue
            db.execute("PRAGMA foreign_keys = OFF")
            databases[p] = db

    # ---- queries in strings
    listed, out = root / ".paths.json", root / ".links.json"
    scripts = [p for p in files if re.search(r"\.[cm]?[jt]sx?$", p) and (root / p).stat().st_size <= 1024 * 1024]
    listed.write_text(json.dumps(scripts))
    subprocess.run(["node", str(pathlib.Path(__file__).with_name("links-js.mjs")), str(root), str(listed), str(out)], check=True)
    js = json.loads(out.read_text("utf-8"))
    for p in files:
        if p.endswith(".py"):
            tree = ast.parse((root / p).read_text("utf-8"))
            nested = {id(v) for n in ast.walk(tree) if isinstance(n, ast.JoinedStr) for v in n.values}
            for n in ast.walk(tree):
                if isinstance(n, ast.JoinedStr):
                    parts = [v.value if isinstance(v, ast.Constant) else None for v in n.values]
                elif isinstance(n, ast.Constant) and isinstance(n.value, str) and id(n) not in nested:
                    parts = [n.value]
                else:
                    continue
                if parts and parts[0]:
                    js["texts"].append({"path": p, "line": n.lineno, "endLine": n.end_lineno, "parts": parts})
    live: dict = {}
    for g, db in databases.items():
        for (n,) in db.execute("SELECT name FROM sqlite_master WHERE type IN ('table', 'view')"):
            live.setdefault(n.lower(), set()).add(g)
    views = {n.lower() for db in databases.values() for (n,) in db.execute("SELECT name FROM sqlite_master WHERE type = 'view'")}
    at = collections.defaultdict(list)
    for r in rows:
        if r["kind"] in ("reads", "writes", "query") and not r["path"].endswith(".sql"):
            at[r["path"]].append(r)
    compiled, holed, claimed = collections.Counter(), collections.Counter(), set()
    differ: list = []
    head = re.compile(r"\s*(SELECT|INSERT|REPLACE|UPDATE|DELETE|WITH)\b", re.I)
    for t in js["texts"]:
        here = [(i, r) for i, r in enumerate(at[t["path"]]) if t["line"] <= r["line"] <= t["endLine"]]
        whole = None if None in t["parts"] else "".join(t["parts"])
        if whole is not None and head.match(whole):
            for g, db in databases.items():
                tables = [used(db, s) for s in statements(whole) if head.match(s)]
                if all(x is not None for x in tables):
                    break
            else:
                continue
            tables = {(k, n) for x in tables for k, n in x if g in live.get(n, ())}
            got = {(r["kind"], r["name"].lower()) for _, r in here if r["name"] and r["name"].lower() in live}
            # Two short strings can share a line; then only what is missing says anything.
            alone = sum(t["path"] == o["path"] and o["line"] <= t["endLine"] and o["endLine"] >= t["line"] and bool(head.match(o["parts"][0])) for o in js["texts"] if o["path"] == t["path"]) == 1
            # The compiler looks through a view, also into a `WITH` inside of it. The text names only the view.
            inner = {t for v in views & {n for _, n in tables} for g in live[v] for _, t in used(databases[g], f'SELECT * FROM "{v}"', v) or ()}
            for use in tables:
                right = any(r["kind"] == use[0] and (r["name"] or "").lower() == use[1] and r["status"] == "resolved" and now(symbols[r["symbol"]]) == use[1] and {symbols[r["symbol"]]["path"], os.path.dirname(symbols[r["symbol"]]["path"])} & live[use[1]] for _, r in here)
                compiled["reference"] += 1
                several = len(live[use[1]]) > 1 or any(r["status"] == "ambiguous" and (r["name"] or "").lower() == use[1] for _, r in here)
                through = use[1] in inner and not right
                compiled["same" if right else "ambiguous" if several else "onlyThroughAView" if through else "missing"] += 1
                if not right and not several and not through:
                    differ.append((t["path"], t["line"], *use))
            if alone:
                # `INSERT INTO t … SELECT … FROM t`: here both are listed, there only that it is written.
                for use in {(k, n) for k, n in got - tables if ("writes", n) not in tables}:
                    compiled["onlyHere"] += 1
                    differ.append((t["path"], t["line"], *use, "only here"))
        elif whole is None and head.match(t["parts"][0]):
            # With a hole SQLite can't compile it. A plain pattern then gives the names that stand there.
            text = "".join("\0" if p is None else p for p in t["parts"])
            found = {m.lower() for m in re.findall(r"\b(?:FROM|JOIN|INTO|UPDATE)\s+([a-z_]\w*)(?![\w\0.(])", text, re.I)}
            for n in found & set(live):
                right = any((r["name"] or "").lower() == n and r["status"] == "resolved" for _, r in here)
                holed["reference"] += 1
                holed["same" if right else "notRead" if any(r["kind"] == "query" for _, r in here) else "missing"] += 1
                if not right and not any(r["kind"] == "query" for _, r in here):
                    differ.append((t["path"], t["line"], n, "with a hole"))
        claimed |= {(t["path"], i) for i, _ in here}
    outside = [(p, r["line"], r["name"]) for p, all_rows in at.items() for i, r in enumerate(all_rows) if r["status"] == "resolved" and (p, i) not in claimed]
    # The line of a relation has to hold the name.
    lines: dict = {}
    off: list = []
    for p, all_rows in at.items():
        lines[p] = (root / p).read_text("utf-8").split("\n")
        off += [(p, r["line"], r["name"]) for r in all_rows if r["name"] and r["name"].lower().split(".")[-1] not in lines[p][r["line"] - 1].lower()]
    states = collections.Counter(f"{r['kind']} {r['status']}" for all_rows in at.values() for r in all_rows)
    report["queries that SQLite compiles"] = dict(compiled)
    report["queries with a hole, by pattern"] = dict(holed)
    report["queries"] = {"listed": dict(sorted(states.items())), "resolvedButNotCompared": outside[:DIFFER], "nameNotOnItsLine": off[:DIFFER], "differ": differ[:DIFFER], "notParsedByBabel": js["failed"]}

    # ---- paths
    suffix = re.compile(r"\.(py|pyi|rs|sql|wgsl|wesl|glsl|vert|frag|comp|geom|tesc|tese|c|h|cc|cpp|cxx|hpp|hh|json|toml|ya?ml|[cm]?[jt]sx?)$")
    # `with --links` lists what the index was given: files over 1 MiB are held, but not parsed.
    want_paths = {(p["path"], p["line"], p["to"]) for p in js["paths"] if suffix.search(p["to"]) and p["to"] in known}

    def value(node, names, own):
        """What the expression would be, with the real library. None for any form that is not listed."""
        go = lambda n: value(n, names, own)  # noqa: E731
        text = lambda n: n.value if isinstance(n, ast.Constant) and isinstance(n.value, str) else None  # noqa: E731
        if isinstance(node, ast.Name):
            return str(own) if node.id == "__file__" else go(names[node.id]) if names.get(node.id) is not None else None
        if isinstance(node, ast.BinOp) and isinstance(node.op, ast.Div):
            a, b = go(node.left), text(node.right)
            return a / b if isinstance(a, pathlib.Path) and b else None
        if isinstance(node, ast.Attribute) and node.attr == "parent":
            a = go(node.value)
            return a.parent if isinstance(a, pathlib.Path) else None
        if isinstance(node, ast.Subscript) and isinstance(node.value, ast.Attribute) and node.value.attr == "parents" and isinstance(node.slice, ast.Constant):
            a = go(node.value.value)
            return a.parents[node.slice.value] if isinstance(a, pathlib.Path) else None
        if not isinstance(node, ast.Call) or node.keywords:
            return None
        name, args = ast.unparse(node.func), node.args
        if name in ("Path", "pathlib.Path") and args:
            a, more = go(args[0]), [text(x) for x in args[1:]]
            return pathlib.Path(a, *more) if a is not None and None not in more else None
        if name in ("str", "os.path.abspath", "os.path.realpath", "os.fspath", "os.path.dirname", "os.path.join") and args:
            a, more = go(args[0]), [text(x) for x in args[1:]]
            if a is None or None in more:
                return None
            return {"os.path.dirname": os.path.dirname, "os.path.join": os.path.join}.get(name, lambda x: x)(str(a), *more)
        if isinstance(node.func, ast.Attribute):
            a, more = go(node.func.value), [text(x) for x in args]
            if isinstance(a, pathlib.Path) and node.func.attr in ("resolve", "absolute", "joinpath", "with_name") and None not in more:
                return getattr(a, node.func.attr)(*more)
        return None

    for p in files:
        if not p.endswith(".py"):
            continue
        tree = ast.parse((root / p).read_text("utf-8"))
        bound = collections.Counter(n.id for n in ast.walk(tree) if isinstance(n, ast.Name) and not isinstance(n.ctx, ast.Load))
        bound.update(n.arg for n in ast.walk(tree) if isinstance(n, ast.arg))
        bound.update((a.asname or a.name) for n in ast.walk(tree) if isinstance(n, (ast.Import, ast.ImportFrom)) for a in n.names)
        names = {s.targets[0].id: s.value for s in tree.body if isinstance(s, ast.Assign) and isinstance(s.targets[0], ast.Name) and bound[s.targets[0].id] == 1}
        for n in ast.walk(tree):
            if isinstance(n, ast.expr) and not isinstance(n, ast.Name):
                v = value(n, names, root / p)
                to = os.path.relpath(v, root) if v is not None else None
                if to and to != p and suffix.search(to) and to in known:
                    want_paths.add((p, n.lineno, to))
    mine_paths = {(r["path"], r["line"], r["target"]) for r in rows if r["kind"] in ("path", "starts") and r["status"] == "resolved" and not r["anywhere"]}
    compare("paths from the file itself", want_paths, mine_paths)
    loose = [r for r in rows if r["kind"] in ("path", "starts") and r["anywhere"]]
    report["paths from where the program runs"] = {"listed": len(loose), "resolved": sum(r["status"] == "resolved" for r in loose), "resolvedToNoFile": sum(r["status"] == "resolved" and r["target"] not in known for r in loose)}
    report["paths that are not known"] = [f"{r['path']}:{r['line']} {r['module']}" for r in rows if r["kind"] in ("path", "starts") and r["status"] != "resolved"][:30]
print(json.dumps(report, indent=1))
