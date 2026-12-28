"""Reads one Python file and names the lines that a machine-learning review has to look at.

It parses with CPython's own `ast`. It never imports, compiles or runs the file.
Only the standard library is used, so it also starts without the package:
`python -I source_check.py`, with one JSON object on standard input.

A finding says that the pattern stands on that line. No finding does not say
that the file is safe: aliases made at run time are not followed. A name that is
imported twice counts as both, because scopes are not told apart.
"""

import ast
import json
import resource
import sys
from typing import Final

MAX_BYTES: Final = 512 * 1024
MAX_MEMORY: Final = 768 * 1024 * 1024
"""A tree takes up to a thousand times the space of its text."""
MAX_FINDINGS: Final = 200
RULES: Final[dict[str, str]] = {
    "unsafe-load": "loading this file format can run code from the file",
    "remote-code": "code from a model repository would run",
    "download": "a model or file may be fetched from the network",
    "runs-text": "a text is run as a program",
    "global-random": "random numbers from a state that everybody shares, so a run cannot be repeated",
}
_PICKLES: Final = frozenset(
    {
        "pickle.load",
        "pickle.loads",
        "pickle.Unpickler",
        "dill.load",
        "dill.loads",
        "cloudpickle.load",
        "cloudpickle.loads",
        "joblib.load",
        "shelve.open",
        "pandas.read_pickle",
        "yaml.unsafe_load",
        "yaml.unsafe_load_all",
        "yaml.full_load",
    }
)
_TEXTS: Final = frozenset({"eval", "exec", "os.system", "os.popen", "builtins.eval", "builtins.exec"})
_FETCHES: Final = frozenset(
    {
        "torch.hub.load",
        "torch.hub.download_url_to_file",
        "torch.hub.load_state_dict_from_url",
        "huggingface_hub.hf_hub_download",
        "huggingface_hub.snapshot_download",
        "urllib.request.urlretrieve",
    }
)
_OWN_STATE: Final = frozenset({"default_rng", "Generator", "RandomState", "SeedSequence", "PCG64", "Philox", "BitGenerator"})


class _Reader(ast.NodeVisitor):
    def __init__(self) -> None:
        self.names: dict[str, set[str]] = {}
        self.found: set[tuple[int, str]] = set()
        self.functions = 0
        self.has_random = False

    def visit_Import(self, node: ast.Import) -> None:
        self.has_random |= any(a.name == "random" for a in node.names)
        for a in node.names:
            self.names.setdefault(a.asname or a.name.partition(".")[0], set()).add(a.name if a.asname else a.name.partition(".")[0])

    def visit_ImportFrom(self, node: ast.ImportFrom) -> None:
        self.has_random |= node.module == "random" and not node.level
        for a in node.names:
            self.names.setdefault(a.asname or a.name, set()).add(f"{'.' * node.level}{node.module or ''}.{a.name}")

    def visit_FunctionDef(self, node: ast.FunctionDef | ast.AsyncFunctionDef) -> None:
        self.functions += 1
        self.generic_visit(node)

    visit_AsyncFunctionDef = visit_FunctionDef

    def _names(self, node: ast.expr) -> list[str]:
        parts: list[str] = []
        while isinstance(node, ast.Attribute):
            parts.append(node.attr)
            node = node.value
        if not isinstance(node, ast.Name):
            return ["." + ".".join(reversed(parts))]
        return [".".join([n, *reversed(parts)]) for n in sorted(self.names.get(node.id, {node.id}))]

    def visit_Call(self, node: ast.Call) -> None:
        for name in self._names(node.func):
            self._judge(name, node)
        self.generic_visit(node)

    def _judge(self, name: str, node: ast.Call) -> None:
        words = {k.arg: k.value for k in node.keywords if k.arg}
        hidden = any(k.arg is None for k in node.keywords)
        """`**options` can hold any of the words."""

        def says(word: str, value: bool) -> bool:
            held = words.get(word)
            return isinstance(held, ast.Constant) and held.value is value

        rules = {
            "unsafe-load": name in _PICKLES
            or (name == "torch.load" and not says("weights_only", True))
            or (name == "numpy.load" and (len(node.args) > 2 or hidden or "allow_pickle" in words) and not says("allow_pickle", False))
            or (name in {"yaml.load", "yaml.load_all"} and not any("Safe" in ast.unparse(a) for a in [*node.args[1:], *words.values()])),
            "remote-code": ("trust_remote_code" in words or (hidden and name.endswith(".from_pretrained"))) and not says("trust_remote_code", False),
            "download": name in _FETCHES or (name.endswith(".from_pretrained") and not says("local_files_only", True)),
            "runs-text": name in _TEXTS or (("shell" in words or (hidden and name.startswith("subprocess."))) and not says("shell", False)),
            "global-random": (name.startswith("numpy.random.") and name.split(".")[2] not in _OWN_STATE)
            or (name.startswith("random.") and self.has_random and name not in {"random.Random", "random.SystemRandom"}),
        }
        self.found |= {(node.lineno, rule) for rule, here in rules.items() if here}


def check(text: str) -> dict[str, object]:
    """Imports are collected first, because a function may stand above the import it uses."""
    if len(text.encode("utf-8", "surrogatepass")) > MAX_BYTES:
        return {"parsed": False, "reason": "too-large", "line": None, "functions": 0, "findings": [], "more": 0}
    try:
        tree = ast.parse(text)
    except MemoryError:
        return {"parsed": False, "reason": "too-large", "line": None, "functions": 0, "findings": [], "more": 0}
    except (SyntaxError, ValueError, RecursionError) as error:
        return {"parsed": False, "reason": "syntax", "line": getattr(error, "lineno", None), "functions": 0, "findings": [], "more": 0}
    reader = _Reader()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            reader.visit_Import(node)
        elif isinstance(node, ast.ImportFrom):
            reader.visit_ImportFrom(node)
    try:
        reader.visit(tree)
    except RecursionError:
        return {"parsed": False, "reason": "too-deep", "line": None, "functions": 0, "findings": [], "more": 0}
    found = sorted(reader.found)
    listed = [{"line": line, "rule": rule} for line, rule in found[:MAX_FINDINGS]]
    return {"parsed": True, "reason": None, "line": None, "functions": reader.functions, "findings": listed, "more": len(found) - len(listed)}


def main() -> int:
    resource.setrlimit(resource.RLIMIT_AS, (MAX_MEMORY, MAX_MEMORY))
    asked = json.loads(sys.stdin.buffer.read(8 * MAX_BYTES))
    out = check(asked["text"]) | {"python": ".".join(map(str, sys.version_info[:3]))}
    sys.stdout.write(json.dumps(out))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
