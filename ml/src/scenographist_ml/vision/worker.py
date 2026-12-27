"""The other end of `sandbox.run_worker`. Locks itself in before it looks at a byte."""

import os
import resource
import sys

from ..errors import Refusal
from .decode import Grey, decode_pdf, decode_png
from .raster import find_segments
from .sandbox import MAX_BYTES, MEMORY, SECONDS, print_answer

_REFUSED = ("socket.", "subprocess.", "os.exec", "os.spawn", "os.posix_spawn", "os.fork", "os.system", "ctypes.", "pty.",
            "shutil.", "os.remove", "os.rename", "os.link", "os.symlink", "os.mkdir", "os.chmod", "os.truncate")  # fmt: skip


def _hook(event: str, arguments: tuple[object, ...]) -> None:
    writes = event == "open" and (
        (isinstance(arguments[1], str) and set(arguments[1]) & set("wax+"))
        or (isinstance(arguments[2], int) and arguments[2] & (os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_TRUNC | os.O_APPEND))
    )
    if writes or event.startswith(_REFUSED):
        # No exception: the code that asked could catch it.
        os._exit(97)


def lock_in() -> None:
    resource.setrlimit(resource.RLIMIT_CPU, (SECONDS, SECONDS))
    if sys.platform == "linux":
        resource.setrlimit(resource.RLIMIT_AS, (MEMORY, MEMORY))
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    resource.setrlimit(resource.RLIMIT_FSIZE, (0, 0))
    sys.addaudithook(_hook)


def read(kind: str, page: int, data: bytes) -> dict[str, object]:
    if kind == "png":
        image: Grey = decode_png(data)
        found = find_segments(image)
        return {"width": image.shape[1], "height": image.shape[0], "marks": [{"kind": "segment", "points": s, "text": ""} for s in found]}
    p = decode_pdf(data, page)
    return {"width": p.width, "height": p.height, "marks": [{"kind": m.kind, "points": m.points, "text": m.text} for m in p.marks]}


def main() -> None:
    lock_in()
    try:
        data = sys.stdin.buffer.read(MAX_BYTES + 1)
        print_answer({"result": read(sys.argv[1], int(sys.argv[2]), data)})
    except Refusal as refusal:
        print_answer({"refused": refusal.code, "message": refusal.message})
