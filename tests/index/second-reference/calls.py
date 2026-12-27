"""Compares the Python calls of the native index with jedi, a resolver that shares no code with it.

    python calls.py <git repository> <commit> <sceno-index program>

Needs `jedi`, which is no dependency of this repository. It unpacks the Python
files of the commit into a temporary folder. It prints JSON: how many calls
Python's own `ast` sees, how many the index lists or counts as unbound, and what
jedi says about each listed one, about each imported name and about each base of
a class. From jedi's answers it also makes its own list of which test file names
which declaration. The product runs none of its code here.
"""

import ast
import collections
import hashlib
import json
import os
import pathlib
import re
import subprocess
import sys
import tempfile

import jedi

repo, commit, program = sys.argv[1:]


def git(*args: str) -> bytes:
    return subprocess.run(["git", "-C", repo, *args], capture_output=True, check=True).stdout


tree = [line.split("\t") for line in git("ls-tree", "-r", commit).decode().splitlines()]
files = [{"path": path, "blob": mode.split()[2]} for mode, path in tree if path.endswith(".py")]
index = subprocess.Popen([program], stdin=subprocess.PIPE, stdout=subprocess.PIPE)


def ask(request: dict, raw: bytes = b"") -> dict:
    index.stdin.write(json.dumps(request).encode() + b"\n" + raw)
    index.stdin.flush()
    answer = json.loads(index.stdout.readline())
    assert answer["ok"], answer
    return answer


with tempfile.TemporaryDirectory() as folder:
    root = pathlib.Path(folder).resolve()
    for f in files:
        data = git("cat-file", "blob", f["blob"])
        target = root / f["path"]
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
        ask({"op": "put", "project": "x", "epoch": 1, **f, "bytes": len(data)}, data)
    claim = {"scope": "s", "project": "x", "principal": "p", "commit": commit, "epoch": 1}
    languages = ask({"op": "open", "claim": claim, "files": files})["languages"]
    symbols = {s["id"]: s for s in ask({"op": "list", "claim": claim, "from": 0, "limit": 5000})["symbols"]}
    project = jedi.Project(str(root), smart_sys_path=True)
    count, listed, seen, differ = collections.Counter(), 0, 0, []
    others = {"import": collections.Counter(), "inherits": collections.Counter()}
    tested, is_test = set(), lambda path: bool(re.search(r"(^|/)test_[^/]*\.py$|_test\.py$", path))  # noqa: E731
    for f in files:
        text = (root / f["path"]).read_text("utf-8")
        lines, tree = text.splitlines(), ast.parse(text)
        nodes = [n for n in ast.walk(tree) if isinstance(n, ast.Call)]
        seen += len(nodes)
        relations = ask({"op": "outgoing", "claim": claim, "path": f["path"], "limit": 5000})["relations"]
        calls = [r for r in relations if r["kind"] == "call"]
        listed += len(calls)
        script = jedi.Script(text, path=str(root / f["path"]), project=project)

        def places(line: int, column: int) -> set:
            # Columns of `ast` are bytes, those of jedi characters.
            column = len(lines[line - 1].encode()[:column].decode("utf-8", "ignore"))
            try:
                found = script.goto(line, column, follow_imports=True)
            except Exception:
                found = []
            return {(str(d.module_path or "").removeprefix(f"{root}/"), d.line or 1, d.name, d.type) for d in found}

        def end(node) -> tuple[int, int]:
            return (node.lineno, node.col_offset) if isinstance(node, ast.Name) else (node.end_lineno, node.end_col_offset - 1)

        def judge(relation: dict, found: set, name: str) -> str:
            inside = {p for p in found if p[0] and not p[0].startswith("/")}
            if relation["status"] != "resolved":
                return f"{relation['status']}, jedi finds it in the repository" if inside else f"{relation['status']}, jedi finds nothing in the repository"
            if not found:
                return "resolved, jedi silent"
            to = symbols.get(relation["symbol"])
            if to:
                same = (to["path"], to["nameLine"], to["name"].split(".")[-1]) in {p[:3] for p in found}
            else:
                same = relation["path"] in {p[0] for p in found if p[3] == "module"}
            return "resolved, same place" if same else "resolved, another place"

        def note(counter: collections.Counter, relation: dict, found: set, name: str) -> None:
            what = judge(relation, found, name)
            counter[what] += 1
            if what in ("resolved, another place", "resolved, jedi silent") or what.endswith("finds it in the repository"):
                differ.append({"path": f["path"], "line": relation["line"], "kind": relation["kind"], "name": relation["name"], "status": relation["status"], "jedi": sorted(map(list, found), key=str)[:3]})

        for call in calls:
            last = call["name"].split(".")[-1]
            found = set()
            for n in nodes:
                if n.func.lineno == call["line"] and isinstance(n.func, (ast.Name, ast.Attribute)):
                    found |= {p for p in places(*end(n.func)) if p[2] == last}
            note(count, call, found, last)
        aliases = [(a, n) for n in ast.walk(tree) if isinstance(n, ast.ImportFrom) for a in n.names if a.name != "*"]
        for r in relations:
            if r["kind"] == "import" and r["name"]:
                for a, _ in aliases:
                    if (a.lineno, a.name) == (r["line"], r["name"]):
                        note(others["import"], r, places(a.lineno, a.col_offset), a.name)
                        break
            elif r["kind"] == "inherits":
                found = set()
                for n in ast.walk(tree):
                    if isinstance(n, ast.ClassDef):
                        for base in n.bases:
                            if base.lineno == r["line"] and isinstance(base, (ast.Name, ast.Attribute)) and ast.unparse(base).split(".")[-1] == r["name"].split(".")[-1]:
                                found |= places(*end(base))
                note(others["inherits"], r, found, r["name"])
        if is_test(f["path"]):
            for line, column in [(a.lineno, a.col_offset) for a, _ in aliases] + [end(n.func) for n in nodes if isinstance(n.func, (ast.Name, ast.Attribute))]:
                tested |= {(f["path"], p[0], p[1]) for p in places(line, column) if p[0] and not p[0].startswith("/") and p[0] != f["path"] and p[3] != "module"}
    named = set()
    for s in symbols.values():
        for r in ask({"op": "tests", "claim": claim, "id": s["id"], "limit": 5000})["names"]:
            named.add((r["path"], s["path"], s["nameLine"]))
index.stdin.close()
print(
    json.dumps(
        {
            "commit": commit,
            "program": hashlib.sha256(pathlib.Path(program).read_bytes()).hexdigest(),
            "jedi": jedi.__version__,
            "calls": {"ast": seen, "listed": listed, "countedAsUnbound": languages["python"]["unboundCalls"]},
            "compared": dict(sorted(count.items())),
            "importedNames": dict(sorted(others["import"].items())),
            "bases": dict(sorted(others["inherits"].items())),
            "testNamesDeclaration": {"jedi": len(tested), "same": len(tested & named), "missing": len(tested - named), "onlyHere": len(named - tested), "examples": sorted(map(list, tested ^ named))[:12]},
            "differ": differ[: int(os.environ.get("DIFFER", "40"))],
        },
        indent=1,
    )
)
