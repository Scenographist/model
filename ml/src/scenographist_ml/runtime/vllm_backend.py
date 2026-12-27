"""Starts the pinned vLLM as one local, confined server, or says why it cannot.

This file needs only the standard library to be imported. vLLM is imported when
it is started. Every option comes from src/runtime/backends/vllm/native.ts, and
the grant names the digest of all of them.

    python3 -I vllm_backend.py --probe
    python3 -I -B vllm_backend.py '{"version": "0.36.0", "cuda": "13.0"}' serve <model folder> ...
"""

import importlib.metadata
import json
import platform
import sys
from typing import Any, NoReturn

SCHEMA = "sceno.model.vllm-capability/v1"


def installed(name: str) -> str | None:
    try:
        return importlib.metadata.version(name)
    except importlib.metadata.PackageNotFoundError:
        return None


def capability() -> dict[str, Any]:
    """What can be said with no import of a GPU library. Cards and drivers are read by the supervisor."""
    system, machine, version = platform.system(), platform.machine(), installed("vllm")
    reason = None
    if (system, machine) != ("Linux", "x86_64"):
        reason = f"the pinned vLLM build is for Linux on x86_64; this is {system} on {machine}"
    elif version is None:
        reason = "vLLM is not installed in this Python"
    return {"schema": SCHEMA, "available": reason is None, "reason": reason, "versions": {"vllm": version, "torch": installed("torch")}}


def refuse(reason: str) -> NoReturn:
    print(f"refused: {reason}", file=sys.stderr)
    raise SystemExit(3)


def start(settings: dict[str, Any], arguments: list[str]) -> None:
    found = capability()
    if not found["available"]:
        refuse(found["reason"])
    if found["versions"]["vllm"] != settings["version"]:
        refuse("another version of vLLM is installed")
    import torch  # noqa: PLC0415 - slow, and not needed to say what is missing

    if torch.version.cuda != settings["cuda"]:
        refuse("PyTorch was built for another CUDA version")
    # Counts through the driver and does not start CUDA, which a parent process must not do.
    if torch.cuda.device_count() != 1:
        refuse("exactly one card must be visible")
    from vllm.entrypoints.cli.main import main  # noqa: PLC0415 - it is an optional package

    sys.argv = ["vllm", *arguments]
    main()


if __name__ == "__main__":
    if sys.argv[1:] == ["--probe"]:
        print(json.dumps(capability()))
    else:
        start(json.loads(sys.argv[1]), sys.argv[2:])
