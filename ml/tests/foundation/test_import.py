import subprocess
import sys

CHECK = """
import sys
seen = []
sys.addaudithook(lambda e, a: seen.append(e) if e.startswith(("socket.", "urllib.", "http.")) else None)
import scenographist_ml
assert not {"torch", "numpy", "transformers", "mlx"} & set(sys.modules), "the package loads libraries on import"
import scenographist_ml.cli, scenographist_ml.canonical
assert "torch" not in sys.modules
import scenographist_ml.runtime.tensors, scenographist_ml.runtime.artifacts
assert not seen, seen
"""


def test_importing_opens_no_connection_and_loads_no_heavy_library() -> None:
    subprocess.run([sys.executable, "-c", CHECK], check=True, timeout=120)
