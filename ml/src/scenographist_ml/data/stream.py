"""One split of a data set, row by row.

`read_split` holds every sample and label at once. This makes the same checks and lets each row go after it was used.
"""

import os
import threading
from collections.abc import Callable, Iterable, Iterator, Mapping
from contextlib import suppress
from pathlib import Path
from queue import Empty, Full, Queue
from typing import Any

from ..canonical import MAX_JSON_BYTES, digest_of, parse_json
from ..errors import Refusal, need
from .files import READS, Purpose, read_labels
from .schema import Labels, Sample, read_sample, sample_digest

#: Largest file that is read row by row. A whole read stops at 64 MiB.
MAX_STREAM_BYTES = 4 * 1024 * 1024 * 1024
#: Rows that are read between two looks at the permission.
CHUNK = 32
MAX_PREFETCH = 8


def nothing() -> None:
    return None


def _lines(file: int, guard: Callable[[], None]) -> Iterator[tuple[int, bytes]]:
    """Each row with its place. The permission is asked for every few rows, before they are read."""
    at, rows = 0, 0
    with os.fdopen(os.dup(file), "rb") as f:
        f.seek(0)
        while True:
            if rows % CHUNK == 0:
                guard()
            raw = f.readline(MAX_JSON_BYTES + 2)
            if not raw:
                return
            need(len(raw) <= MAX_JSON_BYTES + 1, "JSON_REFUSED", "a row is too long")
            yield at, raw
            at, rows = at + len(raw), rows + 1


def rows(root: Path, purpose: Purpose, manifest: Mapping[str, Any], guard: Callable[[], None] = nothing) -> Iterator[tuple[Sample, Labels]]:
    """The one split that this purpose may read, in the order of the file.

    `manifest` is what `read_manifest` gave, and the caller compared its digest with the one that was permitted. Whether
    the split is complete is known after the last row. Whoever used the rows before that has to wait for the end.
    """
    if purpose not in READS:
        raise Refusal("PURPOSE_REFUSED", "name training, selection or evaluation")
    (name,) = READS[purpose]
    entries = {e["id"]: (e["sampleSha256"], e["labelsSha256"], e["family"]) for e in manifest["entries"] if e["split"] == name}
    where = root / "sealed" if name == "test" else root
    files: list[int] = []
    try:
        for path in (root / f"samples-{name}.jsonl", where / f"labels-{name}.jsonl"):
            # Opened once. Another folder of the same name is not looked at later.
            files.append(os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)))
            need(os.fstat(files[-1]).st_size <= MAX_STREAM_BYTES, "DATASET_TOO_LARGE", path.name)
        labels: dict[str, tuple[int, int]] = {}
        for at, raw in _lines(files[1], guard):
            own = parse_json(raw)
            need(isinstance(own, dict) and isinstance(own.get("sample"), str) and own["sample"] not in labels, "DATASET_INCOMPLETE", name)
            labels[own["sample"]] = (at, len(raw))
        for _, raw in _lines(files[0], guard):
            s = read_sample(parse_json(raw))
            need(s.id in entries and s.id in labels, "DATASET_INCOMPLETE", name)
            (sample_sha256, labels_sha256, family), (there, length) = entries.pop(s.id), labels.pop(s.id)
            found = read_labels(parse_json(os.pread(files[1], length, there)))
            ok = sample_digest(s) == sample_sha256 == found.sample_sha256 and digest_of(found.to_json()) == labels_sha256
            # Splits are compared by the family that the manifest names, so it has to be the family of the sample.
            need(ok and found.sample == s.id and s.family == family, "DATASET_CHANGED", f"{s.id} is not what the manifest says")
            yield s, found
        need(not entries and not labels, "DATASET_INCOMPLETE", name)
    finally:
        for file in files:
            os.close(file)


def prefetched[T](items: Iterable[T], depth: int) -> Iterator[T]:
    """The same items in the same order, made by one thread that is at most `depth` items ahead.

    At most `depth` + 2 are alive: those that wait, one being made and one in use. A fault comes out at its place in the
    order. When the reader stops early the thread makes no further item. Depth 0 uses no thread.
    """
    need(0 <= depth <= MAX_PREFETCH, "BUDGET_REFUSED", f"0 to {MAX_PREFETCH} items ahead")
    if depth == 0:
        yield from items
        return
    ready: Queue[tuple[str, Any]] = Queue(depth)
    stop = threading.Event()

    def give(what: tuple[str, Any]) -> None:
        while not stop.is_set():
            with suppress(Full):
                ready.put(what, timeout=0.05)
                return

    def make() -> None:
        source = iter(items)
        try:
            while not stop.is_set():
                try:
                    item = next(source)
                except StopIteration:
                    give(("end", None))
                    return
                give(("item", item))
                del item
        except BaseException as error:
            give(("fault", error))

    thread = threading.Thread(target=make, name="prefetch", daemon=True)
    thread.start()
    try:
        while True:
            kind, value = ready.get()
            if kind == "end":
                return
            if kind == "fault":
                raise value
            yield value
            del value
    finally:
        stop.set()
        with suppress(Empty):
            while True:
                ready.get_nowait()
        thread.join()
