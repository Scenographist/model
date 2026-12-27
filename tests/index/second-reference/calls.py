"""Compares the Python calls of the native index with jedi, a resolver that shares no code with it.

    python calls.py <git repository> <commit> <sceno-index program>

Needs `jedi`, which is no dependency of this repository. It unpacks the Python
files of the commit into a temporary folder. It prints JSON: how many calls
Python's own `ast` sees, how many the index lists or counts as unbound, and what
jedi says about each listed one. The product runs none of its code here.
"""

import ast
import collections
import hashlib
import json
import pathlib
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
    for f in files:
        text = (root / f["path"]).read_text("utf-8")
        nodes = [n for n in ast.walk(ast.parse(text)) if isinstance(n, ast.Call)]
        seen += len(nodes)
        calls = [r for r in ask({"op": "outgoing", "claim": claim, "path": f["path"], "limit": 5000})["relations"] if r["kind"] == "call"]
        listed += len(calls)
        script = jedi.Script(text, path=str(root / f["path"]), project=project) if calls else None
        for call in calls:
            last = call["name"].split(".")[-1]
            places = set()
            for n in nodes:
                if n.func.lineno != call["line"] or not isinstance(n.func, (ast.Name, ast.Attribute)):
                    continue
                name = isinstance(n.func, ast.Name)
                line, column = (n.func.lineno, n.func.col_offset) if name else (n.func.end_lineno, n.func.end_col_offset - 1)
                # Columns of `ast` are bytes, those of jedi characters.
                column = len(text.splitlines()[line - 1].encode()[:column].decode("utf-8", "ignore"))
                try:
                    found = script.goto(line, column, follow_imports=True)
                except Exception:
                    found = []
                places |= {(str(d.module_path or "").removeprefix(f"{root}/"), d.line) for d in found if d.name == last}
            inside = {p for p in places if p[0] and not p[0].startswith("/")}
            if call["status"] == "resolved":
                to = symbols.get(call["symbol"])
                what = "resolved, jedi silent" if not places else "resolved, same place" if to and (to["path"], to["nameLine"]) in places else "resolved, another place"
            else:
                what = f"{call['status']}, jedi finds it in the repository" if inside else f"{call['status']}, jedi finds nothing in the repository"
            count[what] += 1
            if what in ("resolved, another place", "resolved, jedi silent") or inside and call["status"] != "resolved":
                differ.append({"path": f["path"], "line": call["line"], "name": call["name"], "status": call["status"], "jedi": sorted(map(list, places), key=str)[:3]})
index.stdin.close()
print(
    json.dumps(
        {
            "commit": commit,
            "program": hashlib.sha256(pathlib.Path(program).read_bytes()).hexdigest(),
            "jedi": jedi.__version__,
            "calls": {"ast": seen, "listed": listed, "countedAsUnbound": languages["python"]["unboundCalls"]},
            "compared": dict(sorted(count.items())),
            "differ": differ[:40],
        },
        indent=1,
    )
)
