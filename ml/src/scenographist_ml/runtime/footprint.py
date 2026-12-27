"""What an installation costs: bytes on disk, and time and memory of a new process that imports each part.

Run: python -m scenographist_ml.runtime.footprint

Files that were read before are still in the memory of the system, so this is a new process and not a new machine.
"""

import json
import os
import platform
import statistics
import subprocess
import sys
import sysconfig
import time
from pathlib import Path

from ..canonical import Json

PARTS = {
    "python": "pass",
    "package": "import scenographist_ml.cli",
    "numpy": "import numpy",
    "safetensors": "import safetensors.numpy",
    "scipy": "import scipy.spatial",
    "torch": "import torch",
    "torch, one gradient": "import torch; torch.ones(8, requires_grad=True).square().sum().backward()",
}
_PEAK = """
import sys
def peak():
    try:
        for line in open("/proc/self/status"):
            if line.startswith("VmHWM:"):
                return int(line.split()[1]) * 1024
    except OSError:
        return None
"""


def disk_bytes(root: Path) -> int:
    """Space that is really taken. A file with two names counts once."""
    seen: dict[tuple[int, int], int] = {}
    for folder, _, names in os.walk(root):
        for name in names:
            s = os.lstat(os.path.join(folder, name))
            seen[s.st_dev, s.st_ino] = s.st_blocks * 512
    return sum(seen.values())


def start(code: str) -> tuple[float, int | None] | None:
    """Seconds and the greatest memory of one new process, or nothing when a library isn't installed."""
    whole = f"{_PEAK}\ntry:\n    exec({code!r})\nexcept ImportError:\n    sys.exit(3)\nprint(peak())"
    before = time.perf_counter()
    run = subprocess.run([sys.executable, "-c", whole], capture_output=True, text=True, timeout=120, check=False)  # noqa: S603 - our own code
    took = time.perf_counter() - before
    if run.returncode == 3:
        return None
    run.check_returncode()
    value = run.stdout.strip()
    return took, None if value == "None" else int(value)


def footprint(repeats: int = 5) -> dict[str, Json]:
    """Medians over new processes. The slowest one is kept as well, because a mean would hide it."""
    parts: dict[str, Json] = {}
    for name, code in PARTS.items():
        runs = [r for r in (start(code) for _ in range(repeats)) if r]
        if not runs:
            parts[name] = "not installed"
            continue
        memory = [m for _, m in runs if m is not None]
        parts[name] = {
            "medianMs": round(statistics.median(t for t, _ in runs) * 1000, 1), "slowestMs": round(max(t for t, _ in runs) * 1000, 1),
            "peakBytes": max(memory) if memory else None,
        }  # fmt: skip
    return {
        "evidence": "measured", "python": platform.python_version(), "machine": platform.machine(), "system": platform.system(),
        "processors": os.cpu_count(), "repeats": repeats, "installedBytes": disk_bytes(Path(sysconfig.get_path("purelib"))), "parts": parts,
    }  # fmt: skip


if __name__ == "__main__":
    print(json.dumps(footprint(), indent=1))
