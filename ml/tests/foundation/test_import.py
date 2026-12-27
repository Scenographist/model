import subprocess
import sys

CHECK = """
import importlib, pkgutil, sys
seen = []
sys.addaudithook(lambda e, a: seen.append(e) if e.startswith(("socket.", "urllib.", "http.")) else None)
import scenographist_ml
assert not {"torch", "numpy", "transformers", "mlx"} & set(sys.modules), "the package loads libraries on import"
names = [m.name for m in pkgutil.walk_packages(scenographist_ml.__path__, "scenographist_ml.") if not m.name.endswith("__main__")]
light = [n for n in names if n.split(".")[1] in ("canonical", "cli", "data", "evaluation", "vision")]
for n in light + ["torch-free"] + names:
    if n == "torch-free":
        assert light and "torch" not in sys.modules
    else:
        importlib.import_module(n)
assert "torch" in sys.modules
assert not seen, seen
"""


def test_importing_opens_no_connection_and_loads_torch_only_where_it_is_used() -> None:
    subprocess.run([sys.executable, "-c", CHECK], check=True, timeout=120)
